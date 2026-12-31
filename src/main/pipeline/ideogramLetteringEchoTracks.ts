import type { PNG } from "pngjs";
import { tryEchoTracks } from "../runtimeSupport/nativeInkEcho";
import type { SoundPoint } from "./ideogramLetteringSoundClusters";
import { soundExtent } from "./ideogramLetteringSoundClusters";
import type { Impression } from "./ideogramLetteringPressureSheet";

type Box = ReturnType<typeof soundExtent>;
type Size = Pick<PNG, "width" | "height">;
type Point = SoundPoint & { along: number; across: number };
export type EchoPen = {
  dx: number;
  dy: number;
  hollow: boolean;
  sharp: number;
};

function separate(points: SoundPoint[], extent: Box, n: number) {
  if (n < 3 || extent.w < 1.16 * extent.h) return;
  const buckets = Array.from({ length: 48 }, () => 0);
  for (const { x } of points) {
    const i = Math.floor((48 * (x - extent.x)) / extent.w);
    if (i >= 0 && i < 48) buckets[i]++;
  }
  // Two groups flanking a subject need separate paths. Insist on a
  // substantial central gap and a downward run on BOTH sides.
  const threshold = points.length * 0.0016;
  let k = 4;
  while (k < 44) {
    if (buckets[k] > threshold) {
      k++;
      continue;
    }
    const start = k++;
    while (k < 44 && buckets[k] <= threshold) k++;
    if (k - start < 9) continue;
    const split = extent.x + ((start + k) * extent.w) / 96;
    const pair = flanks(points, extent, n, split);
    if (pair) return pair;
  }
}

function flanks(points: SoundPoint[], extent: Box, n: number, split: number) {
  const right = points.filter((p) => p.x >= split),
    left = points.filter((p) => p.x < split);
  if (Math.min(left.length, right.length) < points.length * 0.146) return;
  const a = soundExtent(right),
    b = soundExtent(left);
  if (
    Math.min(a.h, b.h) < extent.h * 0.36 ||
    a.h < a.w * 0.86 ||
    b.h < b.w * 0.86
  )
    return;
  const overlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  // A staggered pair starts at the top even when the second half is on
  // the right. Tall strokes still read down each side of the subject.
  const staggered = overlap < 0.54 * Math.min(a.h, b.h);
  const vertical = !staggered || Math.min(a.h / a.w, b.h / b.w) > 1.75;
  const span = vertical ? "h" : "w";
  const count = Math.max(
    1,
    Math.min(n - 1, Math.round((n * a[span]) / (a[span] + b[span]))),
  );
  const groups = [
    { points: right, n: count },
    { points: left, n: n - count },
  ];
  if (staggered && a.y > b.y) groups.reverse();
  return { groups, vertical };
}

function rect(points: Point[]) {
  const span = soundExtent(
    points.map((p) => ({ x: p.along, y: p.across })),
    0.017,
  );
  return {
    first: span.x,
    last: span.x + span.w,
    left: span.y,
    right: span.y + span.h,
  };
}

function arrange(group: Point[], n: number) {
  const { first, last } = rect(group);
  const pitch = (last - first) / n;
  if (pitch < 6) return;
  const centers = Array.from(
    { length: n },
    (_, i) => first + (i + 0.5) * pitch,
  );
  const spans = centers.map(() => [] as Point[]);
  // Cluster on the unslanted line. Stroke density varies widely between
  // the accented initial, the echo and the last abbreviated kana.
  for (let k = 0; k < 9; k++) {
    for (const band of spans) band.length = 0;
    for (const p of group) {
      let slot = 0;
      while (slot < n - 1 && p.along > (centers[slot] + centers[slot + 1]) / 2)
        slot++;
      spans[slot].push(p);
    }
    for (const [i, band] of spans.entries()) {
      if (band.length < Math.max(3, group.length / (n * 22))) return;
      const center = band.reduce((a, b) => a + b.along, 0) / band.length;
      centers[i] = center * 0.91 + (first + (i + 0.5) * pitch) * 0.09;
    }
  }
  return { ranges: spans.map(rect), pitch, first };
}

function coordinate(p: Impression, vertical: boolean) {
  return (
    (vertical ? p.cy - p.cx * p.dx : p.cx - p.cy * p.dy) / (1 - p.dy * p.dx)
  );
}

