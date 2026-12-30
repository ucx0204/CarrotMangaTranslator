import type { MangaPage } from "../../shared/libraryTypes";
import type { BBox, TranslationBlock } from "../../shared/textTypes";
import {
  resolveEffectiveTextColor,
  resolveEffectiveTextOutlineColor,
} from "../../shared/textOutline";
import {
  fitWorkflowCaptionColumns,
  readCaptionImage,
} from "../bubbleLayout/workflowDialogueLayout";
import { loadPageImage } from "../inpainting/imageIO";
import { resolveBlockSourceBboxInPixels } from "../inpainting/maskGeometry";
import {
  INVERSE_OUTLINE_COLOR,
  INVERSE_TEXT_COLOR,
} from "../pipeline/automaticFontMatchingV2Polarity";
import type { PageWorkflowRuntimeContext } from "./pageWorkflowRuntimeTypes";
import { markedMarginCaptions } from "./workflowMarginCaptions";

function ordinaryTreatment(block: TranslationBlock) {
  return (
    block.outlineWidthPx === undefined &&
    (block.outlineWidthScale ?? 1) === 1 &&
    (block.textOpacity ?? 1) === 1 &&
    !block.textBackgroundEnabled &&
    !block.textEffect &&
    !block.textGlow &&
    !block.outerOutlineWidthPx
  );
}

function automaticInk(block: TranslationBlock) {
  const initial = block.workflowOrigin?.initialFontStyle;
  return (
    block.workflowOrigin?.fontApplied &&
    initial?.textColor === block.textColor &&
    initial.outlineColor === block.outlineColor &&
    block.textColor === resolveEffectiveTextColor({}) &&
    block.outlineColor === resolveEffectiveTextOutlineColor({}) &&
    ordinaryTreatment(block)
  );
}

function bareBlackStrip(
  background: Electron.NativeImage,
  page: MangaPage,
  block: TranslationBlock,
) {
  const box = resolveBlockSourceBboxInPixels(block, page);
  // The recognition box includes a narrow pale fringe. Check the ink column
  // from top to bottom, not the page or even the average across the panel.
  const dx = Math.floor(box.w * 0.2);
  const dy = Math.floor(box.h * 0.05);
  const width = box.w - 2 * dx;
  const height = box.h - 2 * dy;
  const pixels = background
    .crop({ x: box.x + dx, y: box.y + dy, width, height })
    .toBitmap();
  if (pixels.length !== width * height * 4) return false;
  for (let y = 0; y < height; y++) {
    let dark = 0;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (pixels[i + 3] !== 255) return false;
      const a = pixels[i],
        b = pixels[i + 1],
        c = pixels[i + 2];
      const hi = Math.max(a, b, c);
      if (hi <= 60 && hi - Math.min(a, b, c) <= 12) dark++;
    }
    if (dark < width * 0.9) return false;
  }
  return true;
}

/** Dark, opaque caption bars can be preserved or removed by the eraser.
 * Inspect only newly fitted columns and only the final clean image. Commit
 * reverse ink during layout so retries retain the same typography receipt. */
export async function layoutWorkflowCaptionColumns(
  context: Pick<
    PageWorkflowRuntimeContext,
    "runId" | "plan" | "signal" | "decodeImage"
  >,
  page: MangaPage,
  output: MangaPage,
  blockIds: readonly string[],
  outlines?: ReadonlyMap<string, BBox>,
) {
  if (!context.plan.autoSize) return output;
  const marks = await markedMarginCaptions(
    context,
    page,
    output,
    blockIds,
    automaticInk,
    () =>
      readCaptionImage(
        () => loadPageImage(page.imagePath, context.decodeImage),
        context.signal,
        "original",
      ),
  );
  const fitted = fitWorkflowCaptionColumns(
    page,
    output,
    blockIds,
    context.runId,
    outlines,
    marks,
  );
  const path = fitted.inpaintedImagePath;
  if (
    fitted === output ||
    !context.plan.autoFont ||
    !path ||
    path !== page.inpaintedImagePath
  )
    return fitted;
  const columns = new Set(
    fitted.blocks.filter(
      (b, i) =>
        b !== output.blocks[i] &&
        b.renderDirection === "vertical" &&
        !marks?.has(output.blocks[i]) &&
        automaticInk(b),
    ),
  );
  if (!columns.size) return fitted;
  const background = await readCaptionImage(
    () => loadPageImage(path, context.decodeImage),
    context.signal,
    "background",
  );
  const size = background?.getSize();
  if (!background || size?.width !== page.width || size.height !== page.height)
    return fitted;
  const blocks = fitted.blocks.map((b) =>
    columns.has(b) && bareBlackStrip(background, page, b)
      ? {
          ...b,
          textColor: INVERSE_TEXT_COLOR,
          outlineColor: INVERSE_OUTLINE_COLOR,
        }
      : b,
  );
  return { ...fitted, blocks };
}
