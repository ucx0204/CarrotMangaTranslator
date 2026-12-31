import { trySplitTitle } from "../runtimeSupport/nativeCaptions";
import type { measureDisplayLayer } from "./ideogramDisplayInk";
import { displayToneBins, displayTone } from "./ideogramDisplayPalette";
import type { FluxPlan } from "./qwenSelectedPlan";
import type { TitleGeometry } from "./ideogramTitleTypes";
import { linkedManualColumn } from "./ideogramManualColumn";
import {
  contains,
  freeTitleArea,
  type TitleInput,
} from "./ideogramReviewedTitle";
import {
  originalHorizontalSelection,
  hasSoundContext,
} from "./ideogramSideCaption";
import { sameSoundFrame } from "../ideogramReviewedSound";
import type { PixelRect } from "./maskGeometry";

type Layer = NonNullable<ReturnType<typeof measureDisplayLayer>>;
type Input = Parameters<typeof measureDisplayLayer>[0];

export function reviewedDisplay(
  { page, block, sourceRect: r, width, height }: Input,
  bounds?: PixelRect,
  o?: TitleInput,
) {
  if (
    !bounds ||
    !o ||
    r.w < 3 * r.h ||
    r.w * r.h > 300000 ||
    !sameSoundFrame(bounds, r)
  )
    return false;
  return (
    width === page.width &&
    height === page.height &&
    freeTitleArea(o) &&
    !hasSoundContext(o) &&
    originalHorizontalSelection(page, block, o) &&
    linkedManualColumn(page, block)
  );
}

function separateInks(hist: Uint32Array, area: number) {
  const bins = Array.from(hist.keys())
    .filter((k) => hist[k] >= 0.035 * area)
    .sort((a, b) => hist[b] - hist[a]);
  const tones: number[][] = [];
  for (const key of bins) {
    const a = displayTone(key);
    if (Math.max(...a) - Math.min(...a) < 144) continue;
    if (tones.every((c) => a.some((v, k) => Math.abs(v - c[k]) > 64)))
      tones.push(a);
  }
  if (
    tones.length === 2 &&
    tones[0].some((v, k) => Math.abs(v - tones[1][k]) > 140)
  )
    return tones;
}

function inkMask(o: Input, l: Layer, tone: number[]) {
  const {
    b: { x, y, w, h },
    low,
    high,
  } = l;
  const pixels = new Uint8Array(w * h);
  for (let i = 0; i < pixels.length; i++) {
    if (high[i] - low[i] < 92) continue;
    const p = 4 * ((y + Math.floor(i / w)) * o.width + x + (i % w));
    if (
      Math.max(
        Math.abs(o.bitmap[p] - tone[0]),
        Math.abs(o.bitmap[p + 1] - tone[1]),
        Math.abs(o.bitmap[p + 2] - tone[2]),
      ) < 55
    )
      pixels[i] = 1;
  }
  return pixels;
}
function titleFamily(
  n: number,
  matched: number,
  letters: number,
  area: number,
) {
  return (
    n >= 0.06 * area && n <= 0.21 * area && matched >= 0.94 * n && letters >= 3
  );
}
// Count supported pieces separately. An isolated matching patch on a garment
// cannot extend the row, even if the colour occurs in several nearby letters.
function strokes(o: Input, l: Layer, tone: number[], face: Uint8Array) {
  const {
    b: { w, h },
    grid,
    selected,
  } = l;
  const pixels = inkMask(o, l, tone);
  let left = w,
    right = 0,
    top = h,
    bottom = 0,
    n = 0,
    matched = 0,
    letters = 0;
  for (const { rect: r, area, data } of grid.components(pixels, 12)) {
    if (!contains({ x: 0, y: 0, w, h }, r, 1)) return;
    let overlap = 0;
    for (let j = 0; j < data.length; j++)
      if (data[j]) {
        const k = (r.y + Math.floor(j / r.w)) * w + r.x + (j % r.w);
        face[k] = 1;
        overlap += selected[k];
      }
    if (overlap < 0.06 * area) return;
    n += area;
    matched += overlap;
    if (area >= 0.002 * w * h) letters++;
    left = Math.min(left, r.x);
    right = Math.max(right, r.x + r.w);
    top = Math.min(top, r.y);
    bottom = Math.max(bottom, r.y + r.h);
  }
  if (
    titleFamily(n, matched, letters, w * h) &&
    right - left >= 0.27 * w &&
    bottom - top >= 0.48 * h
  )
    return { left, right };
}

function commonGlow(dist: Float32Array, low: Uint8Array) {
  let n = 0,
    light = 0,
    far = 0,
    all = 0;
  for (let i = 0; i < dist.length; i++) {
    if (dist[i] > 1 && dist[i] < 5) {
      n++;
      if (low[i] > 160) light++;
    }
    if (dist[i] >= 12 && dist[i] < 18) {
      all++;
      if (low[i] > 160) far++;
    }
  }
  return (
    n >= 80 && all >= 80 && light >= 0.52 * n && light / n - far / all >= 0.22
  );
}

