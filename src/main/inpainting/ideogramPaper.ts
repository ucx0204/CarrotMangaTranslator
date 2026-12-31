import {
  tryPaintPrediction,
  tryPaperCalibration,
  trySolidStock,
} from "../runtimeSupport/nativeEdgeTone";
import { type Ink as Crop, inkMargin } from "./ideogramInk";
import {
  restorePredictableQwenBackground,
  sampleMaskedBoundary,
} from "./qwenSourceContinuation";
import { transferScreen, screenLuma } from "./ideogramScreen";
import { restorePaperTone } from "./ideogramSurface";
import { matchInpaintEdgeTone } from "./inpaintEdgeTone";
function isolated({ width, height, stencil }: Crop, i: number) {
  const x = i % width,
    y = Math.floor(i / width);
  if (x < 3 || x >= width - 3 || y < 3 || y >= height - 3) return false;
  return (
    stencil[i] &&
    stencil[i - 3] &&
    stencil[i + 3] &&
    stencil[i - 3 * width] &&
    stencil[i + 3 * width]
  );
}

function stroke(original: Buffer, p: number, inverse: boolean) {
  const low = Math.min(original[p], original[p + 1], original[p + 2]);
  const high = Math.max(original[p], original[p + 1], original[p + 2]);
  if (high - low > 28) return;
  for (let c = 0; c < 3; c++)
    if (inverse ? original[p + c] < original[c] : original[p + c] > original[c])
      return;
  return inverse ? low > 172 : high < 84;
}

function inkCoverage(crop: Crop, paper: number, inverse: boolean) {
  const { original, stencil } = crop;
  let active = 0,
    ink = 0,
    hi = 0;
  for (let i = 0; i < stencil.length; i++) {
    const p = 4 * i;
    if (original[p + 3] !== 255) return;
    if (stencil[i]) active++;
    if (original.readUInt32LE(p) === paper) continue;
    if (!isolated(crop, i)) return;
    const solid = stroke(original, p, inverse);
    if (solid === undefined) return;
    hi += Number(solid);
    ink++;
  }
  return { active, ink, hi };
}

