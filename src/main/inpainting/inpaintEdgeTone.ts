import {
  tryInnerRim,
  tryEdgeQuality,
  tryEdgeChannels,
  tryEdgeMix,
} from "../runtimeSupport/nativeEdgeTone";
import { printMaskGrid } from "./qwenPrintedPigment";
import {
  createPoissonDomain,
  solvePoissonChannel,
  PoissonConvergenceError,
} from "./retouchPoisson";

type Crop = {
  width: number;
  height: number;
  original: Buffer;
  stencil: Uint8Array;
};
type Options = {
  offsets?: readonly number[];
  signal?: AbortSignal;
  /** Fit the entire small prediction before its soft edge is composited. */
  softComposite?: boolean;
};
type Frame = Crop & {
  decoded: Buffer;
  pixels: Buffer;
  offsets: readonly number[];
  softComposite?: boolean;
};
type Quality = {
  samples: number;
  total: number;
  visible: number;
  strong: number;
};

const maximumShift = 20;
const depth = 9;
export const MAX_EDGE_TONE_PIXELS = 48_000;

function validFrame(frame: Frame) {
  const { width, height, original, stencil, decoded, pixels, offsets } = frame;
  const n = width * height;
  return (
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width >= 3 &&
    height >= 3 &&
    n <= 2_000_000 &&
    stencil.length === n &&
    original.length === 4 * n &&
    decoded.length === 4 * n &&
    pixels.length === 4 * n &&
    offsets.length === 3 &&
    offsets.every(Number.isFinite)
  );
}

// The right hand side is the local model colour error outside the entire
// selected region. Inside the lettering even a pale stroke is unknown.
function residual({ original, decoded, offsets }: Frame, i: number, c: number) {
  const k = i * 4 + c;
  const prediction = Math.min(255, Math.max(0, decoded[k] + offsets[c]));
  return original[k] - prediction;
}
function supported(frame: Frame, i: number) {
  if (
    frame.stencil[i] ||
    frame.original[i * 4 + 3] !== 255 ||
    frame.decoded[i * 4 + 3] !== 255
  )
    return false;
  // Blending can expose a pale print fringe at the sampling edge. Permit a
  // larger observed discrepancy there, retaining the same correction limit.
  const tolerance = frame.softComposite ? 32 : maximumShift;
  for (let c = 0; c < 3; c++)
    if (Math.abs(residual(frame, i, c)) > tolerance) return false;
  return true;
}

function edgeDistances({ width, height, stencil, softComposite }: Frame) {
  if (softComposite) return;
  return printMaskGrid(width, height).distance(
    Uint8Array.from(stencil, (v) => Number(!v)),
  );
}

function edgePixels(frame: Frame) {
  const { decoded, pixels } = frame;
  const native = tryInnerRim(
    frame,
    decoded,
    pixels,
    frame.softComposite ? 0 : depth,
    0,
    MAX_EDGE_TONE_PIXELS,
  );
  if (native !== undefined) return native ?? undefined;
  return collectEdgePixels(frame);
}
function collectEdgePixels(frame: Frame) {
  const { width, stencil, original, decoded, pixels } = frame;
  const distance = edgeDistances(frame);
  const active: number[] = [];
  for (let i = width; i < stencil.length - width; i++) {
    if (
      !stencil[i] ||
      (distance && distance[i] > depth) ||
      i % width === 0 ||
      i % width === width - 1
    )
      continue;
    const p = i * 4;
    if (
      original[p + 3] !== 255 ||
      pixels[p + 3] !== 255 ||
      decoded[p + 3] !== 255
    )
      return;
    active.push(i);
    if (active.length > MAX_EDGE_TONE_PIXELS) return;
  }
  if (active.length >= 64) return Int32Array.from(active);
}

function contrast(a: Buffer, p: number, b: Buffer, q: number) {
  return Math.max(
    Math.abs(a[p] - b[q]),
    Math.abs(a[p + 1] - b[q + 1]),
    Math.abs(a[p + 2] - b[q + 2]),
  );
}

