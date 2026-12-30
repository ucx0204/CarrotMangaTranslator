import { finishPrintedCredits } from "./printedCreditPaper";
import type { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { median } from "./qwenSoundRim";
import type { maskComponents } from "./rasterMasks";

type Dilate = typeof dilateBinaryMaskDisk;
type Parts = typeof maskComponents;
type Part = ReturnType<Parts>[number];
type PixelRect = Part["rect"];
type Field = { bitmap: Buffer; stride: number; bounds: PixelRect };
type Band = {
  x: number;
  end: number;
  top: number;
  slope: number;
  height: number;
  color: number[];
  upper: number[];
  lower: number[];
};
type Patch = { bounds: PixelRect; pixels: Uint8Array; data: Uint8Array };

function offset({ stride, bounds }: Field, x: number, y: number) {
  return 4 * ((bounds.y + y) * stride + bounds.x + x);
}

function distance(p: Buffer, k: number, c: number[]) {
  return Math.max(
    Math.abs(p[k] - c[0]),
    Math.abs(p[k + 1] - c[1]),
    Math.abs(p[k + 2] - c[2]),
  );
}

// Find the stock in the approved frame. No particular hue or page
// location is assumed, and an unrelated transparent page is not evidence.
function palette(field: Field) {
  const {
    bounds: { w, h },
    bitmap: p,
  } = field;
  const histogram = new Uint32Array(4096);
  let peak = 0;
  for (let y = 0; y < h; y++) {
    let k = offset(field, 0, y);
    for (let x = 0; x < w; x++, k += 4) {
      if (p[k + 3] !== 255) return;
      const b = p[k],
        g = p[k + 1],
        r = p[k + 2];
      if (Math.max(b, g, r) - Math.min(b, g, r) < 64) continue;
      const key = ((b >> 4) << 8) | ((g >> 4) << 4) | (r >> 4);
      if (++histogram[key] > histogram[peak]) peak = key;
    }
  }
  if (histogram[peak] < w * h * 0.003) return;
  // A wider selection can include a larger flat area of the illustration.
  // Suppress neighbouring bins of the same stock before trying another hue.
  return colors(histogram, peak, w * h * 0.003);
}
function colors(histogram: Uint32Array, peak: number, threshold: number) {
  const candidates: number[][] = [];
  for (let i = 0; i < 3; i++) {
    const color = [8, 4, 0].map((shift) => ((peak >> shift) & 15) * 16 + 8);
    candidates.push(color);
    for (let k = 0; k < histogram.length; k++) {
      if (!histogram[k]) continue;
      if (
        [8, 4, 0].every(
          (shift, j) => Math.abs(((k >> shift) & 15) * 16 + 8 - color[j]) <= 32,
        )
      )
        histogram[k] = 0;
    }
    for (let k = 0; k < histogram.length; k++)
      if (histogram[k] > histogram[peak]) peak = k;
    if (histogram[peak] < threshold) break;
  }
  return candidates;
}
function stock(field: Field, tone: number[]) {
  const {
    bitmap: p,
    bounds: { w, h },
  } = field;
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let k = offset(field, 0, y);
    for (let x = 0; x < w; x++, k += 4)
      if (distance(p, k, tone) <= 24) mask[y * w + x] = 1;
  }
  return mask;
}

function measuredColor(field: Field, { rect, data }: Part) {
  const samples = [0, 1, 2].map(() => [] as number[]);
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const k = offset(
      field,
      rect.x + (i % rect.w),
      rect.y + Math.floor(i / rect.w),
    );
    for (let c = 0; c < 3; c++) samples[c].push(field.bitmap[k + c]);
  }
  return samples.map((v) => Math.round(median(v)));
}

function interior({ bounds }: Field, { rect: { x, y, w, h }, area }: Part) {
  return (
    w >= 60 &&
    h <= w * 0.7 &&
    area >= w * h * 0.25 &&
    x >= 2 &&
    y >= 2 &&
    x + w <= bounds.w - 2 &&
    y + h <= bounds.h - 2
  );
}

// Preserve the measured banks too, so a line fit cannot cross a local cut.
function edges({ rect: { y, w, h }, data }: Part) {
  const upper = new Array<number>(w).fill(y + h),
    lower = new Array<number>(w).fill(y - 1);
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const column = i % w;
    const row = y + Math.floor(i / w);
    upper[column] = Math.min(upper[column], row);
    lower[column] = row;
  }
  return { upper, lower };
}

