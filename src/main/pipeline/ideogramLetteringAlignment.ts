import { tryAlignInk, tryFollowInk } from "../runtimeSupport/nativeLettering";
import type { PNG } from "pngjs";
import { alpha } from "./ideogramLetteringPixels";
import { visitLetteringCounters } from "./ideogramLetteringStroke";

type Raster = { w: number; h: number };
type Grid = Raster & { step: number };
type Plane = Float32Array | Uint8Array;

export function sampleLetteringPlane(
  values: Plane,
  { w, h }: Raster,
  x: number,
  y: number,
) {
  if (x < 0 || x >= w - 1 || y < 0 || y >= h - 1) return 0;
  const ax = Math.floor(x),
    ay = Math.floor(y),
    p = ay * w + ax;
  const fx = x - ax,
    fy = y - ay;
  return (
    (values[p] * (1 - fx) + values[p + 1] * fx) * (1 - fy) +
    (values[p + w] * (1 - fx) + values[p + w + 1] * fx) * fy
  );
}

function blur(values: Float32Array, grid: Grid, times: number) {
  const { w, h } = grid;
  for (let pass = 0; pass < times; pass++) {
    for (let y = 0; y < h; y++) {
      let before = 0;
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x,
          p = values[i];
        values[i] = (before + p * 2 + values[i + 1]) * 0.25;
        before = p;
      }
    }
    for (let x = 0; x < w; x++) {
      let before = 0;
      for (let y = 1; y < h - 1; y++) {
        const i = y * w + x,
          p = values[i];
        values[i] = (before + p * 2 + values[i + w]) * 0.25;
        before = p;
      }
    }
  }
  return values;
}

function downsample(ink: Uint8Array, width: number, grid: Grid) {
  const { w, h, step } = grid;
  const table = new Float32Array(w * h);
  for (let i = 0; i < ink.length; i++) {
    const row = Math.floor(i / width / step),
      col = Math.floor((i % width) / step);
    table[row * w + col] += ink[i];
  }
  const area = 255 * step * step;
  for (let i = 0; i < table.length; i++) table[i] /= area;
  return table;
}

// Estimate width from ink per run in both directions. Avoid unrelated glyphs,
// near-identical strokes and small text where a one-pixel bridge is ambiguous.
function overlap(guideMask: Uint8Array, modelMask: Uint8Array, width: number) {
  let count = 0,
    drawn = 0,
    common = 0,
    starts = 0;
  for (let i = 0; i < guideMask.length; i++) {
    if (modelMask[i] >= 128) drawn++;
    if (guideMask[i] < 128) continue;
    count++;
    if (modelMask[i] >= 128) common++;
    if (guideMask[i - 1] < 128) starts++;
    if (guideMask[i - width] < 128) starts++;
  }
  const stroke = count / Math.max(1, starts);
  if (
    stroke < 5.5 ||
    drawn < 0.6 * count ||
    common < 0.5 * count ||
    common < 0.67 * drawn ||
    common > 0.87 * count
  )
    return;
  return {
    stroke,
    ratio: drawn / count,
    drawn,
    step: Math.max(2, Math.round(stroke / 3.6)),
  };
}

type Flow = { dx: Float32Array; dy: Float32Array };
// Fit a smooth local offset to the actual contours. Coarse passes account
// for placement differences, fine passes follow the generated stroke endings.
function displacement(grid: Grid, guide: Float32Array, model: Float32Array) {
  const { w, h } = grid;
  const dx = new Float32Array(w * h),
    dy = new Float32Array(w * h);
  const u = new Float32Array(w * h),
    v = new Float32Array(w * h);
  const coarse = blur(guide.slice(), grid, 3);
  const target = blur(model.slice(), grid, 3);
  for (let pass = 0; pass < 6; pass++) {
    const g = pass < 4 ? coarse : guide,
      m = pass < 4 ? target : model;
    const rate = pass < 4 ? 1.5 : 1.05;
    for (let y = 1; y < h - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x,
          s = x + dx[i],
          t = y + dy[i];
        const residual = m[i] - sampleLetteringPlane(g, grid, s, t);
        const vx =
          (sampleLetteringPlane(g, grid, s + 1, t) -
            sampleLetteringPlane(g, grid, s - 1, t)) *
          0.5;
        const vy =
          (sampleLetteringPlane(g, grid, s, t + 1) -
            sampleLetteringPlane(g, grid, s, t - 1)) *
          0.5;
        const k =
          residual /
          (vx * vx + vy * vy + (residual * residual) / (rate * rate) + 0.003);
        u[i] = k * vx;
        v[i] = k * vy;
      }
    blur(u, grid, 7);
    blur(v, grid, 7);
    for (let i = 0; i < dx.length; i++) {
      dx[i] += u[i];
      dy[i] += v[i];
    }
    blur(dx, grid, 1);
    blur(dy, grid, 1);
  }
  return { dx: blur(dx, grid, 2), dy: blur(dy, grid, 2) };
}

