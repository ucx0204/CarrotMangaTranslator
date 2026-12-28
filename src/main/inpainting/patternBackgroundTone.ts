import type { MangaPage } from "../../shared/libraryTypes";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import type { PatternMaskContext } from "./patternMaskContext";

type Edit = {
  source: Buffer;
  result: Buffer;
  width: number;
  height: number;
  core: InpaintingWindowMask;
  constraint: InpaintingWindowMask | null;
};

function permits(constraint: Edit["constraint"], x: number, y: number) {
  if (!constraint) return true;
  const { bounds: b, data } = constraint;
  return (
    x >= b.x &&
    y >= b.y &&
    x < b.x + b.w &&
    y < b.y + b.h &&
    data[(y - b.y) * b.w + x - b.x] !== 0
  );
}

const radius = 4;
const limit = 32;
const bins = 2 * limit + 1;

/** A sample just inside the edit is usable only if the *original* paper
 * continues out of the mask with the same colour. Comparing all edited
 * pixels would mistake removal of dark strokes for a brighter exposure. */
function continuesOutside(edit: Edit, x: number, y: number, p: number) {
  const { core, source, width } = edit;
  const { w, h } = core.bounds;
  const i = y * w + x;
  return (
    ((x < radius || !core.data[i - radius]) && matchesBank(source, p, -4)) ||
    ((x + radius >= w || !core.data[i + radius]) &&
      matchesBank(source, p, 4)) ||
    ((y < radius || !core.data[i - radius * w]) &&
      matchesBank(source, p, -4 * width)) ||
    ((y + radius >= h || !core.data[i + radius * w]) &&
      matchesBank(source, p, 4 * width))
  );
}

function matchesBank(source: Buffer, p: number, step: number) {
  const q = p + radius * step;
  if (source[q + 3] !== 255 || source[q + step + 3] !== 255) return false;
  for (let c = 0; c < 3; c++) {
    if (
      Math.abs(source[p + c] - source[q + c]) > 6 ||
      Math.abs(source[q + c] - source[q + step + c]) > 4
    )
      return false;
  }
  return true;
}

function neutralShift({ source, result }: Edit, p: number) {
  if (source[p + 3] !== 255 || result[p + 3] !== 255) return;
  const b = result[p] - source[p],
    g = result[p + 1] - source[p + 1],
    r = result[p + 2] - source[p + 2];
  if (Math.max(b, g, r) - Math.min(b, g, r) > 5) return;
  const shift = Math.round((b + 2 * g + r) / 4);
  if (Math.abs(shift) <= limit) return shift;
}

function canSample(coordinate: number, size: number) {
  return coordinate > radius && coordinate + radius + 1 < size;
}

/** Four small histograms bound scratch space regardless of the page size.
 * Retain zero deltas so a locally changed structure cannot vote itself into
 * an exposure correction. */
function measureExposure(edit: Edit) {
  const { source, result, width, height, core } = edit;
  const { bounds: b, data } = core;
  const step = Math.max(1, Math.ceil(Math.sqrt(data.length / 6400)));
  const hist = new Uint16Array(4 * bins);
  let ink = 0,
    total = 0;
  for (let y = 0; y < b.h; y += step) {
    const row = b.y + y;
    if (!canSample(row, height)) continue;
    for (let x = 0; x < b.w; x += step) {
      const col = b.x + x;
      if (!data[y * b.w + x] || !canSample(col, width)) continue;
      if (!permits(edit.constraint, col, row)) continue;
      const p = 4 * (row * width + col);
      ink += Number(Math.abs(result[p + 1] - source[p + 1]) > 64);
      const shift = neutralShift(edit, p);
      if (shift === undefined || !continuesOutside(edit, x, y, p)) continue;
      const sector = Number(2 * x >= b.w) + 2 * Number(2 * y >= b.h);
      hist[sector * bins + limit + shift]++;
      total++;
    }
  }
  if (ink >= 8 && total >= 40) return agreedShift(hist, total);
}

function agreedShift(hist: Uint16Array, total: number) {
  let count = 0,
    median = 0;
  for (; median < bins; median++) {
    for (let j = 0; j < 4; j++) count += hist[j * bins + median];
    if (count * 2 > total) break;
  }
  const shift = median - limit;
  if (Math.abs(shift) < 4 || Math.abs(shift) > 24) return;
  // Soft blends spread a common shift over several levels. Never let zero
  // or an opposite shift count as evidence, even for the smallest offset.
  const tolerance = Math.min(5, Math.abs(shift) - 1);
  let sectors = 0;
  for (let j = 0; j < 4; j++) {
    let support = 0,
      seen = 0;
    for (let k = 0; k < bins; k++) {
      const n = hist[j * bins + k];
      seen += n;
      if (Math.abs(k - median) <= tolerance) support += n;
    }
    if (seen < 6) continue;
    if (support < 0.75 * seen) return;
    sectors++;
  }
  if (sectors >= 3) return shift;
}

/** Subtract the same amount from all channels, retaining drawn contrasts,
 * exact ink/paper endpoints, the original alpha, and all unchanged pixels. */
function correctExposure(edit: Edit, shift: number) {
  const { source, result, width, core } = edit;
  const { bounds: b, data } = core;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = b.x + (i % b.w);
    const y = b.y + Math.floor(i / b.w);
    if (!permits(edit.constraint, x, y)) continue;
    const p = 4 * (y * width + x);
    if (
      source[p + 3] !== 255 ||
      result[p + 3] !== 255 ||
      result.readUInt32LE(p) === source.readUInt32LE(p)
    )
      continue;
    const lo = Math.min(result[p], result[p + 1], result[p + 2]);
    const hi = Math.max(result[p], result[p + 1], result[p + 2]);
    const delta = Math.round(shift * Math.min(1, lo / 24, (255 - hi) / 24));
    for (let c = 0; c < 3; c++) result[p + c] -= delta;
  }
}

export function matchPatternBackgroundTone(
  source: Buffer,
  result: Buffer,
  context: PatternMaskContext,
  page: MangaPage,
) {
  for (const [index, core] of context.inpaintCompositeMasks.entries()) {
    // A grouped or redrawn title may span several unrelated backgrounds.
    // Only a single ordinary reading can own this correction.
    const i = context.validationWindowMasks.indexOf(core);
    if (i < 0) continue;
    const block = page.blocks.find(
      (b) => b.id === context.validationBlockIds[i],
    );
    if (
      block?.textRole !== "ordinary" ||
      block.bubbleLayout?.origin === "manual"
    )
      continue;
    const edit = {
      source,
      result,
      core,
      constraint: context.inpaintWindowConstraints[index],
      width: page.width,
      height: page.height,
    };
    const shift = measureExposure(edit);
    if (shift) correctExposure(edit, shift);
  }
}
