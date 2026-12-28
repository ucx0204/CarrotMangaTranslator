import type { FluxWorkerRequest } from "./fluxWorkerTypes";
import { matchInpaintEdgeTone, MAX_EDGE_TONE_PIXELS } from "./inpaintEdgeTone";

export type QwenToneTarget = { ownership: Uint8Array; signal: AbortSignal };
type Field = {
  width: number;
  height: number;
  original: Buffer;
  stencil: Uint8Array;
};

export function qwenToneTarget(
  {
    speechBubble,
    illustratedTitle,
    compositeOwnership,
  }: Pick<
    FluxWorkerRequest,
    "speechBubble" | "illustratedTitle" | "compositeOwnership"
  >,
  signal: AbortSignal,
): QwenToneTarget | undefined {
  if (speechBubble === false && !illustratedTitle && compositeOwnership)
    return { ownership: compositeOwnership, signal };
}

export type QwenArtworkContext = {
  request: Parameters<typeof qwenToneTarget>[0];
  signal: AbortSignal;
};

function hasColouredInk(
  { original, stencil }: Field,
  alpha: Float32Array,
  ownership: Uint8Array,
  decoded: Buffer,
) {
  let count = 0,
    ink = 0,
    coloured = 0,
    paper = 0;
  for (let i = 0; i < alpha.length; i++) {
    if (!alpha[i]) continue;
    const p = i * 4;
    if (
      !ownership[i] ||
      original[p + 3] !== 255 ||
      decoded[p + 3] !== 255 ||
      ++count > MAX_EDGE_TONE_PIXELS
    )
      return false;
    if (!stencil[i]) continue;
    const lo = Math.min(original[p], original[p + 1], original[p + 2]);
    const hi = Math.max(original[p], original[p + 1], original[p + 2]);
    ink++;
    coloured += Number(hi - lo > 22);
    paper += Number(lo > 234);
  }
  return ink >= 256 && coloured >= 0.24 * ink && paper >= 0.05 * ink;
}

/** A light outline in the original can show through the feather even after
 * the predicted background has been matched. Only trust a small, consistent
 * darkening on all three channels in an already bright transition. */
function lightRim(
  original: Buffer,
  decoded: Buffer,
  current: Buffer,
  adjusted: Buffer,
  p: number,
) {
  for (let k = p; k < p + 3; k++) {
    const delta = current[k] - adjusted[k];
    if (original[k] < 196 || decoded[k] < 165 || delta < 2 || delta > 20)
      return false;
  }
  return true;
}

/** The ownership mask can be much wider than the actual weighted edit.
 * Sample the model at the edge of the latter and reuse the same weights.
 * Preserve skipped ink dots. Check for a fading white rim separately. */
export function matchQwenCompositeTone(
  { ownership, signal }: QwenToneTarget,
  field: Field,
  alpha: Float32Array,
  decoded: Buffer,
  current: Buffer,
) {
  signal.throwIfAborted();
  if (
    alpha.length > 1_000_000 ||
    ownership.length !== alpha.length ||
    !hasColouredInk(field, alpha, ownership, decoded)
  )
    return current;
  const stencil = Uint8Array.from(alpha, (weight) => Number(weight > 0));
  const adjusted = matchInpaintEdgeTone(
    { ...field, stencil },
    decoded,
    decoded,
    {
      signal,
      softComposite: true,
    },
  );
  if (!adjusted) return current;
  const { original } = field;
  for (let i = 0; i < alpha.length; i++) {
    const p = i * 4;
    if (!stencil[i] || current.readUInt32LE(p) === original.readUInt32LE(p)) {
      adjusted.writeUInt32LE(current.readUInt32LE(p), p);
      continue;
    }
    if (alpha[i] === 1 || lightRim(original, decoded, current, adjusted, p))
      continue;
    for (let k = p; k < p + 3; k++)
      adjusted[k] = Math.round(
        original[k] + alpha[i] * (adjusted[k] - original[k]),
      );
  }
  repairSoftRim({ ...field, ownership, alpha, decoded, current, adjusted });
  return adjusted;
}

type Rim = Field & {
  ownership: Uint8Array;
  alpha: Float32Array;
  decoded: Buffer;
  current: Buffer;
  adjusted: Buffer;
};

function minimum(source: Buffer, i: number) {
  const p = 4 * i;
  return Math.min(source[p], source[p + 1], source[p + 2]);
}

function chroma(source: Buffer, i: number) {
  const p = 4 * i;
  return Math.max(source[p], source[p + 1], source[p + 2]) - minimum(source, i);
}

