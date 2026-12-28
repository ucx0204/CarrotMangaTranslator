import { MAX_EDGE_TONE_PIXELS } from "./inpaintEdgeTone";
import type { ComicPageDetection } from "../bubbleLayout/contracts";
import { screenLuma } from "./ideogramScreen";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { captionParts, titleInstance } from "./ideogramSoundTip";
import type { CoverSelection, TitleGeometry } from "./ideogramTitleTypes";

export function fineTitleCandidate({
  unit,
  column,
  frame: f,
  b,
}: CoverSelection) {
  return (
    !column &&
    unit >= 22 &&
    unit <= 96 &&
    f.h >= unit &&
    f.h <= 3.2 * unit &&
    f.w >= 2.4 * f.h &&
    f.w * f.h >= 12000 &&
    fineReadingType(b.sourceText)
  );
}
function fineReadingType(text: string) {
  return /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー・]{4,18}[、。！？]$/u.test(
    text,
  );
}
// OCR can join katakana names separated by an interpunct. Retain every
// letter, the final punctuation, and any separator outside those names.
export function fineReading(text: string) {
  return text.replace(/(\p{Script=Katakana})・(?=\p{Script=Katakana})/gu, "$1");
}
type Field = NonNullable<ReturnType<typeof field>>;
type Piece = ReturnType<Field["grid"]["components"]>[number];

function field(z: CoverSelection, mark: ComicPageDetection) {
  const { frame: f, unit, p, source: s } = z,
    { x, y, w, h } = f;
  // Only use this same instance across a short detector cutoff. The raw
  // logits corroborate visible strokes, never the adjacent frame or sky.
  if (Math.max(mark.box[0] - x, x + w - mark.box[2]) > unit) return;
  const raw = titleInstance({ ...mark, box: [x, y, x + w, y + h] }, p, f);
  if (!raw?.count) return;
  const at = (j: number) =>
    4 * ((y + Math.floor(j / w)) * p.width + x + (j % w));
  const registered = new Uint8Array(w * h),
    low = registered.slice();
  let pale = 0;
  for (let j = 0; j < low.length; j++) {
    const i = at(j);
    if (s[i + 3] !== 255) return;
    if (Math.min(s[i], s[i + 1], s[i + 2]) > 188) pale++;
    low[j] = screenLuma(s, i);
    registered[j] = raw.read(x + (j % w), y + Math.floor(j / w));
  }
  if (pale < 0.48 * low.length) return;
  const dark = low.map((v) => Number(v <= 188));
  const near = raw.grid.distance(registered);
  return { dark, low, near, grid: raw.grid, registered, at, w };
}
function touchesFrame(f: Field, r: Piece["rect"]) {
  return !r.x || !r.y || r.x + r.w === f.w || r.y + r.h === f.dark.length / f.w;
}
function stroke(f: Field, part: Piece, unit: number) {
  const { area, rect: r } = part;
  if (r.w > 1.5 * unit && r.w >= 10 * r.h) return;
  const pixels = indices(f, part);
  let shared = 0,
    close = 0,
    deep = 0;
  for (const j of pixels) {
    shared += f.registered[j];
    if (f.low[j] <= 154) deep++;
    if (f.near[j] <= 1.5) close++;
  }
  if (deep <= 0.28 * area) return;
  if (touchesFrame(f, r)) return shared ? false : undefined;
  if (shared < 0.2 * area || close < 0.6 * area) return false;
  return pixels;
}
function printFace(f: Field, z: CoverSelection) {
  const face = new Uint8Array(f.dark.length);
  const {
    unit,
    frame: { w, h },
    source: s,
  } = z;
  const cells = Array.from(z.b.sourceText, () => ({ total: 0, shared: 0 }));
  let warm = 0,
    violet = 0,
    area = 0;
  for (const piece of f.grid.components(
    f.dark,
    Math.max(4, Math.round(unit / 6)),
  )) {
    const pixels = stroke(f, piece, unit);
    if (pixels === false) return;
    if (!pixels) continue;
    for (const j of pixels) {
      const i = f.at(j),
        b = s[i],
        g = s[i + 1],
        r = s[i + 2];
      if (r > Math.max(b + 36, g + 20)) warm++;
      if (Math.min(b, r) > g + 24) violet++;
      const cell = cells[Math.floor(((j % w) * cells.length) / w)];
      cell.total++;
      cell.shared += f.registered[j];
      face[j] = 1;
      area++;
    }
  }
  if (area > 0.42 * w * h || warm < 0.2 * area || violet < 0.08 * area) return;
  if (
    cells.every((c) => c.total > 0.055 * h * unit && c.shared > 0.65 * c.total)
  )
    return face;
}
function haloContrast(f: Field, distance: Float32Array, guard: Float32Array) {
  // One bright object cannot authorize the whole row. Check both bands
  // in each quarter independently before admitting the brighter rim.
  const parts = Array.from({ length: 4 }, () => ({
    near: 0,
    far: 0,
    pale: 0,
    inner: 0,
    outer: 0,
  }));
  for (let j = 0; j < distance.length; j++) {
    if (guard[j] <= 2.5) continue;
    const d = distance[j],
      l = f.low[j],
      p = parts[Math.floor((4 * (j % f.w)) / f.w)];
    if (d >= 3 && d < 6) {
      p.near++;
      p.inner += l;
      if (l >= 230) p.pale++;
    } else if (d >= 9 && d < 16) {
      p.far++;
      p.outer += l;
    }
  }
  const drop = parts.map((p) => p.inner / p.near - p.outer / p.far);
  return (
    parts.every(
      (p, i) =>
        p.near >= 64 &&
        p.far >= 64 &&
        p.pale >= 0.6 * p.near &&
        p.outer >= 210 * p.far &&
        drop[i] > 1,
    ) && drop.reduce((s, v) => s + v, 0) > 2 * parts.length
  );
}

