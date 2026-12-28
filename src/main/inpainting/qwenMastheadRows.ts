import type { MangaPage } from "../../shared/libraryTypes";
import {
  matchesMaterializedSource,
  sameSoundFrame,
} from "../ideogramReviewedSound";
import type { PixelRect } from "./maskGeometry";
import type { maskComponents } from "./rasterMasks";

type Block = MangaPage["blocks"][number];
type Part = ReturnType<typeof maskComponents>[number];
type Stroke = Part & { colour: number };
type Field = {
  w: number;
  h: number;
  light: Uint8Array;
  extent: (parts: Part[]) => PixelRect;
  components: (ink: Uint8Array, minArea: number) => Part[];
};
const middle = (p: PixelRect) => p.y + p.h / 2;

// Only an undisturbed, user-approved frame can establish that both rows
// belong together. A neighbouring block can own a separate highlighted line.
function reviewedFrame(page: MangaPage, block: Block) {
  const review = page.soundEffectReview;
  const binding = review?.resolvedRegions.find((r) => r.blockId === block.id);
  if (!review || !binding) return false;
  const id = binding.regionId;
  const region =
    review.manualRegions.find((r) => r.id === id) ??
    review.regionOverrides.find((r) => r.regionId === id);
  return (
    !!region &&
    (sameSoundFrame(block.bbox, region.bbox) ||
      matchesMaterializedSource(page, block, region.bbox))
  );
}

export function reviewedMasthead(page: MangaPage, block: Block) {
  return (
    block.textRole === "sound" &&
    block.sourceDirection === "horizontal" &&
    block.bboxSpace === "normalized_1000" &&
    !block.rotationDeg &&
    !block.bubbleLayout &&
    (!block.renderBbox || sameSoundFrame(block.bbox, block.renderBbox)) &&
    reviewedFrame(page, block)
  );
}

// Sample outwards at exposed stroke edges. A white keyline must be present
// on most of the contour and fall away towards the underlying illustration.
function brightRim(
  { rect: r, data }: Part,
  ink: Uint8Array,
  { w, h, light }: Field,
) {
  let edges = 0,
    bright = 0,
    fading = 0;
  const steps = [-1, 1, -w, w];
  for (let j = 0; j < data.length; j++) {
    if (!data[j]) continue;
    const x = r.x + (j % r.w),
      y = r.y + Math.floor(j / r.w),
      i = y * w + x;
    const ends = [x, w - 1 - x, y, h - 1 - y];
    for (let k = 0; k < steps.length; k++) {
      const d = steps[k];
      if (ink[i + d] || ends[k] < 10) continue;
      edges++;
      const rim = Math.max(
        light[i + 2 * d],
        light[i + 3 * d],
        light[i + 4 * d],
      );
      if (rim < 155) continue;
      bright++;
      if (rim - light[i + 10 * d] >= 28) fading++;
    }
  }
  return edges >= 12 && bright >= 0.6 * edges && fading >= 0.2 * edges;
}

function framedParts(ink: Uint8Array, field: Field, area: number) {
  const { w, h } = field;
  return field.components(ink, area).filter((part) => {
    const r = part.rect;
    return (
      r.x >= 5 &&
      r.y >= 5 &&
      r.x + r.w <= w - 5 &&
      r.y + r.h <= h - 5 &&
      r.w < 0.25 * w &&
      r.h < 0.6 * h &&
      brightRim(part, ink, field)
    );
  });
}

// A compact dark suffix may be one glyph split into several strokes. Its
// baseline, spacing and size have to agree with the principal row.
function terminal(
  parts: Part[],
  main: PixelRect,
  left: boolean,
  { extent }: Field,
) {
  const end = parts.filter(
    ({ rect: r }) =>
      r.y >= main.y &&
      r.y + r.h <= main.y + main.h &&
      (left ? r.x + r.w <= main.x : r.x >= main.x + main.w),
  );
  if (end.length < 3) return [];
  const r = extent(end);
  const gap = left ? main.x - r.x - r.w : r.x - main.x - main.w;
  if (
    gap > 0.35 * main.h ||
    Math.abs(middle(r) - middle(main)) > 0.23 * main.h ||
    Math.min(r.w, r.h) < 0.2 * main.h ||
    Math.max(r.w, r.h) > 0.85 * main.h
  )
    return [];
  return end;
}

function rowStrokes(
  anchors: Stroke[],
  strokes: Stroke[],
  { extent, w }: Field,
) {
  const counts = new Map<number, number>();
  for (const { colour } of anchors)
    counts.set(colour, (counts.get(colour) ?? 0) + 1);
  const repeated = ({ colour }: Stroke) => (counts.get(colour) ?? 0) >= 2;
  const run = anchors.filter(repeated).sort((a, b) => a.rect.x - b.rect.x);
  if (run.length < 3) return [];
  const row = extent(run);
  if (row.w < 0.5 * w) return [];
  let right = row.x;
  for (const { rect } of run) {
    if (rect.x - right > 1.2 * row.h) return [];
    right = Math.max(right, rect.x + rect.w);
  }
  return strokes.filter(
    (s) =>
      repeated(s) &&
      s.rect.x >= row.x - 0.35 * row.h &&
      s.rect.x + s.rect.w <= right + 0.35 * row.h &&
      s.rect.y >= row.y - 0.1 * row.h &&
      s.rect.y + s.rect.h <= row.y + 1.1 * row.h,
  );
}

function additionalRows(strokes: Stroke[], main: PixelRect, field: Field) {
  const { w, h } = field;
  const rows: Stroke[][] = [];
  for (const p of strokes) {
    const r = p.rect;
    if (
      r.h < 0.11 * h ||
      p.area < 0.0007 * w * h ||
      p.area > 0.84 * r.w * r.h ||
      (r.y + r.h > main.y && r.y < main.y + main.h)
    )
      continue;
    const row = rows.find(
      ([a]) =>
        Math.abs(middle(a.rect) - middle(r)) <= 0.4 * Math.max(a.rect.h, r.h),
    );
    if (row) row.push(p);
    else rows.push([p]);
  }
  return rows.flatMap((row) => rowStrokes(row, strokes, field));
}

export function selectMastheadRows(
  field: Field,
  inks: { primary: Uint8Array; others: Uint8Array[]; dark: Uint8Array },
) {
  const { w, h } = field;
  const primary = field.components(inks.primary, 16);
  if (!primary.length) return;
  const main = field.extent(primary);
  const strokes = inks.others.flatMap((ink, colour) =>
    framedParts(ink, field, Math.max(12, 0.00006 * w * h)).map((p) => ({
      ...p,
      colour,
    })),
  );
  const rows = additionalRows(strokes, main, field);
  if (!rows.length) return;
  const dark = framedParts(inks.dark, field, Math.max(24, 0.0007 * w * h));
  return [
    ...rows,
    ...terminal(dark, main, true, field),
    ...terminal(dark, main, false, field),
  ];
}