// Broad single-colour paper with a clear margin and only one polarity of ink.
export function restoreSolidPaper(crop: Crop) {
  const native = trySolidStock(crop);
  if (native !== undefined) return native ?? undefined;
  const { original, stencil } = crop;
  const inverse = Math.max(original[0], original[1], original[2]) <= 90;
  if (
    stencil[0] ||
    (!inverse && Math.min(original[0], original[1], original[2]) < 196)
  )
    return;
  const area = inkCoverage(crop, original.readUInt32LE(0), inverse);
  if (!area) return;
  const { active, ink, hi } = area;
  if (
    active < 65536 ||
    active > 0.86 * stencil.length ||
    ink < 0.025 * active ||
    ink > 0.45 * active ||
    hi < 0.66 * ink
  )
    return;
  return Buffer.alloc(original.length, original.subarray(0, 4));
}
// Infer a repeating field using only source pixels *outside* the owner selection.
// Even a supported repeat is ignored unless the model agrees over the entire crop.
const read = (buf: Buffer, p: number) => buf.readUInt32LE(p * 4);
function countShift(crop: Crop, axis: number, step: number, stride = 1) {
  const { width: w, height: h, original: src, stencil: mask } = crop;
  const offset = axis ? step * w : step;
  let total = 0,
    bad = 0;
  for (let i = offset; i < mask.length; i += stride) {
    if (!axis && i % w < step) continue;
    if (mask[i] || mask[i - offset]) continue;
    total++;
    if (read(src, i) !== read(src, i - offset)) bad++;
    if (bad > 36 && bad > 0.04 * total) return;
  }
  if (total < Math.max(128, (0.06 * w * h) / stride)) return;
  return bad / total;
}
function infer(crop: Crop) {
  let best = Infinity,
    result;
  for (const axis of [1, 0]) {
    const span = axis ? crop.height : crop.width;
    for (let step = 2; step <= Math.min(128, Math.floor(span / 4)); step++) {
      const cost = 0.00004 * step;
      if (cost >= best) break;
      const quick = countShift(crop, axis, step, 17);
      if (quick === undefined || quick > 0.009) continue;
      const bad = countShift(crop, axis, step);
      if (bad !== undefined && bad < 0.004 && bad + cost < best) {
        best = bad + cost;
        result = { axis, step, bad };
      }
    }
  }
  return result;
}
function delta(decoded: Buffer, p: number, c: number) {
  const i = p * 4;
  return Math.max(
    Math.abs(decoded[i] - (c & 255)),
    Math.abs(decoded[i + 1] - ((c >>> 8) & 255)),
    Math.abs(decoded[i + 2] - ((c >>> 16) & 255)),
  );
}
function twoColorPalette({ original: src, stencil: mask }: Crop) {
  const palette = new Map<number, number>();
  let visible = 0;
  for (let i = 0; i < mask.length; i++) {
    if (src[4 * i + 3] !== 255) return;
    if (mask[i]) continue;
    visible++;
    const c = read(src, i);
    palette.set(c, 1 + (palette.get(c) || 0));
    if (palette.size > 2) return;
  }
  if (
    visible < Math.max(4096, 0.15 * mask.length) ||
    [...palette.values()].some((v) => v < visible * 0.012)
  )
    return;
  return palette;
}
function sampleRepeat(crop: Crop, decoded: Buffer) {
  const { original: src, stencil: mask, width: w, height: h } = crop;
  const palette = twoColorPalette(crop);
  if (!palette) return;
  const shift = palette.size === 2 ? infer(crop) : null;
  if (palette.size === 2 && !shift) return;
  const { axis, step } = shift || { axis: 0, step: 1, bad: 0 };
  const offset = axis ? step * w : step;
  const span = axis ? h : w;
  const donor = (p: number, sign: number) => {
    const start = axis ? Math.floor(p / w) : p % w;
    for (let k = start + sign * step; k >= 0 && k < span; k += sign * step) {
      p += sign * offset;
      if (!mask[p]) return read(src, p);
    }
  };
  const sole = [...palette.keys()][0];
  return (i: number) => {
    if (!shift) return sole;
    const shown = read(src, i);
    if (palette.has(shown)) return shown;
    const lo = donor(i, -1),
      hi = donor(i, 1);
    if (lo === hi) return lo;
    if (lo !== undefined && hi !== undefined) return;
    const side = lo ?? hi;
    if (side !== undefined && delta(decoded, i, side) < 52) return side;
  };
}
function restore(crop: Crop, decoded: Buffer, pixels: Buffer) {
  const mask = crop.stencil;
  const sample = sampleRepeat(crop, decoded);
  if (!sample) return false;
  let selected = 0,
    predicted = 0,
    residual = 0,
    miss = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    selected++;
    const c = sample(i);
    if (c === undefined) {
      pixels[4 * i + 3] = 0;
      continue;
    }
    const diff = delta(decoded, i, c);
    if (diff >= 56) miss++;
    predicted++;
    residual += diff;
    pixels.writeUInt32LE(c, 4 * i);
  }
  if (
    !selected ||
    predicted < 0.93 * selected ||
    residual > 14 * predicted ||
    miss > 0.025 * predicted
  ) {
    crop.original.copy(pixels);
    return false;
  }
  return true;
}
// Fit only against known, unselected source pixels. Generated pixels supply hidden line geometry.
function median(hist: Uint32Array, minimum: number) {
  let n = 0;
  for (const v of hist) n += v;
  if (n < minimum) return undefined;
  let target = Math.ceil(n / 2);
  for (let i = 0; i < hist.length; i++) {
    target -= hist[i];
    if (target <= 0) return i;
  }
}
function colorCorrection(
  { original: src, stencil: mask }: Crop,
  decoded: Buffer,
) {
  const correction = Array.from({ length: 3 }, () => new Uint32Array(65));
  let grey = true,
    visible = 0,
    valid = 0;
  for (let i = 0; i < mask.length; i++) {
    const p = i * 4;
    if (mask[i] || src[p + 3] !== 255) continue;
    if (src[p] !== src[p + 1] || src[p + 1] !== src[p + 2]) grey = false;
    visible++;
    if (delta(decoded, i, read(src, i)) > 32) continue;
    valid++;
    for (let c = 0; c < 3; c++)
      correction[c][src[p + c] - decoded[p + c] + 32]++;
  }
  const offsets = correction.map((hist) => {
    const center = median(hist, Math.max(128, 0.6 * visible));
    if (center === undefined || Math.abs(center - 32) > 24) return 0;
    let stable = 0;
    for (let i = Math.max(0, center - 6); i <= Math.min(64, center + 6); i++)
      stable += hist[i];
    return stable >= 0.65 * valid ? center - 32 : 0;
  });
  return { grey, checkScreen: grey && visible > 4000, offsets };
}

// Only a substantial coloured foreground with exposed pale ink can be a
// keylined effect. Keep the repeat and monochrome paper paths independent.
function colouredPrint({ original, stencil }: Crop) {
  let marked = 0,
    colour = 0,
    light = 0;
  for (let i = 0; i < stencil.length; i++) {
    if (!stencil[i]) continue;
    const p = 4 * i;
    const low = Math.min(original[p], original[p + 1], original[p + 2]);
    const high = Math.max(original[p], original[p + 1], original[p + 2]);
    marked++;
    if (high - low > 50) colour++;
    if (low > 200) light++;
  }
  return colour > 0.16 * marked && light > 0.08 * marked;
}

function fillPrediction(
  crop: Crop,
  pixels: Buffer,
  decoded: Buffer,
  repeat: boolean,
  { grey, offsets }: ReturnType<typeof colorCorrection>,
) {
  const { stencil: mask } = crop;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const p = 4 * i;
    if (repeat && pixels[p + 3]) continue;
    for (let c = 0; c < 3; c++)
      pixels[p + c] = Math.min(255, Math.max(0, decoded[p + c] + offsets[c]));
    if (grey) pixels.fill(screenLuma(pixels, p), p, p + 3);
    pixels[p + 3] = 255;
  }
}

