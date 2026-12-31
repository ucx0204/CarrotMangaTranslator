import { rasterStage } from "./nativeRaster";

export function tryTitleIslands(mask: Uint8Array, w: number, min: number) {
  if (mask.length < 4096 || mask.length > 16 << 20 || !Number.isFinite(min))
    return;
  const read = rasterStage("titleIslands");
  if (!read) return;
  const cap = Math.min(2048, Math.ceil(mask.length / Math.max(1, min)));
  const stats = new Float64Array(8 * cap);
  const queue = new Uint32Array(mask.length);
  const n = read(w, mask, Float64Array.of(min), queue, stats);
  if (n === undefined || n > cap) return;
  const parts = [];
  for (let i = 0; i < n; i++) {
    const k = i * 8;
    const offset = stats[k + 6],
      size = stats[k + 7];
    if (offset + size > mask.length) return;
    parts.push({
      x: stats[k],
      y: stats[k + 1],
      w: stats[k + 2],
      h: stats[k + 3],
      cx: stats[k + 4],
      cy: stats[k + 5],
      indices: queue.slice(offset, offset + size),
    });
  }
  return parts.sort((a, b) => a.x - b.x);
}

export function tryPrintedStroke(
  w: number,
  data: Buffer,
  queue: Uint32Array,
  n: number,
) {
  const out = new Float64Array(6);
  if (rasterStage("printedStroke")?.(w, data, queue.subarray(0, n), out) === 1)
    return out;
}
