import {
  createPoissonDomain,
  solvePoissonChannel,
  PoissonConvergenceError,
} from "./retouchPoisson";
import type { MangaPage } from "../../shared/libraryTypes";
import type { ComicPageDetection } from "../bubbleLayout/contracts";
import type {
  PatternMaskContext,
  restoreTitleRules,
} from "./patternMaskContext";
import { nativeInkSampler, titleInstance } from "./ideogramSoundTip";
import { screenLuma } from "./ideogramScreen";
import { median } from "./qwenSoundRim";

type Row = ReturnType<typeof restoreTitleRules>[number];
type Page = {
  source: Buffer;
  result: Buffer;
  context: PatternMaskContext;
  page: MangaPage;
  width: number;
  signal?: AbortSignal;
};
type Field = NonNullable<ReturnType<typeof field>>;
type Part = ReturnType<Field["grid"]["components"]>[number];
type Ink = NonNullable<ReturnType<typeof measure>>;

function titlePitch({ box: r, block: b }: Row) {
  const text = b.sourceText.trim();
  if (
    b.rotationDeg ||
    b.sourceDirection !== "horizontal" ||
    !/\p{Sentence_Terminal}$/u.test(text)
  )
    return;
  if (b.warpTransform || b.curveLayout || b.perspectiveTransform) return;
  const pitch = r.w / Array.from(text).length;
  if (pitch >= 22 && pitch <= 128 && r.w >= 2 * r.h && r.h <= 4 * pitch)
    return pitch;
}

function field(image: Page, row: Row, pitch: number, mark: ComicPageDetection) {
  const { context: c, page, width, source } = image;
  const { box: r } = row;
  const index = c.validationBlockIds.indexOf(row.block.id);
  const i = c.inpaintCompositeMasks.indexOf(c.validationWindowMasks[index]);
  const hard = c.inpaintWindowConstraints[i],
    core = c.inpaintWindowMasks[i];
  if (
    !hard ||
    c.inpaintWindowGroupIds[i].length ||
    !c.inpaintCompositeFeatherPx[i]
  )
    return;
  const edge = Math.ceil(mark.box[2]),
    right = r.x + r.w;
  if (
    edge >= right ||
    right - edge > pitch ||
    Math.abs(core.bounds.x + core.bounds.w - edge) > 3
  )
    return;
  const x = Math.floor(edge - pitch),
    y = r.y,
    w = right - x,
    h = r.h;
  if (x < r.x || w * h > 48000) return;
  // Inspect the logits of this same instance across the box cut.
  // They corroborate the printed ink but never grant write permission.
  const raw = titleInstance({ ...mark, box: [x, y, right, y + h] }, page, {
    x,
    y,
    w,
    h,
  });
  if (!raw?.count) return;
  const sample = (reader: typeof raw.read) => (j: number) =>
    reader(x + (j % w), y + Math.floor(j / w));
  const at = (j: number) => (y + Math.floor(j / w)) * width + x + (j % w);
  return {
    ...image,
    at,
    w,
    h,
    pitch,
    edge: edge - x,
    grid: raw.grid,
    raw: sample(raw.read),
    count: raw.count,
    index: i,
    owned: sample(nativeInkSampler(c.inpaintCompositeMasks[i])),
    model: sample(nativeInkSampler(core)),
    allowed: sample(nativeInkSampler(hard)),
    dark: Uint8Array.from({ length: w * h }, (_, j) =>
      Number(screenLuma(source, 4 * at(j)) < 184),
    ),
  };
}

function tone(src: Buffer, pixels: number[]) {
  return [0, 1, 2].map((k) => median(pixels.map((p) => src[4 * p + k])));
}
function close(a: number[], b: number[], tolerance: number) {
  return a.every((u, k) => Math.abs(u - b[k]) <= tolerance);
}

