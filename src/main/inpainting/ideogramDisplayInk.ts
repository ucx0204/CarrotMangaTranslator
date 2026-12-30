import {
  projectWindowMask,
  intersectWindowMask,
} from "./bubbleLayoutConstraintMask";
import { protectFoil } from "./ideogramFoil";
import type { PixelRect } from "./maskGeometry";
import { printMaskGrid } from "./qwenPrintedPigment";
import {
  selectedInkPlan,
  type FluxPlan,
  type FluxPlanOptions,
} from "./qwenSelectedPlan";

type Source = FluxPlanOptions & { bitmap: Buffer; reviewedRow?: boolean };
type Layer = NonNullable<ReturnType<typeof measureDisplayLayer>>;
type Grid = ReturnType<typeof printMaskGrid>;

// A gradient can change its intensity without changing the order of its
// channels. Bin by the brightest and darkest channels, saving zero for neutrals.
function hueOrder(
  blue: number,
  green: number,
  red: number,
  hi: number,
  lo: number,
) {
  if (hi - lo < 40) return 0;
  return (
    3 * (blue === hi ? 0 : green === hi ? 1 : 2) +
    (red === lo ? 2 : green === lo ? 1 : 0)
  );
}
export function measureDisplayLayer(
  { sourceRect: b, bitmap, width }: Source,
  plan: FluxPlan,
) {
  const { w, h } = b,
    size = w * h;
  const colors = new Uint8Array(size),
    low = new Uint8Array(size),
    high = new Uint8Array(size);
  const frequency = new Uint32Array(9);
  let saturated = 0,
    white = 0;
  for (let i = 0; i < size; i++) {
    const p = ((b.y + Math.floor(i / w)) * width + b.x + (i % w)) * 4;
    if (bitmap[p + 3] !== 255) return;
    const a = bitmap[p],
      g = bitmap[p + 1],
      r = bitmap[p + 2];
    high[i] = Math.max(a, g, r);
    low[i] = Math.min(a, g, r);
    if (high[i] - low[i] > 60) saturated++;
    if (low[i] > 222) white++;
    colors[i] = hueOrder(a, g, r, high[i], low[i]);
    frequency[colors[i]]++;
  }
  if (saturated < 0.11 * size) return;
  const selected = projectWindowMask(plan.modelMask, b);
  const grid = printMaskGrid(w, h);
  const { bounds: model } = plan.modelMask;
  return {
    b,
    selected,
    colors,
    low,
    high,
    frequency,
    grid,
    modelGrid:
      model.w === w && model.h === h ? grid : printMaskGrid(model.w, model.h),
    white: white / size,
  };
}

function highlights({ low, high }: Layer) {
  return low.map((v, i) => Number(v > 168 && high[i] >= 240));
}

function shapes(
  b: PixelRect,
  grid: Grid,
  data: Uint8Array,
  frac: number,
  long: number,
) {
  const { w, h } = b;
  const mask = new Uint8Array(w * h);
  let count = 0,
    area = 0,
    x0 = w,
    x1 = 0,
    y0 = h,
    y1 = 0;
  for (const s of grid.components(
    data,
    Math.max(24, Math.ceil(w * h * frac)),
  )) {
    const r = s.rect;
    if (Math.min(r.w, r.h) < 4 || Math.max(r.w, r.h) < long * Math.min(w, h))
      continue;
    projectWindowMask({ bounds: r, data: s.data }, { x: 0, y: 0, w, h }, mask);
    count++;
    area += s.area;
    x0 = Math.min(x0, r.x);
    x1 = Math.max(x1, r.x + r.w);
    y0 = Math.min(y0, r.y);
    y1 = Math.max(y1, r.y + r.h);
  }
  return {
    mask,
    count,
    ratio: area / (w * h),
    x: (x1 - x0) / w,
    y: (y1 - y0) / h,
  };
}

function nearInk(
  distance: Float32Array,
  samples: Uint8Array,
  min: number,
  max: number,
) {
  let n = 0,
    lit = 0;
  for (let i = 0; i < distance.length; i++) {
    if (distance[i] <= min || distance[i] >= max) continue;
    n++;
    lit += samples[i];
  }
  return n > 64 ? lit / n : 0;
}

// A repeated coloured face with a shared bright keyline. An unrelated small
// line of lettering with the same hue must not identify a second title.
function colouredFace(layer: Layer, key: number) {
  const { colors, b, grid, low, high } = layer;
  const face = colors.map((v) => Number(v === key));
  const shape = shapes(b, grid, face, 0.002, 0.15);
  if (
    shape.count < 3 ||
    shape.ratio < 0.14 ||
    shape.ratio > 0.43 ||
    shape.x < 0.79 ||
    shape.y < 0.74
  )
    return;
  return measureKeyline(
    layer,
    key,
    grid.distance(shape.mask),
    high.map((v, i) => Number(v >= 208 && low[i] >= 51)),
  );
}
function measureKeyline(
  layer: Layer,
  key: number,
  d: Float32Array,
  bright: Uint8Array,
) {
  const { grid } = layer;
  const inner = nearInk(d, bright, 1, 5);
  if (inner < 0.7 || nearInk(d, bright, 27, 36) > inner - 0.3) return;
  for (let r = 4; r < 34; r += 2) {
    if (nearInk(d, bright, r - 2, r + 1) >= inner * 0.65) continue;
    if (r < 6) return;
    const separate = neutralMarks(layer, key, d, r);
    const margin = Math.min(46, Math.round(2.8 * r));
    const outside = grid.distance(separate);
    for (let j = 0; j < outside.length; j++)
      if (d[j] > r + 1 && outside[j] <= 4) d[j] = margin + 1;
    return rimPlan(layer.b, d, margin, 10);
  }
}

