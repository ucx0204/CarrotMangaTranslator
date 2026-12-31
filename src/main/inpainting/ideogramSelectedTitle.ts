import { trySelectedTitle } from "../runtimeSupport/nativeCaptions";
import type { measureDisplayLayer } from "./ideogramDisplayInk";
import { displayToneBins, displayTone } from "./ideogramDisplayPalette";
import type { PixelRect } from "./maskGeometry";
import type { FluxPlan } from "./qwenSelectedPlan";
import { measureGlowingRow } from "./ideogramGlowingRow";

type Layer = NonNullable<ReturnType<typeof measureDisplayLayer>>;
type Input = Parameters<typeof measureDisplayLayer>[0];
type Tone = ReturnType<typeof displayTone>;

// A spot colour must cover a substantial part of the selection before
// including any shadows, counters or accents from the same row.
function selectedColours(input: Input, { high, low }: Layer) {
  const saturated = high.map((v, i) => Number(v - low[i] >= 92));
  const bins = displayToneBins(input, saturated);
  const tones: Tone[] = [];
  for (let key = 0; key < bins.length; key++) {
    if (bins[key] >= 0.08 * high.length) tones.push(displayTone(key));
  }
  return tones;
}
function faceMask(
  { bitmap, width }: Input,
  { b, high, low }: Layer,
  tones: Tone[],
) {
  const mask = new Uint8Array(high.length);
  for (let i = 0; i < high.length; i++) {
    if (high[i] - low[i] < 72) continue;
    const p = ((b.y + Math.floor(i / b.w)) * width + b.x + (i % b.w)) * 4;
    for (const [a, g, r] of tones) {
      const err = Math.max(
        Math.abs(bitmap[p] - a),
        Math.abs(bitmap[p + 1] - g),
        Math.abs(bitmap[p + 2] - r),
      );
      if (err < 48) mask[i] = 1;
    }
  }
  return mask;
}
function bandShare(d: Float32Array, lo: number, hi: number, mask: Uint8Array) {
  let count = 0,
    hits = 0;
  for (let i = 0; i < d.length; i++) {
    if (d[i] < lo || d[i] >= hi) continue;
    count++;
    hits += mask[i];
  }
  return count >= 80 ? hits / count : 0;
}
// Require a dense spot-colour panel with a row of separate bright strokes
// beside it. A neighbouring title can extend into the selection from above.
function panelShape({ grid, b }: Layer, face: Uint8Array) {
  const parts = grid.components(face, Math.ceil(0.001 * face.length));
  const [largest] = parts;
  if (!largest || largest.area < 0.08 * face.length) return;
  const { rect: r, area } = largest;
  if (
    r.w < 0.23 * b.w ||
    r.w > 0.75 * b.w ||
    r.h < 0.54 * b.h ||
    area < 0.27 * r.w * r.h
  )
    return;
  if (Math.min(r.x, b.w - r.x - r.w) > 0.12 * b.w) return;
  const letters = parts.filter(
    ({ rect: v }) =>
      v.x >= r.x &&
      v.x + v.w <= r.x + r.w &&
      v.y >= r.y &&
      v.y + v.h <= r.y + r.h,
  );
  if (letters.length < 4) return;
  return r;
}
function isSeparateStroke(r: PixelRect, b: PixelRect, plate: PixelRect) {
  if (r.x === 0 || r.y === 0 || r.x + r.w === b.w || r.y + r.h === b.h)
    return false;
  if (r.w < 5 || r.h < 5) return false;
  // The short side can include fragments of a smaller adjoining caption.
  const right = plate.x + plate.w;
  return plate.x > b.w - right ? r.x + r.w <= plate.x + 8 : r.x >= right - 8;
}