// A median across half-width chords rejects V notches and short breaks.
function band(field: Field, part: Part): Band | undefined {
  if (!interior(field, part)) return;
  const {
    rect: { x, w },
  } = part;
  const { upper: start, lower: end } = edges(part);
  const d = Math.floor(w / 2);
  const rates = start
    .slice(d)
    .map((a, i) => (a + end[i + d] - start[i] - end[i]) / (2 * d));
  const slope = median(rates);
  const intercept = (v: number[]) => median(v.map((a, i) => a - slope * i));
  const top = intercept(start),
    bottom = intercept(end);
  const height = bottom - top;
  if (height < 16 || height * 3 > w || Math.abs(slope) > 0.48) return;
  const tolerance = Math.max(2, height * 0.05);
  const close = (v: number, i: number) => Math.abs(v - slope * i) <= tolerance;
  const good = start.filter(
    (a, i) => close(a - top, i) && close(end[i] - bottom, i),
  );
  if (good.length < w * 0.78) return;
  return {
    x,
    end: x + w,
    top: top - x * slope,
    slope,
    height,
    upper: start,
    lower: end,
    color: measuredColor(field, part),
  };
}

function inFold(p: Buffer, k: number, c: number[], light: boolean) {
  const tone = (v: number) => (light ? 255 - v : v);
  const factor =
    (tone(p[k]) + tone(p[k + 1]) + tone(p[k + 2])) /
    (tone(c[0]) + tone(c[1]) + tone(c[2]));
  return (
    factor > 0.38 &&
    factor < 0.87 &&
    c.every((v, i) => Math.abs(tone(p[k + i]) - tone(v) * factor) < 21)
  );
}

// Require two parallel faces of the same stock plus a distinct folded
// return between them. Two aligned captions on the drawing are insufficient.
function joined(field: Field, a: Band, b: Band) {
  const from = Math.max(a.x, b.x),
    to = Math.min(a.end, b.end);
  const height = Math.max(a.height, b.height);
  if (
    to - from < height * 1.1 ||
    Math.abs(a.slope - b.slope) > 0.035 ||
    Math.abs(a.height - b.height) > height * 0.16 ||
    a.color.some((v, i) => Math.abs(v - b.color[i]) > 12)
  )
    return false;
  let dark = 0,
    light = 0;
  for (let x = from; x < to; x++) {
    const top = a.top + a.height + x * a.slope,
      bottom = b.top + x * b.slope;
    if (bottom - top < height * 0.14 || bottom - top > height * 0.93)
      return false;
    const k = offset(field, x, Math.round((top + bottom) * 0.5));
    if (inFold(field.bitmap, k, a.color, false)) dark++;
    if (inFold(field.bitmap, k, a.color, true)) light++;
  }
  return Math.max(light, dark) > (to - from) * 0.42;
}

// Rectify the faces before comparing letter height and spacing. Limit each
// row to stock on both sides of the ink, including at a V-shaped cut.
function lettering(field: Field, b: Band) {
  const { bitmap: p } = field;
  const pad = Math.round(0.21 * b.height);
  const x = b.x + pad,
    w = b.end - x - pad;
  const h = Math.floor(b.height) - 2;
  const start = Array.from(
    { length: w },
    (_, j) => Math.ceil(b.top + (x + j) * b.slope) + 1,
  );
  if (start.some((y) => y < 0 || y + h > field.bounds.h)) return;
  const marks = new Int8Array(w * h);
  const allowed = new Uint8Array(w * h);
  const left = new Int32Array(h).fill(w),
    right = new Int32Array(h).fill(-1);
  let dark = 0,
    light = 0,
    flat = 0;
  for (let i = 0; i < marks.length; i++) {
    const row = Math.floor(i / w),
      j = i % w,
      y = start[j] + row;
    if (y <= b.upper[pad + j] || y >= b.lower[pad + j]) continue;
    const k = offset(field, x + j, y);
    const db = p[k] - b.color[0],
      dg = p[k + 1] - b.color[1],
      dr = p[k + 2] - b.color[2];
    const change = db + dg + dr;
    const diff = distance(p, k, b.color);
    allowed[i] = Number(diff > 0);
    if (diff <= 10) {
      flat++;
      left[row] = Math.min(left[row], j);
      right[row] = j;
    } else if (change > 116) {
      light++;
      marks[i] = 1;
    } else if (change < -116) {
      dark++;
      marks[i] = -1;
    }
  }
  return { x, w, h, start, marks, dark, light, flat, allowed, left, right };
}

