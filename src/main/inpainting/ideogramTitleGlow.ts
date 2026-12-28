import { sameSoundFrame } from "../ideogramReviewedSound";
import { fluxFeatherDistanceSq } from "./fluxFeather";
import { smoothPrintTone } from "./qwenPrintTone";
import type { captionParts } from "./ideogramSoundTip";
import type { SoundImage, SoundWindows } from "./ideogramSideCaption";

type Field = SoundImage & {
  core: Uint8Array;
  hard: Uint8Array;
  radius: number;
};
const cell = 8;
const pad = 6; // three passes of the two-sample print filter

function low(a: Buffer, p: number) {
  return Math.min(a[p], a[p + 1], a[p + 2]);
}
function high(a: Buffer, p: number) {
  return Math.max(a[p], a[p + 1], a[p + 2]);
}
function flat(
  a: Buffer,
  p: number,
  stride: number,
  step: number,
  tolerance: number,
) {
  for (let k = p; k < p + 3; k++) {
    if (
      Math.abs(a[k] - a[k - step]) > tolerance ||
      Math.abs(a[k] - a[k + step]) > tolerance ||
      Math.abs(a[k] - a[k - stride]) > tolerance ||
      Math.abs(a[k] - a[k + stride]) > tolerance
    )
      return false;
  }
  return true;
}
function outer(m: Uint8Array, i: number, w: number, r: number) {
  return !(m[i - r] && m[i + r] && m[i - r * w] && m[i + r * w]);
}
function shoulder(f: Field, x: number, y: number, i: number, p: number) {
  const {
    box: { w, h },
    radius,
    core,
    hard,
    source: s,
    result: r,
    width,
  } = f;
  const reach = radius + 4;
  if (
    Math.min(x, y, w - 1 - x, h - 1 - y) < reach ||
    !outer(core, i, w, 4) ||
    !outer(hard, i, w, reach)
  )
    return false;
  return (
    low(s, p) >= 52 &&
    high(s, p) <= 227 &&
    high(s, p) - low(s, p) >= 32 &&
    low(r, p) >= 52 &&
    high(r, p) <= 227 &&
    flat(s, p, 8 * width, 8, 15) &&
    flat(r, p, 8 * width, 8, 15)
  );
}

// Sample only flat coloured shoulders where the smaller composite meets
// the wider model mask. White strokes supply location, never colour.
function measure(f: Field) {
  const { box: b, source: s, result: r, mask, width, core, hard } = f;
  const bounds = {
    x: 0,
    y: 0,
    w: Math.ceil(b.w / cell) + 2 * pad,
    h: Math.ceil(b.h / cell) + 2 * pad,
  };
  const blank = () => new Float32Array(bounds.w * bounds.h);
  const mass = blank(),
    strokes = blank(),
    support = blank(),
    channels = [blank(), blank(), blank()];
  let kept = 0,
    removed = 0,
    strong = 0,
    total = 0;
  function record(x: number, y: number, i: number, p: number, k: number) {
    if (!shoulder(f, x, y, i, p)) return;
    const blue = s[p] - r[p],
      green = s[p + 1] - r[p + 1],
      red = s[p + 2] - r[p + 2];
    const hi = Math.max(blue, green, red),
      lo = Math.min(blue, green, red);
    if (hi > 85 || lo < -85) return;
    if (hi - lo > 43 && hi >= 32 && lo <= -7) {
      support[k]++;
      strong++;
    }
    channels[0][k] += blue;
    channels[1][k] += green;
    channels[2][k] += red;
    mass[k]++;
    total++;
  }
  function collect() {
    for (let y = 0; y < b.h; y++)
      for (let x = 0; x < b.w; x++) {
        const i = x + y * b.w,
          j = b.x + x + (b.y + y) * width,
          p = 4 * j;
        if (s[p + 3] !== 255 || r[p + 3] !== 255) return;
        if (!core[i]) continue;
        if (!mask[j] || !hard[i]) return;
        const k =
          (Math.floor(y / cell) + pad) * bounds.w + Math.floor(x / cell) + pad;
        if (low(s, p) <= 235) record(x, y, i, p, k);
        else if (low(r, p) > 218) kept++;
        else {
          strokes[k]++;
          removed++;
        }
      }
    return true;
  }
  if (
    !collect() ||
    strong < 120 ||
    total < 300 ||
    kept * 15 > removed ||
    removed < 0.05 * b.w * b.h
  )
    return;
  const smooth = (a: Float32Array) => {
    for (let i = 0; i < 3; i++) a = smoothPrintTone(a, bounds);
    return a;
  };
  const weight = smooth(mass),
    light = smooth(strokes),
    proof = smooth(support);
  const shifts = channels.map(smooth);
  for (let i = 0; i < weight.length; i++) {
    const factor =
      Math.min(1, proof[i] / 1.3, light[i] / 3) / Math.max(1.5, weight[i]);
    for (const a of shifts) a[i] *= factor;
  }
  return { stride: bounds.w, shifts, light };
}
function interpolate(a: Float32Array, stride: number, x: number, y: number) {
  const u = (x + 0.5) / cell + pad - 0.5,
    v = (y + 0.5) / cell + pad - 0.5;
  const left = Math.floor(u),
    top = Math.floor(v);
  const i = left + stride * top,
    q = u - left,
    t = v - top;
  return (
    ((1 - q) * a[i] + q * a[i + 1]) * (1 - t) +
    ((1 - q) * a[i + stride] + q * a[i + stride + 1]) * t
  );
}