// The half-weight edge lies five pixels from the ink. Check the original
// colour and paper on that same normal before considering any correction.
function hasInkRim({ original, stencil, alpha }: Rim, i: number, step: number) {
  const ink = i - 5 * step;
  return (
    alpha[i - step] === 1 &&
    !!stencil[ink] &&
    chroma(original, ink) > 32 &&
    minimum(original, i - 3 * step) >= 224 &&
    minimum(original, i - 2 * step) >= 235 &&
    minimum(original, i - step) >= 238 &&
    chroma(original, i - step) <= 16 &&
    minimum(original, i) >= 224 &&
    chroma(original, i) <= 20 &&
    alpha[i] === 0.5 &&
    !alpha[i + step]
  );
}

function continuousRim(rim: Rim, i: number, step: number) {
  const { ownership, original, decoded, alpha } = rim;
  const e = i + step,
    far = e + step;
  if (
    !ownership[e] ||
    alpha[far] ||
    original[4 * e + 3] !== 255 ||
    decoded[4 * e + 3] !== 255 ||
    original[4 * far + 3] !== 255 ||
    decoded[4 * far + 3] !== 255 ||
    minimum(original, e) < 205
  )
    return false;
  return hasInkRim(rim, i, step);
}

function fadingWhite(rim: Rim, i: number, step: number) {
  const { original, decoded, adjusted } = rim;
  const p = 4 * i + 1,
    inner = p - 4 * step,
    e = p + 4 * step,
    far = e + 4 * step;
  return (
    original[p] - decoded[p] > 15 &&
    original[inner] >= original[p] - 2 &&
    original[p] >= original[e] + 5 &&
    original[e] > original[far] &&
    adjusted[p] >= Math.round((2 * adjusted[inner] + original[far]) / 3) + 4 &&
    original[e] > Math.round((adjusted[inner] + 2 * original[far]) / 3)
  );
}

function smoothRimChannel(rim: Rim, p: number, s: number) {
  const { decoded, original, current, adjusted } = rim;
  const left = adjusted[p - s],
    right = original[p + 2 * s];
  const a = decoded[p - s],
    b = decoded[p],
    c = decoded[p + s],
    d = decoded[p + 2 * s];
  if (
    Math.min(a, b, c, d) < 165 ||
    Math.max(a, b, c, d) - Math.min(a, b, c, d) > 9 ||
    Math.abs(left - right) > 13 ||
    Math.abs(original[p + s] - right) > 12
  )
    return;
  const inner = Math.round((2 * left + right) / 3),
    outer = Math.round((left + 2 * right) / 3);
  if (
    Math.abs(current[p] - inner) <= 20 &&
    outer < original[p + s] &&
    original[p + s] - outer <= 10
  )
    return { inner, outer };
}

// Extend only to the first owned pixel beyond the soft edge. The inner and
// outer sides must agree with the original and decoded background separately.
// The page compositor records the resulting edit in its final binary mask.
function repairSoftRim(rim: Rim) {
  const { original, adjusted, current, width, height, alpha } = rim;
  const pairs = new Map<number, RimPair>();
  const steps = [1, -1, width, -width];
  for (let i = 6 * width; i < (height - 6) * width; i++) {
    if (alpha[i] !== 0.5) continue;
    const x = i % width,
      p = 4 * i;
    if (
      x < 6 ||
      x >= width - 6 ||
      original.readUInt32LE(p) === current.readUInt32LE(p)
    )
      continue;
    for (const step of steps) {
      if (!continuousRim(rim, i, step) || !fadingWhite(rim, i, step)) continue;
      const levels = [0, 1, 2].map((c) =>
        smoothRimChannel(rim, p + c, 4 * step),
      );
      if (!levels.every((v) => v !== undefined)) continue;
      pairs.set(i, { step, levels });
      break;
    }
  }
  for (const [i, { step, levels }] of pairs) {
    if (!followsRim(rim, pairs, i, step)) continue;
    levels.forEach(({ inner, outer }, c) => {
      adjusted[4 * i + c] = inner;
      adjusted[4 * (i + step) + c] = outer;
    });
  }
}

type RimPair = { step: number; levels: { inner: number; outer: number }[] };

// A twinkle, dust speck or dotted line against a white outline can match
// the same normal profile. Require a continuous fade at least as long as
// the natural soft edge is wide, with no abrupt tint along the outline.
function followsRim(
  rim: Rim,
  pairs: Map<number, RimPair>,
  i: number,
  step: number,
) {
  const tangent = Math.abs(step) === 1 ? rim.width : 1;
  const { original } = rim;
  let length = 1;
  for (const jump of [tangent, -tangent]) {
    for (let j = i + jump; pairs.get(j)?.step === step; j += jump) {
      const p = 4 * (j + step);
      if (
        [0, 1, 2].some(
          (c) => Math.abs(original[p + c] - original[p + c - 4 * jump]) > 4,
        )
      )
        break;
      if (++length >= 6) return true;
    }
  }
  return false;
}