// A light banner can enter the selection by just one row of antialiasing.
// Count the whole edge before treating its pale pixels as exterior artwork.
function preserveBannerEdges(low: Uint8Array, other: Uint8Array, w: number) {
  for (const start of [0, low.length - w]) {
    const band = low.subarray(start, start + w);
    const pale = band.reduce((n, v) => n + Number(v >= 96), 0);
    if (pale < 0.4 * w) continue;
    for (let x = 0; x < w; x++) if (band[x] >= 96) other[start + x] = 1;
  }
}
function separateHighlights({ grid, b, low }: Layer, plate: PixelRect) {
  const bright = low.map((v) => Number(v > 145));
  const target = new Uint8Array(low.length),
    other = new Uint8Array(low.length);
  let count = 0;
  for (const { rect: r, data } of grid.components(bright, 12)) {
    const ink = isSeparateStroke(r, b, plate);
    if (ink) count++;
    const dst = ink ? target : other;
    for (let i = 0; i < data.length; i++) {
      if (data[i]) dst[(r.y + Math.floor(i / r.w)) * b.w + r.x + (i % r.w)] = 1;
    }
  }
  if (count < 3 || target.reduce((n, v) => n + v, 0) < 0.025 * low.length)
    return;
  preserveBannerEdges(low, other, b.w);
  return { glow: grid.distance(target), outside: grid.distance(other) };
}
function castsColour({ high, low }: Layer, glow: Float32Array) {
  const chrom = high.map((v, i) => Number(v - low[i] > 52 && v < 210));
  return bandShare(glow, 3, 8, chrom) >= 0.27;
}

// Keep the three-pixel print rim at a step, then search each side separately.
function panelEdge(
  ends: Int32Array,
  i: number,
  reach: number,
  step: number,
  side: 0 | 1,
) {
  let edge = ends[2 * i + side];
  for (let k = -3; k <= reach; k++) {
    const j = i + k * step;
    if (j < 0 || 2 * j >= ends.length) continue;
    const value = ends[2 * j + side];
    edge = side ? Math.max(edge, value) : Math.min(edge, value);
  }
  return edge;
}
function paintedPanel(layer: Layer, face: Uint8Array, plate: PixelRect) {
  const { w } = layer.b;
  const result = new Uint8Array(face.length);
  const reach = Math.max(8, Math.round(0.18 * plate.h));
  const x0 = plate.x,
    x1 = plate.x + plate.w;
  const ends = new Int32Array(2 * plate.w);
  for (let i = 0; i < plate.w; i++) {
    let top = plate.y + plate.h,
      bottom = plate.y - 1;
    for (let y = plate.y; y < plate.y + plate.h; y++) {
      if (!face[y * w + x0 + i]) continue;
      top = Math.min(y, top);
      bottom = y;
    }
    ends[2 * i] = top;
    ends[2 * i + 1] = bottom;
  }
  // Reverse lettering can cut through a whole edge of the coloured stock.
  // Bridge a notch only where the printed edge resumes on the other side.
  const bleed = Math.max(2, Math.round(0.028 * plate.h));
  let good = 0,
    last = -1;
  for (let x = x0; x < x1; x++) {
    const i = x - x0;
    const top = Math.max(
      panelEdge(ends, i, reach, -1, 0),
      panelEdge(ends, i, reach, 1, 0),
    );
    const bottom = Math.min(
      panelEdge(ends, i, reach, -1, 1),
      panelEdge(ends, i, reach, 1, 1),
    );
    if (bottom - top < plate.h * 0.3) return;
    if (Math.abs(top - last) < 2) good++;
    last = top;
    const limit = Math.min(layer.b.h - 1, bottom + bleed);
    for (let y = top; y <= limit; y++) result[y * w + x] = 1;
  }
  if (good >= 0.82 * plate.w) return result;
}

