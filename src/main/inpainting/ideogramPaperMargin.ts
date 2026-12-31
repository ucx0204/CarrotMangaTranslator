import { tryPaperSurround } from "../runtimeSupport/nativePrintNoise";
import { captionInterior } from "./framedDialoguePaper";
import type { TranslationBlock as Block } from "../../shared/textTypes";
import type {
  PaperSelection as Options,
  Reading,
} from "./qwenAutomaticDialogue";
import type { registerDialoguePaperInk } from "./qwenDialoguePaperRetry";
import type { jpegRingingProbe } from "./jpegDialogueRinging";
type Rect = Reading["word"];
export function inset(outer: Rect, r: Rect) {
  return Math.min(
    r.x - outer.x,
    r.y - outer.y,
    outer.x + outer.w - r.x - r.w,
    outer.y + outer.h - r.y - r.h,
  );
}

export function whiteSurround(
  { word: r, bitmap, width }: Reading,
  frame = false,
) {
  const native = tryPaperSurround(bitmap, width, r, frame);
  if (native !== undefined) return native;
  return readWhiteSurround(bitmap, width, r, frame);
}
function readWhiteSurround(
  bitmap: Buffer,
  width: number,
  r: Rect,
  frame: boolean,
) {
  let white = 0,
    count = 0;
  for (let y = r.y - 7; y < r.y + r.h + 7; y++)
    for (let x = r.x - 7; x < r.x + r.w + 7; x++) {
      if (y >= r.y && y < r.y + r.h && x >= r.x && x < r.x + r.w) continue;
      const p = 4 * (y * width + x);
      if (frame && bitmap[p + 3] !== 255) return false;
      if (frame) {
        white += Number(
          Math.min(bitmap[p], bitmap[p + 1], bitmap[p + 2]) >= 247,
        );
      } else white += Number(bitmap.readUInt32LE(p) === 0xffffffff);
      count++;
    }
  return white >= (frame ? 0.975 : 0.94) * count;
}

type Field = Reading & NonNullable<ReturnType<typeof registerDialoguePaperInk>>;
type Codec = ReturnType<typeof jpegRingingProbe>;
type Cell = (s: Field, x: number, y: number) => string | undefined;

