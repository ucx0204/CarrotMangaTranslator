import {
  tryInnerRim,
  tryHaloSeam,
  tryHaloBlend,
  tryHaloChannels,
} from "../runtimeSupport/nativeEdgeTone";
import type { Ink } from "./ideogramInk";
import {
  darkSurface,
  neutralGlow,
  softenClippedLight,
} from "./ideogramClippedLight";
import type { PixelRect } from "./maskGeometry";
import { MAX_EDGE_TONE_PIXELS } from "./inpaintEdgeTone";
import { printMaskGrid } from "./qwenPrintedPigment";
import {
  createPoissonDomain,
  PoissonConvergenceError,
  solvePoissonChannel,
} from "./retouchPoisson";

type Crop = Ink & { inkBounds: PixelRect | null };
type Sample = { opacity: number; residual: number[] };
type Stock = "light" | "dark";
const minDepth = 12;

function haloDepth(crop: Crop, decoded: Buffer, pixels: Buffer) {
  const { width, height, stencil, original, inkBounds: b } = crop;
  if (
    !b ||
    b.w < b.h ||
    b.w * b.h < 60000 ||
    stencil.length !== width * height ||
    original.length !== stencil.length * 4 ||
    decoded.length !== original.length ||
    pixels.length !== original.length
  )
    return;
  return Math.max(minDepth, Math.min(24, Math.round(0.08 * b.h)));
}

// A small change in the selection can push the last band over the solver
// budget. Keep complete inner bands so the whole contour gets the same depth.
function fitHaloDepth(distance: Float32Array, requested: number) {
  const counts = new Uint32Array(requested + 1);
  for (const d of distance) {
    if (d > 0 && d <= requested) counts[Math.ceil(d)]++;
  }
  let total = 0;
  for (let depth = 1; depth <= requested; depth++) {
    total += counts[depth];
    if (total > MAX_EDGE_TONE_PIXELS) return depth - 1;
  }
  return requested;
}

function innerRim(crop: Crop, decoded: Buffer, pixels: Buffer) {
  const requested = haloDepth(crop, decoded, pixels);
  if (!requested) return;
  const native = tryInnerRim(
    crop,
    decoded,
    pixels,
    requested,
    minDepth,
    MAX_EDGE_TONE_PIXELS,
  );
  if (native !== undefined) return native ?? undefined;
  return maskRim(crop, decoded, pixels, requested);
}
function maskRim(
  crop: Crop,
  decoded: Buffer,
  pixels: Buffer,
  requested: number,
) {
  const { width, height, stencil, original } = crop;
  const d = printMaskGrid(width, height).distance(
    stencil.map((v) => Number(!v)),
  );
  const depth = fitHaloDepth(d, requested);
  if (depth < minDepth) return;
  const active = [];
  for (let i = width; i < stencil.length - width; i++) {
    if (
      !stencil[i] ||
      d[i] > depth ||
      i % width === 0 ||
      i % width === width - 1
    )
      continue;
    const a = 4 * i + 3;
    if (original[a] !== 255 || decoded[a] !== 255 || pixels[a] !== 255) return;
    active.push(i);
  }
  if (active.length >= 64) return Int32Array.from(active);
}

