import type { FluxPlan } from "./qwenSelectedPlan";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import type { TranslationBlock as Block } from "../../shared/textTypes";
import type { PixelRect as Rect } from "./maskGeometry";
import { printMaskGrid } from "./qwenPrintedPigment";
import { nativeLuminance } from "./qwenOutlinedLettering";
import { measuredSoundKeyline } from "./qwenHollowSound";
import { fillEnclosedMaskHoles } from "../bubbleLayout/bubbleMaskComponents";
import {
  selectedBrushInstance,
  detectedBrushTap,
  brushEvidence,
  extendBrushOwnership,
} from "./ideogramSoundTip";
import { proposeIdeogramPen, type PenGeometry } from "./ideogramPenGaps";
import { dominantSound } from "./ideogramBrushEdges";
type Input = Parameters<typeof selectedBrushInstance>[0] & {
  bitmap: Buffer;
  width: number;
  conditionOnTypography?: boolean;
  mode?: string;
};
type Part = ReturnType<ReturnType<typeof printMaskGrid>["components"]>[number];
type Evidence = NonNullable<ReturnType<typeof brushEvidence>>;
type Field = { gray: Uint8Array; box: Rect; native: Evidence };
type Loop = Part & { coverage: number; selected: number; rim: number };

function freshSelection(o: Input, b: Block) {
  const { page } = o;
  return (
    o.conditionOnTypography &&
    o.mode !== "codex-region" &&
    b.textRole === "sound" &&
    b.bboxSpace === "normalized_1000" &&
    !b.inpaintExcluded &&
    !b.generatedLettering &&
    !page.inpaintedImagePath &&
    !page.inpaintMaskPath &&
    !page.maskProvenance &&
    !b.workflowOrigin &&
    unshared(o, b) &&
    oneRegion(o, b)
  );
}

function unshared(o: Input, b: Block) {
  return (
    !o.sharedInpaintGroupIdsByBlock?.[b.id]?.length &&
    !o.typographySegmentation?.contextualText?.has(b.id)
  );
}
function oneRegion(o: Input, b: Block) {
  if (o.blockId && o.blockId !== b.id) return false;
  if (o.blockIds && (o.blockIds.length !== 1 || o.blockIds[0] !== b.id))
    return false;
  if (o.excludedBlockIds?.length) return false;
  return (
    !!(o.blockId || o.blockIds) ||
    (o.page.blocks.length === 1 && !o.page.soundEffectReview)
  );
}

function reviewed(o: Input, b: Block) {
  const r = o.page.soundEffectReview;
  if (
    !r ||
    r.contractVersion !== 3 ||
    r.regionOverrides.length ||
    r.dismissedRegionIds?.length ||
    r.manualRegions.length > 1
  )
    return false;
  const records = r.resolvedRegions.filter((k) => k.blockId === b.id);
  if (records.length !== 1) return false;
  const manual = r.manualRegions[0];
  const hit = manual ?? r.regions.find((k) => k.id === records[0].regionId);
  return (
    !!hit && hit.id === records[0].regionId && samePosition(b.bbox, hit.bbox)
  );
}
function samePosition(a: Rect, t: Rect) {
  return a.x === t.x && a.y === t.y && a.w === t.w && a.h === t.h;
}
function automatic(o: Input, b: Block) {
  const paper = o.sourceEraseConstraintsByBlock?.[b.id];
  if (paper?.outlinedReading || b.bubbleLayout?.origin === "manual")
    return false;
  if (!paper) return !b.bubbleLayout && !b.renderBbox;
  return (
    b.bubbleLayout?.origin === "detected" &&
    o.bubbleLayoutConstraintBlockIds?.includes(b.id)
  );
}
function matchingInstance(o: Input, b: Block, r: Rect) {
  const s = o.typographySegmentation,
    review = o.page.soundEffectReview;
  if (!s || !review || !reviewed(o, b)) return;
  if (!automatic(o, b)) return;
  const marks = s.detections.filter((d) => dominantSound(r, d));
  if (marks.length !== 1 || marks[0].score < 0.6) return;
  const hit = marks[0];
  const seen = review.regions.filter(
    (v) =>
      v.sourceDetectionIds?.length === 1 &&
      Math.abs(v.detectorConfidence - hit.score) <= 0.000001,
  );
  if (seen.length !== 1) return;
  const a = seen[0].bbox,
    z = b.bbox;
  if (
    Math.abs(a.x - z.x) + Math.abs(a.w - z.w) > 0.25 * z.w ||
    Math.abs(a.y - z.y) + Math.abs(a.h - z.h) > 0.25 * z.h
  )
    return;
  return hit;
}