function scanColumn(s: Reading) {
  const {
    word: r,
    bitmap,
    width,
    sample: { bounds: b, residual: d, ink },
  } = s;

  let x1 = r.x + r.w,
    y1 = r.y + r.h,
    x2 = r.x,
    y2 = r.y,
    rim = 0,
    dark = 0;
  for (let y = r.y; y < r.y + r.h; y++) {
    let i = (y - b.y) * b.w + r.x - b.x,
      t = 4 * (y * width + r.x);
    for (let x = r.x; x < r.x + r.w; x++, i++, t += 4) {
      const g = bitmap[t + 1];
      if (ink[i] && g < 140) {
        x1 = Math.min(x1, x);
        x2 = Math.max(x2, x + 1);
        y1 = Math.min(y1, y);
        y2 = Math.max(y2, y + 1);
        dark++;
      }
      if (!d[i] || g >= 206) continue;
      if (
        Math.min(x - r.x, y - r.y, r.x + r.w - 1 - x, r.y + r.h - 1 - y) >= 16
      )
        return;
      rim++;
    }
  }
  if (dark < 0.08 * r.w * r.h || rim < 16 || rim > 0.025 * r.w * r.h) return;
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
export function rimInk(
  s: Reading,
  attenuated: (s: Reading) => number | undefined,
) {
  const r = s.word;
  if (Math.min(r.w, r.h) < 96 || r.w * r.h < 32768) return;
  const tight = scanColumn(s);
  if (!tight) return;
  const core = { x: r.x + 16, y: r.y + 16, w: r.w - 32, h: r.h - 32 };
  if (attenuated({ ...s, word: core }) !== 0) return;
  return tight;
}
function separated(
  { sample: { bounds: b, residual: d }, bitmap, width }: Reading,
  x: number,
  y: number,
) {
  const end = Math.min(y + 24, b.y + b.h),
    right = Math.min(x + 24, b.x + b.w);
  for (let v = Math.max(y - 16, b.y); v < end; v++) {
    const left = Math.max(x - 16, b.x);
    let i = (v - b.y) * b.w + left - b.x,
      t = 4 * (v * width + left);
    for (let u = left; u < right; u++, i++, t += 4)
      if (d[i] && bitmap[t + 1] < 206) return false;
  }
  return true;
}
function printed(s: Field, x: number, y: number) {
  const {
    sample: { ink, bounds: b },
    bitmap,
    width,
  } = s;
  for (let v = y; v < y + 8; v++) {
    let i = (v - b.y) * b.w + x - b.x,
      t = 4 * (v * width + x);
    for (let u = x; u < x + 8; u++, i++, t += 4)
      if (ink[i] && bitmap[t + 1] < 140 && s.detected(u, v)) return true;
  }
  return false;
}
export function marginCells(s: Field, codec: Codec, kind: Cell) {
  const { word: r, width } = s;
  const cells = new Uint32Array(
    (1 + Math.ceil(r.w / 8)) * (1 + Math.ceil(r.h / 8)),
  );
  let n = 0,
    banks = 0;
  for (let y = r.y & ~7; y < r.y + r.h; y += 8)
    for (let x = r.x & ~7; x < r.x + r.w; x += 8) {
      const k = kind(s, x, y);
      if (k === "bank") banks++;
      if (k === "print" && separated(s, x, y)) cells[n++] = y * width + x;
    }
  if (n < 96 || banks < 32) return;
  const marks = cells.subarray(0, n);
  const refine = codec.select(marks, true);
  if (!refine && !codec.select(marks)) return;
  let k = 0;
  for (const at of marks)
    if (printed(s, at % width, Math.floor(at / width))) marks[k++] = at;
  return { marks: marks.subarray(0, k), refine };
}
function aligned(s: Field, x: number, y: number, dx: number, dy: number) {
  const {
    width,
    bitmap,
    sample: { bounds: b, ink },
  } = s;
  for (let k = 1; k <= 8; k++) {
    const u = x + k * dx,
      v = y + k * dy;
    if (!ink[(v - b.y) * b.w + u - b.x]) continue;
    if (bitmap[4 * (v * width + u) + 1] < 140 && s.detected(u, v)) return true;
  }
  return false;
}

function repeats(s: Field, x: number, y: number, dx: number, dy: number) {
  const { bitmap, width } = s;
  const X = x & ~7,
    Y = y & ~7;
  for (let j = 0; j < 8; j++) {
    const u = dx ? x : X + j,
      v = dy ? y : Y + j;
    if (!aligned(s, u, v, dx, dy)) return false;
    for (let z = 1; z <= 4; z++)
      if (
        bitmap.readUInt32LE(4 * (v * width + u - z * (dx + dy * width))) !==
        0xffffffff
      )
        return false;
    for (let k = 0; k < 8; k++) {
      const at = dy ? (Y + k) * width + u : v * width + X + k;
      const base = dy ? (Y + k) * width + X : Y * width + X + k;
      if (bitmap.readUInt32LE(at * 4) !== bitmap.readUInt32LE(base * 4))
        return false;
    }
  }
  return true;
}
function fractional(s: Field, x: number, y: number) {
  const [l, t, r, b] = s.box;
  const dx = x < l ? 1 : x + 1 > r ? -1 : 0,
    dy = y < t ? 1 : y + 1 > b ? -1 : 0;
  if (Math.abs(dx) + Math.abs(dy) !== 1) return false;
  const g = s.bitmap[4 * (y * s.width + x) + 1];
  return g >= 241 && g < 250 && repeats(s, x, y, dx, dy);
}
export function within(s: Field, x: number, y: number, frame = false) {
  const {
    box: [l, t, e, h],
    word: r,
  } = s;
  if (x < r.x || x >= r.x + r.w || y < r.y || y >= r.y + r.h) return false;
  const overlap = Math.min(x + 1 - l, y + 1 - t, e - x, h - y);
  return overlap >= 1 || (!frame && overlap > 0 && fractional(s, x, y));
}

// Preserve a dark pair of light samples even when the first-pass mask
// already covers one of them. A fine dot or line can straddle that mask.
export function lone({ bitmap, width }: Reading, x: number, y: number) {
  const g = bitmap[4 * (y * width + x) + 1];
  if (g >= 247) return true;
  for (let v = -1; v <= 1; v++) {
    for (let u = -1; u <= 1; u++) {
      if (!u && !v) continue;
      const c = bitmap[4 * ((y + v) * width + x + u) + 1];
      if (c >= 206 && c < 247 && Math.min(c, g) < 242) return false;
    }
  }
  return true;
}

export function isolatedTrace(
  { width, bitmap, sample: { bounds: b, residual: d } }: Field,
  i: number,
  x: number,
  y: number,
) {
  let marks = 0;
  for (let v = -3; v <= 3; v++)
    for (let u = -3; u <= 3; u++) {
      if (!d[i + v * b.w + u]) continue;
      const g = bitmap[4 * ((y + v) * width + x + u) + 1];
      if (g < 232) return false;
      if (g < 241 && (u || v) && ++marks > 1) return false;
    }
  return true;
}

export function ringingArea(o: Options, b: Block, word: Rect) {
  const owner = o.sourceEraseConstraintsByBlock?.[b.id];
  if (!owner || owner.outlinedReading) return;
  if (inset(owner.bounds, word) >= 8) return { word };
  const inner = captionInterior(o, b, word, owner);
  if (inner) return { word: inner, frame: word };
}
