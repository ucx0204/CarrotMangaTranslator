import { tryTitleRows } from "../runtimeSupport/nativeArtwork";
import {
  unchangedSoundSelection,
  usesReviewedSoundFrame,
} from "../pipeline/ideogramLetteringFrame";
import { colourTitleBands } from "../ideogramTitleBands";
import { freeTitleArea, type TitleInput } from "./ideogramReviewedTitle";
import {
  bboxToPixelRect,
  mergeMaskIntoPage,
  rectsTouchOrOverlap,
  type PixelRect,
} from "./maskGeometry";
import { distanceToMask } from "./pageMaskComposite";
import {
  selectedInkPlan,
  type FluxPlan,
  type FluxPlanOptions,
} from "./qwenSelectedPlan";
import {
  enclosedParts,
  hasWhiteShoulder,
  sameInk,
  selectedSoundField,
} from "./qwenSmallSound";
import { selectMaskPixels } from "./selectMaskPixels";

type Selection = FluxPlanOptions & { bitmap: Buffer };
type Part = ReturnType<typeof enclosedParts>[number];

function isolatedSelection(o: Selection, r: PixelRect, review: TitleInput) {
  const { page, block } = o;
  if (
    !freeTitleArea(review) ||
    [
      block.rotationDeg,
      block.warpTransform,
      block.perspectiveTransform,
      block.curveLayout,
    ].some(Boolean) ||
    block.generatedLettering ||
    block.inpaintExcluded ||
    o.segmentation?.contextualText?.has(block.id)
  )
    return false;
  return (
    (unchangedSoundSelection(page, block) ||
      usesReviewedSoundFrame(page, block)) &&
    !page.blocks.some(
      (other) =>
        other.id !== block.id &&
        rectsTouchOrOverlap(r, bboxToPixelRect(other.bbox, page)),
    )
  );
}

// The main brush can be a single connected body, while the small kana below
// consists of several dots. Measure their combined span, not a minimum number
// of individually full-sized characters.
function fillsFrame(parts: Part[], r: PixelRect) {
  if (parts.length < 3 || parts.length > 18) return false;
  const span = (axis: "x" | "y", length: "w" | "h") =>
    Math.max(...parts.map((p) => p.rect[axis] + p.rect[length])) -
    Math.min(...parts.map((p) => p.rect[axis]));
  const area = parts.reduce((n, p) => n + p.area, 0);
  const across = span("x", "w") / r.w,
    down = span("y", "h") / r.h;
  // A hand-drawn box often includes a wider margin across the shorter axis.
  // Require at least one strong axis and substantial coverage of both.
  return (
    Math.max(across, down) >= 0.76 &&
    across * down >= 0.55 &&
    area >= 0.09 * r.w * r.h &&
    area <= 0.54 * r.w * r.h
  );
}

type InkField = Parameters<typeof enclosedParts>[0];

// Kana can have a pair of fine marks next to a much thicker stroke. Only
// claim a pair in the corresponding part of the reading, never a lone fleck.
function pairedAccent(a: Part, b: Part) {
  const p = a.rect,
    q = b.rect;
  const dx = Math.abs(p.x + p.w / 2 - q.x - q.w / 2);
  const dy = Math.abs(p.y + p.h / 2 - q.y - q.h / 2);
  const h = Math.max(p.h, q.h);
  return (
    Math.min(p.h, q.h) >= 0.65 * h &&
    Math.min(a.area, b.area) >= 0.5 * Math.max(a.area, b.area) &&
    dx > 1 &&
    dx < 0.85 * h &&
    dy < 0.44 * h
  );
}

function accentPosition({ rect: r, bounds }: InkField, p: Part, n: number) {
  const b = p.rect;
  const t =
    r.h >= r.w
      ? (b.y + b.h / 2 + bounds.y - r.y) / r.h
      : (b.x + b.w / 2 + bounds.x - r.x) / r.w;
  return Math.floor(t * n);
}

function verifiedAccent(
  field: InkField,
  dots: Part[],
  dark: Part[],
  soft: Part[],
) {
  if (dots.length !== 2 || !pairedAccent(dots[0], dots[1])) return false;
  const { bounds, gray } = field;
  if (!dots.every((p) => soft.some((q) => sameInk(p, q) === p.area)))
    return false;
  // Count the white edge of the pair without treating a neighbouring mark
  // or the antialiasing of the confirmed main stroke as background detail.
  const inside = new Uint8Array(gray.length);
  for (const p of [...dark, ...dots])
    mergeMaskIntoPage(inside, bounds.w, p.rect, p.data);
  const dist = distanceToMask(inside, bounds.w, bounds.h);
  const paper = gray.map((tone, i) => (dist[i] < 1.5 ? 255 : tone));
  return dots.every((p) => hasWhiteShoulder(p, paper, bounds));
}

function accentOn(body: Part, mark: Part, voiced: boolean) {
  const base = body.rect,
    r = mark.rect;
  const size = Math.max(base.w, base.h);
  // Voicing belongs to the upper right of its kana. The small tsu's
  // short strokes sit on the opposite side of its long downstroke.
  const dx = voiced ? r.x + r.w / 2 - base.x - base.w : base.x - r.x - r.w / 2;
  const dy = r.y + r.h / 2 - base.y;
  return (
    mark.area < body.area * 0.64 &&
    r.h < size * 0.83 &&
    dx >= -0.22 * size &&
    dx <= 0.6 * size &&
    Math.abs(dy) <= 0.39 * size
  );
}