// Count enclosed paper together with the outline. Missing nearly all
// of a black ring is not enough evidence when its centre is artwork.
function inspectLoop(p: Part, f: Field): Loop | undefined {
  const { rect: r, data } = p;
  const filled = fillEnclosedMaskHoles(data, r.w, r.h);
  let inside = 0,
    paper = 0,
    owned = 0,
    selected = 0,
    ink = 0,
    coverage = 0;
  for (let i = 0; i < filled.length; i++) {
    if (!filled[i]) continue;
    const x = r.x + (i % r.w),
      y = r.y + Math.floor(i / r.w);
    const v = f.gray[y * f.box.w + x];
    const u = f.box.x + x,
      t = f.box.y + y;
    owned += f.native.ink(u, t);
    selected += f.native.selected(u, t);
    coverage += f.native.covered(u, t);
    if (!data[i]) {
      inside++;
      paper += Number(v >= 225);
    } else ink += Number(v < 72);
  }
  const area = p.area + inside;
  if (
    inside < 0.25 * area ||
    paper < inside * 0.82 ||
    ink < p.area * 0.68 ||
    owned < area * 0.97
  )
    return;
  return {
    rect: r,
    area,
    data: filled,
    selected: selected / area,
    coverage: coverage / area,
    rim: p.area / area,
  };
}

function loops(f: Field) {
  const { w, h } = f.box;
  const parts = printMaskGrid(w, h).components(
    f.gray.map((v) => Number(v < 150)),
    48,
  );
  const marks: Loop[] = [];
  for (const p of parts) {
    const { x, y, w: a, h: b } = p.rect;
    if (
      Math.min(a, b) < 10 ||
      Math.max(a, b) > 160 ||
      Math.min(x, y, w - x - a, h - y - b) < 2
    )
      continue;
    const ring = inspectLoop(p, f);
    if (ring) marks.push(ring);
  }
  return marks;
}
function paired(stem: Loop, point: Loop) {
  const a = stem.rect,
    z = point.rect;
  const gap = z.y - a.y - a.h,
    ratio = point.area / stem.area;
  return (
    a.h >= 1.3 * a.w &&
    z.h <= a.h * 0.48 &&
    z.h >= a.h * 0.14 &&
    Math.min(z.w, z.h) >= 0.7 * Math.max(z.w, z.h) &&
    ratio > 0.08 &&
    ratio < 0.4 &&
    gap >= -0.15 * a.h &&
    gap <= 0.25 * a.h &&
    Math.abs(z.x + z.w / 2 - a.x - a.w / 2) <= 0.53 * a.h
  );
}

function similar(a: Loop, b: Loop) {
  const close = (x: number, y: number) =>
    Math.min(x, y) >= 0.72 * Math.max(x, y);
  return (
    close(a.rect.w, b.rect.w) &&
    close(a.rect.h, b.rect.h) &&
    close(a.area, b.area) &&
    Math.abs(a.rim - b.rim) < 0.09
  );
}
// The selected loss must mirror a complete nearby stem and dot, down
// to the relative displacement and the fraction of each shape that is ink.
function twin(list: Loop[], stem: Loop, point: Loop) {
  const anchors = list.filter((p) => p.coverage === 1 && p.selected > 0.15);
  for (const a of anchors) {
    if (!similar(a, stem) || a.selected < 0.9) continue;
    const dx = stem.rect.x - a.rect.x,
      dy = stem.rect.y - a.rect.y;
    if (
      Math.abs(dx) < 0.7 * point.rect.w ||
      Math.abs(dx) > stem.rect.h ||
      Math.abs(dy) > 0.32 * stem.rect.h
    )
      continue;
    if (
      anchors.some(
        (z) =>
          paired(a, z) &&
          similar(z, point) &&
          Math.hypot(
            point.rect.x - z.rect.x - dx,
            point.rect.y - z.rect.y - dy,
          ) <
            0.18 * stem.rect.h,
      )
    )
      return true;
  }
  return false;
}
// An antialiased white edge on black paper can be darker than the
// midtones. Follow the white-to-dark transition only across its normal.
function edge(f: Field, d: Float32Array, i: number) {
  const {
    gray,
    box: { w },
  } = f;
  const x = i % w;
  if (x < 2 || x >= w - 2 || i < 2 * w || i >= gray.length - 2 * w)
    return false;
  for (const a of [1, -1, w, -w, w + 1, 1 - w, w - 1, -w - 1]) {
    if (
      d[i + a] < d[i] &&
      gray[i + a] >= 110 &&
      gray[i + 2 * a] >= 212 &&
      gray[i - a] < 66 &&
      gray[i] > gray[i - a] + 16
    )
      return true;
  }
  return false;
}

