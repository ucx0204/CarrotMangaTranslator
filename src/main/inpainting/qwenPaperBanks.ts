import type { TranslationBlock } from "../../shared/textTypes";
import type {
  InkSample,
  PaperSelection,
  Reading,
} from "./qwenAutomaticDialogue";
import { registerDialoguePaperInk } from "./qwenDialoguePaperRetry";
import { whiteSurround, within } from "./ideogramPaperMargin";
import { jpegRingingProbe } from "./jpegDialogueRinging";

type Codec = ReturnType<typeof jpegRingingProbe>;
type Registered = Reading &
  NonNullable<ReturnType<typeof registerDialoguePaperInk>>;
type Checks = {
  attenuated: (raw: Reading, whiteOnly?: boolean) => number | undefined;
  finish: (
    s: Registered,
    noise: number,
    whiteOnly: boolean,
  ) => { codec: Codec; count: number } | undefined;
  frameCell: (s: Registered, x: number, y: number) => string | undefined;
  graySample: (bitmap: Buffer, p: number) => number;
};
type Field = Registered & Pick<Checks, "graySample">;
type Patch = Pick<InkSample, "pixels" | "data">;

// A frame crossing one sampling strip can tint a row or column of
// interpolated paper. Check all eleven exposed pixels of each scanline
// in the original broad sample, including the perpendicular strips.
function strip(
  s: Field,
  x: number,
  y: number,
  vertical: boolean,
  end: boolean,
) {
  const {
    bitmap,
    width,
    sample: { bounds: b },
  } = s;
  let dark = 0,
    white = 0,
    light = 0;
  for (let j = 0; j < 8; j++)
    for (let k = 0; k < 11; k++) {
      const u = vertical ? x + j : b.x + (end ? b.w - 1 - k : k);
      const v = vertical ? b.y + (end ? b.h - 1 - k : k) : y + j;
      const g = s.graySample(bitmap, 4 * (v * width + u));
      if (g < 0) return "invalid";
      dark += Number(g < 140);
      light += Number(g >= 247);
      white += Number(g === 255);
    }
  if (dark) return "frame";
  if (white === 88) return "white";
  if (light === 88 && white >= 80) return "light";
}

// When the outer strip is obstructed, require a complete, unmasked
// white cell in the same direction, with the original ownership gutter.
function blankCell(s: Field, x: number, y: number) {
  const {
    bitmap,
    width,
    sample: { bounds: b, residual: distance },
  } = s;
  for (let v = y; v < y + 8; v++) {
    let i = (v - b.y) * b.w + x - b.x,
      p = 4 * (v * width + x);
    for (let u = x; u < x + 8; u++, i++, p += 4)
      if (!distance[i] || bitmap.readUInt32LE(p) !== 0xffffffff) return false;
  }
  return s.owns(x, y);
}

function bank(s: Field, x: number, y: number, dx: number, dy: number) {
  const {
    bitmap,
    width,
    sample: { bounds: b },
  } = s;
  for (let step = 8; step <= 64; step += 8) {
    const u = x + dx * step,
      v = y + dy * step;
    if (u < b.x || u + 8 > b.x + b.w || v < b.y || v + 8 > b.y + b.h) break;
    if (blankCell(s, u, v)) return bitmap[4 * (v * width + u) + 1];
  }
}

function paper(s: Field, x: number, y: number) {
  const left = strip(s, x, y, false, false),
    right = strip(s, x, y, false, true);
  const top = strip(s, x, y, true, false),
    bottom = strip(s, x, y, true, true);
  const sides = [left, right, top, bottom];
  if (sides.includes("invalid") || !sides.includes("frame")) return;
  const {
    bitmap,
    width,
    sample: { bounds: b },
  } = s;
  const pale = (a: ReturnType<typeof strip>, b: ReturnType<typeof strip>) =>
    a === "white" || a === "light" || b === "white" || b === "light";
  if (pale(top, bottom) && (right === "white" || bank(s, x, y, 1, 0))) {
    const tone =
      left === "white"
        ? bitmap[4 * (y * width + b.x) + 1]
        : bank(s, x, y, -1, 0);
    if (tone) return tone;
  }
  if (pale(left, right) && (bottom === "white" || bank(s, x, y, 0, 1)))
    return top === "white"
      ? bitmap[4 * (b.y * width + x) + 1]
      : bank(s, x, y, 0, -1);
}