// Test a boundary crossing only on flat artwork in *both* views. A real
// contour can be dark in either one. It must not count as an exposure seam.
function compare(
  frame: Frame,
  pixels: Buffer,
  i: number,
  j: number,
  q: Quality,
) {
  const { stencil, original, decoded } = frame;
  if (stencil[j] || !supported(frame, j)) return;
  const a = i * 4,
    b = j * 4;
  if (
    contrast(original, a, original, b) >= 10 ||
    contrast(decoded, a, decoded, b) >= 10
  )
    return;
  const gap = contrast(pixels, a, original, b);
  q.samples++;
  q.total += Math.min(gap, 24);
  q.visible += Number(gap > 6);
  q.strong += Number(gap > 12);
}
function measure(frame: Frame, active: Int32Array, pixels: Buffer) {
  const native = tryEdgeQuality(frame, active, pixels, maximumShift);
  if (native) return native;
  const q = { samples: 0, total: 0, visible: 0, strong: 0 };
  const steps = [-1, 1, -frame.width, frame.width];
  for (const i of active)
    for (const step of steps) compare(frame, pixels, i, i + step, q);
  return q;
}

function mix(
  frame: Frame,
  pixels: Buffer,
  i: number,
  c: number,
  shift: number,
) {
  const p = 4 * i,
    s = frame.pixels;
  if (s.readUInt32LE(p) === frame.original.readUInt32LE(p)) return;
  // Keep pure paper and ink endpoints fixed.
  const lo = Math.min(s[p], s[p + 1], s[p + 2]),
    hi = Math.max(s[p], s[p + 1], s[p + 2]);
  const weight = Math.min(1, lo / 16, (255 - hi) / 16);
  const bounded = Math.min(maximumShift, Math.max(-maximumShift, shift * 255));
  pixels[p + c] = Math.max(
    0,
    Math.min(255, s[p + c] + Math.round(weight * bounded)),
  );
}

function correct(frame: Frame, active: Int32Array, signal?: AbortSignal) {
  const domain = createPoissonDomain(active, frame.width);
  const prepared = tryEdgeChannels(
    frame,
    active,
    domain.neighbors,
    maximumShift,
  );
  const pixels = Buffer.from(frame.pixels);
  const check = () => signal?.throwIfAborted();
  for (let c = 0; c < 3; c++) {
    check();
    const boundary = (i: number) =>
      supported(frame, i) ? residual(frame, i, c) / 255 : 0;
    const shifts = solvePoissonChannel(
      domain,
      prepared?.(c) ?? boundary,
      check,
    );
    if (tryEdgeMix(frame, active, shifts, c, maximumShift, pixels)) continue;
    for (let i = 0; i < active.length; i++)
      mix(frame, pixels, active[i], c, shifts[i]);
  }
  return pixels;
}

function improved(before: Quality, after: Quality) {
  return (
    after.total < 0.8 * before.total &&
    after.visible <= 0.75 * before.visible &&
    after.strong <= before.strong
  );
}

/** Match the colour at the inner edge of an opaque generated patch.
 * decoded is the entire predicted image, before cutting it to the stencil.
 * pixels already includes any global offsets. All three images are BGRA.
 * No writes outside the stencil or changes to caller-owned buffers.
 */
export function matchInpaintEdgeTone(
  crop: Crop,
  decoded: Buffer,
  pixels: Buffer,
  options: Options = {},
): Buffer | undefined {
  const { signal, offsets = [0, 0, 0] } = options;
  signal?.throwIfAborted();
  const frame = {
    ...crop,
    decoded,
    pixels,
    offsets,
    softComposite: options.softComposite,
  };
  if (!validFrame(frame)) return;
  const active = edgePixels(frame);
  if (!active) return;
  const before = measure(frame, active, pixels);
  if (before.samples < 64 || before.visible < 0.08 * before.samples) return;
  try {
    const result = correct(frame, active, signal);
    const after = measure(frame, active, result);
    if (improved(before, after)) return result;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof PoissonConvergenceError) return;
    throw error;
  }
}