function neutralMarks(layer: Layer, key: number, d: Float32Array, r: number) {
  const { b, colors, low, high, grid } = layer;
  const neutral = low.map((v, i) =>
    Number(high[i] - v < 24 && v > 84 && high[i] <= 196),
  );
  const accent = neutral.map((value, i) =>
    Number(d[i] > r && !!(value || (colors[i] === key && low[i] <= 145))),
  );
  return shapes(b, grid, accent, 0.00008, 0.015).mask;
}

function trimRegion(layer: Layer) {
  const { b, frequency, selected } = layer;
  for (let i = 1; i < frequency.length; i++) {
    if (frequency[i] < 0.14 * b.w * b.h) continue;
    const picked = colouredFace(layer, i);
    if (picked) return picked;
  }
  // The region fallback extends beyond the user selection into other rows.
  if (layer.white < 0.12) return;
  return selectedInkPlan({ bounds: b, data: selected });
}

// Distinguish the pale face from a glow around darker ink. An incomplete
// dark-ink fallback can own only the colour of the shadow, or only one word.
function connectedLight(
  layer: Layer,
  pale: Uint8Array,
  reach: Float32Array,
  band: number,
) {
  const { b, grid, selected } = layer;
  const anchor = selected.slice();
  for (const { rect: r, data } of grid.components(pale, 24)) {
    if (Math.min(r.w, r.h) < 4) continue;
    const interior =
      r.x > 1 && r.y > 1 && r.x + r.w < b.w - 1 && r.y + r.h < b.h - 1;
    const max = interior ? 3.5 * band : band;
    const close = data.some(
      (on, i) =>
        on > 0 &&
        reach[(r.y + Math.floor(i / r.w)) * b.w + r.x + (i % r.w)] <= max,
    );
    if (close)
      projectWindowMask(
        { bounds: r, data },
        { x: 0, y: 0, w: b.w, h: b.h },
        anchor,
      );
  }
  return anchor;
}

function displayInk(layer: Layer) {
  const { b, grid, white } = layer;
  if (white < 0.09 || white > 0.52) return;
  const pale = layer.low.map((v) => Number(v > 222));
  const main = shapes(b, grid, pale, 0.0012, 0.12);
  if (main.count < 3 || main.ratio < 0.085 || main.x < 0.7 || main.y < 0.6)
    return;
  return classifyPaleFace(layer, pale, main);
}
function classifyPaleFace(
  layer: Layer,
  pale: Uint8Array,
  main: ReturnType<typeof shapes>,
) {
  const { b, grid, selected } = layer;
  const reach = grid.distance(selected);
  const inner = nearInk(reach, pale, 0, 6);
  let covered = 0;
  for (let i = 0; i < pale.length; i++)
    if (main.mask[i] && selected[i]) covered++;
  const overlap = covered / (main.ratio * pale.length);
  if (inner > 0.32) {
    const band = Math.min(34, Math.max(22, Math.round(0.14 * b.h)));
    const anchor = connectedLight(layer, pale, reach, band);
    return rimPlan(b, grid.distance(anchor), band, 14);
  }
  if (main.ratio > 0.25 && overlap > 0.62) {
    const anchor = selected.map((on, i) => Number(!!on || !!pale[i]));
    return rimPlan(b, grid.distance(anchor), Math.round(0.04 * b.h), 3);
  }
  if (overlap < 0.45 && main.count >= 6) {
    return rimPlan(b, grid.distance(highlights(layer)), 16, 11);
  }
}

function rimPlan(
  bounds: PixelRect,
  distance: Float32Array,
  outer: number,
  blend: number,
) {
  const featherPx = Math.min(Math.floor(outer / 2), blend);
  const shape = (r: number) => ({
    bounds,
    data: Uint8Array.from(distance, (d) => Number(d <= r)),
  });
  const mask = shape(outer);
  return {
    ...selectedInkPlan(mask, shape(outer - featherPx)),
    constraint: mask,
    featherPx,
  };
}

