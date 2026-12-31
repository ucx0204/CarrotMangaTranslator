import * as paper from "../runtimeSupport/nativeSourcePaper";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import type { PixelRect } from "./maskGeometry";

type Crop = {
  original: Buffer;
  stencil: Uint8Array;
  width: number;
  height: number;
  inkBounds: PixelRect | null;
};
type Colour = [number, number, number];
type Predict = (i: number, mask: Uint8Array) => Colour | undefined;

function colourError(a: Colour, b: Buffer, p: number) {
  return Math.max(...a.map((value, c) => Math.abs(value - b[p * 4 + c])));
}

// Walk along one original row, column or diagonal. Never sample the selected
// lettering, transparent pixels, or the opposite edge of a flattened row.
function donor(
  crop: Crop,
  mask: Uint8Array,
  i: number,
  dx: number,
  dy: number,
  limit: number,
) {
  let x = i % crop.width,
    y = Math.floor(i / crop.width);
  for (let step = 1; step <= limit; step++) {
    x += dx;
    y += dy;
    if (x < 0 || x >= crop.width || y < 0 || y >= crop.height) break;
    const p = y * crop.width + x;
    if (!mask[p] && crop.original[p * 4 + 3] === 255) return { p, step };
  }
}

function repeatPrediction(crop: Crop, dx: number, dy: number): Predict {
  return (i, mask) => {
    const a = donor(crop, mask, i, dx, dy, 4);
    const b = donor(crop, mask, i, -dx, -dy, 4);
    if (!a || !b) return;
    const colour: Colour = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const left = crop.original[4 * a.p + c],
        right = crop.original[4 * b.p + c];
      if (Math.abs(left - right) > 12) return;
      colour[c] = (left + right) / 2;
    }
    return colour;
  };
}

const directions = [
  [1, 0],
  [0, 1],
  [1, 1],
  [-1, 1],
  [2, 1],
  [-2, 1],
  [1, 2],
  [-1, 2],
];
function gradientPrediction(crop: Crop): Predict {
  return (i, mask) => {
    const estimates: Colour[] = [];
    for (const [dx, dy] of directions) {
      const a = donor(crop, mask, i, dx, dy, 96);
      const b = donor(crop, mask, i, -dx, -dy, 96);
      if (!a || !b) continue;
      const span = a.step + b.step;
      const value: Colour = [0, 0, 0];
      for (let c = 0; c < 3; c++)
        value[c] =
          (b.step * crop.original[4 * a.p + c] +
            a.step * crop.original[4 * b.p + c]) /
          span;
      estimates.push(value);
    }
    return agreedGradient(estimates);
  };
}

function agreedGradient(estimates: Colour[]): Colour | undefined {
  if (!estimates.length) return;
  // A single direction crossing a black balloon corner can project a grey
  // ray far into white paper. A genuine linear gradient agrees across axes.
  const median = [0, 1, 2].map((c) => {
    const levels = estimates.map((value) => value[c]).sort((a, b) => a - b);
    const mid = Math.floor(levels.length / 2);
    return (levels[mid] + levels[Math.floor((levels.length - 1) / 2)]) / 2;
  });
  const supported = estimates.filter((value) =>
    value.every((v, c) => Math.abs(v - median[c]) <= 6),
  );
  if (supported.length * 2 <= estimates.length) return;
  return median as Colour;
}

function predictsCollar(
  predict: Predict,
  crop: Crop,
  wide: Uint8Array,
  probes: number[],
  tolerance: number,
) {
  let bad = 0,
    total = 0;
  for (const p of probes) {
    const colour = predict(p, wide);
    if (!colour) return false;
    const error = colourError(colour, crop.original, p);
    total += error;
    if (error > 8 * tolerance && ++bad > 0.04 * probes.length) return false;
    if (total > probes.length * tolerance) return false;
  }
  return true;
}

function fill(crop: Crop, active: number[], predict: Predict) {
  const result = Buffer.from(crop.original);
  let changed = 0;
  for (const p of active) {
    const colour = predict(p, crop.stencil);
    if (!colour) return;
    if (colourError(colour, crop.original, p) > 6) changed++;
    for (let c = 0; c < 3; c++) result[4 * p + c] = Math.round(colour[c]);
  }
  if (changed >= Math.min(8, Math.ceil(active.length / 100))) return result;
}

function predictionBounds({ inkBounds }: Crop) {
  if (!inkBounds || inkBounds.w * inkBounds.h > 240_000) return;
  return inkBounds;
}

export function sampleMaskedBoundary(crop: Crop, radius = 3) {
  const box = predictionBounds(crop);
  if (!box) return;
  const { stencil, width, height } = crop;
  const wide = dilateBinaryMaskDisk(stencil, width, height, radius);
  const native = paper.trySourceSamples(crop, box, wide, radius);
  if (native !== undefined) return native ?? undefined;
  return collectSamples(crop, wide);
}

