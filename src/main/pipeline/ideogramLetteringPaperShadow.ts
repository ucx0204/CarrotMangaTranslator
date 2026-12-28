import { PNG } from "pngjs";
import { printTitleShadow } from "./ideogramLetteringTitleShadow";
import { letteringDistances } from "./ideogramLetteringEffects";
function bar(src: PNG) {
  const { width: w, height: h, data: p } = src;
  const ink = (x: number, y: number) => p[4 * (y * w + x)] < 74;
  for (let y = Math.floor(h * 0.4); y < h * 0.6; y++) {
    let start = Math.floor(w * 0.5),
      end = start;
    while (start && ink(start - 1, y)) start--;
    while (end < w && ink(end, y)) end++;
    if (end - start >= w * 0.27 && start > w * 0.12 && end < w * 0.88)
      return { start, end, y };
  }
}
function shadowVote(
  src: PNG,
  dash: { start: number; end: number },
  step: number,
) {
  const { width: w, height: h, data: p } = src;
  let score = 0,
    total = 0;
  for (let y = Math.floor(h * 0.32); y < h * 0.68; y += 2)
    for (let x = dash.start; x < dash.end; x += 3) {
      const a = p[4 * (y * w + x)],
        b = p[4 * ((y + step) * w + x + step)];
      if (a < 74 && b >= 128 && b < 195) {
        score++;
        total += b;
      }
    }
  return { score, total };
}
// A panel separator alone is not a cast shadow. Confirm the same
// displacement on the dark printed groups on both sides of the bar.
function supported(src: PNG, start: number, end: number, dx: number) {
  const margin = Math.ceil(src.width * 0.04);
  const step = {
    start: Math.max(start, margin),
    end: Math.min(end, src.width - margin),
  };
  const forward = shadowVote(src, step, dx).score,
    reverse = shadowVote(src, step, -dx).score;
  return forward >= Math.max(30, 3 * reverse);
}
export function longShadow(
  src: PNG,
  target: { width: number; height: number },
) {
  const w = src.width;
  const dash = bar(src);
  if (!dash) return;
  const length = Math.round((w * target.height) / target.width);
  let hit = 0,
    dx = 0,
    gray = 0;
  for (let step = 5; step <= 15; step++) {
    const { score, total } = shadowVote(src, dash, step);
    if (score > hit) {
      hit = score;
      gray = Math.round(total / hit);
      dx = step;
    }
  }
  if (hit < (dash.end - dash.start) * 0.7) return;
  if (!supported(src, 0, dash.start, dx) || !supported(src, dash.end, w, dx))
    return;
  return { w, h: length, dx, gray };
}
export function displayShadow(
  img: PNG,
  s: NonNullable<ReturnType<typeof longShadow>>,
  mask: Uint8Array,
) {
  const { w, dx, gray } = s;
  // Remove only transparent rows reserved by the model's minimum
  // tile height. If a reply moved its strokes, enlarge or shift the
  // window first. Never clip the model to the template bounds.
  let top = img.height,
    bottom = 0,
    right = 0;
  for (let i = 0; i < mask.length; i++)
    if (mask[i]) {
      const row = Math.floor(i / w);
      top = Math.min(top, row);
      bottom = Math.max(bottom, row + 1);
      right = Math.max(right, i % w);
    }
  if (right + dx + 2 >= w || bottom + dx + 2 > img.height || top < 2)
    return img;
  const h = Math.max(s.h, bottom - top + dx + 4);
  const y = Math.max(
    0,
    Math.min(
      img.height - h,
      top - 2,
      Math.max(bottom + dx + 2 - h, Math.floor((img.height - h) / 2)),
    ),
  );
  const dst = new PNG({ width: w, height: h });
  PNG.bitblt(img, dst, 0, y, w, h, 0, 0);
  printTitleShadow(
    dst,
    w,
    { x: 0, y, w, h },
    { color: [gray, gray, gray], dx, dy: dx, rim: 0 },
    letteringDistances(mask, w),
  );
  return dst;
}
