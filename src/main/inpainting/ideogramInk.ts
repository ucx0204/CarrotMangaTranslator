import { tryKnownPaper } from "../runtimeSupport/nativeScreen";
import {
  type FluxPlan,
  type FluxPlanOptions,
  selectedInkPlan,
} from "./qwenSelectedPlan";
import { dilateBinaryMaskDisk as dilate } from "./patternMaskMorphology";
import { maskComponents } from "./rasterMasks";

type Rect = FluxPlanOptions["sourceRect"];
type Options = FluxPlanOptions & { bitmap: Buffer };
type Tile = {
  box: Uint32Array;
  b: Rect;
  away: Map<number, number>;
  ext: number;
};
export type Ink = {
  width: number;
  height: number;
  stencil: Uint8Array;
  original: Buffer;
};

// A wide composite margin on a dense screentone can extend to a white
// gutter. Keep the original pattern in that margin and let the normal
// verifier recheck all remaining changes, including every original stroke.
export function preserveScreenMargin(
  input: Ink,
  owner: Uint8Array,
  result: Buffer,
) {
  const { stencil, width, height, original } = input;
  if (owner.length !== stencil.length || stencil.some((v, i) => v && !owner[i]))
    return;
  const ink = dilate(stencil, width, height, 8);
  if (!screenedMargin(input, owner, ink)) return;
  for (let i = 0; i < owner.length; i++) {
    if (owner[i] && !ink[i])
      result.writeUInt32LE(original.readUInt32LE(i * 4), i * 4);
  }
  return result;
}

function screenedMargin(
  { width, original }: Ink,
  owner: Uint8Array,
  ink: Uint8Array,
) {
  let total = 0,
    keep = 0,
    edges = 0,
    mid = 0;
  for (let i = 0; i < owner.length; i++) {
    if (!owner[i]) continue;
    total++;
    if (ink[i]) continue;
    const k = 4 * i;
    const level = original[k + 1];
    if (original[k] !== level || original[k + 2] !== level) return;
    const across =
      i % width === width - 1 ? 0 : Math.abs(level - original[k + 5]);
    const down =
      i + width >= ink.length
        ? 0
        : Math.abs(level - original[k + 1 + 4 * width]);
    edges += Number(Math.max(across, down) > 72);
    mid += Number(level > 42 && level < 210);
    keep++;
  }
  return (
    keep >= Math.max(96, total * 0.1) &&
    edges >= keep * 0.2 &&
    mid >= keep * 0.2
  );
}
const rgb = (c: number) => [c & 255, (c >>> 8) & 255, (c >>> 16) & 255];
const common = (table: Map<number, number>) =>
  [...table].sort((a, b) => b[1] - a[1]);

// The inner ring excludes fringe pixels from paper estimates. The outer one
// caps the permitted antialiasing correction and protects visible line tips.
export function inkMargin({
  stencil,
  width,
  height,
}: Pick<Ink, "stencil" | "width" | "height">) {
  return {
    get sampleGuard() {
      return dilate(stencil, width, height, 2);
    },
    get outer() {
      return dilate(stencil, width, height, 3);
    },
  };
}

export function* inkBands(
  stencil: Uint8Array,
  width: number,
  height: number,
  last: number,
) {
  let previous = stencil;
  for (let d = 1; d <= last; d++) {
    const expanded = dilate(stencil, width, height, d);
    yield { d, expanded, previous };
    previous = expanded;
  }
}

export function knownPaper(crop: Ink) {
  const native = tryKnownPaper(crop);
  if (native !== undefined) return native ?? undefined;
  const owner = inkMargin(crop).sampleGuard;
  const { width: w, height: h, original: src } = crop;
  const known = new Uint8Array(owner.length);
  let n = 0,
    good = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (owner[i] || src[4 * i + 3] !== 255) continue;
      n++;
      let worst = 0;
      for (let k = 0; k < 3; k++) {
        const p = 4 * i + k;
        worst = Math.max(
          worst,
          Math.abs(src[p] - src[p - 4]),
          Math.abs(src[p] - src[p + 4]),
          Math.abs(src[p] - src[p - 4 * w]),
          Math.abs(src[p] - src[p + 4 * w]),
        );
      }
      if (worst > 3) continue;
      good++;
      known[i] = 1;
    }
  if (n >= 2000 && good >= 0.67 * n) return known;
}
function measured(
  bounds: Rect,
  data: Uint8Array,
  soundReading: string,
  options: Options,
) {
  const owned = { bounds, data, soundReading, measuredSoundOutline: true };
  const { width, height, bitmap: original } = options;
  if (width * height > 768 * 448) return selectedInkPlan(owned);
  // Densely printed textures have no reliable local paper estimate. Keep
  // their core mask and preserve unselected dots on the original grid.
  const stencil = new Uint8Array(width * height);
  for (let y = 0; y < bounds.h; y++) {
    stencil.set(
      data.subarray(y * bounds.w, (y + 1) * bounds.w),
      (bounds.y + y) * width + bounds.x,
    );
  }
  if (!knownPaper({ width, height, original, stencil }))
    return selectedInkPlan(owned);
  const expanded = inkMargin({
    stencil: data,
    width: bounds.w,
    height: bounds.h,
  }).outer;
  return selectedInkPlan(owned, { bounds, data: expanded });
}

