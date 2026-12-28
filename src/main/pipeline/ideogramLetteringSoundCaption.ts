import type { PNG } from "pngjs";
import type {
  SoundCell,
  SoundComposition,
} from "./ideogramLetteringSoundLayout";
import { soundPressure } from "./ideogramLetteringSoundPen";
import { clearedPoints, soundExtent } from "./ideogramLetteringSoundClusters";
import { letteringReferenceFrame } from "./ideogramLetteringTitleEvidence";
import { printSoundInk } from "./ideogramLetteringSoundInk";
import { penFor } from "./ideogramLetteringHandInk";

type Field = NonNullable<ReturnType<typeof clearedPoints>>;
type Size = { width: number; height: number };
type Band = { start: number; end: number; drop: number };
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

function captionType(text: string, ratio: number) {
  if (ratio < 1.95) return;
  // Internal pauses are part of the lettering. Do not fit a long sound as
  // a subtitle, or a pair of separate words as a single long brush stroke.
  if (/^[가-힣]{1,4}[…⋯,，、] *[가-힣]{1,4}[!?…⋯]{0,2}$/u.test(text))
    return "sound";
  if (/^[가-힣]{2,4}[~〜～]?[…⋯]{1,2}$/u.test(text)) return "sound";
  if (ratio >= 3.15 && /^[가-힣]{2,5}[!?]{1,2}$/u.test(text)) return "sound";
  if (
    ratio >= 3.3 &&
    /^[가-힣0-9 .,!?()（）！？…·-]+$/u.test(text) &&
    text.replaceAll(" ", "").length >= 6
  )
    return "heading";
}

// A thick dark stripe below a lighter gap is the cast of the entire
// white keyline. Counting it as text makes the actual face too tall.
function headingBand(src: PNG, bg: PNG, target: Size): Band | undefined {
  const area = letteringReferenceFrame(src, target);
  const rows = new Float32Array(area.h);
  for (let j = 0; j < area.h; j++) {
    let count = 0;
    for (let x = 0; x < area.w; x++) {
      const k = ((area.y + j) * src.width + area.x + x) * 4 + 1;
      const v = src.data[k];
      if (v < 105 && bg.data[k] - v > 53) count++;
    }
    rows[j] = count / area.w;
  }
  const start = rows.findIndex((v) => v > 0.17);
  let end = area.h;
  while (end > 0 && rows[end - 1] <= 0.17) end--;
  if (start < 0 || end - start < area.h * 0.24) return;
  return separateDrop(rows, start, end);
}
function separateDrop(rows: Float32Array, start: number, end: number) {
  const span = end - start;
  let peak = end - 1;
  for (let y = start; y < end; y++) {
    if (rows[y] < 0.037) return;
    if (rows[y] > rows[peak]) peak = y;
  }
  let drop = 0;
  if (peak > start + span * 0.72 && rows[peak] > 0.56) {
    let gap = peak;
    for (let y = Math.ceil(start + span * 0.62); y < peak; y++)
      if (rows[y] < rows[gap]) gap = y;
    if (rows[gap] < 0.175) {
      drop = Math.min((end - gap) * 0.55, span * 0.17);
      end = gap;
    }
  }
  return {
    start: start / rows.length,
    end: end / rows.length,
    drop: drop / rows.length,
  };
}

function advance(c: string) {
  if (c === " ") return 0.35;
  if (/[0-9]/u.test(c)) return 0.72;
  if (/[…⋯~〜～]/u.test(c)) return 0.74;
  if (/[!?！？()（）]/u.test(c)) return 0.41;
  return /[가-힣]/u.test(c) ? 1 : 0.3;
}
function weight(c: string) {
  if (/[.,，、·-]/u.test(c)) return 0.28;
  if (/[…⋯~〜～]/u.test(c)) return 0.2;
  return 1;
}
function localY(field: Field, x: number, width: number, y: number, h: number) {
  const points = field.points.filter((p) => Math.abs(p.x - x) <= width * 0.55);
  if (points.length < field.points.length * 0.04) return y;
  const b = soundExtent(points, 0.06);
  return y + clamp(b.y + b.h / 2 - y, -h * 0.17, h * 0.17);
}