function isBacking(
  l: Layer,
  edge: Float32Array,
  d: Float32Array,
  missed: Float32Array,
  i: number,
) {
  const { low, high } = l;
  const chroma = high[i] - low[i];
  if (d[i] > 15 || (d[i] > 2.25 && chroma > 72)) return false;
  return (
    missed[i] <= 22 ||
    (edge[i] <= 4 && d[i] <= 14 && high[i] < 180 && low[i] >= 36 && chroma < 52)
  );
}
function completeEdges(
  l: Layer,
  plan: FluxPlan,
  d: Float32Array,
  missed: Float32Array,
  valid: PixelRect,
) {
  const { b, selected } = l,
    { w, h } = b;
  const { bounds: m, data } = plan.modelMask;
  const out = data.slice();
  const edge = l.grid.distance(selected);
  let extra = 0;
  for (let i = 0; i < d.length; i++) {
    if (selected[i] || !isBacking(l, edge, d, missed, i)) continue;
    const x = b.x + (i % w),
      y = b.y + Math.floor(i / w);
    if (!contains(valid, { x, y, w: 1, h: 1 })) continue;
    out[(y - m.y) * m.w + x - m.x] = 1;
    extra++;
  }
  if (!extra || extra > 0.08 * w * h) return;
  return softBacking(plan, l, d, out);
}
function softBacking(
  plan: FluxPlan,
  { b, modelGrid }: Layer,
  d: Float32Array,
  out: Uint8Array,
) {
  const { w, h } = b,
    m = plan.modelMask.bounds;
  const core = out.slice();
  const margin = modelGrid.distance(out.map((v) => Number(!v)));
  // Only taper the outer backing. A solid face and its immediate keyline
  // need full opacity even next to the next row's protected margin.
  for (let i = 0; i < d.length; i++) {
    if (d[i] <= 4) continue;
    const x = i % w,
      y = Math.floor(i / w),
      k = (b.y - m.y + y) * m.w + b.x - m.x + x;
    if (Math.min(margin[k], h - y - 2, y + 1) <= 3) core[k] = 0;
  }
  return splitPlan(plan, { mask: out, core });
}

function splitCandidate(
  o: Input,
  plan: FluxPlan,
  { b: { w, h }, white }: Layer,
) {
  return (
    !o.page.inpaintedImagePath &&
    !o.page.inpaintMaskPath &&
    !o.page.maskProvenance &&
    !plan.masthead &&
    !plan.usesTypographySegmentation &&
    plan.modelMask !== o.regionMask &&
    plan.modelMask === plan.constraint &&
    plan.modelMask === plan.compositeMask &&
    w >= 4 * h &&
    w >= 0.5 * o.width &&
    white <= 0.16
  );
}
function splitPlan(
  plan: FluxPlan,
  layers: { mask: Uint8Array; core: Uint8Array },
) {
  const bounds = plan.modelMask.bounds;
  const mask = { bounds, data: layers.mask };
  return {
    ...plan,
    modelMask: mask,
    compositeMask: { bounds, data: layers.core },
    constraint: mask,
    featherPx: 4,
  };
}
export function measureSplitTitle(
  o: Input,
  plan: FluxPlan,
  l: Layer,
  trim: TitleGeometry["trimWindowMask"],
) {
  const { h } = l.b;
  if (h < 72 || h > 168 || !splitCandidate(o, plan, l)) return;
  const stencil = plan.modelMask;
  if (!contains(stencil.bounds, l.b) || !stencil.data.some(Boolean)) return;
  const valid = trim(stencil).bounds;
  const native = trySplitTitle(o.bitmap, o.width, l, stencil, valid);
  if (native !== undefined) return native ? splitPlan(plan, native) : undefined;
  return splitInks(o, plan, l, valid);
}
function splitInks(o: Input, plan: FluxPlan, l: Layer, valid: PixelRect) {
  const {
    b: { w, h },
    grid,
    selected,
  } = l;
  const tones = separateInks(displayToneBins(o, selected), w * h);
  if (!tones) return;
  const face = new Uint8Array(w * h);
  const first = strokes(o, l, tones[0], face),
    second = strokes(o, l, tones[1], face);
  if (!first || !second) return;
  const [a, b] = first.left < second.left ? [first, second] : [second, first];
  if (b.left < a.right - 0.04 * w || b.right - a.left < 0.82 * w) return;
  const d = grid.distance(face);
  if (!commonGlow(d, l.low)) return;
  const gaps = face.map((v, i) => Number(!!v && !selected[i]));
  if (!gaps.some(Boolean)) return;
  return completeEdges(l, plan, d, grid.distance(gaps), valid);
}
