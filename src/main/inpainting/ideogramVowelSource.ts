import { measurePaperInk } from "./flatDialoguePaper";
import type { PixelRect as Rect } from "./maskGeometry";
import type { SoundImage as Image } from "./ideogramSideCaption";

type Part = ReturnType<typeof measurePaperInk>["parts"][number];
type Sheet = {
  image: Image;
  at: (x: number, y: number) => number;
  color: number;
  line: Rect;
  parts: Part[];
  stains: Part[];
};
type Point = [number, number];
type Shift = { dx: number; dy: number; score: number };
export type Stroke = Sheet & { offset: Shift };

function paperTone(hist: Uint32Array, n: number) {
  let count = 0;
  for (let i = 244; i < 256; i++) {
    count += hist[i];
    if (count >= n / 2) return i;
  }
  return 0;
}
function neutral(s: Buffer, r: Buffer, k: number) {
  return (
    s[k + 3] === 255 &&
    r[k + 3] === 255 &&
    Math.max(Math.abs(s[k + 1] - s[k]), Math.abs(s[k + 2] - s[k])) <= 6
  );
}
// Both the selection and its outside paper must be opaque, neutral
// and separated from rules crossing the edge of this sound edit.
function insideBox(x: number, y: number, { w, h }: Rect) {
  return x >= 0 && x < w && y >= 0 && y < h;
}
function sheet(image: Image) {
  const { source: s, result: r, box: b, width } = image,
    { w, h } = b;
  const at = (x: number, y: number) => width * (b.y + y) + b.x + x;
  const dark = new Uint8Array(w * h),
    ink = new Uint8Array(w * h),
    hist = new Uint32Array(256);
  let light = 0;
  for (let y = -3; y < h + 3; y++)
    for (let x = -3; x < w + 3; x++) {
      const k = 4 * at(x, y),
        value = s[k];
      if (!neutral(s, r, k)) return;
      const inside = insideBox(x, y, b);
      if (!inside && value < 221) return;
      if (!inside) continue;
      if (value >= 244) {
        light++;
        hist[value]++;
      }
      dark[y * w + x] = Number(value <= 95);
      ink[y * w + x] = Number(value < 235);
    }
  if (light < w * h * 0.6) return;
  const color = paperTone(hist, light);
  if (color < 250) return;
  const parts = measurePaperInk(b, dark, 4).parts;
  const lines = parts.filter((part) => centered(part, b));
  if (lines.length !== 1) return;
  const stains = measurePaperInk(b, ink, 2).parts;
  return { image, at, color, parts, stains, line: lines[0].rect };
}
function centered({ rect: r, area }: Part, { w, h }: Rect) {
  return (
    r.w > w / 3 &&
    r.w < 0.8 * w &&
    r.h >= 2 &&
    r.h < h / 7 &&
    r.w >= 20 * r.h &&
    Math.abs(r.y + r.h / 2 - h / 2) < h / 6 &&
    area >= 0.93 * r.w * r.h
  );
}

function joins({ rect: r, area }: Part, line: Rect, h: number) {
  return (
    r.h >= h / 3 &&
    r.w >= h / 4 &&
    r.w <= h &&
    area >= 0.035 * h * h &&
    area <= 0.8 * r.w * r.h &&
    r.y < line.y &&
    r.y + r.h > line.y + line.h
  );
}
function adjacent(parts: Part[], right: boolean, line: Rect, h: number) {
  const letters = parts.filter((p) => joins(p, line, h));
  if (!letters.length) return false;
  const gap = Math.min(
    ...letters.map(({ rect: r }) =>
      right ? r.x - line.x - line.w : line.x - r.x - r.w,
    ),
  );
  return gap >= 1 && gap <= h / 3;
}
// The model must have removed printed groups on both sides at the
// same height. Unchanged or isolated bars alone never qualify.
function group({ image, line, parts, at }: Sheet, right: boolean) {
  const {
    result,
    mask,
    box: { h },
  } = image;
  const nearby = parts.filter(({ rect: r }) =>
    right ? r.x >= line.x + line.w : r.x + r.w <= line.x,
  );
  if (!adjacent(nearby, right, line, h)) return;
  const points: Point[] = [];
  let gone = 0;
  for (const { rect: r, data } of nearby) {
    if (r.w > h || r.y < 2 || r.y + r.h > h - 2) return;
    for (let i = 0; i < data.length; i++) {
      if (!data[i]) continue;
      const x = r.x + (i % r.w),
        y = r.y + Math.floor(i / r.w);
      points.push([x, y]);
      const p = at(x, y);
      gone += Number(mask[p] && result[p * 4] >= 235);
    }
  }
  if (points.length >= (h * h) / 6 && gone >= 0.98 * points.length)
    return points;
}

function shadow({ image, at }: Sheet, points: Point[], dx: number, dy: number) {
  const {
    box: { w, h },
    source: s,
  } = image;
  let total = 0,
    gray = 0;
  for (const [x, y] of points) {
    if (x + dx >= w || y + dy >= h) return 0;
    const t = s[4 * at(x + dx, y + dy)];
    if (t <= 112) continue;
    total++;
    gray += Number(t <= 212);
  }
  return gray >= points.length / 3 ? gray / total : 0;
}
function aligned(
  { image: { source: s }, at, line: b }: Sheet,
  dx: number,
  dy: number,
) {
  let count = 0;
  for (let y = b.y; y < b.y + b.h; y++)
    for (let x = b.x; x < b.x + b.w; x++) {
      const t = s[4 * at(x + dx, y + dy)];
      count += Number(t >= 112 && t <= 215);
    }
  return count >= b.w * b.h * 0.95;
}
// Estimate displacement on the neighbouring lettering first. The same
// shadow must cover the line from end to end.
function offset(sheet: Sheet, left: Point[], right: Point[]) {
  const reach = sheet.image.box.h / 5;
  let best: Shift | undefined;
  for (let dy = sheet.line.h; dy <= reach; dy++)
    for (let dx = 2; dx <= reach; dx++) {
      const score = Math.min(
        shadow(sheet, left, dx, dy),
        shadow(sheet, right, dx, dy),
      );
      if (score < 0.85 || (best && best.score >= score)) continue;
      if (aligned(sheet, dx, dy)) best = { dx, dy, score };
    }
  return best;
}
export function locateVowel(image: Image): Stroke | undefined {
  const scan = sheet(image);
  if (!scan) return;
  const left = group(scan, false),
    right = group(scan, true);
  if (!left || !right) return;
  const delta = offset(scan, left, right);
  if (delta) return { ...scan, offset: delta };
}