function printed(s: Field, x: number, y: number) {
  const {
    bitmap,
    width,
    sample: { bounds: b, ink },
  } = s;
  return (
    ink[(y - b.y) * b.w + x - b.x] &&
    bitmap[4 * (y * width + x) + 1] < 140 &&
    s.detected(x, y)
  );
}

function nearPrint(s: Field, x: number, y: number, radius: number) {
  const span = Math.floor(radius);
  for (let v = y - span; v <= y + span; v++)
    for (let u = x - span; u <= x + span; u++)
      if ((v - y) ** 2 + (u - x) ** 2 <= radius * radius && printed(s, u, v))
        return true;
  return false;
}

function supported(s: Field, x: number, y: number) {
  const {
    bitmap,
    width,
    sample: { bounds: b, residual: distance, pixels },
  } = s;
  let dark = 0,
    detected = 0;
  for (let j = 0; j < 64; j++) {
    const u = x + (j & 7),
      v = y + (j >> 3),
      i = (v - b.y) * b.w + u - b.x;
    const g = s.graySample(bitmap, 4 * (v * width + u));
    if (g < 0 || (g < 206 && (distance[i] || !nearPrint(s, u, v, Math.SQRT2))))
      return false;
    if (distance[i]) continue;
    const p = 3 * i,
      tone = pixels[p];
    if (tone < 253 || tone !== pixels[p + 1] || tone !== pixels[p + 2])
      return false;
    if (g < 140) {
      dark++;
      detected += Number(s.detected(u, v));
    }
  }
  return detected >= 0.75 * dark;
}

// Distance zero identifies the initial ink mask, before ringing. Never
// promote a source pixel that the clipped patch already leaves unchanged.
function resample(
  s: Field,
  mask: Uint8Array,
  x: number,
  y: number,
  tone: number,
) {
  const {
    bitmap,
    width,
    sample: { bounds: b, residual: distance, pixels },
  } = s;
  for (let j = 0; j < 64; j++) {
    const u = x + (j & 7),
      v = y + (j >> 3),
      i = (v - b.y) * b.w + u - b.x;
    const p = 3 * i,
      g = bitmap[4 * (v * width + u) + 1];
    if (distance[i] || !mask[i] || pixels[p] === tone || pixels[p] === g)
      continue;
    if (!within(s, u, v, true)) continue;
    if (g === tone ? s.near(u, v) : nearPrint(s, u, v, g >= 241 ? 4 : 3))
      pixels.fill(tone, p, p + 3);
  }
}

function shaded({ sample }: Field, mask: Uint8Array, x: number, y: number) {
  const { bounds: b, pixels, residual: distance } = sample;
  for (let j = 0; j < 64; j++) {
    const i = (y + (j >> 3) - b.y) * b.w + x + (j & 7) - b.x;
    if (!distance[i] && mask[i] && pixels[3 * i] < 255) return true;
  }
  return false;
}

function correct(s: Field, codec: Codec, patch: Patch) {
  const { word: r, width } = s;
  if (s.sample.pixels !== patch.pixels) return;
  for (let y = r.y & ~7; y < r.y + r.h; y += 8)
    for (let x = r.x & ~7; x < r.x + r.w; x += 8) {
      if (!shaded(s, patch.data, x, y)) continue;
      const tone = paper(s, x, y);
      if (!tone || !supported(s, x, y) || !s.owns(x, y)) continue;
      if (codec.edge(y * width + x)) resample(s, patch.data, x, y, tone);
    }
}