function preparePaper(crop: Crop, decoded: Buffer, pixels: Buffer) {
  const native = tryPaperCalibration(crop, decoded, pixels);
  if (native) return native;
  const correction = colorCorrection(crop, decoded);
  const repeat = restore(crop, decoded, pixels);
  if (repeat) fillPrediction(crop, pixels, decoded, true, correction);
  return { ...correction, repeat, coloured: undefined };
}

function fitPaint(
  crop: Crop,
  { grey, coloured }: ReturnType<typeof preparePaper>,
  softComposite = false,
) {
  return softComposite || (!grey && (coloured ?? colouredPrint(crop)));
}

export function calibrateIdeogramCrop(
  crop: Crop,
  decoded: Buffer,
  owner?: Uint8Array,
  edgeTone?: { signal: AbortSignal; softComposite?: boolean },
) {
  const pixels = Buffer.from(crop.original);
  const correction = preparePaper(crop, decoded, pixels);
  const { grey, offsets, checkScreen, repeat } = correction;
  if (repeat) return pixels;
  if (checkScreen && transferScreen(crop, decoded, pixels)) return pixels;
  if (!tryPaintPrediction(crop, decoded, pixels, offsets, grey))
    fillPrediction(crop, pixels, decoded, false, correction);
  if (owner) {
    restorePaperTone(crop, pixels, owner);
    return pixels;
  }
  // The bright outline belongs to the text. Fit against exposed art
  // outside its full ownership mask, not the white edge of the core glyphs.
  if (edgeTone && fitPaint(crop, correction, edgeTone.softComposite))
    return (
      matchInpaintEdgeTone(crop, decoded, pixels, {
        offsets,
        signal: edgeTone.signal,
        softComposite: edgeTone.softComposite,
      }) ?? pixels
    );
  return pixels;
}

// Some small sounds leave one of their detached marks unchanged even
// though the rest of the word was erased. Only repair a compact remnant
// when the original and edited paper agree on every side of it.
function pale(bitmap: Buffer, i: number) {
  const p = i * 4;
  return (
    bitmap[p + 3] === 255 &&
    Math.min(bitmap[p], bitmap[p + 1], bitmap[p + 2]) >= 228
  );
}

function remainingInk({ original, stencil }: Crop, result: Buffer) {
  const left: number[] = [];
  let ink = 0,
    same = 0;
  for (let i = 0; i < stencil.length; i++) {
    const p = i * 4;
    if (!stencil[i] || original[p + 1] >= 160) continue;
    ink++;
    if (result[p + 1] >= 160) continue;
    if (left.length >= 320) return;
    left.push(i);
    if (Math.abs(result[p + 1] - original[p + 1]) <= 24) same++;
  }
  if (
    left.length >= 16 &&
    left.length < 0.16 * ink &&
    same >= 0.64 * left.length
  )
    return left;
}

function markArea(crop: Crop, result: Buffer) {
  const { width, height, original } = crop;
  const points = remainingInk(crop, result);
  if (!points) return;
  const xs = points.map((i) => i % width),
    ys = points.map((i) => Math.floor(i / width));
  const x = Math.min(...xs),
    y = Math.min(...ys);
  const w = Math.max(...xs) - x + 1,
    h = Math.max(...ys) - y + 1;
  if (
    x < 7 ||
    y < 7 ||
    x + w > width - 7 ||
    y + h > height - 7 ||
    Math.min(w, h) < 5 ||
    Math.max(w, h) > 44
  )
    return;
  const mark = new Uint8Array(width * height);
  for (const i of points) mark[i] = 1;
  const stencil = inkMargin({ stencil: mark, width, height }).outer;
  return { original, width, height, stencil, inkBounds: { x, y, w, h } };
}

function markPatch(crop: Crop, owner: Uint8Array, result: Buffer) {
  const patch = markArea(crop, result);
  if (!patch) return;
  const { original } = patch;
  const boundary = sampleMaskedBoundary(patch);
  if (!boundary) return;
  for (const i of boundary.collar)
    if (!pale(original, i) || !pale(result, i)) return;
  for (const i of boundary.active) {
    if (!owner[i] || !neutralStroke(original, i) || !neutralStroke(result, i))
      return;
    if (!crop.stencil[i] && !pale(original, i)) return;
  }
  return { patch, boundary };
}

function neutralStroke(ink: Buffer, i: number) {
  const p = 4 * i,
    a = ink[p],
    b = ink[p + 1],
    c = ink[p + 2];
  return ink[p + 3] === 255 && Math.max(a, b, c) - Math.min(a, b, c) <= 12;
}

export function restoreSoundPaper(
  crop: Crop,
  owner: Uint8Array,
  result: Buffer,
) {
  const zone = markPatch(crop, owner, result);
  if (!zone) return;
  const paper = restorePredictableQwenBackground(zone.patch, zone.boundary);
  const { active } = zone.boundary;
  if (!paper || !active.every((i) => pale(paper, i))) return;
  for (const i of active) {
    const p = i * 4;
    if (result[p + 1] < paper[p + 1] - 12) paper.copy(result, p, p, p + 4);
  }
}
