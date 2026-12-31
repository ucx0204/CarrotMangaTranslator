import { tryCaptionResidue } from "../runtimeSupport/nativeSourcePaper";
import {
  tryCaptionEvidence,
  tryCaptionGuide,
} from "../runtimeSupport/nativeCaptions";
import { neutralInk, ownedPatch, type Crop } from "./ideogramPatchPaper";
import type { PixelRect } from "./maskGeometry";
import { maskComponents } from "./rasterMasks";

type Reading = Crop & { inkBounds: PixelRect | null };
type Field = {
  c: Reading;
  owner: Uint8Array;
  pixels: Buffer;
  r: PixelRect;
  original: boolean;
};
type Glyph = {
  x: number;
  y: number;
  w: number;
  h: number;
  area: number;
  old: number;
};
type Part = ReturnType<typeof maskComponents>[number];

function readingBounds(
  c: Reading,
  owner: Uint8Array,
  pixels: Buffer,
  minLength: number,
) {
  const r = c.inkBounds;
  if (
    !r ||
    owner.length !== c.stencil.length ||
    owner.length !== c.width * c.height ||
    pixels.length !== 4 * owner.length ||
    c.original.length !== pixels.length
  )
    return;
  if (
    Math.min(r.w, r.h) < 64 ||
    Math.max(r.w, r.h) < minLength ||
    r.w * r.h > 210000
  )
    return;
  if (Math.min(r.x, r.y) < 0 || r.x + r.w > c.width || r.y + r.h > c.height)
    return;
  return r;
}
// Restrict the check to dense black lettering over a white knockout.
// A preserved screentone, a coloured illustration and a small caption
// should not trigger another edit merely because they contain detail.
function printed(c: Reading, owner: Uint8Array) {
  let n = 0,
    ink = 0,
    paper = 0;
  for (let i = 0; i < c.stencil.length; i++) {
    if (!c.stencil[i]) continue;
    if (!owner[i] || !neutralInk(c.original, 4 * i)) return false;
    const tone = c.original[4 * i + 1];
    n++;
    ink += Number(tone < 125);
    paper += Number(tone > 218);
  }
  return n >= 10600 && ink >= 0.11 * n && ink < 0.36 * n && paper >= 0.55 * n;
}
function letterShape(r: PixelRect, { rect: { x, y, w, h }, area }: Part) {
  return (
    x >= 2 &&
    y >= 2 &&
    x + w + 2 <= r.w &&
    y + h + 2 <= r.h &&
    Math.min(w, h) >= 3 &&
    Math.max(w, h) <= 19 &&
    area < 0.76 * w * h &&
    area > 0.09 * w * h
  );
}
function partPixel(p: Part, u: number, v: number) {
  return (
    u >= 0 &&
    v >= 0 &&
    u < p.rect.w &&
    v < p.rect.h &&
    !!p.data[v * p.rect.w + u]
  );
}
function paperMargin(s: Field, p: Part) {
  const { r, c, pixels } = s,
    { x, y, w, h } = p.rect;
  let paper = 0,
    prior = 0;
  for (let t = -2; t < h + 2; t++)
    for (let u = -2; u < w + 2; u++) {
      if (partPixel(p, u, t)) continue;
      const i = (r.y + y + t) * c.width + r.x + x + u;
      if (pixels[4 * i + 1] > 217) paper++;
      if (s.original && c.original[4 * i + 1] > 217) prior++;
    }
  const n = (w + 4) * (h + 4) - p.area;
  return s.original ? prior >= 0.7 * n && paper >= 0.63 * n : paper >= 0.72 * n;
}
function measure(s: Field, p: Part) {
  const { r, c, owner, pixels } = s,
    { x, y, w, h } = p.rect;
  if (!letterShape(r, p) || !paperMargin(s, p)) return;
  let known = 0,
    core = 0,
    old = 0,
    dark = 0,
    same = 0,
    error = 0;
  for (let j = 0; j < p.data.length; j++) {
    if (!p.data[j]) continue;
    const i = (r.y + y + Math.floor(j / w)) * c.width + r.x + x + (j % w);
    if (!owner[i]) return;
    known += Number(!!c.stencil[i]);
    const before = c.original[4 * i + 1],
      after = pixels[4 * i + 1];
    core += Number(after < 110);
    old += Number(before < 125);
    if (before < 96) {
      dark++;
      same += Number(after < 144);
    }
    error += Math.abs(before - after);
  }
  if (s.original && !retained(p.area, known, core, dark, same, error)) return;
  if (s.original || visible(p.area, known, core))
    return { x: x + w / 2, y: y + h / 2, w, h, area: p.area, old };
}
function retained(
  area: number,
  known: number,
  core: number,
  dark: number,
  same: number,
  error: number,
) {
  return (
    known >= 0.8 * area &&
    dark >= 0.17 * area &&
    same >= 0.62 * dark &&
    core > 0.21 * area &&
    error <= 58 * area
  );
}
function visible(area: number, known: number, core: number) {
  return known >= 0.45 * area && core >= 0.14 * area;
}
function components(s: Field) {
  const { r, c, pixels } = s;
  const marks = new Uint8Array(r.w * r.h);
  for (let j = 0; j < r.h; j++)
    for (let i = 0; i < r.w; i++) {
      const k = (r.y + j) * c.width + r.x + i;
      if (s.original ? c.original[4 * k + 1] < 168 : pixels[4 * k + 1] < 175)
        marks[j * r.w + i] = 1;
    }
  return maskComponents(marks, r.w, r.h, 10)
    .map((p) => measure(s, p))
    .filter((g) => g !== undefined);
}