function gap(field: Field) {
  const list = loops(field),
    parts = list.filter(
      (p) => p.selected === 0 && p.coverage >= 0.08 && p.coverage <= 0.8,
    );
  if (
    parts.length !== 2 ||
    !paired(parts[0], parts[1]) ||
    !twin(list, parts[0], parts[1])
  )
    return;
  const { box, gray } = field;
  const pixels = new Uint8Array(gray.length);
  for (const { rect: r, data } of parts)
    data.forEach((on, i) => {
      if (on) pixels[(r.y + Math.floor(i / r.w)) * box.w + r.x + (i % r.w)] = 1;
    });
  const distance = printMaskGrid(box.w, box.h).distance(pixels);
  const width = measuredSoundKeyline(gray, distance, box);
  if (!width) return;
  const data = Uint8Array.from(distance, (d, i) =>
    Number(
      d < 2 ||
        (d <= width + 1 && gray[i] >= 118) ||
        (d <= width + Math.SQRT2 && edge(field, distance, i)),
    ),
  );
  return { bounds: box, data };
}
function isolated(o: Input, b: Block, box: Rect, source: Rect) {
  const { x, y, w, h } = box;
  const touches = (r: Rect) =>
    r.x <= x + w + 3 &&
    r.y <= y + h + 3 &&
    r.x + r.w >= x - 3 &&
    r.y + r.h >= y - 3;
  const paper = o.sourceEraseConstraintsByBlock?.[b.id];
  if (paper && touches(paper.bounds)) return false;
  return !o.typographySegmentation?.detections.some((d) => {
    if (d.label === "panel" || dominantSound(source, d)) return false;
    const [l, t, r, e] = d.box;
    return touches({ x: l, y: t, w: r - l, h: e - t });
  });
}
function pairField({ bounds: n, missing }: Evidence, r: Rect) {
  const parts = printMaskGrid(n.w, n.h).components(missing, 64);
  if (parts.length !== 2) return;
  const a = parts[0].rect,
    m = parts[1].rect;
  if (a.h < 25 || a.h > 160 || Math.max(a.w, m.w, m.h) > a.h) return;
  const x = Math.max(r.x, n.x + a.x - 2 * a.h),
    y = Math.max(r.y, n.y + a.y - a.h);
  const w = Math.min(r.x + r.w, n.x + a.x + a.w + 2 * a.h) - x;
  const h = Math.min(r.y + r.h, n.y + a.y + 2 * a.h) - y;
  if (w > 0 && h > 0) return { x, y, w, h };
}

function punctuation(o: Input, b: Block, r: Rect, plan: FluxPlan) {
  const hit = matchingInstance(o, b, r);
  if (!hit) return;
  const native = brushEvidence(hit, o.page, plan.modelMask, plan.compositeMask);
  if (!native) return;
  const box = pairField(native, r);
  if (!box) return;
  return gap({
    native,
    gray: nativeLuminance(o.bitmap, o.width, box),
    box,
  });
}
function tap(o: Input, b: Block, r: Rect, plan: FluxPlan, native?: Mask) {
  if (r.h < 1.23 * r.w) return;
  if (!native) return;
  return detectedBrushTap(
    {
      sourceRect: r,
      block: b,
      bitmap: o.bitmap,
      width: o.width,
      segmentation: o.typographySegmentation,
    },
    plan,
    native,
    !!o.page.soundEffectReview,
  );
}

// The model already sees these strokes. Widen only the verified write
// mask before normal peer protection, without changing its conditioning crop.
export function completeIdeogramBrush(
  o: Input,
  b: Block,
  r: Rect,
  plan: FluxPlan,
  geometry: PenGeometry,
) {
  if (
    plan.measuredBrush !== true ||
    !freshSelection(o, b) ||
    !plan.measuredSoundOutline ||
    plan.featherPx ||
    plan.speechBubble ||
    plan.constraint !== plan.compositeMask ||
    r.w * r.h > 850000
  )
    return;
  const reading = b.sourceText.normalize("NFKC").trim();
  const paired = reading.includes("!!");
  const native = paired
    ? undefined
    : selectedBrushInstance(o, b, r, "ideogram");
  const more = paired ? punctuation(o, b, r, plan) : tap(o, b, r, plan, native);
  if (more)
    extendBrushOwnership(
      plan,
      more,
      (m) => isolated(o, b, paired ? m.bounds : more.bounds, r) && opaque(o, m),
    );
  if (native) return crossing(o, b, r, plan, native, reading, geometry);
}

function crossing(
  o: Input,
  b: Block,
  r: Rect,
  plan: FluxPlan,
  native: Mask,
  reading: string,
  geometry: PenGeometry,
) {
  // Parallel kana and lone bars can resemble narrow pen lines.
  if (/^[ーニ]+$/u.test(reading)) return;
  const margin = proposeIdeogramPen(o, r, plan, native, geometry);
  if (!margin) return;
  const original = { ...plan };
  // A wider margin can meet a neighbouring detector. Preserve the original candidate in that case.
  const choices = "fallback" in margin ? [margin, margin.fallback] : [margin];
  for (const choice of choices) {
    extendBrushOwnership(plan, choice.mark, (m) => isolated(o, b, m.bounds, r));
    if (plan.compositeMask !== original.compositeMask)
      return { original, gaps: choice.gaps };
  }
}

function opaque(o: Input, m: Mask) {
  const r = m.bounds;
  return m.data.every(
    (v, i) =>
      !v ||
      o.bitmap[
        4 * ((r.y + Math.floor(i / r.w)) * o.width + r.x + (i % r.w)) + 3
      ] === 255,
  );
}