function opaque(f: Field, p: number) {
  return f.source[4 * p + 3] === 255 && f.result[4 * p + 3] === 255;
}
function unpainted(f: Field, p: number) {
  return (
    !f.context.pageMask[p] &&
    f.source.readUInt32LE(4 * p) === f.result.readUInt32LE(4 * p)
  );
}
function indexed(i: number, r: Row["box"], w: number) {
  return (r.y + Math.floor(i / r.w)) * w + r.x + (i % r.w);
}
function measure(f: Field, { rect: r, data, area }: Part) {
  const { source, result, w, at } = f;
  if (!contained(f, r)) return;
  const left: number[] = [],
    right: number[] = [],
    missing: number[] = [];
  let supported = 0,
    matched = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const j = indexed(i, r, w);
    const p = at(j);
    if (!f.allowed(j) || !opaque(f, p)) return;
    supported += f.raw(j);
    if (f.owned(j)) {
      if (screenLuma(result, 4 * p) < 192 || !f.context.pageMask[p]) return;
      matched += f.model(j);
      left.push(p);
    } else {
      if (!unpainted(f, p)) return;
      missing.push(j);
      right.push(p);
    }
  }
  if (supported >= 0.62 * area && right.length >= 8)
    return { r, matched, area, left, missing, shade: tone(source, right) };
}

function contained(f: Field, r: Row["box"]) {
  return (
    r.x >= 2 &&
    r.y >= 2 &&
    r.x + r.w < f.w &&
    r.y + r.h < f.h &&
    Math.max(r.w, r.h) <= 1.5 * f.pitch
  );
}
function pair(f: Field, letter: Ink, dot: Ink) {
  const { r: a, left, area } = letter,
    { r: b } = dot;
  const pitch = f.pitch;
  if (
    !left.length ||
    a.x >= f.edge ||
    b.x <= f.edge ||
    b.y < a.y + 0.5 * a.h ||
    Math.abs(b.y + b.h - a.y - a.h) > 0.3 * pitch
  )
    return false;
  if (
    Math.min(a.w, a.h) < 0.45 * pitch ||
    Math.max(a.w, a.h) > 1.45 * pitch ||
    dot.area > 0.4 * area ||
    Math.max(b.w, b.h) > 0.55 * pitch ||
    Math.min(b.w, b.h) < 0.65 * Math.max(b.w, b.h)
  )
    return false;
  return matchingInk(letter, dot, tone(f.source, left));
}

function matchingInk(letter: Ink, dot: Ink, color: number[]) {
  const { matched, area, left, shade } = letter;
  return (
    matched > 0.25 * area &&
    left.length > 0.55 * area &&
    dot.missing.length >= 0.8 * dot.area &&
    Math.max(...color) - Math.min(...color) > 22 &&
    Math.max(...color) < 170 &&
    close(color, shade, 38) &&
    close(color, dot.shade, 38)
  );
}

function support(f: Field, mark: Ink, dot: boolean) {
  const { r } = mark;
  const bits = new Uint8Array(f.w * f.h);
  for (const j of mark.missing) bits[j] = 1;
  // A hollow mark can retain the ink colour inside its opening.
  // Include only the same instance within its measured outline.
  if (dot) {
    for (let i = 0; i < r.w * r.h; i++) {
      const j = indexed(i, r, f.w);
      if (f.raw(j) && fringe(f, j, f.at(j))) bits[j] = 1;
    }
  }
  return bits;
}
function nearbyInk(f: Field, j: number, distance: number) {
  return distance > 0 && distance <= 2 && f.dark[j] && !f.owned(j);
}
function paper(f: Field, mark: Ink, dot = false) {
  const dist = f.grid.distance(support(f, mark, dot));
  const samples = [],
    change = [];
  for (let j = 0; j < dist.length; j++) {
    if (dist[j] > 4) continue;
    const p = f.at(j),
      k = 4 * p;
    if (!opaque(f, p) || nearbyInk(f, j, dist[j])) return;
    if (dist[j] > 1.5) {
      if (screenLuma(f.result, k) < 168) return;
      samples.push(p);
    } else if (!dist[j] || fringe(f, j, p)) change.push(p);
  }
  if (!uniform(f, samples)) return;
  return change;
}
function uniform(f: Field, samples: number[]) {
  if (samples.length < 16) return false;
  const color = tone(f.result, samples);
  if (Math.min(...color) < 210 || Math.max(...color) - Math.min(...color) > 28)
    return false;
  const clear = samples.filter((p) =>
    color.every((v, i) => Math.abs(v - f.result[4 * p + i]) <= 24),
  );
  return clear.length >= 0.6 * samples.length;
}
function fringe(f: Field, j: number, p: number) {
  return f.allowed(j) && !f.owned(j) && !f.dark[j] && unpainted(f, p);
}

