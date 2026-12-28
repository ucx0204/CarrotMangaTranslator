import { randomUUID } from "node:crypto";
import {
  SoundEffectReviewSchema,
  type SaveSoundEffectTextRequest,
} from "../../shared/ipcSoundEffectReviewSchemas";
import { MAX_BLOCKS_PER_PAGE } from "../../shared/pageLimits";
import { resolvePendingSoundEffectReviewRegions } from "../../shared/soundEffectReview";
import { toPlainSoundEffectBlock } from "../../shared/soundEffectBlocks";
import { overlayItemToBlock } from "../pipeline/overlayItems";
import { hydrateChapter } from "./chapterSnapshots";
import type { ChapterFile } from "./libraryFiles";
import {
  applyResolvedSoundEffectEntries,
  updateReviewedSoundEffectPage,
  type PrepareSoundEffectTranslationRuntime,
} from "./librarySoundEffectMutations";
import { applySoundEffectReviewDraft } from "./librarySoundEffectReviewDraft";
type Page = ChapterFile["pages"][number];

function applySelectedGeometry(
  page: Page,
  request: SaveSoundEffectTextRequest,
  now: string,
) {
  const { regionId, edit } = request;
  const pending = resolvePendingSoundEffectReviewRegions(
    page.soundEffectReview,
    page.blocks,
  );
  const entry = edit && { regionId, bbox: edit.bbox };
  // Exclusion here applies only to this one request. The ledger is unchanged.
  return applySoundEffectReviewDraft(
    page,
    {
      pageId: page.id,
      pageRevision: request.pageRevision,
      includedRegionIds: [regionId],
      excludedRegionIds: pending
        .filter((r) => r.id !== regionId)
        .map((r) => r.id),
      dismissedRegionIds: [],
      addedRegions: entry && edit.kind === "add" ? [entry] : [],
      editedRegions: entry && edit.kind === "adjust" ? [entry] : [],
    },
    now,
  ).page;
}
/** One explicit text edit. The renderer never supplies other candidates or a page snapshot. */
function applyText(
  page: Page,
  request: SaveSoundEffectTextRequest,
  now: string,
): Page {
  if (page.blocks.length >= MAX_BLOCKS_PER_PAGE)
    throw new Error("페이지의 글자 영역 수가 한도에 도달했습니다.");
  const { regionId, sourceText, translatedText } = request;
  const updated = applySelectedGeometry(page, request, now);
  const selected = resolvePendingSoundEffectReviewRegions(
    updated.soundEffectReview,
    updated.blocks,
  ).find((r) => r.id === regionId);
  if (!selected || !sourceText.trim() || !translatedText.trim())
    throw new Error("선택한 효과음의 원문과 번역문을 모두 입력해 주세요.");
  const { bbox } = selected;
  const block = toPlainSoundEffectBlock(
    overlayItemToBlock(
      {
        id: 1,
        type: "nonsolid",
        textRole: "sound",
        bbox,
        jp: sourceText,
        ko: translatedText,
        sourceText,
        translatedText,
        direction: bbox.h > bbox.w * 1.5 ? "vertical" : "horizontal",
        angle: 0,
        confidence: 1,
      },
      { ...updated, dataUrl: "" },
      0,
      randomUUID() + "-sfx",
    ),
  );
  if (
    (["x", "y", "w", "h"] as const).some((key) => block.bbox[key] !== bbox[key])
  )
    throw new Error("선택한 효과음 영역을 확인해 주세요.");
  const resolved = applyResolvedSoundEffectEntries(
    updated,
    [{ regionId, block }],
    now,
  );
  SoundEffectReviewSchema.parse(resolved.soundEffectReview);
  // A local edit cannot change the outcome of an earlier translation job.
  return {
    ...page,
    blocks: resolved.blocks,
    soundEffectReview: resolved.soundEffectReview,
    translationCompletion: resolved.translationCompletion,
    updatedAt: now,
  };
}

export function createSaveSoundEffectTextMutation(
  runtime: PrepareSoundEffectTranslationRuntime,
) {
  return async (request: SaveSoundEffectTextRequest) => {
    const key = await runtime.findChapterLocation(request.chapterId);
    const chapter =
      key && (await runtime.readChapterFile(key.workId, key.chapterId));
    if (!chapter || chapter.id !== request.chapterId)
      throw new Error("효과음 검토 화를 찾지 못했습니다.");
    const result = updateReviewedSoundEffectPage(
      chapter,
      request,
      runtime.now(),
      (page, now) => applyText(page, request, now),
    );
    await runtime.commitChapterAndWork(
      result,
      result.updatedAt,
      "save-sound-effect-text",
    );
    return hydrateChapter(result);
  };
}