// A clipped tip of the same printed ink can cross the selection. Keep that
// tip untouched and sample the white rim around it to avoid spreading ink.
function clippedTip({ width: w, stencil, original: src }: Crop, i: number) {
  if (i < 5 * w || i >= stencil.length - 5 * w || i % w < 5 || i % w >= w - 5)
    return;
  const p = 4 * i;
  const lo = Math.min(src[p], src[p + 1], src[p + 2]);
  const hi = Math.max(src[p], src[p + 1], src[p + 2]);
  if (hi < 176 || lo < 104 || hi - lo < 26) return;
  const main = src[p] === hi ? 0 : src[p + 1] === hi ? 1 : 2;
  return [-w, -1, 1, w].some((step) => {
    const k = 4 * (i + step);
    return (
      stencil[i + step] &&
      src[k + main] - Math.min(src[k], src[k + 1], src[k + 2]) >= 56
    );
  });
}
function surroundingWhite(crop: Crop, i: number) {
  if (!clippedTip(crop, i)) return;
  const { width: w, stencil, original: src } = crop;
  let count = 0,
    sum = 0;
  for (let y = -4; y <= 4; y++)
    for (let x = -4; x <= 4; x++) {
      const j = i + y * w + x,
        k = j * 4;
      if (
        stencil[j] ||
        src[k + 3] !== 255 ||
        Math.min(src[k], src[k + 1], src[k + 2]) < 228
      )
        continue;
      sum += src[k] + src[k + 1] + src[k + 2];
      count++;
    }
  if (count >= 16) return Math.round(sum / (3 * count));
}

// Project the observed colour toward white from the decoded background.
// The part explained by the white halo is separate from small colour errors.
function exterior(crop: Crop, decoded: Buffer, i: number): Sample | undefined {
  const p = 4 * i;
  const { original } = crop;
  if (original[p + 3] !== 255 || decoded[p + 3] !== 255) return;
  const white = surroundingWhite(crop, i);
  let sum = 0,
    weight = 0,
    bright = true;
  const residual: number[] = [];
  for (let c = 0; c < 3; c++) {
    const v = white ?? original[p + c],
      u = decoded[p + c];
    if (v < 130 || v + 16 < u) bright = false;
    sum += (255 - u) * (v - u);
    weight += (255 - u) ** 2;
    residual.push(v - u);
  }
  const opacity =
    bright && weight >= 600 ? Math.min(0.95, Math.max(0, sum / weight)) : 0;
  for (let c = 0; c < 3; c++) {
    const delta = residual[c] - (255 - decoded[p + c]) * opacity;
    residual[c] = Math.min(32, Math.max(-32, delta)) / 255;
  }
  return { opacity, residual };
}

// On dark stock, the end of a nearby light band can be much dimmer than
// paper. Compare the actual two sides of the cut. Bright or saturated
// artwork must not lend its colour to the replacement background.
function shadowSample(
  { original }: Crop,
  pixels: Buffer,
  inside: number,
  outside: number,
): Sample | undefined {
  const p = 4 * outside,
    q = 4 * inside;
  if (original[p + 3] !== 255 || pixels[q + 3] !== 255) return;
  const surface = darkSurface(original, p);
  const none = { opacity: 0, residual: [0, 0, 0] };
  if (!surface || !darkSurface(pixels, q)) return none;
  const shifts = [];
  let sum = 0,
    weight = 0;
  for (let c = 0; c < 3; c++) {
    const distance = 255 - pixels[q + c];
    const delta = original[p + c] - pixels[q + c];
    shifts.push(delta);
    sum += distance * delta;
    weight += distance ** 2;
  }
  const min = Math.min(...shifts);
  const glow = neutralGlow(surface.low, surface.high, min);
  if (!glow && Math.max(...shifts) - min > 16) return none;
  const mean = (shifts[0] + 2 * shifts[1] + shifts[2]) / 4;
  const opacity = glow ? Math.min(0.4, sum / weight) : 0;
  const limit = glow ? 3 : 32;
  const residual = shifts.map((shift, c) => {
    const error = glow
      ? shift - (255 - pixels[q + c]) * opacity
      : Math.min(mean + 2, Math.max(mean - 2, shift));
    return Math.max(-limit, Math.min(limit, error)) / 255;
  });
  return { opacity, residual };
}