// A clipped, already removed character must continue past the native
// cut. Reject a connected ornament extending beyond the rasterized logits.
function registered(f: Field, ink: Ink[]) {
  const raw = f.dark.map((_, j) => f.raw(j));
  const hits = raw.reduce((n, v, j) => n + Number(v && f.dark[j]), 0);
  if (hits < 0.45 * f.count) return false;
  const d = f.grid.distance(raw);
  return ink.every((mark) =>
    mark.missing.every((j) => j % f.w >= f.edge && d[j] <= 2),
  );
}
// Disjoint hand-drawn boxes can share a detector. Check each actual
// stencil and its write boundary at the newly proposed pixels.
function touchesPeer(f: Field, change: number[]) {
  const c = f.context;
  return c.inpaintWindowMasks.some((m, i) => {
    if (i === f.index) return false;
    const masks = [
      m,
      c.inpaintCompositeMasks[i],
      c.inpaintWindowConstraints[i],
    ];
    return masks.some((mask) => {
      if (!mask) return false;
      const read = nativeInkSampler(mask);
      return change.some((p) => read(p % f.width, Math.floor(p / f.width)));
    });
  });
}
function restore(f: Field) {
  const ink = f.grid
    .components(f.dark, 8)
    .filter((q) => q.rect.x + q.rect.w > f.edge)
    .map((q) => measure(f, q))
    .filter((q): q is Ink => !!q);
  if (ink.length !== 2 || !pair(f, ink[0], ink[1]) || !registered(f, ink))
    return;
  const a = paper(f, ink[0]),
    b = paper(f, ink[1], true);
  if (!a || !b) return;
  const change = [...a, ...b];
  if (change.length > 4096 || new Set(change).size !== change.length) return;
  if (
    change.some(
      (p) =>
        p % f.width === 0 ||
        (p + 1) % f.width === 0 ||
        p < f.width ||
        p >= f.context.pageMask.length - f.width,
    )
  )
    return;
  if (!touchesPeer(f, change)) applyEnding(f, change);
}
function applyEnding(f: Field, change: number[]) {
  f.signal?.throwIfAborted();
  const output = diffuse(f, change);
  if (!output) return;
  for (const [i, p] of change.entries()) {
    const k = 4 * p;
    if (
      f.result[k] === output[3 * i] &&
      f.result[k + 1] === output[3 * i + 1] &&
      f.result[k + 2] === output[3 * i + 2]
    )
      continue;
    f.result.set(output.subarray(3 * i, 3 * i + 3), k);
    f.context.pageMask[p] = 1;
  }
}
function diffuse(f: Field, change: number[]) {
  const domain = createPoissonDomain(Int32Array.from(change), f.width);
  const output = new Uint8ClampedArray(change.length * 3);
  try {
    for (let k = 0; k < 3; k++) {
      const channel = solvePoissonChannel(
        domain,
        (p) => f.result[4 * p + k] / 255,
        () => f.signal?.throwIfAborted(),
      );
      for (let i = 0; i < change.length; i++)
        output[3 * i + k] = 255 * channel[i];
    }
    return output;
  } catch (e) {
    if (!(e instanceof PoissonConvergenceError)) throw e;
  }
}

// The caller has verified an unedited manual title, all selected rows,
// no balloon, no custom erase mask, and no shared reading.
export function finishTitleEnding(
  image: Page,
  boxes: Row[],
  detections: ComicPageDetection[],
) {
  if (detections.some((d) => d.label === "panel")) return;
  for (const row of boxes) {
    const pitch = titlePitch(row);
    if (!pitch) continue;
    const { x, y, w, h } = row.box;
    const overlaps = (l: number, t: number, r: number, b: number) =>
      l < x + w && t < y + h && r > x && b > y;
    if (
      boxes.some(
        ({ block, box: r }) =>
          block !== row.block && overlaps(r.x, r.y, r.x + r.w, r.y + r.h),
      )
    )
      continue;
    const near = detections.filter((d) => overlaps(...d.box));
    if (near.length !== 1 || near[0].label !== "text") continue;
    const f = field(image, row, pitch, near[0]);
    if (f) restore(f);
  }
}