function run(field: Field, b: Band) {
  const observed = lettering(field, b);
  if (!observed) return;
  const { x, w, h, start, marks, dark, light, flat, allowed, left, right } =
    observed;
  const strong = Math.max(dark, light);
  if (
    flat < marks.length * 0.49 ||
    strong < marks.length * 0.065 ||
    strong > marks.length * 0.39 ||
    Math.min(dark, light) > strong * 0.015
  )
    return;
  const sign = dark > light ? -1 : 1;
  const core = new Uint8Array(marks.length);
  let enclosed = 0;
  for (let i = 0; i < marks.length; i++) {
    const row = Math.floor(i / w);
    if (i % w <= left[row] || i % w >= right[row]) allowed[i] = 0;
    else if (marks[i] === sign) {
      core[i] = 1;
      enclosed++;
    }
  }
  // A rule running out to an edge or a cut through a letter must not
  // leave a partial line behind when the rest of the patch is applied.
  if (enclosed < strong * 0.94) return;
  return { x, w, h, start, core, sign, allowed };
}
type Print = NonNullable<ReturnType<typeof run>>;

function isRun(parts: Parts, { core, w, h }: Print) {
  const shapes = parts(core, w, h, Math.max(3, Math.round(h * h * 0.004)));
  const letters = shapes.filter(
    (p) => p.rect.h >= h * 0.34 && p.area < p.rect.h * p.rect.w * 0.84,
  );
  if (letters.length < 3 || shapes.some((p) => p.rect.w > h * 1.55))
    return false;
  const left = Math.min(...letters.map((p) => p.rect.x));
  const right = Math.max(...letters.map((p) => p.rect.x + p.rect.w));
  return right - left > w * 0.57;
}

function paint(patch: Patch, b: Band, run: Print, dilate: Dilate) {
  const { core, w, h, start, x } = run;
  const r = Math.max(1, Math.round(b.height * 0.066));
  const hit = dilate(core, w, h, r);
  for (let i = 0; i < hit.length; i++) {
    if (!hit[i] || !run.allowed[i]) continue;
    const row = Math.floor(i / w),
      j = i % w;
    const k = (start[j] + row) * patch.bounds.w + x + j;
    patch.data[k] = 1;
    patch.pixels.set(b.color, 3 * k);
  }
}

function fits({ bitmap, stride, bounds: { x, y, w, h } }: Field) {
  return (
    [x, y, w, h, stride].every(Number.isSafeInteger) &&
    w >= 70 &&
    h >= 48 &&
    x >= 0 &&
    y >= 0 &&
    x + w <= stride &&
    (y + h) * stride * 4 <= bitmap.length
  );
}

/** Try only an intact pair of folded, lettered strips within the approved
 * title. Marks, their soft edges and all output pixels are in frame space. */
export function measurePrintedRibbons(
  bitmap: Buffer,
  stride: number,
  bounds: PixelRect,
  parts: Parts,
  dilate: Dilate,
  source?: string,
): Patch | undefined {
  const field = { bitmap, stride, bounds };
  if (!fits(field)) return;
  let found: Patch | undefined;
  for (const tone of palette(field) ?? []) {
    const pair = printedPair(field, stock(field, tone), parts, dilate, source);
    if (!pair) continue;
    if (found) return;
    found = pair;
  }
  return found;
}
function printedPair(
  field: Field,
  mask: Uint8Array,
  parts: Parts,
  dilate: Dilate,
  source?: string,
) {
  const { bounds } = field,
    { w, h } = bounds;
  const strips = parts(
    mask,
    w,
    h,
    Math.max(200, Math.round(w * h * 0.005)),
  ).flatMap((part) => band(field, part) ?? []);
  if (strips.length !== 2) return;
  const [a, b] = strips.sort((p, q) => p.top - q.top);
  if (!joined(field, a, b)) return;
  const first = run(field, a),
    second = run(field, b);
  if (
    !first ||
    !second ||
    first.sign !== second.sign ||
    !isRun(parts, first) ||
    !isRun(parts, second)
  )
    return;
  const patch = {
    bounds,
    data: new Uint8Array(w * h),
    pixels: new Uint8Array(w * h * 3),
  };
  paint(patch, a, first, dilate);
  paint(patch, b, second, dilate);
  const x = Math.min(a.x, b.x),
    end = Math.max(a.end, b.end),
    bottom = Math.max(...a.lower, ...b.lower);
  finishPrintedCredits(
    patch,
    field,
    { x, w: end - x, y: 0, h: bottom + 1 },
    Math.max(a.height, b.height),
    parts,
    source,
  );
  return patch;
}