function project(
  guideMask: Uint8Array,
  size: Raster,
  grid: Grid,
  { dx, dy }: Flow,
) {
  const warped = new Uint8Array(guideMask.length);
  const step = grid.step;
  for (let y = 2; y < size.h - 2; y++)
    for (let x = 2; x < size.w - 2; x++) {
      const u = (x + 0.5) / step - 0.5,
        v = (y + 0.5) / step - 0.5;
      const px = x + step * sampleLetteringPlane(dx, grid, u, v),
        py = y + step * sampleLetteringPlane(dy, grid, u, v);
      warped[y * size.w + x] = Math.round(
        sampleLetteringPlane(guideMask, size, px, py),
      );
    }
  return warped;
}

function pockets(
  source: Uint8Array,
  w: number,
  stroke: number,
  fn: (p: Uint32Array, n: number) => void,
) {
  // A short antialiased gap can be functionally closed. Use a four-neighbor
  // dilation, capped independently of the model resolution. Two binary buffers
  // bound memory even on very heavy strokes.
  let marked = source.map((v) => (v >= 128 ? 1 : 0)),
    scratch = marked.slice();
  const radius = Math.min(6, Math.round(stroke / 8));
  for (let pass = 0; pass < radius; pass++) {
    for (let i = w; i < marked.length - w; i++) {
      if (i % w === 0 || i % w === w - 1) continue;
      scratch[i] =
        marked[i] |
        marked[i - w] |
        marked[i + w] |
        marked[i - 1] |
        marked[i + 1];
    }
    const previous = marked;
    marked = scratch;
    scratch = previous;
  }
  visitLetteringCounters(marked, w, fn);
}

function closure(
  pixels: Uint32Array,
  n: number,
  known: Uint8Array,
  guide: Uint8Array,
  width: number,
  stroke: number,
) {
  if (n < 1.5 * stroke * stroke || n > 12 * stroke * stroke) return;
  let left = width,
    right = 0,
    top = guide.length,
    bottom = 0,
    missing = 0;
  for (let i = 0; i < n; i++) {
    const p = pixels[i];
    // Even a tiny intersection can be a legitimate aperture on a bold glyph.
    if (known[p]) return;
    if (guide[p] >= 128) missing++;
    const x = p % width,
      y = Math.floor(p / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  const compact = n / ((1 + right - left) * (1 + bottom - top));
  const crossbar = compact > 0.5 && missing > n / 3;
  const slit =
    right - left > 4 * stroke && right - left > 2.5 * (bottom - top + 1);
  if (!crossbar && !slit) return;
  return { left, right, top, bottom, crossbar };
}

// Look for a newly sealed, elongated gap or a lost crossbar. A guide
// counter at the same location is evidence to leave this region alone.
function regions(
  guideMask: Uint8Array,
  modelMask: Uint8Array,
  width: number,
  grid: Grid,
  stroke: number,
) {
  const known = new Uint8Array(guideMask.length),
    centers = new Uint8Array(grid.w * grid.h);
  const { step } = grid;
  let found = false;
  pockets(guideMask, width, stroke, (p, n) => {
    for (let i = 0; i < n; i++) known[p[i]] = 1;
  });
  pockets(modelMask, width, stroke, (p, n) => {
    const box = closure(p, n, known, guideMask, width, stroke);
    if (!box) return;
    const { left, right, top, bottom, crossbar } = box;
    // Leave adjacent letters alone. A missing crossbar may also displace
    // the final consonant underneath it, so include more vertical context.
    const r = Math.round((stroke * (crossbar ? 6 : 2)) / step);
    const x0 = Math.max(0, Math.floor(left / step) - 8);
    const x1 = Math.min(grid.w, Math.ceil((right + 1) / step) + 8);
    const y0 = Math.max(0, Math.floor(top / step) - r);
    const y1 = Math.min(grid.h, Math.ceil((bottom + 1) / step) + r);
    for (let y = y0; y < y1; y++)
      centers.fill(1, y * grid.w + x0, y * grid.w + x1);
    found = true;
  });
  if (!found) return;
  return blur(Float32Array.from(centers), grid, 7);
}

// Approximate the relative pen pressure, feather only the repair boundary,
// and roll back the whole edit if it would redraw much of the model ink.
function rebalance(
  warped: Uint8Array,
  modelMask: Uint8Array,
  size: Raster,
  grid: Grid,
  weights: Float32Array,
  coverage: number,
) {
  const lighter = warped.slice();
  const w = size.w;
  const trim = Math.min(0.8, Math.max(0, (1 - coverage) * 1.9));
  for (let i = w; i < warped.length - w; i++) {
    const candidate = Math.min(
      warped[i],
      warped[i - 1],
      warped[i + 1],
      warped[i - w],
      warped[i + w],
    );
    lighter[i] = Math.round(warped[i] * (1 - trim) + candidate * trim);
  }

  let changed = 0;
  const step = grid.step;
  for (let y = 0; y < size.h; y++)
    for (let x = 0; x < size.w; x++) {
      const i = y * size.w + x;
      const q = sampleLetteringPlane(
        weights,
        grid,
        (x + 0.5) / step - 0.5,
        (y + 0.5) / step - 0.5,
      );
      const f = Math.min(1, Math.max(0, (q - 0.1) / 0.8));
      const opacity = lighter[i] * f + (1 - f) * modelMask[i];
      const sharp = (opacity - 127.5) * (1 + 4 * f * (1 - f)) + 127.5;
      warped[i] = Math.round(Math.max(0, Math.min(255, sharp)));
      changed += Math.abs(warped[i] - modelMask[i]);
    }
  return changed / 255;
}

function modelInk({ data }: PNG, mask: Uint8Array) {
  let r = 0,
    g = 0,
    b = 0,
    n = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] < 235) continue;
    const p = 4 * i;
    if (
      Math.max(data[p], data[p + 1], data[p + 2]) -
        Math.min(data[p], data[p + 1], data[p + 2]) >
      60
    )
      return;
    n++;
    r += data[p];
    g += data[p + 1];
    b += data[p + 2];
  }
  if (n) return [r / n, g / n, b / n];
}