function onAxis(center: number, step: number, p: Glyph) {
  return (
    Math.abs(p.x - center) < 0.3 * step + 0.44 * p.w &&
    p.w >= 0.28 * step &&
    p.w <= 1.45 * step &&
    p.h >= 0.27 * step &&
    p.h <= 1.24 * step
  );
}
function group(parts: Glyph[], a: Glyph, b: Glyph) {
  const step = (b.y - a.y) / 3,
    center = (a.x + b.x) * 0.5;
  if (step < 7.5 || step > 25 || Math.abs(a.x - b.x) > step * 1.08)
    return false;
  if (!onAxis(center, step, a) || !onAxis(center, step, b)) return false;
  const row = (k: number) =>
    parts.find(
      (p) =>
        Math.abs(p.y - a.y - k * step) < 0.23 * step && onAxis(center, step, p),
    );
  const first = row(1),
    second = row(2);
  if (!first || !second) return false;
  const mass = [a.area, first.area, second.area, b.area],
    total = mass.reduce((x, y) => x + y, 0);
  return (
    a.old + first.old + second.old + b.old < 0.72 * total &&
    Math.max(...mass) > 1.38 * Math.min(...mass) &&
    total > 0.34 * step * step &&
    total < 1.72 * step * step
  );
}
function streak(g: Glyph[]) {
  for (let j = 0; j < g.length; j++)
    for (let k = j + 3; k < g.length; k++)
      if (group(g, g[j], g[k])) return true;
  return false;
}

// A main glyph can disappear while the small readings beside it remain.
// Check identity at the source positions as well as a line of new strokes.
function aligned(g: Glyph[]) {
  for (const ref of g) {
    const line: Glyph[] = [];
    let adjacent = 0;
    for (const p of g) {
      const last = line[line.length - 1];
      if (Math.abs(p.x - ref.x) > 0.6 * Math.max(p.w, ref.w)) continue;
      if (last && p.y - last.y < 0.58 * (last.h + p.h)) continue;
      if (last && p.y - last.y < 3.2 * Math.max(last.h, p.h)) adjacent++;
      line.push(p);
    }
    if (
      line.length >= 4 &&
      adjacent >= 2 &&
      Math.max(...line.map((q) => q.area)) >=
        1.4 * Math.min(...line.map((q) => q.area))
    )
      return true;
  }
  return false;
}
function match(s: Field) {
  const g = components(s);
  if (g.length < 4 || g.length > 96) return false;
  const detect = s.original ? aligned : streak;
  g.sort((a, b) => a.y - b.y);
  if (detect(g)) return true;
  const row = g.map(({ x, y, w, h, area, old }) => ({
    x: y,
    y: x,
    w: h,
    h: w,
    area,
    old,
  }));
  return detect(row.sort((a, b) => a.y - b.y));
}
// The edit may replace a caption by a line of much smaller invented
// letters. Require four distinct, regularly spaced islands of new ink.
// Never treat this evidence as permission to widen the compositor's mask.
export function retainedCaption(c: Reading, owner: Uint8Array, pixels: Buffer) {
  const r = readingBounds(c, owner, pixels, 112);
  if (!r) return false;
  const fast = tryCaptionResidue(c, owner, pixels, r, "caption");
  if (fast !== undefined) return fast;
  if (!printed(c, owner)) return false;
  return (
    match({ c, r, owner, pixels, original: true }) ||
    match({ c, r, owner, pixels, original: false })
  );
}