function darkTitle(layer: Layer, face: Uint8Array) {
  const { grid, b, high, low } = layer;
  if (high.reduce((n, v) => n + Number(v < 86), 0) < 0.28 * high.length) return;
  const plate = panelShape(layer, face);
  if (!plate) return;
  const marks = separateHighlights(layer, plate);
  if (!marks || !castsColour(layer, marks.glow)) return;
  const panel = paintedPanel(layer, face, plate);
  if (!panel) return;
  const panelDistance = grid.distance(panel);
  const radius = Math.min(32, Math.max(10, Math.round(b.h / 7)));
  const halo = grid.distance(
    high.map((v, i) =>
      Number(marks.glow[i] < radius && v - low[i] > 55 && v > 82),
    ),
  );
  // Close narrow gaps where the coloured light meets the panel. Exclude
  // exterior lettering *after* closing to keep its original cut line intact.
  const join = Math.round(0.38 * radius);
  const shoulders = panelDistance.map((d, i) =>
    Math.min(d - 3, marks.glow[i] - radius, halo[i] - 0.45 * radius),
  );
  const edge = grid.distance(
    Uint8Array.from(shoulders, (d) => Number(d > join)),
  );
  return panel.map((on, i) => {
    if (marks.outside[i] === 0) return 0;
    if (on) return 1;
    if (marks.outside[i] <= 1) return 0;
    if (panelDistance[i] <= 3) {
      if (i >= plate.y * b.w) return 1;
      return Number(i >= (plate.y - 1) * b.w && marks.outside[i] > 2 * radius);
    }
    if (marks.outside[i] <= 7) return 0;
    return Number(
      shoulders[i] <= 0 || (edge[i] > join && marks.glow[i] <= 2 * radius),
    );
  });
}
type Component = ReturnType<Layer["grid"]["components"]>[number];
function componentTone(
  { bitmap, width }: Input,
  { b, high, low }: Layer,
  { rect: r, data, area }: Component,
) {
  const totals = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const y = r.y + Math.floor(i / r.w),
      x = r.x + (i % r.w),
      k = y * b.w + x;
    if (high[k] - low[k] <= 18 || high[k] >= 210) continue;
    const p = 4 * ((y + b.y) * width + b.x + x);
    for (let c = 0; c < 3; c++) totals[c] += bitmap[p + c];
    n++;
  }
  if (n < 0.5 * area) return;
  if (Math.max(...totals) - Math.min(...totals) < 0.1 * 255 * n) return;
  return totals.indexOf(Math.max(...totals));
}
function printedParts(input: Input, layer: Layer) {
  const { b, low, grid } = layer;
  const parts: Component[] = [];
  let channel: number | undefined;
  for (const item of grid.components(
    low.map((v) => Number(v < 205)),
    Math.ceil(0.002 * low.length),
  )) {
    const { rect: r } = item;
    if (Math.min(r.x, r.y, b.w - r.x - r.w, b.h - r.y - r.h) < 2) continue;
    const c = componentTone(input, layer, item);
    if (c === undefined) continue;
    channel ??= c;
    if (channel !== c) return;
    parts.push(item);
  }
  if (parts.length >= 4 && parts.length <= 24) return parts;
}
// Accents may float directly above or below a printed stroke. Require a
// matching column and a narrow gap before extending the row to a small mark.
function alignedMark(r: PixelRect, anchors: Component[], h: number) {
  return anchors.some(({ rect: t }) => {
    const shared = Math.min(r.x + r.w, t.x + t.w) - Math.max(r.x, t.x);
    const gap = Math.max(t.y - r.y - r.h, r.y - t.y - t.h);
    return shared >= 0.33 * Math.min(r.w, t.w) && gap <= 0.14 * h;
  });
}
function anchorRow(parts: Component[], b: PixelRect) {
  const anchors = parts.filter(
    ({ rect: r, area }) =>
      r.h >= 0.33 * b.h && r.w >= 0.06 * b.w && area < 0.8 * r.w * r.h,
  );
  if (anchors.length < 3) return false;
  const left = Math.min(...anchors.map(({ rect: r }) => r.x));
  const right = Math.max(...anchors.map(({ rect: r }) => r.x + r.w));
  if (right - left < 0.78 * b.w) return false;
  return parts.every(({ rect: r }) => alignedMark(r, anchors, b.h));
}
// A white keyline must be followed by a return to the illustration. Keep a
// second rim of light backing for the join without taking dark ink or trim.
function keylineRadius(d: Float32Array, low: Uint8Array) {
  const paper = low.map((v) => Number(v > 232));
  const inner = Math.max(
    bandShare(d, 1.1, 3, paper),
    bandShare(d, 2.5, 4.5, paper),
  );
  if (inner < 0.92) return;
  for (let r = 3; r <= 8; r++) {
    if (bandShare(d, r, r + 1, paper) > 0.67) continue;
    if (bandShare(d, r + 1, r + 4, paper) < 0.74) return 2 * r + 1;
  }
}
function keylineRow(input: Input, layer: Layer) {
  const { b, low, grid } = layer;
  const parts = printedParts(input, layer);
  if (!parts) return;
  if (!anchorRow(parts, b)) return;
  const area = parts.reduce((n, p) => n + p.area, 0);
  if (area < 0.1 * low.length || area > 0.42 * low.length) return;
  const core = new Uint8Array(low.length);
  for (const { rect: r, data } of parts) {
    for (let i = 0; i < data.length; i++) {
      if (data[i])
        core[(r.y + Math.floor(i / r.w)) * b.w + r.x + (i % r.w)] = 1;
    }
  }
  const d = grid.distance(core);
  const radius = keylineRadius(d, low);
  if (!radius) return;
  return low.map((v, i) =>
    Number(
      d[i] < 1.6 || (d[i] <= radius && v > 116 && layer.high[i] - v <= 96),
    ),
  );
}

