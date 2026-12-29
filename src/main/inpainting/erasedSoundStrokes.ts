import type { PixelRect } from "./maskGeometry";
import { maskComponents } from "./rasterMasks";

type Mark = { rect: PixelRect; area: number };

function enclosed(r: PixelRect, box: PixelRect) {
  return r.x && r.y && r.x + r.w < box.w && r.y + r.h < box.h;
}

function near(a: Mark, b: Mark) {
  const u = a.rect,
    v = b.rect;
  const gap = Math.max(
    u.x - v.x - v.w,
    v.x - u.x - u.w,
    u.y - v.y - v.h,
    v.y - u.y - u.h,
  );
  return gap < Math.max(v.w, v.h) && a.area >= 0.15 * b.area;
}

function coverage(
  part: ReturnType<typeof maskComponents>[number],
  { x, y, w }: PixelRect,
  before: Buffer,
  after: Buffer,
  mask: Uint8Array,
  width: number,
) {
  const r = part.rect;
  let changed = 0,
    intact = 0;
  for (let i = 0; i < part.data.length; i++) {
    if (!part.data[i]) continue;
    const cx = r.x + (i % r.w),
      cy = r.y + Math.floor(i / r.w);
    const j = (cy * w + cx) * 4 + 1;
    const diff = Math.abs(before[j] - after[j]);
    if (diff > 28 && mask[(y + cy) * width + x + cx]) changed++;
    if (diff < 10) intact++;
  }
  return { changed: changed / part.area, intact: intact / part.area };
}

// A masked change to one patch of background cannot establish that the
// source is gone. Require several original strokes to have disappeared
// inside the saved mask. A comparable intact stroke next to them vetoes
// reuse, even if the rest of the frame is blank or an old receipt exists.
export function erasedSoundStrokes(
  box: PixelRect,
  before: Buffer,
  after: Buffer,
  mask: Uint8Array,
  width: number,
) {
  const { w, h } = box,
    n = w * h;
  if (n > 500_000) return false;
  const dark = Uint8Array.from({ length: n }, (_, i) =>
    Number(before[4 * i + 1] < 115),
  );
  const pieces = maskComponents(dark, w, h, Math.max(26, n * 0.002));
  const cleared: Mark[] = [],
    remaining: Mark[] = [];
  let removed = 0;
  for (const p of pieces) {
    const { changed, intact } = coverage(p, box, before, after, mask, width);
    const r = p.rect;
    if (changed > 0.62 && intact < 0.2 && r.w < 0.78 * w && r.h < 0.78 * h) {
      removed += p.area;
      cleared.push(p);
    } else if (intact > 0.4 && enclosed(r, box)) remaining.push(p);
  }
  return (
    cleared.length >= 2 &&
    removed >= 0.01 * n &&
    !remaining.some((p) => cleared.some((q) => near(p, q)))
  );
}