function collectSamples(crop: Crop, wide: Uint8Array) {
  const active: number[] = [],
    collar: number[] = [];
  for (let p = 0; p < wide.length; p++) {
    if (crop.stencil[p]) {
      if (crop.original[4 * p + 3] !== 255) return;
      active.push(p);
    } else if (wide[p] && crop.original[4 * p + 3] === 255) collar.push(p);
  }
  if (!active.length || active.length > 65_536 || collar.length < 32) return;
  const stride = Math.max(1, Math.ceil(collar.length / 320));
  const probes = collar.filter((_, i) => i % stride === 0);
  return { wide, probes, active, collar };
}

/** Hide a collar of actual artwork and predict it from the remaining samples.
 * Never select or validate a period using pixels from the lettering. */
export function restorePredictableQwenBackground(
  crop: Crop,
  boundary?: ReturnType<typeof sampleMaskedBoundary>,
) {
  if (boundary !== undefined) return restoreSampled(crop, boundary);
  const box = predictionBounds(crop);
  if (!box) return;
  const predicted = paper.trySourceCandidate(crop, box);
  if (predicted !== undefined) return predicted ?? undefined;
  return restoreSampled(crop, sampleMaskedBoundary(crop));
}

function restoreSampled(
  crop: Crop,
  boundary: ReturnType<typeof sampleMaskedBoundary>,
) {
  if (!boundary) return;
  const native = paper.trySourceRepair(crop, boundary);
  if (native !== undefined) return native ?? undefined;
  const { wide, probes, active } = boundary;
  for (const [dx, dy] of directions.slice(0, 2)) {
    const span = dx ? crop.width : crop.height;
    for (
      let period = 2;
      period <= Math.min(128, Math.floor(span / 3));
      period++
    ) {
      const predict = repeatPrediction(crop, dx * period, dy * period);
      if (!predictsCollar(predict, crop, wide, probes, 1.5)) continue;
      const pixels = fill(crop, active, predict);
      if (pixels) return pixels;
    }
  }
  const gradient = gradientPrediction(crop);
  if (predictsCollar(gradient, crop, wide, probes, 5))
    return fill(crop, active, gradient);
}

function besideExposedInk(crop: Crop, p: number) {
  const x = p % crop.width;
  const neighbors = [
    x ? p - 1 : p,
    x + 1 < crop.width ? p + 1 : p,
    p - crop.width,
    p + crop.width,
  ];
  return neighbors.some(
    (q) =>
      q >= 0 &&
      q < crop.stencil.length &&
      !crop.stencil[q] &&
      crop.original[4 * q + 3] === 255 &&
      [0, 1, 2].some(
        (c) =>
          Math.abs(crop.original[4 * p + c] - crop.original[4 * q + c]) >= 24,
      ),
  );
}

/** The prior was computed with these genuine pixels also hidden. Check ink
 * edges separately so a large white margin cannot hide a smeared pen line. */
export function verifiesQwenSubstrate(
  crop: Crop,
  prior: Buffer,
  collar: number[],
) {
  const native = paper.trySourceSubstrate(crop, prior, collar);
  if (native !== undefined) return native;
  let total = 0,
    outliers = 0,
    edges = 0,
    edgeError = 0;
  for (const p of collar) {
    const offset = 4 * p;
    const error = Math.max(
      ...[0, 1, 2].map((c) =>
        Math.abs(prior[offset + c] - crop.original[offset + c]),
      ),
    );
    total += error;
    if (error > 32) outliers++;
    if (besideExposedInk(crop, p)) {
      edges++;
      edgeError += error;
    }
  }
  return (
    collar.length >= 32 &&
    total <= 15 * collar.length &&
    outliers <= collar.length / 6 &&
    edgeError <= 24 * edges
  );
}

export function agreesAcrossMasks(
  first: Buffer,
  second: Buffer,
  active: number[],
) {
  const native = paper.trySourceAgreement(first, second, active);
  if (native !== undefined) return native;
  let difference = 0;
  for (const p of active) {
    const offset = 4 * p;
    difference += Math.max(
      ...[0, 1, 2].map((c) => Math.abs(first[offset + c] - second[offset + c])),
    );
    if (difference > active.length * 16) return false;
  }
  return true;
}

// Compare each patch with the original exposed art around it. RGB channels
// are checked independently so a colour cast with matching luminance is visible.
const patchSize = 16;
function visitPatch(
  crop: Crop,
  x: number,
  y: number,
  margin: number,
  stride: number,
  visit: (p: number) => void,
) {
  const right = Math.min(crop.width, x + patchSize + margin);
  const bottom = Math.min(crop.height, y + patchSize + margin);
  for (let row = Math.max(0, y - margin); row < bottom; row += stride) {
    for (let col = Math.max(0, x - margin); col < right; col += stride) {
      const p = row * crop.width + col;
      if (crop.original[4 * p + 3] === 255) visit(p);
    }
  }
}