function clip(data: Uint8Array, b: PixelRect, owned: PixelRect) {
  const left = Math.max(0, Math.min(b.w, owned.x - b.x));
  const right = Math.max(left, Math.min(b.w, owned.x + owned.w - b.x));
  for (let y = 0; y < b.h; y++) {
    const offset = y * b.w;
    if (y + b.y < owned.y || y + b.y >= owned.y + owned.h) {
      data.fill(0, offset, offset + b.w);
      continue;
    }
    data.fill(0, offset, offset + left);
    data.fill(0, offset + right, offset + b.w);
  }
  return { bounds: b, data };
}
function illuminatedInk(input: Input, layer: Layer) {
  if (layer.high.length < 60000) return;
  const tones = selectedColours(input, layer);
  if (tones.length !== 2) return;
  const [a, b] = tones;
  const brightest = (c: Tone) => c.indexOf(Math.max(...c));
  if (
    brightest(a) !== brightest(b) ||
    !a.some((v, i) => Math.abs(v - b[i]) >= 64)
  )
    return;
  const face = faceMask(input, layer, tones);
  const d = layer.grid.distance(face);
  const paper = layer.low.map((v) => Number(v > 210));
  const inner = bandShare(d, 2, 5, paper);
  if (inner < 0.78 || bandShare(d, 18, 24, paper) > inner - 0.28) return;
  const row = measureGlowingRow(layer, face, d);
  if (!row) return;
  return { data: row, face };
}
function glowingTitle(input: Input, layer: Layer, owned: PixelRect) {
  const native = trySelectedTitle(input.bitmap, input.width, layer, "glow");
  const row = native === undefined ? illuminatedInk(input, layer) : native;
  if (!row) return;
  const { face } = row;
  const owner = clip(row.data, layer.b, owned);
  // Keep the model centred on the detected type. The measured row also
  // owns pale accents and the glow omitted by the original detection.
  const modelCore = owner.data.map((v, i) => (v ? layer.selected[i] : 0));
  if (modelCore.some(Boolean)) return { ...owner, modelCore, face };
}
function titleInk(input: Input, layer: Layer, keyline: boolean) {
  const native = trySelectedTitle(
    input.bitmap,
    input.width,
    layer,
    keyline ? "keyline" : "dark",
  );
  if (native !== undefined) return native?.data;
  if (keyline) return keylineRow(input, layer);
  const tones = selectedColours(input, layer);
  if (tones.length === 1)
    return darkTitle(layer, faceMask(input, layer, tones));
}

function isTitleSelection(input: Input, { b, high }: Layer) {
  return (
    input.block.bboxSpace === "normalized_1000" &&
    !!input.block.sourceText.trim() &&
    input.width === input.page.width &&
    input.height === input.page.height &&
    high.length <= 420000 &&
    b.w >= 1.15 * b.h &&
    b.w >= 0.32 * input.width
  );
}
export function measureSelectedTitle(
  input: Input,
  plan: FluxPlan,
  layer: Layer,
  owned: PixelRect,
  keyline?: boolean,
):
  | (ReturnType<typeof clip> & { modelCore?: Uint8Array; face?: Uint8Array })
  | undefined {
  if (!isTitleSelection(input, layer)) return;
  const { b, white } = layer;
  if (plan.usesTypographySegmentation && white >= 0.16)
    return glowingTitle(input, layer, owned);
  let data: Uint8Array | undefined;
  if (keyline && white >= 0.16) data = titleInk(input, layer, true);
  else if (!keyline && plan.modelMask === input.regionMask && white < 0.12)
    data = titleInk(input, layer, false);
  if (!data) return;
  const mask = clip(data, b, owned);
  if (mask.data.some(Boolean)) return mask;
}