export function displayToneBins(
  o: Pick<Source, "bitmap" | "sourceRect" | "width">,
  selected: Uint8Array,
) {
  const { bitmap: m, sourceRect: b, width } = o;
  const hist = new Uint32Array(512);
  for (let i = 0; i < selected.length; i++) {
    if (!selected[i]) continue;
    const p = ((b.y + Math.floor(i / b.w)) * width + b.x + (i % b.w)) * 4;
    hist[(m[p] >> 5) * 64 + (m[p + 1] >> 5) * 8 + (m[p + 2] >> 5)]++;
  }
  return hist;
}
export function displayTone(code: number) {
  return [code >> 6, (code >> 3) % 8, code % 8].map((value) => value * 32 + 16);
}
// Count only the detected foreground. A common colour in the background
// cannot justify replacing a second, unrelated occurrence of that colour.
function dominantTone(options: Source, { selected }: Layer) {
  const hist = displayToneBins(options, selected);
  const n = hist.reduce((sum, count) => sum + count, 0);
  const peak = Math.max(...hist);
  if (!n || peak < 0.3 * n) return;
  const tone = displayTone(hist.indexOf(peak));
  if (Math.max(...tone) - Math.min(...tone) < 72) return;
  return { tone, n };
}
function spot(options: Source, layer: Layer) {
  const dominant = dominantTone(options, layer);
  if (!dominant) return;
  const { tone, n } = dominant;
  const { selected, b, grid } = layer;
  const face = new Uint8Array(selected.length),
    trim = new Uint8Array(selected.length);
  let hit = 0,
    total = 0;
  for (let i = 0; i < selected.length; i++) {
    const p =
      ((b.y + Math.floor(i / b.w)) * options.width + b.x + (i % b.w)) * 4;
    const a = options.bitmap[p],
      g = options.bitmap[p + 1],
      r = options.bitmap[p + 2];
    if (
      Math.max(
        Math.abs(a - tone[0]),
        Math.abs(g - tone[1]),
        Math.abs(r - tone[2]),
      ) < 42
    ) {
      face[i] = 1;
      total++;
      if (selected[i]) hit++;
      continue;
    }
    const hi = Math.max(a, g, r),
      lo = Math.min(a, g, r),
      mid = a + g + r - hi - lo;
    if (hi - lo > 67 && mid - lo > 0.45 * (hi - lo) && hi < 184 && lo < 81)
      trim[i] = 1;
  }
  if (hit < 0.55 * n || hit < 0.96 * total) return;
  return repeatedSpot(b, grid, face, trim);
}
function repeatedSpot(
  b: PixelRect,
  grid: Grid,
  face: Uint8Array,
  trim: Uint8Array,
) {
  const primary = shapes(b, grid, face, 0.0005, 0.04);
  if (
    primary.count < 3 ||
    primary.ratio < 0.09 ||
    primary.ratio > 0.4 ||
    primary.x < 0.75 ||
    primary.y < 0.72
  )
    return;
  return { primary, trim };
}
function spotMasthead(options: Source, layer: Layer) {
  const { b, grid } = layer;
  const detected = spot(options, layer);
  if (!detected) return;
  const terminal = shapes(
    b,
    grid,
    layer.high.map((v) => Number(v < 36)),
    0.001,
    0.1,
  );
  if (terminal.count < 2 || terminal.ratio > 0.04 || terminal.y < 0.35) return;
  const accent = shapes(b, grid, detected.trim, 0.0002, 0.04);
  if (accent.count < 3 || accent.ratio > 0.08 || accent.x < 0.5) return;
  const anchor = terminal.mask.map((v, i) => v | detected.primary.mask[i]);
  const distances = grid.distance(anchor);
  const foil = protectFoil(options, layer, anchor, accent.mask, distances);
  const plan = rimPlan(b, distances, 18, 5);
  return foil ? { ...plan, foil } : plan;
}
function spotSound(options: Source, layer: Layer, plan: FluxPlan) {
  const { b, grid } = layer;
  const p = spot(options, layer);
  if (!p) return;
  const d = grid.distance(p.primary.mask);
  const light = highlights(layer);
  if (nearInk(d, light, 1, 5) < 0.58 || nearInk(d, light, 10, 14) > 0.4) return;
  const owned = rimPlan(b, d, 14, 5);
  if (!plan.constraint) return;
  const constraint = intersectWindowMask(owned.constraint, plan.constraint);
  const compositeMask = intersectWindowMask(
    owned.compositeMask,
    plan.compositeMask,
  );
  const modelMask = intersectWindowMask(plan.modelMask, constraint);
  if (!modelMask.data.some(Boolean) || !compositeMask.data.some(Boolean))
    return;
  return {
    ...plan,
    modelMask,
    compositeMask,
    constraint,
    featherPx: owned.featherPx,
    spotFace: { bounds: b, data: p.primary.mask },
  };
}

export function measureIdeogramDisplay(
  options: Source,
  plan: FluxPlan,
  layer = measureDisplayLayer(options, plan),
) {
  if (!layer) return;
  if (plan.usesTypographySegmentation) return spotSound(options, layer, plan);
  if (plan.masthead) return spotMasthead(options, layer);
  return plan.modelMask === options.regionMask
    ? trimRegion(layer)
    : displayInk(layer);
}
