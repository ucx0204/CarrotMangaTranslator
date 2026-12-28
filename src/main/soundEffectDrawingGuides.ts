import { MAX_SOUND_EFFECT_DRAWING_HINTS } from "../shared/pageLimits";
import type { ChapterSnapshot, MangaPage } from "../shared/libraryTypes";
import type { BBox } from "../shared/textTypes";

type SavedHint = {
  chapterId: string;
  imagePath: string;
  width: number;
  height: number;
  runId: string;
  detection: string;
  boxes: BBox[];
};

/** Optional, bounded session data. No source text, pixels or edits are stored. */
export function createDrawingGuideCache(limit = 256) {
  const byPage = new Map<string, SavedHint>();
  function remember(chapterId: string, page: MangaPage, boxes: BBox[]) {
    if (!boxes.length || boxes.length > MAX_SOUND_EFFECT_DRAWING_HINTS) return;
    const receipt = page.pageWorkflow;
    if (!receipt) return;
    const detection = receipt.steps.detect;
    if (
      detection?.status !== "completed" ||
      receipt.steps.ocr?.status !== "completed" ||
      detection.inputKey === detection.outputKey ||
      !initialReview(page) ||
      !japanesePage(page)
    )
      return;
    byPage.delete(page.id);
    byPage.set(page.id, {
      chapterId,
      imagePath: page.imagePath,
      width: page.width,
      height: page.height,
      runId: receipt.runId,
      detection: detection.outputKey,
      boxes: structuredClone(boxes),
    });

    if (byPage.size > limit) discardOldest();
  }

  function discardOldest() {
    for (const id of byPage.keys()) {
      byPage.delete(id);
      break;
    }
  }

  function snapshot(
    chapterId: string,
    pages: MangaPage[],
  ): Pick<ChapterSnapshot, "drawingGuides"> {
    if (!byPage.size) return {};
    const drawingGuides: NonNullable<ChapterSnapshot["drawingGuides"]> = [];
    for (const page of pages) {
      const hit = byPage.get(page.id);
      if (hit && matches(chapterId, page, hit))
        drawingGuides.push({
          pageId: page.id,
          runId: hit.runId,
          boxes: structuredClone(hit.boxes),
        });
    }
    return drawingGuides.length ? { drawingGuides } : {};
  }
  return { remember, snapshot };
}

function matches(chapterId: string, page: MangaPage, hit: SavedHint) {
  const receipt = page.pageWorkflow;
  return (
    hit.chapterId === chapterId &&
    page.imagePath === hit.imagePath &&
    page.width === hit.width &&
    page.height === hit.height &&
    receipt?.runId === hit.runId &&
    receipt.steps.detect?.outputKey === hit.detection &&
    receipt.steps.ocr?.status === "completed" &&
    page.soundEffectReview?.producer === "hayai-regions-v1"
  );
}

function initialReview(page: MangaPage) {
  const r = page.soundEffectReview;
  return (
    r?.producer === "hayai-regions-v1" &&
    !r.manualRegions.length &&
    !r.resolvedRegions.length &&
    !r.regionOverrides.length &&
    !r.dismissedRegionIds?.length
  );
}
function japanesePage(page: MangaPage) {
  let kana = 0;
  for (const block of page.blocks) {
    if (
      block.textRole !== "ordinary" ||
      !block.workflowOrigin ||
      block.translatedText
    )
      return false;
    const text = block.sourceText.normalize("NFKC");
    if (/[\p{Script=Hangul}\p{Script=Latin}]/u.test(text)) return false;
    if (
      (text.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu)?.length ?? 0) >=
      2
    )
      kana++;
  }
  return kana >= 2 && kana * 2 >= page.blocks.length;
}

export const drawingGuideCache = createDrawingGuideCache();