function composite(
  data: Buffer,
  guideMask: Uint8Array,
  modelMask: Uint8Array,
  warped: Uint8Array,
  ink: number[],
) {
  for (let i = 0; i < modelMask.length; i++) {
    const p = i * 4;
    const value = Math.min(warped[i], Math.max(guideMask[i], modelMask[i]));
    if (value === modelMask[i]) continue;
    if (!value) data.fill(0, p, p + 4);
    else if (value > modelMask[i]) {
      const share = modelMask[i] / value;
      for (let k = 0; k < 3; k++)
        data[p + k] = Math.round(data[p + k] * share + ink[k] * (1 - share));
    }
    data[p + 3] = value;
  }
}

/** Open a likely spurious closure on a plain Hangul layer. Only touch pixels supported
 * by this model output or its exact position guide. No replacement on failure. */
export function alignLetteringStrokes(
  guide: PNG,
  layer: PNG,
  contrast: number,
) {
  const { width, height, data } = layer;
  if (tryAlignInk(guide.data, data, width, height, contrast)) return;
  const size = { w: width, h: height };
  const modelMask = alpha(layer);
  const guideMask = new Uint8Array(modelMask.length);
  for (let i = 0; i < modelMask.length; i++)
    guideMask[i] = Math.min(
      255,
      Math.round(((255 - guide.data[4 * i]) * 255) / contrast),
    );
  const fit = overlap(guideMask, modelMask, width);
  if (!fit) return;
  const { drawn, step } = fit;
  const grid = {
    w: Math.ceil(width / step),
    h: Math.ceil(height / step),
    step,
  };
  const weights = regions(guideMask, modelMask, width, grid, fit.stroke);
  if (!weights) return;
  const ink = modelInk(layer, modelMask);
  if (!ink) return;
  const flow = displacement(
    grid,
    downsample(guideMask, width, grid),
    downsample(modelMask, width, grid),
  );
  const warped = project(guideMask, size, grid, flow);
  // At most one tenth of the original opaque ink area can change.
  const amount = rebalance(warped, modelMask, size, grid, weights, fit.ratio);
  if (amount > 0.1 * drawn) return;
  composite(data, guideMask, modelMask, warped, ink);
}

// Fit the entire checked stroke, including its holes. Keep offsets smooth
// over several pen widths so that one stray mark cannot drag a single tip.
export function followLetteringInk(
  guide: Uint8Array,
  ink: Uint8Array,
  w: number,
  stroke: number,
) {
  const native = tryFollowInk(guide, ink, w, stroke);
  if (native) return native;
  const h = ink.length / w;
  const step = Math.max(
    2,
    Math.round(Math.min(Math.min(w, h) / 46, stroke * 0.39)),
  );
  const grid = { w: Math.ceil(w / step), h: Math.ceil(h / step), step };
  const flow = displacement(
    grid,
    downsample(guide, w, grid),
    downsample(ink, w, grid),
  );
  return project(guide, { w, h }, grid, flow);
}