function contains(b: Rect, x: number, y: number, d = 0) {
  return x >= b.x - d && x < b.x + b.w + d && y >= b.y - d && y < b.y + b.h + d;
}

function palette(options: Options) {
  const { sourceRect: b, bitmap: src, width, height } = options;
  const { w, h } = b;
  if (w * h > 350000 || Math.min(w, h) < 70) return;
  const box = new Uint32Array(w * h),
    freq = new Map<number, number>(),
    away = new Map<number, number>();
  let ext = 0;
  for (let i = 0; i < width * height; i++) {
    if (src[i * 4 + 3] !== 255) return;
    const x = i % width,
      y = Math.floor(i / width);
    if (!contains(b, x, y, 35)) continue;
    const inside = contains(b, x, y);
    const col = src.readUInt32LE(4 * i) & 0xffffff;
    if (inside) box[(y - b.y) * w + x - b.x] = col;
    else ext++;
    const table = inside ? freq : away;
    table.set(col, 1 + (table.get(col) ?? 0));
  }
  if (ext < 2000) return;
  const candidates = common(freq)
    .filter(
      ([c, n]) => n > 0.028 * box.length && (away.get(c) ?? 0) < 0.0008 * ext,
    )
    .slice(0, 4);
  return { box, b, away, ext, candidates };
}

function contrastingRim(
  { box, b, away, ext }: Tile,
  anchor: Uint8Array,
  sat: number,
) {
  const outer = dilate(anchor, b.w, b.h, 5),
    inner = dilate(anchor, b.w, b.h, 1);
  const counts = new Map<number, number>();
  let band = 0;
  for (let i = 0; i < box.length; i++) {
    if (inner[i] || !outer[i]) continue;
    band++;
    const c = box[i];
    counts.set(c, 1 + (counts.get(c) ?? 0));
  }
  const winner = common(counts).find(
    ([c]) => sat >= 58 || (away.get(c) ?? 0) < 0.08 * ext,
  );
  if (winner && winner[1] >= 0.1 * band) return winner[0];
}

function inkColors(box: Uint32Array, face: number[], back: number[]) {
  const v = face.map((c, i) => c - back[i]);
  const norm = v.reduce((a, n) => a + n * n, 0);
  if (norm < 180 ** 2) return;
  return Uint8Array.from(box, (color) => {
    const c = rgb(color);
    const ratio =
      c.reduce((s, level, k) => s + v[k] * (level - back[k]), 0) / norm;
    if (ratio < 0.49 || ratio > 1.04) return 0;
    return Number(
      c.every((level, k) => Math.abs(level - back[k] - ratio * v[k]) <= 4),
    );
  });
}

function inset(r: Rect, w: number, h: number) {
  return r.x >= 2 && r.y >= 2 && r.x + r.w <= w - 2 && r.y + r.h <= h - 2;
}
function indices(
  { rect: r, data }: ReturnType<typeof maskComponents>[number],
  w: number,
) {
  const result = [];
  for (let j = 0; j < data.length; j++)
    if (data[j]) result.push((r.y + Math.floor(j / r.w)) * w + r.x + (j % r.w));
  return result;
}

function plausibleFace(r: Rect, area: number) {
  const fill = area / (r.w * r.h);
  return Math.min(r.w, r.h) >= 10 && fill >= 0.09 && fill <= 0.9;
}

function glyphGroup(b: Rect, anchor: Uint8Array, mask?: Uint8Array) {
  const { w, h } = b;
  const core = new Uint8Array(w * h);
  let parts = 0,
    n = 0,
    x0 = w,
    x1 = 0,
    y0 = h,
    y1 = 0;
  for (const s of maskComponents(mask ?? anchor, w, h, mask ? 30 : 120)) {
    const r = s.rect;
    if (mask) {
      if (!inset(r, w, h) || s.area < 0.085 * r.w * r.h) continue;
    } else {
      if (!plausibleFace(r, s.area)) continue;
      if (!inset(r, w, h)) return;
    }
    const at = indices(s, w);
    const hits = at.reduce((a, i) => a + anchor[i], 0);
    if (hits < 0.46 * s.area) continue;
    n += hits;
    parts++;
    x0 = Math.min(x0, r.x);
    x1 = Math.max(x1, r.x + r.w);
    y0 = Math.min(y0, r.y);
    y1 = Math.max(y1, r.y + r.h);
    for (const i of at) core[i] = 1;
  }
  const total = anchor.reduce((a, v) => a + v, 0);
  return {
    core,
    parts,
    coverage: n / total,
    x: (x1 - x0) / w,
    y: (y1 - y0) / h,
  };
}

