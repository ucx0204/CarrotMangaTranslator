import { tryJoinedLetters } from "../runtimeSupport/nativeLettering";
import { supported as supportedInk } from "./ideogramLetteringCoverage";
import type { PNG } from "pngjs";
import { visitLetteringCounters } from "./ideogramLetteringStroke";
// A small grid allows both masks, guide labels and the flood queue to
// share the retired matte buffer. Averages ignore single noisy pixels.
function sample(guide: PNG, layer: PNG, scratch: Uint8Array) {
  const { width: w, height: h, data } = guide;
  if (w !== layer.width || h !== layer.height) return;
  const cols = 2 + Math.floor(w / 3),
    rows = 2 + Math.floor(h / 3),
    size = cols * rows;
  if (7 * size > scratch.length) return;
  const queue = new Uint32Array(scratch.buffer, scratch.byteOffset, size);
  const ink = scratch.subarray(4 * size, 5 * size).fill(1);
  const model = scratch.subarray(5 * size, 6 * size).fill(1);
  const ids = scratch.subarray(6 * size, 7 * size).fill(0);
  for (let y = 1; y < rows - 1; y++)
    for (let x = 1; x < cols - 1; x++) {
      const start = 3 * ((y - 1) * w + x - 1);
      let dark = 0,
        opaque = 0;
      for (let j = 0; j < 9; j++) {
        const i = 4 * (start + Math.floor(j / 3) * w + (j % 3));
        dark += 255 - data[i];
        opaque += layer.data[i + 3];
      }
      ink[y * cols + x] = Number(dark < 900);
      model[y * cols + x] = Number(opaque < 900);
    }
  return { cols, ink, model, ids, queue };
}
type Grid = NonNullable<ReturnType<typeof sample>>;
function bounds(q: Uint32Array, n: number, w: number) {
  let l = w,
    r = 0,
    t = Infinity,
    b = 0;
  for (let i = 0; i < n; i++) {
    const x = q[i] % w,
      y = Math.floor(q[i] / w);
    l = Math.min(l, x);
    r = Math.max(r, x);
    t = Math.min(t, y);
    b = Math.max(b, y);
  }
  return { l, r, t, w: r + 1 - l, h: b + 1 - t, n };
}
type Body = ReturnType<typeof bounds>;
function paired(a: Body, b: Body, out: Body) {
  const height = Math.max(a.h, b.h),
    width = Math.max(a.w, b.w);
  return (
    Math.min(a.h, b.h) >= height * 0.8 &&
    Math.min(a.n, b.n) >= Math.max(a.n, b.n) * 0.7 &&
    Math.abs(a.t - b.t) < height * 0.25 &&
    Math.abs(a.l - b.l) > width * 0.55 &&
    height > width * 1.4 &&
    out.n > (a.n + b.n) * 1.4 &&
    Math.max(Math.min(a.l, b.l) - out.l, out.r - Math.max(a.r, b.r)) >
      width * 0.25
  );
}
// Reject a single joined pair only if every other guide body still
// matches a separate model body. Nearby tips and normal ligatures
// without a substantial new stroke beyond the guide do not qualify.
function conflict({ cols, ids, model, queue }: Grid, bodies: Body[]) {
  const matched = new Uint8Array(bodies.length + 1),
    hits = new Uint32Array(bodies.length + 1);
  let joined = 0,
    seen = 0,
    valid = true;
  visitLetteringCounters(
    model,
    cols,
    (q, n) => {
      if (!valid || n < 4) return;
      hits.fill(0);
      let far = 0;
      for (let j = 0; j < n; j++) {
        const i = q[j];
        hits[ids[i]]++;
        if (!supportedInk(ids, cols, i, 255)) far++;
      }
      const overlap: Body[] = [];
      for (let j = 1; j < hits.length; j++) {
        if (!hits[j]) continue;
        if (matched[j] || hits[j] < bodies[j - 1].n * 0.65) {
          valid = false;
          return;
        }
        overlap.push(bodies[j - 1]);
        matched[j] = 1;
        seen++;
      }
      if (overlap.length === 1) {
        valid = far < n * 0.04;
        return;
      }
      joined++;
      valid =
        overlap.length === 2 &&
        far > n * 0.2 &&
        paired(overlap[0], overlap[1], bounds(q, n, cols));
    },
    queue,
  );
  return valid && joined === 1 && seen === bodies.length;
}
export function joinedLetteringStrokes(
  guide: PNG | undefined,
  layer: PNG,
  scratch: Uint8Array,
  expected = 0,
) {
  if (!guide || expected < 4 || expected > 32) return false;
  const native = tryJoinedLetters(guide, layer, expected, scratch.length);
  if (native !== undefined) return native;
  const grid = sample(guide, layer, scratch);
  if (!grid) return false;
  const { ink, queue, cols, ids } = grid,
    bodies: Body[] = [];
  visitLetteringCounters(
    ink,
    cols,
    (q, n) => {
      if (n < 4 || bodies.length > expected) return;
      bodies.push(bounds(q, n, cols));
      for (let i = 0; i < n; i++) ids[q[i]] = bodies.length;
    },
    queue,
  );
  return bodies.length === expected && conflict(grid, bodies);
}
