import { tryDisplayBins } from "../runtimeSupport/nativePrint";
import type { PixelRect } from "./maskGeometry";
// A gradient can change its intensity without changing the order of its
// channels. Bin by the brightest and darkest channels, saving zero for neutrals.
function hueOrder(
  blue: number,
  green: number,
  red: number,
  hi: number,
  lo: number,
) {
  if (hi - lo < 40) return 0;
  return (
    3 * (blue === hi ? 0 : green === hi ? 1 : 2) +
    (red === lo ? 2 : green === lo ? 1 : 0)
  );
}
export function readDisplayLayer(
  bitmap: Buffer,
  width: number,
  b: PixelRect,
  {
    low,
    high,
    colors,
    frequency,
  }: {
    low: Uint8Array;
    high: Uint8Array;
    colors: Uint8Array;
    frequency: Uint32Array;
  },
) {
  const w = b.w,
    size = low.length;
  let saturated = 0,
    white = 0;
  for (let i = 0; i < size; i++) {
    const p = ((b.y + Math.floor(i / w)) * width + b.x + (i % w)) * 4;
    if (bitmap[p + 3] !== 255) return;
    const a = bitmap[p],
      g = bitmap[p + 1],
      r = bitmap[p + 2];
    high[i] = Math.max(a, g, r);
    low[i] = Math.min(a, g, r);
    if (high[i] - low[i] > 60) saturated++;
    if (low[i] > 222) white++;
    colors[i] = hueOrder(a, g, r, high[i], low[i]);
    frequency[colors[i]]++;
  }
  if (saturated < 0.11 * size) return;
  return white;
}
export function displayToneBins(
  o: { bitmap: Buffer; sourceRect: PixelRect; width: number },
  selected: Uint8Array,
) {
  const { bitmap: m, sourceRect: b, width } = o;
  const hist = new Uint32Array(512);
  if (tryDisplayBins(m, width, b, selected, hist)) return hist;
  for (let i = 0; i < selected.length; i++) {
    if (!selected[i]) continue;
    const p = ((b.y + Math.floor(i / b.w)) * width + b.x + (i % b.w)) * 4;
    hist[(m[p] >> 5) * 64 + (m[p + 1] >> 5) * 8 + (m[p + 2] >> 5)]++;
  }
  return hist;
}
export function displayTone(code: number) {
  return [code >> 6, (code >> 3) % 8, code % 8].map((value) => value * 32 + 16);
}