function rimFraction(
  box: Uint32Array,
  back: number[],
  tolerance: number,
  outer: Uint8Array,
  previous: Uint8Array,
) {
  let total = 0,
    hit = 0;
  for (let i = 0; i < outer.length; i++) {
    if (!outer[i] || previous[i]) continue;
    total++;
    if (rgb(box[i]).every((v, k) => Math.abs(v - back[k]) < tolerance)) hit++;
  }
  if (total) return hit / total;
}

function outlineWidth(profile: number[], last: number) {
  return profile[last + 1] >= 35
    ? last + 4
    : last + (profile[last] >= 12 ? 2 : 1);
}

// Measure the outline's last coherent band and require a sharp drop after it.
function outline(
  { box, b }: Tile,
  core: Uint8Array,
  back: number[],
  sat: number,
) {
  let last = 0,
    near = 0;
  const profile = [];
  for (const { d, expanded, previous } of inkBands(core, b.w, b.h, 15)) {
    const rate = rimFraction(box, back, sat < 58 ? 2 : 4, expanded, previous);
    if (rate === undefined) break;
    profile.push(Math.round(rate * 100));
    if (rate > 0.66) {
      last = d;
      near = rate;
    } else if (last >= 2 && rate < 0.26) break;
  }
  if (last < 2 || last > 12 || near < 0.69 || profile[profile.length - 1] > 30)
    return;
  const width = outlineWidth(profile, last);
  return dilate(core, b.w, b.h, width);
}

// For an unoutlined dark face, require a smooth, lighter neutral surround.
function smoothGround(
  { box, b: { w, h } }: Tile,
  near: Uint8Array,
  ink: number,
) {
  let visible = 0,
    clear = 0;
  for (let i = 0; i < box.length; i++) {
    if (near[i]) continue;
    visible++;
    const v = box[i] & 255;
    if (
      i % w &&
      i >= w &&
      v > ink + 72 &&
      Math.abs(v - (box[i - 1] & 255)) <= 3 &&
      Math.abs(v - (box[i - w] & 255)) <= 3
    )
      clear++;
  }
  return visible >= 0.3 * w * h && clear >= 0.92 * visible;
}

function reliableGroup(
  group: ReturnType<typeof glyphGroup>,
  rim: boolean,
): group is NonNullable<typeof group> {
  if (!group || group.parts > 24) return false;
  const { parts, coverage, x, y } = group;
  if (rim) return parts >= 2 && coverage >= 0.94 && x >= 0.65 && y >= 0.6;
  return parts >= 3 && coverage >= 0.92 && x >= 0.76 && y >= 0.73;
}
function bare(tile: Tile, anchor: Uint8Array, face: number) {
  const { b, box } = tile;
  const ink = face & 255;
  if (ink > 70 || face !== ink * 65793) return;
  let grey = 0;
  for (const c of box) if (c === (c & 255) * 65793) grey++;
  if (grey < box.length * 0.999) return;
  const group = glyphGroup(b, anchor);
  if (!reliableGroup(group, false)) return;
  const near = dilate(group.core, b.w, b.h, 3);
  if (!smoothGround(tile, near, ink)) return;
  return Uint8Array.from(
    dilate(anchor, b.w, b.h, 2),
    (bit, i) => anchor[i] || ((box[i] & 255) >= ink ? bit : 0),
  );
}

function faceMask(tile: Tile, plan: FluxPlan, face: number, count: number) {
  const { b, box, away, ext } = tile;
  const a = rgb(face);
  const sat = Math.max(...a) - Math.min(...a);
  if (sat < 58 && Math.max(...a) > 72) return;
  if (count >= 0.62 * box.length) return;
  const anchor = Uint8Array.from(box, (c) => Number(c === face));
  const rim = contrastingRim(tile, anchor, sat);
  if (rim === undefined) {
    if (!plan.constraint && plan.featherPx) return bare(tile, anchor, face);
    return;
  }
  if (!sat && (away.get(rim) ?? 0) > 0.08 * ext) return;
  const back = rgb(rim);
  const mask = inkColors(box, a, back);
  if (!mask) return;
  const group = glyphGroup(b, anchor, mask);
  if (reliableGroup(group, true)) return outline(tile, group.core, back, sat);
}

export function measuredSound(options: Options, plan: FluxPlan) {
  const tile = palette(options);
  if (!tile) return;
  for (const [face, count] of tile.candidates) {
    const data = faceMask(tile, plan, face, count);
    if (data)
      return measured(
        tile.b,
        data,
        options.block.sourceText.normalize("NFKC").trim(),
        options,
      );
  }
}
