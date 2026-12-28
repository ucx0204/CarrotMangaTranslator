import { preserveWhiteRule } from "./ideogramWhiteRule";
import { matchTitleGlow } from "./ideogramTitleGlow";
import { type ManualSoundEdit, sharesInkBytes } from "./ideogramManualColumn";
import type {
  SoundImage,
  SoundWindows,
  SoundGeometry,
} from "./ideogramSideCaption";
import { separateSelection } from "./ideogramTintedBand";
import { captionParts, nativeInkSampler } from "./ideogramSoundTip";
import { MAX_EDGE_TONE_PIXELS } from "./inpaintEdgeTone";

const maxDepth = 28;
type Frame = Parameters<typeof separateSelection>[1];
type Strip = SoundImage & {
  span: number;
  at: (x: number, y: number) => number;
  owns: (i: number) => boolean;
};
type Edge = Strip & { gain: Int16Array; depth: number; sign: number };

function fresh(edit: ManualSoundEdit, c: SoundWindows) {
  const { page, working } = edit;
  return (
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.maskProvenance &&
    working.assetPath === page.imagePath &&
    c.validationBlockIds.length === 1 &&
    !c.titleRow &&
    !c.coverChecks &&
    c.reviewedTitle === undefined &&
    c.inpaintCompositeMasks.length === 1 &&
    c.inpaintSpeechBubbleWindows[0] === false &&
    c.inpaintWindowGroupIds[0]?.length === 0
  );
}
function large({ box: b, width, height, source, result, mask }: SoundImage) {
  return (
    b.h >= 144 &&
    b.w >= 1.5 * b.h &&
    b.w * b.h >= 60000 &&
    b.w * b.h <= 420000 &&
    b.w >= width / 3 &&
    b.x >= 0 &&
    b.x + b.w <= width &&
    b.y > 0 &&
    b.y + b.h < height &&
    mask.length === width * height &&
    source.length === 4 * mask.length &&
    result.length === source.length
  );
}
function ownership(image: SoundImage, c: SoundWindows) {
  const owner = c.inpaintCompositeMasks[0],
    rule = c.inpaintWindowConstraints[0];
  if (
    !rule ||
    c.validationWindowMasks[0] !== owner ||
    c.inpaintWindowMasks[0] !== rule
  )
    return;
  const { mask, source, result, width } = image;
  if (
    sharesInkBytes(result, source) ||
    [rule.data, owner.data, mask].some((a) => sharesInkBytes(a, result))
  )
    return;
  const allowed = nativeInkSampler(rule),
    selected = nativeInkSampler(owner);
  return (i: number) => {
    const x = i % width,
      y = Math.floor(i / width);
    return !!mask[i] && !!selected(x, y) && !!allowed(x, y);
  };
}
function delta(b: Buffer, p: number, q: number) {
  return Math.max(
    Math.abs(b[p] - b[q]),
    Math.abs(b[p + 1] - b[q + 1]),
    Math.abs(b[p + 2] - b[q + 2]),
  );
}
function chroma(b: Buffer, p: number) {
  return (
    Math.max(b[p], b[p + 1], b[p + 2]) - Math.min(b[p], b[p + 1], b[p + 2])
  );
}
// A real contour already present on the page does not support a seam.
// Measure the jump only where the generated side also starts smoothly.
function sample(s: Strip, x: number) {
  const { source: a, result: b, at, owns } = s;
  const i = at(x, 0),
    j = at(x, 1),
    p = i * 4,
    q = at(x, -1) * 4;
  if (!owns(i) || !owns(j) || delta(a, p, q) > 24 || delta(b, p, j * 4) > 28)
    return 0;
  const v = a[q] - b[p],
    g = a[q + 1] - b[p + 1],
    r = a[q + 2] - b[p + 2];
  const hi = Math.max(v, g, r),
    lo = Math.min(v, g, r);
  if (lo < -20 && hi > 20) return 0;
  return hi >= -lo ? hi : lo;
}
function measure(strip: Strip): Edge | undefined {
  const { span: w, source, result, at } = strip;
  const gain = new Int16Array(w);
  let n = 0,
    balance = 0,
    sum = 0,
    colour = 0,
    run = 0,
    longest = 0;
  for (let x = 0; x < w; x++) {
    const d = (gain[x] = sample(strip, x));
    if (Math.abs(d) < 36) {
      run = 0;
      continue;
    }
    longest = Math.max(longest, ++run);
    n++;
    balance += Math.sign(d);
    sum += Math.abs(d);
    if (
      Math.max(chroma(source, 4 * at(x, -1)), chroma(result, 4 * at(x, 0))) >=
      18
    )
      colour++;
  }
  if (
    longest < 12 ||
    n < Math.max(24, w / 8) ||
    n > 0.85 * w ||
    Math.abs(balance) < 0.75 * n ||
    colour < n / 4
  )
    return;
  const depth = Math.min(maxDepth, Math.max(12, Math.round(sum / (4 * n))));
  if ((w + 2) * (depth + 1) > MAX_EDGE_TONE_PIXELS) return;
  return { ...strip, gain, depth, sign: Math.sign(balance) };
}
function samples({ gain, at, sign, source, result }: Edge, c: number) {
  const row = new Uint8Array(gain.length);
  for (let x = 0; x < row.length; x++) {
    if (gain[x] * sign < 1) continue;
    let near = 0;
    for (let j = Math.max(0, x - 8); j < Math.min(row.length, x + 9); j++)
      if (gain[j] * sign >= 24) near++;
    if (near < 6) continue;
    const d = source[4 * at(x, -1) + c] - result[4 * at(x, 0) + c];
    row[x] = Math.max(0, Math.min(192, d * sign));
  }
  return row;
}
// Widen the low-pass filter inward. Only the exterior colour and
// the generated background enter the correction, never old lettering.
function smooth(
  row: Uint8Array | Int8Array | Int16Array,
  x: number,
  r: number,
) {
  let sum = 0;
  for (let j = Math.max(0, x - r); j < Math.min(row.length, x + r + 1); j++)
    sum += (r + 1 - Math.abs(j - x)) * row[j];
  return sum / ((r + 1) * (r + 1));
}
function support(edge: Edge) {
  const { span: w, depth, source, result, at, owns } = edge;
  const active = new Uint8Array((w + 2) * (depth + 1));
  for (let x = 0; x < w; x++) {
    if (source[4 * at(x, -1) + 3] !== 255) return;
    for (let y = 0; y < depth; y++) {
      const i = at(x, y),
        p = 4 * i;
      if (source[p + 3] !== 255 || result[p + 3] !== 255) return;
      if (!owns(i)) break;
      if (source.readUInt32LE(p) === result.readUInt32LE(p)) continue;
      if (!y && delta(source, p, 4 * at(x, -1)) > 48) continue;
      active[1 + x + y * (w + 2)] = 1;
    }
  }
  return active;
}
// Limit a correction on a textured boundary. Only the samples accepted
// at the seam vote. Lettering farther inside cannot shape this taper.
function seamProfile(
  { source, at, gain, sign, depth }: Edge,
  active: Uint8Array,
): { soften: boolean; shadow?: Float32Array } {
  const slope = new Int8Array(gain.length);
  const tone = (p: number) =>
    (29 * source[p] + 150 * source[p + 1] + 77 * source[p + 2] + 128) >> 8;
  let count = 0,
    steep = 0;
  for (let x = 0; x < gain.length; x++) {
    if (!active[x + 1] || sign * gain[x] < 24) continue;
    const d = tone(4 * at(x, -1)) - tone(4 * at(x, 0));
    // sample() already requires every source channel to differ by at most
    // 24. The rounded weighted average has the same bound in Int8Array.
    slope[x] = d;
    count++;
    if (Math.abs(d) > 6) steep++;
  }
  if (4 * steep < count) return { soften: false };
  if (sign > 0) return { soften: true };
  const shadow = new Float32Array(gain.length);
  for (let x = 0; x < gain.length; x++) {
    // An inward fall at a dark rim need not continue as a long shadow.
    const strength = (sign * smooth(gain, x, depth)) / (4 * depth);
    const broad = Math.max(0, Math.min(1, (strength - 0.8) * 5));
    shadow[x] = broad * Math.min(1, Math.max(0, smooth(slope, x, depth) / 3));
  }
  return { soften: false, shadow };
}
// Spread a positive shift only along the seam and only by reducing it.
// A fixed-radius nonnegative average and its minimum with the bounded
// shift both preserve the adjacent-channel limit, even at a hole.
function applySeam(
  edge: Edge,
  field: Uint8Array,
  c: number,
  scratch: Uint8Array | undefined,
) {
  const { span: w, depth, result, sign, at } = edge;
  for (let y = 0; y < depth; y++) {
    const start = 1 + y * (w + 2);
    scratch?.set(field.subarray(start, start + w));
    for (let x = 0; x < w; x++) {
      const amount = field[start + x];
      if (!amount) continue;
      const shift = scratch
        ? Math.min(amount, Math.round(smooth(scratch, x, 16)))
        : amount;
      result[4 * at(x, y) + c] += sign * shift;
    }
  }
}
// Bound differences in the shift in both directions. A correction must
// fade into every excluded pixel without creating another straight step.
function correct(
  edge: Edge,
  active: Uint8Array,
  c: number,
  profile: ReturnType<typeof seamProfile>,
) {
  const { span: w, result, depth, sign, at } = edge;
  const row = samples(edge, c),
    stride = w + 2,
    slope = 14;
  const field = new Uint8Array(active.length);
  for (let y = 0; y < depth; y++) {
    const scale = (1 - (y + 1) / (depth + 1)) ** 1.35;
    const fade = Math.min(0.8, (y + 4) / 10);
    for (let x = 0; x < w; x++) {
      const k = 1 + x + y * stride;
      if (!active[k]) continue;
      const v = result[4 * at(x, y) + c];
      const limit = y
        ? 255
        : Math.max(0, sign * (edge.source[4 * at(x, -1) + c] - v));
      field[k] = Math.min(
        limit,
        Math.round(
          scale *
            (1 - (profile.shadow?.[x] ?? 0) * fade) *
            smooth(row, x, y + 3),
        ),
        sign > 0 ? 255 - v : v,
        field[k - 1] + slope,
        y ? field[k - stride] + slope : 255,
      );
    }
  }
  for (let y = depth - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--) {
      const k = 1 + x + y * stride;
      field[k] = Math.min(
        field[k],
        slope + field[k + 1],
        slope + field[k + stride],
      );
    }
  applySeam(edge, field, c, profile.soften ? row : undefined);
}
export function matchTitleSeam(
  edit: ManualSoundEdit,
  frames: Frame[],
  result: Buffer,
  c: SoundWindows,
  g: SoundGeometry,
) {
  if (frames.length !== 1 || !fresh(edit, c)) return;
  const { box } = frames[0],
    { width, height, bitmap: source } = edit.working;
  const image = { box, source, result, width, height, mask: c.pageMask };
  if (!large(image) || !separateSelection(edit, frames[0], g)) return;
  const owns = ownership(image, c);
  if (!owns) return;
  const band = (span: number, at: Strip["at"]) => {
    const edge = measure({ ...image, at, owns, span });
    if (!edge) return;
    const active = support(edge);
    if (!active) return;
    const profile = seamProfile(edge, active);
    for (let c = 0; c < 3; c++) correct(edge, active, c, profile);
  };
  const { x, y, w, h } = box;
  const origin = x + y * width;
  band(w, (u, d) => origin + u + d * width);
  band(w, (u, d) => origin + u + (h - 1 - d) * width);
  // Each corner belongs exclusively to its horizontal edge.
  if (x > 0)
    band(h - 2 * maxDepth, (u, d) => origin + (u + maxDepth) * width + d);
  if (x + w < width)
    band(
      h - 2 * maxDepth,
      (u, d) => origin + (u + maxDepth) * width + w - 1 - d,
    );
  matchTitleGlow(image, c, captionParts);
  preserveWhiteRule(image, c, owns);
}
