import { isDeepStrictEqual } from "node:util";
import { pixelsToBbox } from "../../shared/bboxNormalization";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import { MIN_READABLE_FONT_SIZE_PX } from "../../shared/readableTextBox";
import {
  captionDisplayArea,
  captionGeometry,
} from "../bubbleLayout/workflowCaptionGeometry";
import { resolveBlockSourceBboxInPixels } from "../inpainting/maskGeometry";
import {
  INVERSE_TEXT_COLOR,
  INVERSE_OUTLINE_COLOR,
} from "../pipeline/automaticFontMatchingV2Polarity";
import { outlinedMarginAxis } from "./outlinedMarginAxis";
import type { PageWorkflowRuntimeContext } from "./pageWorkflowRuntimeTypes";

// Retain an editorial mark in both languages. Do not generalize this to a
// tall ordinary speech balloon, a lone star or text with explicit newlines.
function sameReadingMarks(block: TranslationBlock) {
  const signs = /[☆★◆◇■□※●○▲△▼▽♪♫]/gu;
  const source = block.sourceText.match(signs)?.join("");
  if (!source) return false;
  // Music and decorative marks can also separate two clauses in a rail.
  // Keep their order and whether the first sign actually heads the text.
  return (
    source === block.translatedText.match(signs)?.join("") &&
    block.sourceText.startsWith(source[0]) ===
      block.translatedText.startsWith(source[0]) &&
    /^[가-힣0-9\p{P} ]+$/u.test(block.translatedText.replace(signs, ""))
  );
}

function marked(block: TranslationBlock) {
  return (
    sameReadingMarks(block) &&
    block.translatedText.replace(/[^가-힣]/gu, "").length >= 6 &&
    block.sourceDirection === "vertical" &&
    block.textRole === "ordinary" &&
    block.fontSizePx === block.workflowOrigin?.initialFontSize &&
    block.fontSizeIntent === "source-match" &&
    !block.renderBbox &&
    !block.bubbleLayout
  );
}

function candidate(page: MangaPage, block: TranslationBlock) {
  const geometry = captionGeometry(page, block);
  if (!geometry) return;
  const box = resolveBlockSourceBboxInPixels(block, page);
  const { face } = geometry;
  const center = (box.x + box.w / 2) / page.width;
  const needed = Math.ceil(
    block.translatedText.length * MIN_READABLE_FONT_SIZE_PX * block.lineHeight,
  );
  if (
    Math.min(center, 1 - center) > 0.16 ||
    box.h < 0.2 * page.height ||
    box.h < 4 * box.w ||
    box.w > 3 * face ||
    box.w < face ||
    box.w * box.h > 262144 ||
    box.h < needed
  )
    return;
  return { block, box, face, spareHeight: Math.max(0, box.h - needed - 2) };
}

type Candidate = NonNullable<ReturnType<typeof candidate>>;
// A neighbouring bubble's layout can extend into an otherwise empty corner
// of the source box. Only trim spare space. Check the rotated envelope as
// well as the text box against every original, manual and review region.
function readingArea(
  page: MangaPage,
  { block, box, face }: Candidate,
  center: number,
  dy: number,
  bottom: number,
) {
  const glyph = box.h / block.translatedText.length;
  const available = 2 * Math.min(center, box.w - center) - box.h * dy - 2;
  const limit = Math.min(1.15 * face, 1.45 * glyph, available);
  const minimum = Math.max(
    1.5 * MIN_READABLE_FONT_SIZE_PX,
    0.85 * Math.min(glyph, face),
  );
  const cx = box.x + center,
    cy = box.y + (box.h - bottom) / 2;
  const bounds = (w: number, h: number) => ({
    x: cx - w / 2,
    y: cy - h / 2,
    w,
    h,
  });
  for (const width of [
    Math.floor(limit),
    Math.floor(Math.min(limit, 1.1 * glyph)),
  ]) {
    if (width < minimum) return;
    const height = Math.floor(box.h - bottom - width * dy) - 2;
    const envelope = bounds(width + height * dy, height + width * dy);
    if (captionDisplayArea(page, block, envelope))
      return pixelsToBbox(bounds(width, height), page.width, page.height);
  }
}

function place(page: MangaPage, source: Electron.NativeImage, info: Candidate) {
  const { block, box, face } = info;
  const axis = outlinedMarginAxis(source, box, face);
  if (
    !axis ||
    (!axis.outlineWidthScale && (box.h < 5 * box.w || box.w > 2 * face))
  )
    return;
  const angle = (Math.abs(axis.rotationDeg) * Math.PI) / 180;
  const renderBbox = readingArea(
    page,
    info,
    axis.center,
    Math.sin(angle),
    Math.min(axis.bottom, info.spareHeight),
  );
  if (!renderBbox) return;
  return {
    ...block,
    renderDirection: "vertical" as const,
    autoFitText: true,
    renderBbox,
    renderBboxSpace: "normalized_1000" as const,
    ...(axis.outlineWidthScale && {
      rotationDeg: axis.rotationDeg,
      outlineWidthScale: axis.outlineWidthScale,
      textColor: INVERSE_TEXT_COLOR,
      outlineColor: INVERSE_OUTLINE_COLOR,
    }),
  };
}

type Context = Pick<PageWorkflowRuntimeContext, "runId" | "plan">;

function sameArtwork(page: MangaPage, output: MangaPage) {
  return (
    page.maskProvenance === "actual-mask" &&
    !!page.inpaintedImagePath &&
    page.inpaintedImagePath === output.inpaintedImagePath &&
    page.imagePath === output.imagePath &&
    page.width === output.width &&
    page.height === output.height &&
    isDeepStrictEqual(page.blockOrder, output.blockOrder)
  );
}

type SourceLoader = () => Promise<Electron.NativeImage | undefined>;
async function readOriginal(
  page: MangaPage,
  output: MangaPage,
  load: SourceLoader,
) {
  if (!sameArtwork(page, output)) return;
  const path = page.imagePath;
  const source = await load();
  const size = source?.getSize();
  if (
    source &&
    size?.width === page.width &&
    size.height === page.height &&
    page.imagePath === path &&
    sameArtwork(page, output)
  )
    return source;
}

export async function markedMarginCaptions(
  context: Context,
  page: MangaPage,
  output: MangaPage,
  ids: readonly string[],
  automaticInk: (b: TranslationBlock) => boolean | undefined,
  load: SourceLoader,
) {
  if (
    !context.plan.autoFont ||
    !page.pageWorkflow ||
    page.pageWorkflow.runId !== context.runId ||
    page.pageWorkflow.steps.layout
  )
    return;
  const eligible = (b: TranslationBlock) =>
    marked(b) &&
    ids.includes(b.id) &&
    automaticInk(b) &&
    isDeepStrictEqual(
      b,
      page.blocks.find((v) => v.id === b.id),
    );
  if (!output.blocks.some((b) => eligible(b) && candidate(output, b))) return;
  const source = await readOriginal(page, output, load);
  if (!source) return;
  const result = new Map<TranslationBlock, TranslationBlock>();
  for (const b of output.blocks) {
    if (!eligible(b)) continue;
    const info = candidate(output, b);
    const fit = info && place(output, source, info);
    if (fit) result.set(b, fit);
  }
  return result;
}