// Stop before neutral pencil marks and drawn edges. Fade the available
// correction into those exclusions and keep the recorded change mask exact.
function limits({ box: b, source: s, result: r, width, mask, hard }: Field) {
  const cap = new Uint8Array(b.w * b.h),
    step = 8;
  for (let y = 1; y < b.h - 1; y++)
    for (let x = 1; x < b.w - 1; x++) {
      const i = x + y * b.w,
        j = b.x + x + (b.y + y) * width,
        p = j * 4;
      if (!mask[j] || !hard[i]) continue;
      if (
        low(r, p) < 44 ||
        high(r, p) > 232 ||
        high(r, p) - low(r, p) < 20 ||
        !flat(r, p, 4 * width, 4, 16)
      )
        continue;
      const gap = Math.max(
        Math.abs(s[p] - r[p]),
        Math.abs(s[p + 1] - r[p + 1]),
        Math.abs(s[p + 2] - r[p + 2]),
      );
      if (gap)
        cap[i] = Math.min(gap - 1, 66, step + cap[i - 1], step + cap[i - b.w]);
    }
  for (let i = cap.length - 1 - b.w; i >= 0; i--)
    cap[i] = Math.min(cap[i], step + cap[i + 1], step + cap[i + b.w]);
  return cap;
}

function field(image: SoundImage, c: SoundWindows) {
  const { box: b } = image;
  const owner = c.inpaintCompositeMasks[0],
    rule = c.inpaintWindowConstraints[0],
    radius = c.inpaintCompositeFeatherPx[0];
  if (
    !rule ||
    rule === owner ||
    b.w < 3 * b.h ||
    radius > 12 ||
    !sameSoundFrame(b, owner.bounds) ||
    !sameSoundFrame(b, rule.bounds) ||
    owner.data.length !== b.w * b.h ||
    rule.data.length !== b.w * b.h
  )
    return;
  return { ...image, core: owner.data, hard: rule.data, radius };
}

function smoothGap(f: Field, p: number) {
  const { source: s, result: r, width } = f;
  return (
    low(s, p) >= 50 &&
    high(s, p) <= 225 &&
    high(s, p) - low(s, p) >= 50 &&
    low(r, p) >= 56 &&
    high(r, p) <= 220 &&
    flat(s, p, 4 * width, 4, 16)
  );
}

