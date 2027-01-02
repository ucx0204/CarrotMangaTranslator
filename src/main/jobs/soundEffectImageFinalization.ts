import { createPageRevision } from "../../shared/pageRevision";
import {
  runSoundEffectImageRecovery,
  type SoundEffectImageRecoveryDependencies,
} from "./soundEffectImageRecoveryRunner";
import type { SoundEffectImageRecoveryPlan } from "../soundEffectImageRecoveryPlan";
import type { SoundEffectTranslationJobInput } from "./translationJobTypes";
import {
  soundEffectReviewOutput,
  type DeferredSoundEffectPage,
} from "./soundEffectTranslationReview";

import type { ChapterSnapshot } from "../../shared/libraryTypes";
import type { appendResolvedSoundEffectPages } from "../library";
import { prepareSoundEffectPageEntries } from "./soundEffectImageEditing";
import { emitSoundEffectPageDone } from "./soundEffectTranslationEvents";

type ResolvedPage = Parameters<
  typeof appendResolvedSoundEffectPages
>[1][number];

export function recordSavedSoundEffectPage(
  input: SoundEffectTranslationJobInput,
  page: DeferredSoundEffectPage,
  entries: ResolvedPage["entries"],
) {
  input.state.createdBlocksByPage.push({
    pageId: page.target.page.id,
    blockIds: entries.flatMap((entry) => [
      entry.block.id,
      ...(entry.additionalBlocks ?? []).map((block) => block.id),
    ]),
  });
  input.state.translatedRegionCount += entries.length;
  emitSoundEffectPageDone(
    input,
    page.target,
    page.pageIndex,
    page.pageTotal,
    entries.length,
  );
}

function reviewedEffects(pages: readonly DeferredSoundEffectPage[]) {
  return pages.flatMap((page) => {
    if (!page.items.length || !page.entries?.length) return [];
    const { reading, target } = page;
    if (!reading) throw new Error("효과음 번역문 확인 결과를 찾지 못했습니다.");
    const entries = prepareSoundEffectPageEntries(page, page.entries);
    if (!entries.length) return [];
    return [
      {
        page,
        reading,
        update: {
          pageId: target.page.id,
          expectedRevision: target.revision,
          entries,
        },
      },
    ];
  });
}

function confirmedPlan(
  input: SoundEffectTranslationJobInput,
  chapter: ChapterSnapshot,
  effects: ReturnType<typeof reviewedEffects>,
): SoundEffectImageRecoveryPlan {
  const stored = new Map(chapter.pages.map((page) => [page.id, page]));
  return {
    chapterId: chapter.id,
    runId: input.id,
    eraseOriginal: input.request.inpaintAfterTranslation,
    ...(input.request.ideogramLettering
      ? ({
          version: 2,
          output: "image",
          ideogramLettering: input.request.ideogramLettering,
        } as const)
      : ({
          version: 1,
          output: soundEffectReviewOutput(input.request) ?? "image",
        } as const)),
    pages: effects.map(({ update, reading }) => {
      const page = stored.get(update.pageId);
      if (!page) throw new Error("효과음 저장 결과에 페이지가 없습니다.");
      return {
        pageId: page.id,
        revision: createPageRevision(page),
        reading,
        blockIds: reading.regions
          .filter((region) => region.action !== "keep")
          .map((region) => region.id),
        erasedBlockIds: [],
        completed: false,
      };
    }),
  };
}

export async function saveConfirmedSoundEffectImages(
  input: SoundEffectTranslationJobInput,
  dependencies: Pick<
    SoundEffectImageRecoveryDependencies,
    "openChapter" | "getRunPaths" | "imageSessions"
  > &
    Partial<
      Pick<SoundEffectImageRecoveryDependencies, "editImages" | "saveImages">
    > & {
      appendResolvedPages: typeof appendResolvedSoundEffectPages;
      saveImageRecovery?: SoundEffectImageRecoveryDependencies["saveRecovery"];
    },
  pages: readonly DeferredSoundEffectPage[],
): Promise<void> {
  const effects = reviewedEffects(pages);
  if (!effects.length) return;
  // Confirmation commits the approved text, geometry and recovery record
  // together, even if the user cancels the following image work.
  let plan: SoundEffectImageRecoveryPlan | undefined;
  input.state.chapter = await dependencies.appendResolvedPages(
    input.request.chapterId,
    effects.map(({ update }) => update),
    (stored) => {
      plan = confirmedPlan(input, stored, effects);
      return plan;
    },
  );
  input.state.imageRecovery = plan;
  for (const { page, update } of effects) {
    recordSavedSoundEffectPage(input, page, update.entries);
  }
  if (
    !plan ||
    !dependencies.editImages ||
    !dependencies.saveImages ||
    !dependencies.saveImageRecovery
  )
    throw new Error(
      "효과음 이미지 저장 서비스를 사용할 수 없습니다. 번역문과 영역은 저장했습니다.",
    );
  const errors = await runSoundEffectImageRecovery(
    input,
    plan,
    {
      imageSessions: dependencies.imageSessions,
      editImages: dependencies.editImages,
      saveImages: dependencies.saveImages,
      saveRecovery: dependencies.saveImageRecovery,
      openChapter: dependencies.openChapter,
      getRunPaths: dependencies.getRunPaths,
    },
    "confirmed",
  );
  input.state.warnings.push(...errors);
  if (errors.length)
    throw new Error(
      `번역문과 지정 영역은 저장했습니다. 이미지 작업 ${errors.length}페이지를 보류했습니다. 효과음 창에서 이미지 작업을 이어서 실행할 수 있습니다.\n${errors.slice(0, 10).join("\n")}`,
    );
}