function markedBrush(
  field: InkField,
  text: string,
  dark: Part[],
  all: Part[],
  soft: Part[],
) {
  if (!/[\u3099っッ]/u.test(text.normalize("NFD"))) return dark;
  const glyphs = Array.from(text.replace(/[!?]$/u, ""));
  const marks = all.filter((p) => shortAccent(p, field.rect));
  const added = new Set(dark);
  for (const [index, c] of glyphs.entries()) {
    const voiced = c.normalize("NFD").includes("\u3099");
    if (!voiced && c !== "っ" && c !== "ッ") continue;
    // Several strokes may belong to a single kana. Do not let two
    // candidate stems claim two different pairs for that character.
    const stems = dark.filter(
      (p) => accentPosition(field, p, glyphs.length) === index,
    );
    const dots = marks.filter((p) => stems.some((s) => accentOn(s, p, voiced)));
    if (
      dots.some((p) => !added.has(p)) &&
      stems.some((s) => dots.every((p) => accentOn(s, p, voiced))) &&
      verifiedAccent(field, dots, dark, soft)
    )
      for (const p of dots) added.add(p);
  }
  return [...added];
}

function shortAccent({ rect: r, area }: Part, box: PixelRect) {
  return (
    area >= 16 &&
    area >= 1.2 * (r.w + r.h) &&
    r.h >= 7 &&
    r.h <= 0.5 * Math.min(box.w, box.h) &&
    r.w <= 0.74 * r.h
  );
}

function brushParts(field: InkField, text: string) {
  const { gray, bounds, rect } = field;
  // Look outside the selection at both thresholds. Ink that just reaches
  // its last pixel is valid. Hair, panel borders and folds crossing it aren't.
  const all = enclosedParts(field, 90, false, 0);
  const dark = all.filter(
    (p) => p.area >= 36 && p.area > 2.5 * (p.rect.w + p.rect.h),
  );
  if (!fillsFrame(dark, rect)) return;
  const soft = enclosedParts(field, 135, false, 0);
  if (
    dark.every(
      (p) =>
        hasWhiteShoulder(p, gray, bounds) &&
        soft.some((q) => q.area <= p.area * 1.45 && sameInk(p, q) === p.area),
    )
  )
    return markedBrush(field, text, dark, all, soft);
}

function isolatedBrush(o: Selection, rect: PixelRect) {
  const text = o.block.sourceText.normalize("NFKC").trim();
  if (
    Math.min(rect.w, rect.h) < 28 ||
    Math.max(rect.w, rect.h) > 390 ||
    !/^[\p{Script=Hiragana}\p{Script=Katakana}ー]{1,6}[!?！？]?$/u.test(text)
  )
    return;
  const { bounds, gray } = selectedSoundField(o.bitmap, o, rect, 9);
  const parts = brushParts({ gray, rect, bounds }, text);
  if (!parts) return;
  const ink = new Uint8Array(gray.length);
  for (const p of parts) mergeMaskIntoPage(ink, bounds.w, p.rect, p.data);
  const distance = distanceToMask(ink, bounds.w, bounds.h);
  const mask = (radius: number) => ({
    bounds,
    data: Uint8Array.from(distance, (d) => Number(d <= radius)),
  });
  return selectedInkPlan(
    { ...mask(2), soundReading: text, measuredSoundOutline: true },
    mask(4),
  );
}

function titleInk(o: Selection, rect: PixelRect, plan: FluxPlan) {
  if (
    o.block.sourceDirection !== "horizontal" ||
    plan.measuredBrush ||
    plan.soundReading ||
    plan.usesTypographySegmentation ||
    plan.titleBand ||
    plan.isolatedTitleStock ||
    plan.washedTitle !== undefined
  )
    return;
  const title = colourTitleBands(
    { width: o.width, data: o.bitmap },
    rect,
    o.block.sourceText,
  );
  if (!title) return;
  return titleMask(title, rect);
}
function titleMask(
  title: NonNullable<ReturnType<typeof colourTitleBands>>,
  rect: PixelRect,
) {
  const { w, h } = rect;
  // A soft white glow is part of the print too. A tight coloured-only mask
  // otherwise punches the erased artwork back through the original glyphs.
  const reach = new Float32Array(h);
  for (const line of title.rows) {
    const radius = line.plate
      ? 4
      : line.headline
        ? h * 0.03
        : Math.min(line.h, h * 0.067);
    for (
      let y = Math.max(0, Math.floor(line.y - radius));
      y < Math.min(h, line.y + line.h + radius);
      y++
    )
      reach[y] = Math.max(reach[y], radius);
  }
  const data =
    tryTitleRows(w, title.ink, reach) ??
    selectMaskPixels(
      distanceToMask(title.ink, w, h),
      (d, i) => d <= Math.max(reach[Math.floor(i / w)], 4),
    );
  return selectedInkPlan({ bounds: rect, data });
}

export function reviewedInk(
  o: Selection,
  plan: FluxPlan,
  rect?: PixelRect,
  review?: TitleInput,
) {
  if (!rect || !review || !isolatedSelection(o, rect, review)) return;
  const title = titleInk(o, rect, plan);
  if (title) return title;
  if (plan.modelMask === o.regionMask && !plan.constraint && plan.featherPx > 0)
    return isolatedBrush(o, rect);
}
