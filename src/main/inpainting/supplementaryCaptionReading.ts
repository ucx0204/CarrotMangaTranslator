import type { TranslationBlock } from "../../shared/textTypes";
import {
  automaticIdeogramDialogue,
  translatedQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import type { FluxPlan } from "./qwenSelectedPlan";
import { clippedCaptionEnd } from "./clippedCaptionEnd";
import {
  expandRect,
  bboxToPixelRect,
  rectsTouchOrOverlap,
  mergeMaskIntoPage,
  type PixelRect,
} from "./maskGeometry";
import { distanceToMask } from "./pageMaskComposite";
import { neutralCrop } from "./neutralBitmap";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { maskComponents } from "./rasterMasks";
import { median } from "./qwenSoundRim";
import { unionWindowMasks } from "./koharuTypographyMask";

type Mark = ReturnType<typeof maskComponents>[number];
type Field = { bounds: PixelRect; gray: Uint8Array; core: Uint8Array };
type Selection = PaperSelection & { hasProtectedMask?: boolean };
function eligible(o: Selection, b: TranslationBlock, p: FluxPlan) {
  return (
    !p.speechBubble &&
    !!o.workflowDialogueRunId &&
    !o.hasProtectedMask &&
    automaticIdeogramDialogue(o, b) &&
    !o.sourceEraseConstraintsByBlock?.[b.id] &&
    !o.sharedInpaintGroupIdsByBlock?.[b.id]?.length &&
    b.textRole === "ordinary" &&
    b.bboxSpace === "normalized_1000" &&
    /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]/u.test(b.sourceText)
  );
}
function isolated(o: PaperSelection, b: TranslationBlock, r: PixelRect) {
  const t = o.typographySegmentation;
  if (!t || t.imageWidth !== o.width || t.imageHeight !== o.height)
    return false;
  const near = (q: PixelRect) => rectsTouchOrOverlap(r, q);
  const hits = t.detections.filter(
    ({ label, box: [x, y, u, v] }) =>
      label !== "panel" && near({ x, y, w: u - x, h: v - y }),
  );
  return (
    hits.length === 1 &&
    hits[0].label === "text" &&
    hits[0].score >= 0.73 &&
    !o.page.blocks.some(
      (k) => k.id !== b.id && near(bboxToPixelRect(k.bbox, o.page)),
    ) &&
    !o.page.soundEffectReview?.regions.some((v) =>
      near(bboxToPixelRect(v.bbox, o.page)),
    ) &&
    !Object.values(o.sourceEraseConstraintsByBlock ?? {}).some((m) =>
      near(m.bounds),
    )
  );
}
function pale(s: Field, r: PixelRect) {
  const { w, h } = s.bounds;
  let paper = 0,
    n = 0;
  for (let y = Math.max(0, r.y - 3); y < Math.min(h, r.y + r.h + 3); y++)
    for (let x = Math.max(0, r.x - 3); x < Math.min(w, r.x + r.w + 3); x++) {
      if (y >= r.y && y < r.y + r.h && x >= r.x && x < r.x + r.w) continue;
      n++;
      if (s.gray[y * w + x] > 218) paper++;
    }
  return paper >= n * 0.58;
}
function describe(s: Field, m: Mark) {
  const r = m.rect;
  if (
    r.w > 14 ||
    r.h > 16 ||
    r.x < 14 ||
    r.y < 2 ||
    r.x + r.w > s.bounds.w - 2 ||
    r.y + r.h > s.bounds.h - 2
  )
    return;
  let dark = 0,
    seen = 0;
  for (let j = 0; j < m.data.length; j++)
    if (m.data[j]) {
      const i = (r.y + Math.floor(j / r.w)) * s.bounds.w + r.x + (j % r.w);
      dark += Number(s.gray[i] < 128);
      seen += Number(!!s.core[i]);
    }
  if (dark < 1 || seen > 0.58 * m.area || !pale(s, r)) return;
  return { m, x: r.x + r.w / 2, y: r.y + r.h / 2, dark, seen };
}
type Glyph = NonNullable<ReturnType<typeof describe>>;
function body(s: Field, q: Glyph, pitch: number) {
  const { w, h } = s.bounds;
  let strokes = 0;
  for (
    let y = Math.max(0, Math.floor(q.y - 0.4 * pitch));
    y < Math.min(h, q.y + 0.4 * pitch);
    y++
  )
    for (
      let x = Math.max(0, Math.floor(q.x - 1.7 * pitch));
      x < q.x - 0.42 * pitch;
      x++
    ) {
      const i = y * w + x;
      if (s.core[i] && s.gray[i] < 125) strokes++;
    }
  return strokes > 0.065 * pitch * pitch;
}
// A vertical chain alone may be a screen, stipple or trim. Require both
// registered and missed characters and a larger printed body on its left.
function registered(s: Field, set: Glyph[]) {
  if (set.length < 7 || set.length > 36) return;
  const gaps = set.slice(1).map((q, i) => q.y - set[i].y);
  const pitch = median(gaps);
  if (
    pitch < 8 ||
    pitch > 28 ||
    gaps.some((a) => a < 0.63 * pitch || a > 2.4 * pitch)
  )
    return;
  if (
    gaps.filter((a) => Math.abs(a - pitch) < 0.27 * pitch).length <
    0.67 * gaps.length
  )
    return;
  const mass = set.map((m) => m.m.area);
  if (Math.max(...mass) < 1.7 * Math.min(...mass)) return;
  if (
    set.filter((m) => m.seen > 0).length < 3 ||
    set.filter((m) => m.seen === 0).length < 2
  )
    return;
  if (set.filter((q) => body(s, q, pitch)).length < 0.85 * set.length) return;
  const axis = median(set.map((q) => q.x));
  return { set, pitch, axis };
}
function read(s: Field, parts: Glyph[]) {
  const main = parts.filter(
    (q) => q.m.area >= 7 && q.dark >= 3 && q.m.rect.h >= 4,
  );
  if (main.length > 128) return;
  main.sort((a, b) => a.y - b.y);
  for (const ref of main) {
    const a = main.filter(
      (q) => Math.abs(q.x - ref.x) <= Math.max(1.6, 0.26 * q.m.rect.h),
    );
    const line = registered(s, a);
    if (line) return line;
  }
}
function complete(s: Field) {
  const {
    bounds: { w, h },
    gray,
  } = s;
  const parts = maskComponents(
    gray.map((g) => Number(g < 185)),
    w,
    h,
    3,
  )
    .map((m) => describe(s, m))
    .filter((m) => !!m);
  const line = read(s, parts);
  if (!line) return;
  const { axis, pitch, set } = line;
  const ink = new Uint8Array(gray.length);
  for (const m of parts) {
    if (
      Math.abs(m.x - axis) > 0.32 * pitch ||
      !set.some((q) => Math.abs(q.y - m.y) < 0.23 * pitch)
    )
      continue;
    mergeMaskIntoPage(ink, w, m.m.rect, m.m.data);
  }
  return ink;
}
function clippingEm(b: TranslationBlock, bounds: PixelRect) {
  const em = b.sourceFontFacePx ?? 0;
  if (
    b.bubbleLayout ||
    b.sourceText.length < 8 ||
    em < 14 ||
    em > 60 ||
    bounds.h < em * 3.6 ||
    bounds.w < em * 1.6 ||
    bounds.w > em * 8 ||
    bounds.w * bounds.h > 155000
  )
    return;
  return em;
}
function finishClippedCell(
  o: Selection,
  b: TranslationBlock,
  p: FluxPlan,
  bounds: PixelRect,
) {
  const em = clippingEm(b, bounds);
  if (!em) return;
  const f = expandRect(bounds, o.width, o.height, Math.ceil(0.66 * em));
  if (!isolated(o, b, f)) return;
  const extra = clippedCaptionEnd(o, p, f, em, bounds.y + bounds.h - f.y);
  if (extra && translatedQwenPage(o, bboxToPixelRect))
    p.compositeMask = unionWindowMasks(p.compositeMask, extra);
}
export function completeCaptionReading(
  o: Selection,
  b: TranslationBlock,
  p: FluxPlan,
) {
  if (!p.usesTypographySegmentation || !p.constraint || !eligible(o, b, p))
    return;
  const bounds = bboxToPixelRect(b.bbox, o.page);
  if (bounds.h < 64 || bounds.w < 20 || bounds.w * bounds.h > 512 * 1024)
    return;
  if (!p.measuredCaptionOutline) return finishClippedCell(o, b, p, bounds);
  if (!isolated(o, b, bounds)) return;
  const gray = neutralCrop(o, bounds);
  if (!gray) return;
  const s = { bounds, gray, core: projectWindowMask(p.modelMask, bounds) },
    ink = complete(s);
  if (!ink || !translatedQwenPage(o, bboxToPixelRect)) return;
  // Add the printed strokes to the model. The halo is for compositing only,
  // bounded by the measured reading and still subject to peer protection.
  const dist = distanceToMask(ink, bounds.w, bounds.h);
  const rim = (radius: number) => ({
    bounds,
    data: ink.map((v, i) => Number(v || (dist[i] <= radius && gray[i] > 113))),
  });
  p.modelMask = unionWindowMasks(p.modelMask, { bounds, data: ink });
  p.compositeMask = unionWindowMasks(p.compositeMask, rim(2.5));
  p.constraint = unionWindowMasks(p.constraint, rim(3.25));
}