// A small unboxed aside may be copied wholesale, including strokes
// touching a screentone. Require varied, separated pen marks surrounded by
// white space, and check the entire approved reading against the first edit.
function copiedAside({ c, r, owner, pixels }: Field) {
  let count = 0,
    dark = 0,
    copied = 0,
    error = 0,
    paper = 0;
  for (let y = r.y; y < r.y + r.h; y++)
    for (let x = r.x; x < r.x + r.w; x++) {
      const i = y * c.width + x,
        k = 4 * i;
      const a = c.original[k + 1],
        b = pixels[k + 1];
      paper += Number(a > 217);
      if (!c.stencil[i]) continue;
      if (!owner[i] || !neutralInk(c.original, k)) return false;
      count++;
      if (a >= 125) continue;
      dark++;
      copied += Number(b < 158);
      error += Math.abs(a - b);
    }
  return (
    plausibleInk(r.w * r.h, count, dark, paper) &&
    copied >= dark * 0.94 &&
    error <= dark * 26
  );
}
function plausibleInk(
  area: number,
  count: number,
  dark: number,
  paper: number,
) {
  return (
    count >= 1050 &&
    count < area * 0.38 &&
    paper >= area * 0.68 &&
    dark > area * 0.062 &&
    dark >= count * 0.27 &&
    dark < count * 0.64
  );
}
function variedMarks(s: Field) {
  const marks = components(s);
  if (marks.length < 6 || marks.length > 48) return false;
  const spread = (values: number[]) =>
    Math.max(...values) - Math.min(...values);
  const mass = marks.map((m) => m.area);
  return (
    Math.max(...mass) > Math.min(...mass) * 1.9 &&
    spread(marks.map((m) => m.x)) > 0.32 * s.r.w &&
    spread(marks.map((m) => m.y)) > 0.32 * s.r.h
  );
}

function clearedAside(patch: Uint8Array, pixels: Buffer) {
  if (pixels.length !== 4 * patch.length) return false;
  let n = 0,
    bright = 0,
    spots = 0;
  for (let i = 0; i < patch.length; i++) {
    if (!patch[i]) continue;
    const k = i * 4,
      g = pixels[k + 1];
    if (
      g < 116 ||
      Math.abs(pixels[k] - g) > 20 ||
      Math.abs(pixels[k + 2] - g) > 20
    )
      return false;
    n++;
    bright += Number(g > 210);
    spots += Number(g < 155);
  }
  return spots <= n * 0.012 && bright >= n * 0.86;
}
export function retainedAside(c: Reading, owner: Uint8Array, pixels: Buffer) {
  const r = readingBounds(c, owner, pixels, 64);
  if (!r || r.w * r.h > 24000 || Math.max(r.w, r.h) > 2 * Math.min(r.w, r.h))
    return;
  const field = { c, r, owner, pixels, original: true };
  const eligible =
    tryCaptionResidue(c, owner, pixels, r, "aside") ??
    (copiedAside(field) && variedMarks(field));
  if (!eligible) return;
  const marks = c.stencil.map((v, i) =>
    Number(!!v && c.original[4 * i + 1] < 168),
  );
  const patch = ownedPatch(c, marks, owner);
  if (!patch) return;
  // Keep recognisable neighbouring ink and all of the first edit outside
  // the approved strokes, even if the model repaints a much wider patch.
  return (next: Buffer) => {
    if (!clearedAside(patch, next)) return pixels;
    for (let i = 0; i < patch.length; i++)
      if (patch[i]) pixels.writeUInt32LE(next.readUInt32LE(i * 4), i * 4);
    return pixels;
  };
}

export const captionTone = 153;
export function visibleGuide({ stencil, width }: Crop, pixels: Buffer) {
  const result = tryCaptionGuide(width, stencil, pixels);
  if (result !== undefined) return result === 1;
  let marked = 0,
    tint = 0,
    flat = 0;
  for (let i = 0; i < stencil.length; i++) {
    if (!stencil[i]) continue;
    const p = i * 4,
      g = pixels[p + 1];
    tint += Number(g - Math.max(pixels[p], pixels[p + 2]) > 45);
    flat += Number(Math.abs(g - captionTone) < 7);
    marked++;
  }
  return tint > marked * 0.01 || flat > marked * 0.55;
}

// A bubble may be empty even when the model traced the lettering just
// outside the balloon. Count complete high-contrast edge pairs within
// the writable margin. A few intact lines or dots are not enough.
export function retainedRim(c: Crop, owner: Uint8Array, pixels: Buffer) {
  const { width } = c;
  const steps = [-3, 3, -3 * width, 3 * width];
  const result = tryCaptionEvidence("retainedRim", c, pixels, owner);
  if (result !== undefined) return result === 1;
  return rimPairs(c, owner, pixels, steps);
}
function rimPairs(
  { width, stencil, original }: Crop,
  owner: Uint8Array,
  pixels: Buffer,
  steps: number[],
) {
  let edges = 0,
    same = 0;
  for (let i = 0; i < owner.length; i++) {
    if (!owner[i] || stencil[i] || original[4 * i + 1] > 75) continue;
    for (const step of steps) {
      const j = i + step;
      if (!owner[j] || original[4 * j + 1] < 218) continue;
      if (
        Math.abs(step) === 3 &&
        Math.floor(i / width) !== Math.floor(j / width)
      )
        continue;
      edges++;
      same += Number(pixels[4 * i + 1] < 116 && pixels[4 * j + 1] > 182);
    }
  }
  return same >= 160 && same >= 0.8 * edges;
}
