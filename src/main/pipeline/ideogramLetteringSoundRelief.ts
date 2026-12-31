import type { PNG } from "pngjs";
import { tryInkSurface } from "../runtimeSupport/nativeInkShape";
import { byte } from "./ideogramLetteringColors";
import { measureHatching } from "./ideogramLetteringHatching";
import { interiorPattern } from "./ideogramLetteringScreenPaper";

export type Relief = { dx: number; dy: number; pen: number };
// Opposite faces of a broad white stroke reveal the direction and depth
// of its solid ink shadow. Ignore the contour of the surrounding page.
function measureEdge(mask: Uint8Array, i: number, step: number) {
  if (mask[i + step] !== 255 || mask[i - step] === 255) return 0;
  let n = 1;
  while (n < 64 && mask[i + n * step] === 255) n++;
  return n === 64 ? 0 : n - 1;
}
function median(counts: Uint32Array) {
  let half = counts.reduce((a, n) => a + n, 0) / 2;
  if (half < 10) return 0;
  let i = 0;
  while (half > 0) half -= counts[i++];
  return i - 1;
}
function castDepth(a: number, b: number) {
  if (!a || !b || Math.max(a, b) < Math.min(a, b) * 1.8 || Math.abs(a - b) < 3)
    return 0;
  return b - a;
}
// A connected bubble can form a white pocket with a thick black stroke.
// Verify that the sides of the pocket were actually part of the erasure.
function attachedArt(
  src: PNG,
  clean: PNG,
  q: Uint32Array,
  n: number,
  mask: Uint8Array,
) {
  const { width: w, data } = src;
  let replaced = 0,
    edges = 0;
  for (let i = 0; i < n; i++) {
    for (const d of [1, -1, w, -w]) {
      const at = q[i] + d;
      if (mask[at] !== 255) continue;
      edges++;
      const k = at * 4 + 1;
      if (
        clean.data[k] - data[k] > 42 ||
        clean.data[k + 4 * d] - data[k + 4 * d] > 42
      )
        replaced++;
    }
  }
  return replaced < edges * 0.64;
}

export function measureRelief(src: PNG, clean?: PNG) {
  const { data, width: w } = src;
  const dirs = [-1, 1, -w, w],
    faces = dirs.map(() => new Uint32Array(64));
  // Sample each enclosed face during the existing paper/ink traversal.
  const hatching = measureHatching(src, clean);
  let measured: ReturnType<typeof tryInkSurface>;
  const read = () => {
    measured = tryInkSurface(src, clean);
    if (!measured) return measured;
    const pattern = interiorPattern(w, src.height, measured);
    const hollow = !!pattern || measured.hollow;
    return {
      hollow,
      density: measured.density,
      width: hollow ? measured.width : 0,
      pattern,
    };
  };
  const observe = (
    mask: Uint8Array,
    q: Uint32Array,
    n: number,
  ): void | false => {
    hatching.observe(q, n);
    if (n < mask.length * 0.006) return;
    let bright = 0;
    for (let i = 0; i < n; i++) if (data[q[i] * 4 + 1] > 235) bright++;
    if (bright < n * 0.53) return;
    if (
      clean &&
      clean !== src &&
      n > mask.length * 0.021 &&
      attachedArt(src, clean, q, n, mask)
    )
      return false;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < 4; j++) {
        const t = measureEdge(mask, q[i], dirs[j]);
        if (t) faces[j][t]++;
      }
  };
  const result = (): Relief | undefined => {
    if (measured) return measured.cast;
    const [l, r, t, b] = faces.map(median);
    const dx = castDepth(l, r),
      dy = castDepth(t, b);
    if (!dx && !dy) return;
    return { dx, dy, pen: Math.max(1.5, Math.min(l, r, t, b)) };
  };
  return {
    observe,
    read,
    result,
    hatching: () => hatching.result(measured ?? undefined),
  };
}

export function shadow(mask: PNG, layer: PNG, cast: Relief, unit: number) {
  const { width: w, height: h, data } = layer;
  const n = Math.max(Math.abs(cast.dx), Math.abs(cast.dy));
  const steps = Math.min(n, Math.max(1, Math.round(unit * 0.083)));
  const shade = new Uint8Array(w * h);
  for (let j = 1; j <= steps; j++) {
    const dx = Math.round((j * cast.dx) / n),
      dy = Math.round((j * cast.dy) / n);
    for (let y = Math.max(0, dy); y < Math.min(h, h + dy); y++)
      for (let x = Math.max(0, dx); x < Math.min(w, w + dx); x++) {
        const i = y * w + x;
        shade[i] = Math.max(shade[i], mask.data[(i - dy * w - dx) * 4 + 3]);
      }
  }
  for (let i = 0; i < w * h; i++) {
    const k = i * 4;
    if (!shade[i]) continue;
    const covered = ((1 - mask.data[k + 3] / 255) * shade[i]) / 255;
    for (let c = 0; c < 3; c++) data[k + c] = byte(data[k + c] * (1 - covered));
    data[k + 3] = Math.max(data[k + 3], shade[i]);
  }
  return layer;
}
