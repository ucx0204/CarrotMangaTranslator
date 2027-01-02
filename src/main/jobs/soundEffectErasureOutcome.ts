import type { MangaPage } from "../../shared/libraryTypes";
import { normalizeTranslationCompletionReferences } from "../translationCompletionReferences";
import { resolveEligiblePatternBlocks } from "../inpainting/patternBlockEligibility";

export type TargetedSoundEffectInpaintingResult = {
  changedPageIds: string[];
  warnings: string[];
  /** A saved image can still contain some of the requested lettering. */
  partialPages?: ReadonlyMap<string, readonly string[]>;
};

export function mergeTargetedInpaintingCompletion(
  page: MangaPage,
  erased: ReadonlySet<string>,
): MangaPage {
  const current = normalizeTranslationCompletionReferences(
    page.translationCompletion,
    page.blocks,
  );
  if (!current) return page;
  const erasedBlockIds = [
    ...new Set([...(current.erasedBlockIds ?? []), ...erased]),
  ];
  const erasedSet = new Set(erasedBlockIds);
  const allEligibleErased = resolveEligiblePatternBlocks(page).every((block) =>
    erasedSet.has(block.id),
  );
  return {
    ...page,
    translationCompletion: {
      workflow: current.workflow,
      status: allEligibleErased ? "completed" : "pending",
      ...(erasedBlockIds.length > 0 ? { erasedBlockIds } : {}),
    },
  };
}

export function buildIncompleteInpaintingWarnings(
  name: string,
  selectedIds: readonly string[],
  erased: ReadonlySet<string>,
): string[] {
  return selectedIds
    .filter((blockId) => !erased.has(blockId))
    .map(
      (blockId) =>
        `${name}: 효과음 ${blockId}의 원문을 지우지 못했습니다. 번역문은 유지했습니다.`,
    );
}