// An enclosed feather contains the generated pixel mixed with a little
// original glow. Invert only a well-conditioned mix on a smooth surface.
function restoreGap(f: Field, offsets: number[], distance: Uint8Array) {
  const { box: b, width, source: s, result: r, radius } = f;
  const changes: number[] = [];
  for (const i of offsets) {
    const p = 4 * (b.x + (i % b.w) + (b.y + Math.floor(i / b.w)) * width);
    if (!smoothGap(f, p)) return;
    const d = Math.sqrt(distance[i]),
      gain = d / (radius - d);
    const diff = [r[p] - s[p], r[p + 1] - s[p + 1], r[p + 2] - s[p + 2]];
    const hi = Math.max(...diff),
      lo = Math.min(...diff);
    if (hi < 8 || lo > -5 || hi - lo < 20 || Math.max(-lo, hi) > 55) return;
    const shift = diff.map((v) => Math.round(gain * v));
    if (shift.some((v) => Math.abs(v) > 23)) return;
    changes.push(p, ...shift);
  }
  for (let j = 0; j < changes.length; j += 4)
    for (let k = 0; k < 3; k++) r[changes[j] + k] += changes[j + k + 1];
}
function closedGaps(
  f: Field,
  distance: Uint8Array,
  parts: typeof captionParts,
) {
  const {
    box: { w, h },
    core,
    radius,
  } = f;
  const steps = [-1, 1, -w, w, -w - 1, -w + 1, w - 1, w + 1];
  for (const { area, rect: b, data } of parts(distance, w, h, 12)) {
    if (Math.max(b.w, b.h) > 4 * radius || area > 3 * radius * radius) continue;
    if (Math.min(b.x, b.y, w - b.x - b.w, h - b.y - b.h) < radius) continue;
    const offsets: number[] = [];
    data.forEach((v, k) => {
      if (v) offsets.push(b.x + (k % b.w) + (b.y + Math.floor(k / b.w)) * w);
    });
    // Even a diagonal opening into a protected pixel disqualifies the gap.
    if (
      offsets.every((i) => steps.every((d) => core[i + d] || distance[i + d]))
    )
      restoreGap(f, offsets, distance);
  }
}
function untouchedGap(
  squared: number,
  alpha: number,
  prior: number,
  after: number,
) {
  return squared !== 0 && alpha >= 0.38 && prior === after;
}
export function matchTitleGlow(
  image: SoundImage,
  c: SoundWindows,
  parts: typeof captionParts,
) {
  const f = field(image, c);
  if (!f) return;
  const { box: b, radius, width, result: r } = f;
  const distance = fluxFeatherDistanceSq(
    f.core,
    b.w,
    { x: 0, y: 0, w: b.w, h: b.h },
    radius,
    f.hard,
  );
  if (!distance) return;
  const grid = measure(f);
  if (!grid) return;
  const cap = limits(f);
  for (let y = 0; y < b.h; y++)
    for (let x = 0; x < b.w; x++) {
      const i = x + y * b.w,
        limit = cap[i];
      if (!limit) continue;
      // Reuse the consumed limits as squared distances for untouched gaps.
      cap[i] = 0;
      const squared = f.core[i] ? 0 : distance(x, y);
      const alpha = 1 - Math.sqrt(squared) / radius;
      if (alpha <= 0) continue;
      const p = 4 * (b.x + x + (b.y + y) * width);
      const prior = r.readUInt32LE(p);
      for (let k = 0; k < 3; k++) {
        const delta = Math.round(
          alpha * interpolate(grid.shifts[k], grid.stride, x, y),
        );
        const value = r[p + k] + Math.min(limit, Math.max(-limit, delta));
        r[p + k] = Math.max(0, Math.min(255, value));
      }
      if (
        untouchedGap(squared, alpha, prior, r.readUInt32LE(p)) &&
        interpolate(grid.light, grid.stride, x, y) >= 7
      )
        cap[i] = squared;
    }
  closedGaps(f, cap, parts);
}
