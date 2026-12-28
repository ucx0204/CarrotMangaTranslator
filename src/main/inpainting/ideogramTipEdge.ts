import type { pointInRect, PixelRect } from "./maskGeometry";

type Tip = {
  source: PixelRect;
  pointInRect: typeof pointInRect;
  model: Uint8Array;
  native: Uint8Array;
  peer: Uint8Array;
  guard: PixelRect;
  area: number;
};

// Across the diagonal, require two white pixels inwards and a lighter
// transition to a stable patch of background outwards in all three channels.
function whiteEdge(bitmap: Buffer, p: number, step: number) {
  for (let k = -2; k <= 2; k++)
    if (bitmap[p + k * step + 3] !== 255) return false;
  for (let j = p; j < p + 3; j++) {
    const a = bitmap[j - step],
      b = bitmap[j - 2 * step],
      diff = bitmap[j] - a;
    if (
      Math.min(bitmap[j + step], bitmap[j + 2 * step]) < 230 ||
      Math.abs(a - b) > 18 ||
      diff < 24 ||
      diff > 96
    )
      return false;
  }
  return true;
}

// At a diagonal edge three consecutive interior pixels belong to both
// the measured brush and its original detector instance.
function corner(s: Tip, tip: Uint8Array, i: number) {
  if (!s.peer[i] || tip[i] || s.model[i] || s.native[i]) return;
  const { x, y, w, h } = s.source,
    u = i % w,
    v = Math.floor(i / w);
  if (Math.min(u, v, w - 1 - u, h - 1 - v) < 2) return;
  const dx = tip[i + 1] - tip[i - 1],
    dy = tip[i + w] - tip[i - w];
  if (!dx || !dy) return;
  const inner = [i + 2 * dx, i + dx + w * dy, i + 2 * w * dy];
  if (inner.every((j) => tip[j] && s.model[j] && s.native[j]))
    return { x: x + u, y: y + v, dx, dy };
}

function oneDiagonal(extra: number[], w: number) {
  if (extra.length < 3 || extra.length > 12) return false;
  const d = extra[1] - extra[0];
  return Math.abs(w - d) === 1 && extra.every((i, j) => i === extra[0] + j * d);
}

// Complete a single diagonal edge between already verified neighbours.
// Never introduce a new model pixel or replace the original tip on failure.
export function includeTipCorners(
  image: { bitmap?: Buffer; width: number },
  tip: Uint8Array,
  s: Tip,
) {
  const { bitmap, width } = image;
  if (!bitmap) return;
  const extra: number[] = [];
  for (let i = 0; i < tip.length; i++) {
    const p = corner(s, tip, i);
    if (
      !p ||
      !whiteEdge(bitmap, 4 * (p.x + p.y * width), 4 * (p.dx + p.dy * width))
    )
      continue;
    if (s.pointInRect(p, s.guard)) return;
    extra.push(i);
  }
  if (!oneDiagonal(extra, s.source.w)) return;
  if (tip.reduce((a, b) => a + b, extra.length) > s.area * 0.01) return;
  for (const i of extra) tip[i] = 1;
}