// Sizes live in the final page's aspect ratio even when the reference is
// letterboxed inside the minimum model tile.
function arrange(
  src: Size,
  field: Field,
  text: string,
  ratio: number,
  band?: Band,
) {
  const b = soundExtent(field.points, 0.01);
  if (b.w < src.width * 0.62) return;
  const letters = Array.from(text);
  const units = letters.map(advance);
  const length = units.reduce((a, v) => a + v, 0);
  const width = Math.min(b.w * 1.025, src.width * 0.954);
  const pitch = width / length;
  const available = band ? (band.end - band.start) * src.height : b.h;
  const height = Math.min(
    available,
    src.height * 0.74,
    ((pitch * src.height * ratio) / src.width) * 1.32,
  );
  if (height < src.height * 0.26 || height < available * 0.61) return;
  const y = band ? ((band.start + band.end) * src.height) / 2 : b.y + b.h / 2;
  const cells: SoundCell[] = [];
  let x = clamp(
    b.x + b.w / 2 - width / 2,
    src.width * 0.023,
    src.width * 0.977 - width,
  );
  letters.forEach((c, i) => {
    const span = units[i] * pitch;
    const mid = x + span / 2;
    x += span;
    if (c === " ") return;
    const w = Math.min(
      span * 0.9,
      ((height * src.width) / (src.height * ratio)) * 1.37 * units[i],
    );
    const h = height * weight(c);
    const center = band ? y : localY(field, mid, pitch, y, src.height);
    const low = /[.,，、]/u.test(c) ? height * 0.34 : 0;
    const cy = clamp(
      center + low,
      h / 2 + src.height * 0.078,
      src.height * 0.922 - h / 2,
    );
    cells.push({ x: mid - w / 2, y: cy - h / 2, w, h, stretch: true });
  });
  return cells;
}

// Keep the shadow outside the rim. Source glyphs and any illustrations
// that crossed the caption must never be copied onto the translated page.
function cast(layer: PNG, depth: number) {
  const { data, width: w } = layer;
  // Read each pixel before its shadow can cover the next stroke.
  const dx = Math.round(depth * 0.19),
    dy = Math.round(depth);
  for (let i = w * layer.height - 1; i >= dy * w + dx; i--) {
    if (i % w < dx) continue;
    const k = i * 4;
    const face = data[k + 3];
    const under = data[4 * (i - dy * w - dx) + 3] * (1 - face / 255);
    if (under < 1) continue;
    const coverage = face + under;
    const v = Math.round((data[k] * face) / coverage);
    data[k] = data[k + 1] = data[k + 2] = v;
    data[k + 3] = Math.round(coverage);
  }
  return layer;
}

function impression(field: Field, ratio: number, band?: Band) {
  const drop = band?.drop ?? 0;
  const rim = band
    ? clamp(field.pen * Math.sqrt(ratio) * 0.62, 0.04, 0.092)
    : field.outlined
      ? 0.081
      : 0.049;
  return (mask: PNG, model?: PNG) => {
    const printed = printSoundInk(soundPressure(mask, model), {
      hollow: false,
      pen: 1.5,
      tone: band ? 4 : 14,
      rim: rim * Math.sqrt((mask.height * mask.width) / ratio),
    });
    return drop ? cast(printed, drop * mask.height) : printed;
  };
}
function mixedPen(field: Field, text: string): SoundComposition["shape"] {
  const letters = Array.from(text.replaceAll(" ", ""));
  const brush = penFor(field, text.replace(/[^가-힣]/gu, ""), 0);
  return (sheet, boxes) =>
    brush(
      sheet,
      boxes.filter((_, i) => /[가-힣]/u.test(letters[i])),
    );
}
export function soundCaption(
  src: PNG,
  clean: PNG,
  text: string,
  target: Size,
): SoundComposition | undefined {
  const ratio = target.width / target.height;
  const kind = captionType(text, ratio);
  if (!kind) return;
  const field = clearedPoints(src, clean, target);
  if (!field || field.density < 0.051) return;
  const band = kind === "heading" ? headingBand(src, clean, target) : undefined;
  if (kind === "heading" && !band) return;
  const cells = arrange(src, field, text, ratio, band);
  if (!cells) return;
  return {
    cells,
    keepText: true,
    fontFamily: band ? (band.drop ? "dohyeon" : "black-han-sans") : "jua",
    arrangement: "one line, left to right",
    shape: band ? undefined : mixedPen(field, text),
    display: impression(field, ratio, band),
  };
}
