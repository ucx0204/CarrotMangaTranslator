import type { SaveSoundEffectTextRequest } from "../../../shared/ipcSoundEffectReviewSchemas";
import type { ChapterSnapshot } from "../../../shared/libraryTypes";
import type { PrepareSoundEffectTranslationRequest } from "../../../shared/analysisTypes";
import type {
  SelectedSoundEffectDraftRegion,
  SoundEffectDraftPage,
} from "./soundEffectTranslationDraftModel";

export function selectedSoundText(
  source: PrepareSoundEffectTranslationRequest,
  pages: SoundEffectDraftPage[],
  selection: SelectedSoundEffectDraftRegion,
) {
  if (!selection) return;
  const item = pages.find((v) => v.page.id === selection.pageId);
  const prepared = source.pages.find((v) => v.pageId === selection.pageId);
  if (!item || !prepared) return;
  const visible = item.regions.filter((v) => !v.deleted);
  const index = visible.findIndex((v) => v.id === selection.regionId);
  if (index < 0) return;
  const added = prepared.addedRegions.find(
    (v) => v.regionId === selection.regionId,
  );
  const edited =
    added ??
    prepared.editedRegions.find((v) => v.regionId === selection.regionId);
  const request: SaveSoundEffectTextRequest = {
    chapterId: source.chapterId,
    pageId: item.page.id,
    pageRevision: prepared.pageRevision,
    regionId: selection.regionId,
    sourceText: "",
    translatedText: "",
    ...(edited
      ? { edit: { kind: added ? "add" : "adjust", bbox: { ...edited.bbox } } }
      : {}),
  };
  return { page: item.index + 1, number: index + 1, request };
}

// Keep untouched drafts, including unsaved drawings and excluded candidates.
export function finishSoundText(
  pages: SoundEffectDraftPage[],
  request: SaveSoundEffectTextRequest,
  chapter: ChapterSnapshot,
) {
  const page = chapter.pages.find((v) => v.id === request.pageId);
  const entry = page?.soundEffectReview?.resolvedRegions.find(
    (v) => v.regionId === request.regionId,
  );
  if (
    chapter.id !== request.chapterId ||
    !page ||
    !entry ||
    !page.blocks.some(
      (v) =>
        v.id === entry.blockId &&
        v.textRole === "sound" &&
        v.sourceText === request.sourceText.trim() &&
        v.translatedText === request.translatedText.trim(),
    )
  )
    return;
  return pages.map((item) =>
    item.page.id === page.id
      ? {
          ...item,
          page,
          regions: item.regions.filter((v) => v.id !== request.regionId),
        }
      : item,
  );
}
