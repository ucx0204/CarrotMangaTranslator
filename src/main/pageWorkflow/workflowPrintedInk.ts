import { tryCaptionOutlines } from "../runtimeSupport/nativeSourcePaper";
import { isDeepStrictEqual } from "node:util";
import type { MangaPage } from "../../shared/libraryTypes";
import { workflowRegionKey } from "../../shared/pageWorkflowPolicy";
import {
  resolveEffectiveTextColor,
  resolveEffectiveTextOutlineColor,
  resolveEffectiveTextOutlineWidthPx,
} from "../../shared/textOutline";
import type { BBox, TranslationBlock } from "../../shared/textTypes";
import { resolveBlockSourceBboxInPixels } from "../inpainting/maskGeometry";
import { median } from "../pipeline/automaticFontMatchingV2PageConsistencyMorphology";
import {
  INVERSE_OUTLINE_COLOR,
  INVERSE_TEXT_COLOR,
} from "../pipeline/automaticFontMatchingV2Polarity";
import type { FontMatchingRasterPage } from "../pipeline/fontMatchingPagePixelPreprocessing";
import { visitLetteringCounters } from "../pipeline/ideogramLetteringStroke";
// A white outline on dark art can be the minority in a crop. Its enclosed
// area must describe several actual dark strokes, not a glyph's counters.
function inkMasks({ bgra, width }: FontMatchingRasterPage, box: BBox) {
  const { x, y, w, h } = box;
  const paper = new Uint8Array(w * h),
    ink = new Uint8Array(w * h);
  for (let row = 0; row < h; row++)
    for (let col = 0; col < w; col++) {
      const at = 4 * ((y + row) * width + x + col),
        a = bgra[at],
        b = bgra[at + 1],
        c = bgra[at + 2];
      if (bgra[at + 3] !== 255) return;
      const hi = Math.max(a, b, c),
        lo = Math.min(a, b, c);
      if (hi - lo > 40) continue;
      if (lo >= 181) paper[row * w + col] = 1;
      if (hi <= 111) ink[row * w + col] = 1;
    }
  return { paper, ink };
}
function component(q: Uint32Array, size: number, mask: Uint8Array, w: number) {
  let x0 = w,
    y0 = Infinity,
    x1 = -1,
    y1 = -1,
    count = 0;
  for (let k = 0; k < size; k++) {
    const j = q[k];
    if (!mask[j]) continue;
    const x = j % w,
      y = (j - x) / w;
    count++;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  const dx = x1 - x0 + 1,
    dy = y1 - y0 + 1;
  return { count, x0, y0, x1, y1, area: dx * dy, span: Math.max(dx, dy) };
}
function significantCores(
  paper: Uint8Array,
  ink: Uint8Array,
  w: number,
  face: number,
) {
  const core = new Uint8Array(paper.length),
    scratch = new Uint32Array(paper.length);
  let total = 0,
    largest = 0,
    first = Infinity,
    last = -1;
  const horizontal = w * w > paper.length;
  visitLetteringCounters(
    paper.slice(),
    w,
    (q, size) => {
      const c = component(q, size, ink, w);
      if (
        c.count < 0.04 * face * face ||
        c.span < 0.48 * face ||
        c.count > 0.8 * c.area
      )
        return;
      total += c.count;
      largest = Math.max(largest, c.count);
      first = Math.min(first, horizontal ? c.x0 : c.y0);
      last = Math.max(last, horizontal ? c.x1 : c.y1);
      for (let i = 0; i < size; i++) if (ink[q[i]]) core[q[i]] = 1;
    },
    scratch,
  );
  if (
    total < 0.04 * paper.length ||
    largest > 0.8 * total ||
    last - first + 1 < 0.45 * Math.max(w, paper.length / w)
  )
    return;
  // Two outlines around a white stroke can also trap black ink. Verify the
  // innermost layer before accepting a change of foreground.
  let nested = 0;
  visitLetteringCounters(
    core.slice(),
    w,
    (q, n) => {
      const c = component(q, n, paper, w);
      if (c.count > 0.022 * face * face && c.span > 0.4 * face)
        nested += c.count;
    },
    scratch,
  );
  if (nested <= 0.28 * total) return core;
}
function rimThickness(
  paper: Uint8Array,
  ink: Uint8Array,
  core: Uint8Array,
  box: BBox,
  face: number,
) {
  const { w, h } = box;
  const along = h >= w ? w : 1,
    across = h >= w ? 1 : w;
  const length = Math.max(h, w),
    breadth = Math.min(h, w);
  function rim(x: number, base: number, dir: number) {
    let width = 0;
    for (let k = 1; k <= Math.ceil(face * 0.22); k++) {
      const col = x + dir * k;
      if (col < 0 || col >= breadth) break;
      const i = base + col * across;
      if (paper[i]) width++;
      else if (k > 1 || ink[i]) break;
    }
    return width;
  }
  const widths = [];
  for (let y = 0; y < length; y++) {
    const base = y * along;
    let a = breadth,
      b = -1;
    for (let j = 0; j < breadth; j++)
      if (core[base + j * across]) {
        a = Math.min(a, j);
        b = j;
      }
    if (b < 0) continue;
    const t = Math.min(rim(a, base, -1), rim(b, base, 1));
    if (t >= Math.max(1, 0.022 * face)) widths.push(t);
  }
  if (widths.length >= 0.35 * length) return median(widths);
}
function measureRim(raster: FontMatchingRasterPage, box: BBox, face: number) {
  const measured = tryCaptionOutlines(
    raster.bgra,
    raster.width,
    box,
    face,
    "dialogue",
  );
  if (measured !== undefined) return measured?.[3];
  const masks = inkMasks(raster, box);
  if (!masks) return;
  const { paper, ink } = masks;
  const core = significantCores(paper, ink, box.w, face);
  if (!core) return;
  return rimThickness(paper, ink, core, box, face);
}
function outlinedType(raster: FontMatchingRasterPage, box: BBox, face: number) {
  if (!(face >= 18 && box.w * box.h <= 262144)) return;
  const rim = measureRim(raster, box, face);
  if (!rim) return;
  return Math.min(
    2.25,
    Math.max(1, rim / resolveEffectiveTextOutlineWidthPx({}, face)),
  );
}
export type PrintedPage = {
  runId: string;
  page: MangaPage;
  raster: FontMatchingRasterPage;
};

function originalFace(block: TranslationBlock) {
  const origin = block.workflowOrigin;
  const initial = origin?.initialFontStyle;
  return (
    initial &&
    origin &&
    !origin.fontApplied &&
    !origin.sizeApplied &&
    block.fontSizePx === origin.initialFontSize &&
    block.fontFamily === origin.initialFontFamily &&
    block.bold === initial.bold &&
    block.italic === initial.italic &&
    block.textColor === initial.textColor &&
    block.outlineColor === initial.outlineColor
  );
}
function sourceDefaults(block: TranslationBlock) {
  return (
    block.textRole === "ordinary" &&
    originalFace(block) &&
    block.textColor === resolveEffectiveTextColor({}) &&
    block.outlineColor === resolveEffectiveTextOutlineColor({}) &&
    block.outlineWidthPx === undefined &&
    (block.outlineWidthScale ?? 1) === 1 &&
    block.outerOutlineWidthPx === undefined &&
    !block.textEffect &&
    !block.textGlow &&
    !block.textBackgroundEnabled &&
    !block.generatedLettering
  );
}

function currentRaster(
  page: MangaPage,
  { page: input, runId, raster }: PrintedPage,
) {
  const run = page.pageWorkflow;
  return (
    !!run &&
    run.runId === runId &&
    !run.steps.typography &&
    run.steps.detect?.status === "completed" &&
    page.id === input.id &&
    page.imagePath === input.imagePath &&
    page.width === raster.width &&
    page.height === raster.height &&
    raster.bgra.length === 4 * raster.width * raster.height
  );
}

// Use only the original raster which actually supplied this page's automatic
// typography. An old result or a custom format must never acquire new ink.
export function retainPrintedInk(
  page: MangaPage,
  before: TranslationBlock,
  applied: TranslationBlock,
  original?: PrintedPage,
): TranslationBlock {
  if (
    !original ||
    applied.textColor !== INVERSE_TEXT_COLOR ||
    applied.outlineColor !== INVERSE_OUTLINE_COLOR ||
    !sourceDefaults(before) ||
    !(Number(applied.sourceFontSizeConfidence) >= 0.5) ||
    applied.fontSizeIntent !== "source-match"
  )
    return applied;
  const { page: input, raster } = original;
  if (
    !currentRaster(page, original) ||
    workflowRegionKey(page, before) !== before.workflowOrigin?.geometryKey ||
    !isDeepStrictEqual(
      before,
      input.blocks.find((b) => b.id === before.id),
    )
  )
    return applied;
  const box = resolveBlockSourceBboxInPixels(before, page);
  const scale = outlinedType(raster, box, Number(applied.sourceFontFacePx));
  if (!scale) return applied;
  return {
    ...applied,
    textColor: before.textColor,
    outlineColor: before.outlineColor,
    outlineWidthScale: scale,
  };
}
