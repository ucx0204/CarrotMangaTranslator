import { trySetLetterAlpha } from "../runtimeSupport/nativeSound";
import {
  tryGrowAlpha,
  tryLetterBorder,
  tryLetterBounds,
  tryLetterAlpha,
} from "../runtimeSupport/nativeLettering";
import { PNG } from "pngjs";

export type RGB = [number, number, number];
type Rect = { x: number; y: number; w: number; h: number };
export function percentile(hist: Uint32Array, q: number) {
  let n = 0;
  for (const count of hist) n += count;
  let pos = q * n;
  for (let i = 0; i < hist.length; i++) {
    pos -= hist[i];
    if (pos <= 0) return i;
  }
  return hist.length - 1;
}
function channelHist() {
  return new Uint32Array(256);
}
export function border(img: PNG) {
  const native = tryLetterBorder(img);
  if (native) return native;
  const { width: w, height: h, data: a } = img;
  const n = Math.max(1, Math.floor(Math.min(w, h) / 30));
  const bins = [channelHist(), channelHist(), channelHist()];
  const ids: number[] = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (x >= n && y >= n && x < w - n && y < h - n) continue;
      const k = 4 * (y * w + x);
      ids.push(k);
      for (let j = 0; j < 3; j++) bins[j][a[k + j]]++;
    }
  const paper = bins.map((hist) => percentile(hist, 0.5)) as RGB;
  const diff = channelHist();
  for (const k of ids) diff[spread(a, k, paper)]++;
  return { paper, noise: percentile(diff, 0.92) };
}
export function spread(buf: Uint8Array, k: number, [r, g, b]: RGB) {
  return Math.max(
    Math.abs(buf[k] - r),
    Math.abs(buf[k + 1] - g),
    Math.abs(buf[k + 2] - b),
  );
}
export function bounds(a: Uint8Array, w: number, h: number, t = 90): Rect {
  const native = tryLetterBounds(a, w, h, t);
  if (native === null) throw new Error("Empty lettering");
  if (native) return native;
  let x0 = w,
    y0 = h,
    x1 = -1,
    y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if (a[y * w + x] <= t) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  if (x1 < x0) throw new Error("Empty lettering");
  return { x: x0, y: y0, w: x1 + 1 - x0, h: y1 + 1 - y0 };
}
export function setLetterAlpha(img: PNG, mask: Uint8Array) {
  if (trySetLetterAlpha(mask, img.width, img.data)) return;
  for (let i = 0; i < mask.length; i++) img.data[i * 4 + 3] = mask[i];
}
export function alpha(img: PNG) {
  const native = tryLetterAlpha(img);
  if (native) return native;
  const a = new Uint8Array(img.width * img.height);
  for (let i = 0; i < a.length; i++) a[i] = img.data[4 * i + 3];
  return a;
}

// Track the rightmost maximum in each clipped window. Search backwards
// only when that maximum leaves the window. Equal values keep the newest.
function growLine(
  source: Uint8Array,
  out: Uint8Array,
  start: number,
  length: number,
  stride: number,
  radius: number,
) {
  const reach = Math.min(radius, length - 1) * stride;
  const end = start + (length - 1) * stride;
  let peak = start;
  for (let i = start; i <= end + reach; i += stride) {
    if (i <= end && source[i] >= source[peak]) peak = i;
    else if (peak < i - 2 * reach) {
      peak = Math.min(i, end);
      for (let q = peak - stride; q >= i - 2 * reach; q -= stride)
        peak = source[q] > source[peak] ? q : peak;
    }
    if (i >= start + reach) out[i - reach] = source[peak];
  }
}

/** Separable max filter keeps the partial alpha of an antialiased outline. */
export function grow(a: Uint8Array, w: number, h: number, r: number) {
  const native = tryGrowAlpha(a, w, h, r);
  if (native) return native;
  const out = new Uint8Array(a.length);
  const grown = new Uint8Array(a.length);

  for (let y = 0; y < h; y++) growLine(a, out, y * w, w, 1, r);
  for (let x = 0; x < w; x++) growLine(out, grown, x, h, w, r);
  return grown;
}