function indices(f: Field, { rect: r, data }: Piece) {
  const out: number[] = [];
  for (let i = 0; i < data.length; i++)
    if (data[i]) out.push((r.y + Math.floor(i / r.w)) * f.w + r.x + (i % r.w));
  return out;
}
function mutedDot(f: Field, j: number, d: number, range: number) {
  const w = f.w;
  return (
    d <= 3.2 &&
    f.low[j] >= 180 &&
    range <= 22 &&
    ![-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1].some(
      (step) => f.dark[j + step],
    )
  );
}
function obstacle(f: Field, s: Buffer, j: number, d: number) {
  const i = f.at(j),
    b = s[i],
    g = s[i + 1],
    r = s[i + 2];
  const minimum = Math.min(b, g, r),
    range = Math.max(b, g, r) - minimum;
  // Ignore isolated, nearly neutral antialiasing in the bright rim.
  if (f.dark[j]) return !mutedDot(f, j, d, range);
  return d > 3 && (range > 75 || minimum < 150 || r > g + 32);
}
function narrowLine(f: Field, j: number) {
  const { w, low: l } = f;
  if (j < w || j >= l.length - w || j % w === 0 || j % w === w - 1)
    return false;
  return (
    Math.max(Math.min(l[j - 1], l[j + 1]), Math.min(l[j - w], l[j + w])) >
    l[j] + 16
  );
}
function ornament(
  f: Field,
  source: Buffer,
  face: Uint8Array,
  distances: Float32Array,
) {
  const accents = face.map((v, j) => {
    const p = f.at(j),
      g = source[p + 1];
    return Number(
      !v &&
        ((g > source[p] + 20 && source[p + 2] >= g - 6 && g < 231) ||
          (distances[j] >= 3 && narrowLine(f, j))),
    );
  });
  const keep = new Uint8Array(face.length);
  for (const part of f.grid.components(accents, 8)) {
    const points = indices(f, part);
    // A stroke has its own warm fringe. Keep a gold line or ornament
    // when that same component extends beyond the lettering.
    if (points.some((j) => distances[j] >= 5))
      for (const j of points) keep[j] = 1;
  }
  return keep;
}

function paperHalo(
  z: CoverSelection,
  f: Field,
  face: Uint8Array,
  d: Float32Array,
  ink: Uint8Array,
) {
  const keep = ornament(f, z.source, face, d);
  const blocked = face.map((v, j) =>
    Number(!v && (keep[j] || obstacle(f, z.source, j, d[j]))),
  );
  const guard = f.grid.distance(blocked);
  const radius = Math.min(16, Math.max(8, 0.3 * z.unit));
  const area = ink.map((v, j) =>
    Number(!keep[j] && (v || (d[j] <= radius && guard[j] > 4))),
  );
  let count = 0;
  for (const part of f.grid.components(area, 1)) {
    const pixels = indices(f, part);
    if (pixels.some((j) => face[j])) count += part.area;
    else {
      for (const j of pixels) area[j] = 0;
    }
  }
  if (count <= MAX_EDGE_TONE_PIXELS && count < 0.9 * area.length) return area;
}

export function measureFineTitle(
  z: CoverSelection,
  mark: ComicPageDetection,
  { trimWindowMask: trim }: TitleGeometry,
) {
  const f = field(z, mark);
  const face = f && printFace(f, z);
  if (!f || !face) return;
  const { frame: bounds, unit } = z;
  const distance = f.grid.distance(face);
  // A dark rule close to a stroke does not belong to the lettering. Keep
  // its antialiasing as well, including detached ends of the ornament.
  const guard = f.grid.distance(f.dark.map((v, i) => (v && !face[i] ? 1 : 0)));

  const expand = (n: number) =>
    face.map((v, i) => Number(v || (distance[i] <= n && guard[i] > 2.5)));
  const ink = expand(Math.min(6, Math.max(3, 0.09 * unit)));
  const halo = haloContrast(f, distance, guard)
    ? paperHalo(z, f, face, distance, ink)
    : undefined;
  const owner = halo ?? ink;
  const model = expand(1.5).map((v, i) => v && owner[i]);
  return {
    model: trim({ bounds, data: model }),
    owner: trim({ bounds, data: owner }),
    face: { bounds, data: face, paperHalo: !!halo },
  };
}

// A detached punctuation mark or dakuten can share a pitch with a larger
// glyph. Check each such stroke independently against the light ground.
export function fineTitleRemoved(
  text: string,
  face: Mask,
  target: Buffer,
  width: number,
) {
  if (!fineReadingType(text)) return true;
  const { bounds: b } = face;
  return captionParts(face.data, b.w, b.h).every(({ area, data, rect: r }) => {
    let light = 0;
    for (let j = 0; j < data.length; j++) {
      if (!data[j]) continue;
      const x = b.x + r.x + (j % r.w),
        y = b.y + r.y + Math.floor(j / r.w);
      if (screenLuma(target, 4 * (y * width + x)) >= 188) light++;
    }
    return light >= 0.8 * area;
  });
}
