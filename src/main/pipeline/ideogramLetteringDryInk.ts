import { visitLetteringCounters } from "./ideogramLetteringStroke";
import { fraction } from "./ideogramLetteringEdges";
import {
  projectDryInk,
  type dryInkProfile,
} from "./ideogramLetteringDryInkRun";
import { letteringDistances } from "./ideogramLetteringEffects";
import { letteringEnclosures } from "./ideogramLetteringFlourish";
import { percentile } from "./ideogramLetteringPixels";
type Profile = NonNullable<ReturnType<typeof dryInkProfile>>;
export type InkWorkspace = {
  distances: Uint16Array;
  pixels: Uint8Array;
  rim: number;
};

// Sample either the existing alpha or a signed field with subpixel centers.
function sample(d: Uint16Array | Uint8Array, x: number, y: number, w: number) {
  const a = Math.floor(x),
    b = Math.floor(y),
    u = x - a,
    v = y - b,
    i = a + b * w;
  if (a < 0 || a >= w - 1 || b < 0 || b >= d.length / w - 1) return 0;
  const top = d[i] + (d[i + 1] - d[i]) * u,
    lower = d[i + w] + (d[i + w + 1] - d[i + w]) * u;
  return (1 - v) * top + v * lower;
}

// Limit the ink expansion at cracks, joins and narrow gaps. The long
// probe checks space for the white rim and the short one a stable normal.
function clearance(q: Uint16Array, k: number, w: number, reach: number) {
  const r = Math.round(reach),
    x = k % w,
    y = Math.floor(k / w);
  if (Math.min(x, y, w - 1 - x, q.length / w - 1 - y) < r) return 0;
  const s = Math.round(r * 0.707),
    a = r * w,
    b = s * w;
  const lo = Math.min(
    q[k - r],
    q[k + r],
    q[k - a],
    q[k + a],
    q[k + b + s],
    q[k + b - s],
    q[k - b + s],
    q[k - b - s],
  );
  const j = Math.ceil(0.27 * r),
    l = j * w;
  const gx = q[k + j] - q[k - j],
    gy = q[k + l] - q[k - l];
  return (
    fraction(((4096 - lo) / 12 - reach * 0.64) / (0.49 * reach)) *
    fraction(((gx * gx + gy * gy) / (24 * j) ** 2 - 0.32) / 0.58)
  );
}

function scratch(d: Uint16Array, j: number, w: number, q: number, dry: number) {
  if (q <= 3) return 0;
  const across = Math.max(d[j - 2], d[j + 2]);
  const along = Math.max(d[j - 2 * w], d[j + 2 * w]);
  const ridge = fraction((4096 + q * 12 - Math.min(across, along) - 4) / 15);
  return Math.min(0.83, ridge * fraction((q - 3) / 1.3) * fraction(dry));
}

function stroke(
  mask: Uint8Array,
  w: number,
  p: Profile,
  work: InkWorkspace,
  hist: Uint32Array,
  cuts: Uint8Array,
  plan: NonNullable<ReturnType<typeof projectDryInk>>,
  split: boolean,
) {
  const { unit } = p,
    { pixels, rim, distances: d } = work;
  const { sin, cos, project, move } = plan;
  // Open the middle of broader stems. Thinner strokes only take a partial scratch on their ridge.
  const width = percentile(hist, 0.92) / (6 * unit);
  const heavy = move ? fraction(4 * (width - 1.5)) : 0;
  const edge = Math.max(3.25, percentile(hist, 0.835 - 0.085 * heavy) / 12);
  const load = fraction(2.1 - width) * (1 - heavy);
  const variation = 0.14 - 0.05 * heavy;
  cuts.fill(0);
  pixels.fill(0, 0, mask.length);
  const reach = 2 * rim + 0.35 * unit + 3;
  for (let i = 0; i < mask.length; i++) {
    const x = i % w,
      y = Math.floor(i / w);
    const point = project(x, y);
    if (split) {
      cuts[i] = pixels[i] = Math.round(sample(mask, point[0], point[1], w));
      continue;
    }
    const q = (sample(d, point[0], point[1], w) - 4096) / 12;
    if (q < -unit * 0.52) continue;
    const j = Math.round(point[0]) + Math.round(point[1]) * w;
    const t = x / unit,
      s = y / unit;
    const pressure =
      sin(0.95 * s + 0.117 * t + 2.1) * cos(0.531 * t + 0.34) +
      0.35 * sin(2.16 * s + 0.52 * t - 0.9) +
      0.3 * cos(1.83 * t - 0.38 * s + 1);
    const grain =
      sin(t * 6.7 + s * 0.52 - 2) +
      0.4 * sin(t * 16.1 + s * 0.87 + 2.81) +
      0.39 * cos(s * 12.5 + t * 0.3 - 0.8);
    const trace =
      0.4 * sin(t * 2.33 + s * 0.59) +
      0.3 * cos(s * 0.67 - t * 0.88) +
      0.2 * sin(15 * s - 3 * t) +
      0.1 * sin(s * 23 + t * 1.91);
    const inner = Math.max(
      3.15,
      edge + unit * (0.105 * pressure + 0.018 * grain),
    );
    const room = move && q < 1.5 ? clearance(d, j, w, reach) : 1;
    const extra =
      room *
      Math.max(
        -1.15,
        unit *
          (0.138 * load + variation * pressure + 0.026 * trace + 0.021 * grain),
      );
    const alpha = move ? fraction(0.5 + q + extra) : mask[i] / 255;
    pixels[i] = Math.round(255 * alpha);
    const white = Math.max(
      fraction(0.5 + q - inner),
      scratch(d, j, w, q, 0.68 + 0.65 * trace - 0.48 * pressure + 0.21 * grain),
    );
    cuts[i] = Math.round(255 * Math.min(alpha, 1 - white));
  }
  return {
    locate: (i: number) => {
      const v = project(i % w, Math.floor(i / w));
      return Math.round(v[0]) + w * Math.round(v[1]);
    },
  };
}