function samples(
  crop: Crop,
  active: Int32Array,
  stock: Stock,
  read: (inside: number, outside: number) => Sample | undefined,
) {
  const { width, stencil } = crop;
  const edge = new Map<number, Sample>();
  let bright = 0;
  const minimum = stock === "dark" ? 0.06 : 0.25;
  const steps = [-1, 1, -width, width];
  for (const i of active)
    for (const step of steps) {
      const j = i + step;
      if (stencil[j] || edge.has(j)) continue;
      const sample = read(i, j);
      if (!sample) return;
      edge.set(j, sample);
      if (sample.opacity >= minimum) bright++;
    }
  // A uniform lighter surround provides no evidence of a local light band.
  if (stock === "dark" && bright > 0.4 * edge.size) return;
  if (bright >= 64 && bright >= 0.08 * edge.size) return edge;
}

function seam(crop: Crop, active: Int32Array, pixels: Buffer) {
  const native = tryHaloSeam(crop, active, pixels);
  if (native) return native;
  const { width, original, stencil } = crop;
  let total = 0,
    strong = 0;
  const steps = [-1, 1, -width, width];
  for (const i of active)
    for (const step of steps) {
      const j = i + step;
      if (stencil[j]) continue;
      let gap = 0;
      for (let c = 0; c < 3; c++)
        gap = Math.max(gap, Math.abs(pixels[i * 4 + c] - original[j * 4 + c]));
      total += gap;
      if (gap >= 45) strong++;
    }
  return { total, strong };
}

function blend(
  width: number,
  active: Int32Array,
  edge: Map<number, Sample> | NonNullable<ReturnType<typeof tryHaloChannels>>,
  pixels: Buffer,
  signal: AbortSignal,
  stock: Stock,
) {
  const domain = createPoissonDomain(active, width);
  const check = () => signal.throwIfAborted();
  const result = Buffer.from(pixels);
  // The solver reuses its output buffer on the next channel.
  const opacity = solvePoissonChannel(
    domain,
    typeof edge === "function" ? edge(0) : (i) => edge.get(i)?.opacity ?? 0,
    check,
  ).slice();
  for (let c = 0; c < 3; c++) {
    check();
    const shifts = solvePoissonChannel(
      domain,
      typeof edge === "function"
        ? edge(c + 1)
        : (i) => edge.get(i)?.residual[c] ?? 0,
      check,
    );
    if (
      tryHaloBlend(
        width,
        pixels,
        active,
        opacity,
        shifts,
        c,
        stock === "dark",
        result,
      )
    )
      continue;
    for (let i = 0; i < active.length; i++) {
      if (stock === "dark" && !darkSurface(pixels, 4 * active[i])) continue;
      const p = 4 * active[i] + c;
      const delta = (255 - pixels[p]) * opacity[i] + 255 * shifts[i];
      result[p] = Math.max(0, Math.min(255, Math.round(pixels[p] + delta)));
    }
  }
  return result;
}

/** Continue an observed exterior halo across the inner edge of a measured
 * title. In the absence of reliable white light keep the calibrated pixels. */
export function matchIdeogramWhiteHalo(
  crop: Crop,
  decoded: Buffer,
  pixels: Buffer,
  signal: AbortSignal,
  stock: Stock = "light",
) {
  signal.throwIfAborted();
  const active = innerRim(crop, decoded, pixels);
  if (!active) return pixels;
  const dark = stock === "dark";
  const native = tryHaloChannels(crop, dark ? pixels : decoded, active, dark);
  if (native === null) return pixels;
  const edge =
    native ??
    samples(crop, active, stock, (i, j) =>
      stock === "dark"
        ? shadowSample(crop, pixels, i, j)
        : exterior(crop, decoded, j),
    );
  if (!edge) return pixels;
  const before = seam(crop, active, pixels);
  try {
    const result = blend(crop.width, active, edge, pixels, signal, stock);
    const after = seam(crop, active, result);
    if (after.total < before.total * 0.8 && after.strong < before.strong) {
      if (stock === "dark") softenClippedLight(crop, result);
      return result;
    }
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof PoissonConvergenceError)) throw error;
  }
  return pixels;
}