function picture(poses: Impression[], limits: Size, vertical: boolean) {
  // Use a shared shrink only when a slanted cell would clip. A clipped
  // initial or final syllable can turn an entire sound into another word.
  for (const p of poses) {
    const w = p.w + Math.abs(p.dy) * p.h,
      h = p.h + Math.abs(p.dx) * p.w;
    const factor = Math.min(1, (limits.width - 2) / w, (limits.height - 2) / h);
    if (factor < 0.4) return;
    const rx = w * factor * 0.5,
      ry = h * factor * 0.5;
    p.w *= factor;
    p.h *= factor;
    p.cx = Math.min(limits.width - rx - 1, Math.max(rx + 1, p.cx));
    p.cy = Math.min(limits.height - ry - 1, Math.max(ry + 1, p.cy));
  }
  // A crop near the page edge can move an end cap back over the
  // preceding syllable. Bound adjacent spans after that adjustment,
  // measured perpendicular to the actual strokes, in the writing frame.
  const span = vertical ? "h" : "w";
  for (let i = 1; i < poses.length; i++) {
    const a = poses[i - 1],
      b = poses[i];
    const gap = coordinate(b, vertical) - coordinate(a, vertical);
    const fit = (gap * 1.78) / (a[span] + b[span]);
    if (fit >= 1) continue;
    if (fit < 0.46) return;
    for (const pose of [a, b]) {
      pose[span] *= fit;
      pose[vertical ? "w" : "h"] *= Math.sqrt(fit);
    }
  }
  return poses;
}

function line(
  points: SoundPoint[],
  n: number,
  pen: EchoPen,
  vertical: boolean,
) {
  const { dx, dy } = pen;
  const det = 1 - dx * dy;
  const group = points.map(({ x, y }) => {
    const u = (x - dy * y) / det,
      v = (y - dx * x) / det;
    return { x, y, along: vertical ? v : u, across: vertical ? u : v };
  });
  const tracks = arrange(group, n);
  if (!tracks) return;
  const { ranges, pitch, first } = tracks;
  const poses: Impression[] = [];
  ranges.forEach((r, i) => {
    const local = 0.5 * (r.first + r.last),
      prev = ranges[i - 1],
      next = ranges[i + 1];
    const scheduled = first + (i + 0.5) * pitch;
    // Weight the ink along each track, but don't let two dense strokes
    // pull adjacent syllables so close that their final print shrinks to
    // half the size of the other letters.
    const mid =
      scheduled +
      Math.max(
        -0.124 * pitch,
        Math.min(0.124 * pitch, (local - scheduled) * 0.53),
      );
    const start = prev?.last ?? r.first,
      end = next?.first ?? r.last;
    const near = Math.max(pitch * 0.86, Math.min(pitch * 1.32, end - start));
    const cross = (r.left + r.right) * 0.5;
    const along = Math.max(
      pitch * 0.81,
      Math.min(pitch * 0.99, near * 0.92, (r.last - r.first) * 1.08),
    );
    const width = r.right - r.left;
    const wide = Math.max(along * 0.88, Math.min(along * 1.29, width * 1.12));
    const u = vertical ? cross : mid,
      v = vertical ? mid : cross;
    poses.push({
      cx: u + dy * v,
      cy: v + dx * u,
      w: vertical ? wide : along,
      h: vertical ? along : wide,
      dx,
      dy,
    });
  });
  return poses;
}

export function echoTracks(
  points: SoundPoint[] | Uint32Array,
  n: number,
  pen: EchoPen,
  limits: Size,
) {
  if (points instanceof Uint32Array) {
    const native = tryEchoTracks(points, n, pen, limits);
    if (native !== undefined) return native ?? undefined;
    points = Array.from(points, (i) => ({
      x: i % limits.width,
      y: Math.floor(i / limits.width),
    }));
  }
  const extent = soundExtent(points, 0.012);
  if (Math.min(extent.w, extent.h) < 9) return;
  const halves = separate(points, extent, n);
  const tracks = halves?.groups ?? [{ points, n }];
  const vertical = halves?.vertical ?? extent.h > extent.w;
  const result: Impression[] = [];
  for (const t of tracks) {
    const poses = line(t.points, t.n, pen, vertical);
    if (!poses) return;
    const fitted = picture(poses, limits, vertical);
    if (!fitted) return;
    result.push(...fitted);
  }
  return { poses: result, vertical, split: !!halves, extent };
}