function touchesFrame(mask: Uint8Array, w: number) {
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % w,
      y = Math.floor(i / w);
    if (Math.min(x, y, w - 1 - x, mask.length / w - 1 - y) < 2) return true;
  }
  return false;
}
function structure(
  a: Uint8Array,
  w: number,
  work: InkWorkspace,
  spare?: Uint8Array,
) {
  const { pixels, distances: d, rim } = work;
  const marks =
    spare ?? new Uint8Array(d.buffer, d.byteOffset + a.length, a.length);
  const queue = new Uint32Array(pixels.buffer, pixels.byteOffset, a.length);
  const body = letteringEnclosures(a, marks, w, queue, true);
  const counters = letteringEnclosures(a, marks, w, queue, false);
  const out = letteringDistances(
    a,
    w,
    spare ? d : new Uint16Array(pixels.buffer, pixels.byteOffset, a.length),
  );
  for (let i = 0; i < a.length; i++)
    marks[i] = Number(out[i] > (rim + 1.2) * 12);
  let count = 0;
  visitLetteringCounters(
    marks,
    w,
    (_, n) => {
      if (n >= 14) count++;
    },
    queue,
  );
  return [body, counters, { count, min: Infinity }];
}

// Store signed distances in twelfths of a pixel, biased to fit in Uint16.
function pressureDepth(
  mask: Uint8Array,
  w: number,
  { pixels, distances: d }: InkWorkspace,
) {
  const out = letteringDistances(
    mask,
    w,
    new Uint16Array(pixels.buffer, pixels.byteOffset, mask.length),
    true,
  );
  const hist = new Uint32Array(1024);
  for (let i = 0; i < d.length; i++) {
    if (out[i]) hist[Math.min(out[i], 1023)]++;
    d[i] = 4096 + out[i] - d[i];
  }
  return hist;
}

// Use the display buffer for the signed field, silhouette and queue in turn.
// Verify components on the complete black silhouette, then expose the
// independently computed bristle tracks. Do not repaint the reference.
export function drawDryInk(
  mask: Uint8Array,
  w: number,
  p: Profile,
  work: InkWorkspace,
  split: boolean,
) {
  const { pixels, distances: d } = work;
  if (
    pixels.byteOffset % 4 ||
    pixels.length !== 4 * mask.length ||
    d.length !== mask.length ||
    !mask.some((a) => a >= 128)
  )
    return;
  const plan = projectDryInk(mask, w, p, work.rim, split);
  if (!plan) return;
  const cuts = new Uint8Array(mask.length);
  const before = structure(mask, w, work, cuts);
  const hist = pressureDepth(mask, w, work);
  // Crowded runs with stems much finer than the source cannot carry another split.
  if (percentile(hist, 0.92) / 6 < p.unit * 0.85) {
    pixels.fill(0);
    return;
  }
  const { locate } = stroke(mask, w, p, work, hist, cuts, plan, split);
  const next = new Uint8Array(d.buffer, d.byteOffset, mask.length);
  next.set(pixels.subarray(0, mask.length));
  const after = structure(next, w, work);
  pixels.fill(0);
  if (
    !before[0].count ||
    touchesFrame(cuts, w) ||
    !before.every(
      (b, i) => after[i].count === b.count && after[i].min >= b.min * 0.72,
    )
  )
    return;
  mask.set(cuts);
  return locate;
}