// A small pen stroke may move a pixel when the model decodes it. A flat,
// exposed piece of paper changing into shading is stronger evidence of drift.
function flatPixel(crop: Crop, pixels: Buffer, p: number, exposed: boolean) {
  const x = p % crop.width;
  if (
    !x ||
    x + 1 >= crop.width ||
    p < crop.width ||
    p >= pixels.length / 4 - crop.width
  )
    return false;
  for (const q of [p - 1, p + 1, p - crop.width, p + crop.width]) {
    if ((exposed && crop.stencil[q]) || pixels[4 * q + 3] !== 255) return false;
    for (let c = 0; c < 3; c++)
      if (Math.abs(pixels[4 * q + c] - pixels[4 * p + c]) > 18) return false;
  }
  return true;
}

function neutralLevel(pixels: Buffer, p: number) {
  const i = 4 * p;
  const low = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
  const high = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
  return high - low <= 20 ? (low + high) / 2 : undefined;
}

function measurePatch(crop: Crop, pixels: Buffer, x: number, y: number) {
  let samples = 0;
  let paperOrInk = 0,
    knownMidtones = 0,
    flat = 0,
    drift = 0;
  const sums = [0, 0, 0],
    squares = [0, 0, 0],
    delta = [0, 0, 0];
  visitPatch(crop, x, y, 8, 2, (p) => {
    if (crop.stencil[p]) return;
    const level = neutralLevel(crop.original, p);
    if (level !== undefined && (level < 55 || level > 220)) paperOrInk++;
    if (flatPixel(crop, crop.original, p, true)) {
      flat++;
      if (level !== undefined && level >= 55 && level <= 220) knownMidtones++;
      if (
        [0, 1, 2].some(
          (c) => Math.abs(pixels[4 * p + c] - crop.original[4 * p + c]) > 48,
        )
      )
        drift++;
    }
    for (let c = 0; c < 3; c++) {
      const value = crop.original[4 * p + c];
      sums[c] += value;
      squares[c] += value * value;
      delta[c] += pixels[4 * p + c] - value;
    }
    samples++;
  });
  if (samples < 12) return;
  const mean = sums.map((s) => s / samples);
  const tolerance = mean.map(
    (m, c) => 24 + 2.8 * Math.sqrt(Math.max(0, squares[c] / samples - m * m)),
  );
  let selected = 0,
    outliers = 0,
    wash = 0;
  const lineArt =
    paperOrInk >= 0.74 * samples && flat >= 12 && knownMidtones <= 0.025 * flat;
  visitPatch(crop, x, y, 0, 1, (p) => {
    if (!crop.stencil[p]) return;
    selected++;
    if (lineArt) {
      const level = neutralLevel(pixels, p);
      if (
        level !== undefined &&
        level >= 55 &&
        level <= 220 &&
        flatPixel(crop, pixels, p, false)
      )
        wash++;
    }
    if (mean.some((m, c) => Math.abs(pixels[4 * p + c] - m) > tolerance[c]))
      outliers++;
  });
  if (selected)
    return {
      selected,
      outliers,
      flat,
      knownMidtones,
      unsupportedTone: wash >= 0.12 * selected ? wash : 0,
      damagedBank: flat >= 24 && drift > 0.3 * flat,
      shifted: delta.some((d) => Math.abs(d) > samples * 32),
    };
}

export function unsupportedQwenPrediction(crop: Crop, pixels: Buffer) {
  const box = crop.inkBounds;
  if (!box) return false;
  return (
    paper.trySourceEvidence(crop, pixels, box) ??
    rejectPatches(crop, pixels, box)
  );
}
function rejectPatches(crop: Crop, pixels: Buffer, box: PixelRect) {
  let checked = 0,
    outliers = 0,
    unsupportedTone = 0,
    flat = 0,
    knownMidtones = 0,
    damagedBanks = 0,
    patches = 0,
    shifted = 0;
  for (let y = box.y; y < box.y + box.h; y += patchSize) {
    for (let x = box.x; x < box.x + box.w; x += patchSize) {
      const patch = measurePatch(crop, pixels, x, y);
      if (!patch) continue;
      checked += patch.selected;
      outliers += patch.outliers;
      unsupportedTone += patch.unsupportedTone;
      flat += patch.flat;
      knownMidtones += patch.knownMidtones;
      damagedBanks += Number(patch.damagedBank);
      shifted += Number(patch.shifted);
      patches++;
    }
  }
  return (
    !patches ||
    damagedBanks > Math.max(1, 0.4 * patches) ||
    // At a panel boundary a single patch may see only white paper, even
    // though the same lettering also crosses an exposed grey or screened field.
    (unsupportedTone > Math.max(31, 0.075 * checked) &&
      knownMidtones < 0.1 * flat) ||
    (shifted >= 2 && shifted > 0.35 * patches) ||
    (outliers >= 24 && outliers > 0.22 * checked)
  );
}
