import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { tryCaptionEnd } from "../runtimeSupport/nativePaperColumns";
import type { PixelRect } from "./maskGeometry";
import { maskComponents } from "./rasterMasks";
import { distanceToMask } from "./pageMaskComposite";
import { nativeLuminance } from "./qwenOutlinedLettering";
import type { FluxPlan } from "./qwenSelectedPlan";
import type { PaperSelection } from "./qwenAutomaticDialogue";

type Mark = ReturnType<typeof maskComponents>[number];
type Field = {
  f: PixelRect;
  gray: Uint8Array;
  model: Uint8Array;
  allowed: Uint8Array;
  current: Uint8Array;
};

function monochrome(o: PaperSelection, f: PixelRect) {
  const { bitmap, width } = o;
  for (let y = f.y; y < f.y + f.h; y++)
    for (let x = f.x; x < f.x + f.w; x++) {
      const i = 4 * (y * width + x),
        r = bitmap[i],
        g = bitmap[i + 1],
        b = bitmap[i + 2];
      if (bitmap[i + 3] !== 255 || Math.max(r, g, b) - Math.min(r, g, b) > 16)
        return false;
    }
  return true;
}
function measure(field: Field, m: Mark) {
  const {
      f: { w, h },
      gray,
      model,
      allowed,
      current,
    } = field,
    r = m.rect;
  if (
    r.w > 74 ||
    r.h > 74 ||
    m.area < 0.095 * r.w * r.h ||
    Math.min(r.x, r.y, w - r.x - r.w, h - r.y - r.h) < 4
  )
    return;
  let kept = 0,
    seen = 0,
    total = 0,
    last = -1;
  for (let i = 0; i < m.data.length; i++)
    if (m.data[i]) {
      const y = Math.floor(i / r.w),
        k = (y + r.y) * w + r.x + (i % r.w);
      if (!allowed[k]) return;
      total += gray[k];
      if (current[k]) kept++;
      if (model[k]) {
        seen++;
        last = y;
      }
    }
  if (total > 72 * m.area) return;
  return { m, r, last, kept, seen };
}
type Piece = NonNullable<ReturnType<typeof measure>>;
// Use the two printed cells immediately above the candidate for alignment.
// Multi-column text can have a horizontal OCR direction even in vertical print.
function supported(a: Piece, parts: Piece[]) {
  const { x, y, h } = a.r;
  return [1, 2].every((row) =>
    parts.some(
      ({ r, seen, m }) =>
        r.h >= 0.55 * h &&
        r.h <= 1.28 * h &&
        r.w >= 0.4 * h &&
        seen >= 0.65 * m.area &&
        Math.abs(r.x - x) < 0.42 * h &&
        Math.abs(y - r.y - 1.12 * row * h) < 0.4 * h,
    ),
  );
}
function cell(a: Piece, parts: Piece[]) {
  const { x, y, h } = a.r;
  const here = parts.filter(
    ({ r }) =>
      r.y >= y - 0.1 * h &&
      r.y + r.h <= y + 1.12 * h &&
      r.x >= x - 0.12 * h &&
      r.x + r.w < x + 1.2 * h,
  );
  // A small detached lower stroke needs an upper piece of the same cell to
  // anchor it. Never extend into a new row or acquire an isolated dot.
  return here.filter(
    ({ r, seen, kept, m }) =>
      seen >= 0.18 * m.area ||
      (kept === m.area && seen > 0) ||
      (r.w >= 0.27 * h &&
        r.h >= 0.2 * h &&
        r.y > y + 0.45 * h &&
        Math.abs(r.y + r.h - y - h) < 0.2 * h &&
        here.some(
          (q) =>
            q.seen > 0 &&
            q.kept === q.m.area &&
            q.r.x >= x + 0.25 * h &&
            q.r.x < r.x + r.w &&
            q.r.x + q.r.w > r.x &&
            q.r.y + q.r.h <= r.y,
        )),
  );
}
function join(ink: number, distance: number, gray: number) {
  return ink || (distance <= 1.5 && gray > 90) || gray > 192;
}
function patch(s: Field, j: Piece[], height: number) {
  const {
    gray,
    current,
    allowed,
    f: { w, h },
  } = s;
  const ink = new Uint8Array(w * h);
  const local = { x: 0, y: 0, w, h };
  for (const { m } of j)
    projectWindowMask({ bounds: m.rect, data: m.data }, local, ink);
  const dist = distanceToMask(ink, w, h),
    extra = new Uint8Array(w * h);
  let pale = 0,
    count = 0,
    added = 0;
  for (let i = 0; i < ink.length; i++) {
    const d = dist[i];
    if (d > 1 && d <= 3.25) {
      count++;
      if (gray[i] > 210) pale++;
    }
    if (current[i] || !allowed[i] || d > Math.min(7, 0.24 * height)) continue;
    if (join(ink[i], d, gray[i])) {
      extra[i] = 1;
      added++;
    }
  }
  if (pale > 0.85 * count && added > 0.025 * height * height)
    return { bounds: s.f, data: extra };
}
// The model has the full input, even when the detector rectangle ends in a
// glyph. Keep its stencil intact. Admit output only inside the old constraint.
export function clippedCaptionEnd(
  o: PaperSelection,
  p: FluxPlan,
  f: PixelRect,
  em: number,
  edge: number,
) {
  if (!p.constraint) return;
  const native = tryCaptionEnd(
    o.bitmap,
    o.width,
    f,
    p.modelMask,
    p.constraint,
    p.compositeMask,
    em,
    edge,
  );
  if (native !== undefined) return native ?? undefined;
  if (!monochrome(o, f)) return;
  const { w, h } = f;
  const gray = nativeLuminance(o.bitmap, o.width, f);
  const s = {
    gray,
    f,
    model: projectWindowMask(p.modelMask, f),
    allowed: projectWindowMask(p.constraint, f),
    current: projectWindowMask(p.compositeMask, f),
  };
  const parts = maskComponents(
    gray.map((v) => Number(v < 146)),
    w,
    h,
    8,
  )
    .map((m) => measure(s, m))
    .filter((m) => !!m);
  if (parts.length > 180) return;
  const targets = parts.filter((q) => {
    const { r, last, m, seen, kept } = q;
    return (
      r.h >= 0.6 * em &&
      r.h <= 1.25 * em &&
      r.w >= 0.32 * r.h &&
      r.w <= r.h &&
      m.area >= 0.08 * r.h * r.h &&
      seen >= 0.18 * m.area &&
      seen < 0.7 * m.area &&
      kept >= 0.61 * m.area &&
      last < 0.68 * r.h &&
      Math.abs(r.y + r.h - edge) < 0.42 * r.h &&
      supported(q, parts)
    );
  });
  if (targets.length === 1) {
    const a = targets[0];
    return patch(s, cell(a, parts), a.r.h);
  }
}