function hasPrint(s: Field, x: number, y: number) {
  for (let j = 0; j < 64; j++)
    if (printed(s, x + (j & 7), y + (j >> 3))) return true;
  return false;
}

function printCells(s: Field) {
  const { width, word: r } = s;
  const cells = new Uint32Array(
    (1 + Math.ceil(r.w / 8)) * (1 + Math.ceil(r.h / 8)),
  );
  let n = 0;
  for (let y = r.y & ~7; y < r.y + r.h; y += 8)
    for (let x = r.x & ~7; x < r.x + r.w; x += 8)
      if (hasPrint(s, x, y)) cells[n++] = y * width + x;
  // The fine probe needs at least 64 cells and reads six band centres.
  // Eleven per band preserves those centres and bounds the ownership work.
  const count = Math.min(n, 6 * 11);
  for (let j = 0; j < count; j++) {
    const at = cells[Math.floor(((j + 0.5) * n) / count)];
    if (!s.owns(at % width, Math.floor(at / width))) return;
    cells[j] = at;
  }
  return cells.subarray(0, count);
}

// A few nearly white samples can fail the ordinary ringing gate. They
// must be confined to the seventh pixel, in independently verified
// weak JPEG cells next to the print. They never authorize mask growth.
function quiet(s: Field, codec: Codec, frameCell: Checks["frameCell"]) {
  const {
    word: r,
    width,
    bitmap,
    sample: { bounds: b, residual: distance },
  } = s;
  for (let y = r.y + 11; y < r.y + r.h - 11; y++) {
    let i = (y - b.y) * b.w + r.x + 11 - b.x;
    for (let x = r.x + 11; x < r.x + r.w - 11; x++, i++) {
      const g = bitmap[4 * (y * width + x) + 1];
      if (distance[i] < 7 || g === 255) continue;
      const u = x & ~7,
        v = y & ~7;
      if (
        distance[i] !== 7 ||
        g < 253 ||
        !s.owns(u, v) ||
        frameCell(s, u, v) !== "verify" ||
        !codec.edge(v * width + u)
      )
        return false;
    }
  }
  return true;
}

function eligible(o: PaperSelection, b: TranslationBlock, s: Field) {
  if (!(b.confidence >= 0.9 && (b.bubbleLayout?.confidence ?? 0) >= 0.9))
    return false;
  if (
    !o.typographySegmentation?.detections.some(
      (d) => d.box === s.box && d.score >= 0.9,
    )
  )
    return false;
  const { data, pixels } = s.sample;
  for (let i = 0; i < data.length; i++)
    if (data[i] && pixels[3 * i] < 255) return true;
  return false;
}

function quietPaper(s: Field, checks: Checks) {
  const count = checks.attenuated(s),
    r = s.word;
  if (count === undefined || count > (r.w * r.h) / 4096 || !whiteSurround(s))
    return;
  const cells = printCells(s);
  if (!cells) return;
  const codec = jpegRingingProbe(s.bitmap, s.width, "luminance");
  if (codec.select(cells, true) && quiet(s, codec, checks.frameCell))
    return (patch: Patch) => correct(s, codec, patch);
}

export function qwenPaperBanks(
  o: PaperSelection,
  b: TranslationBlock,
  raw: Reading,
  checks: Checks,
) {
  const noise = checks.attenuated(raw, true);
  const support = registerDialoguePaperInk(o, b, raw);
  if (!support) return;
  const s = { ...raw, ...support, graySample: checks.graySample };
  if (noise !== undefined) {
    const result = checks.finish(s, noise, true);
    if (result && result.count >= 64 && eligible(o, b, s))
      return (patch: Patch) => correct(s, result.codec, patch);
    return;
  }
  if (eligible(o, b, s)) return quietPaper(s, checks);
}
