import type { ChapterSnapshot, MangaPage } from "../../shared/libraryTypes";
import {
  createPageRevision,
  createPageJobTargetSnapshot,
} from "../../shared/pageRevision";
import { pageContentResource } from "../../shared/appActivityTypes";
import {
  openChapter,
  getRunPaths,
  updatePagesAfterInpainting,
} from "../library";
import {
  CodexImageEditError,
  CodexImageRedactionOverlapError,
} from "../codexImageEditing";
import { editSoundEffectImages } from "./soundEffectImageEditing";
import { ImageCheckpointError } from "../pipeline/imageJobFailure";
import { createCodexProgressReporter } from "../pipeline/codexTypesettingProgress";
import type { SoundEffectTranslationJobInput } from "./translationJobTypes";
import {
  acquireJobPage,
  releaseJobPage,
  reserveJobChapter,
} from "./jobPageOwnership";
import {
  nextSoundEffectImageTarget,
  matchesMovedSoundEffectRevision,
  saveSoundEffectImageRecovery,
  loadSoundEffectImageRecovery,
} from "../soundEffectImageRecoveryStore";
import type { SoundEffectImageRecoveryPlan } from "../soundEffectImageRecoveryPlan";
import { withImageRedactionReview } from "./imageRedactionReview";
import {
  runSoundEffectImageStages,
  type SoundEffectImageStage,
  type SoundEffectImageSessions,
} from "./soundEffectImageStages";
import {
  emitSoundEffectImagePageDone,
  localImageLabel,
  localImageProgress,
} from "./soundEffectTranslationEvents";

export type SoundEffectImageRecoveryDependencies = {
  imageSessions?: SoundEffectImageSessions;
  editImages: typeof editSoundEffectImages;
  openChapter: typeof openChapter;
  saveImages: typeof updatePagesAfterInpainting;
  getRunPaths: typeof getRunPaths;
  saveRecovery: typeof saveSoundEffectImageRecovery;
};
const productionDependencies: SoundEffectImageRecoveryDependencies = {
  editImages: editSoundEffectImages,
  openChapter,
  saveImages: updatePagesAfterInpainting,
  getRunPaths,
  saveRecovery: saveSoundEffectImageRecovery,
};

export async function resumeSoundEffectImages(
  input: SoundEffectTranslationJobInput,
  dependencies = productionDependencies,
) {
  const chapter = await dependencies.openChapter(input.request.chapterId);
  const plan = await loadSoundEffectImageRecovery(
    chapter,
    input.request.resumeImageRunId ?? "",
  );
  if (!plan)
    throw new Error("이어서 실행할 효과음 이미지 작업을 찾지 못했습니다.");
  if (
    plan.ideogramLettering?.variant !==
      input.request.ideogramLettering?.variant ||
    (plan.ideogramLettering && input.request.codexTypesetting)
  )
    throw new Error("저장된 효과음 이미지 모델과 요청한 모델이 다릅니다.");
  const pages = plan.pages.filter((page) => !page.completed);
  const requested = new Set(input.request.targets.map((page) => page.pageId));
  if (pages.some((page) => !requested.has(page.pageId)))
    throw new Error("복구할 효과음 페이지 목록이 변경되었습니다.");
  input.state.chapter = chapter;
  input.state.imageRecovery = plan;
  if (!input.ownedByPageWorkflow)
    reserveJobChapter(
      input.context.jobs,
      input.id,
      chapter,
      pages.map((page) => page.pageId),
    );
  const resume = async () => {
    const errors = await runSoundEffectImageRecovery(input, plan, dependencies);
    const remaining = plan.pages.filter((page) => !page.completed).length;
    const status = remaining ? ("partial" as const) : ("completed" as const);
    const detail = remaining
      ? `번역문과 지정 영역은 보존했습니다. 이미지 작업 ${remaining}페이지를 다시 시도할 수 있습니다.`
      : "저장된 효과음 이미지 작업을 완료했습니다.";
    input.emit({
      id: input.id,
      kind: "sound-effect-translation",
      status,
      phase: remaining ? "partial" : "done",
      progressText: "효과음 이미지 작업",
      detail,
    });
    return {
      status,
      chapter: input.state.chapter ?? chapter,
      createdBlocksByPage: pages.map((page) => ({
        pageId: page.pageId,
        blockIds: page.blockIds,
      })),
      translatedRegionCount: 0,
      remainingRegionCount: 0,
      warnings: errors.slice(0, 500),
      ...(remaining ? { error: detail } : {}),
    };
  };
  if (plan.ideogramLettering) {
    // The lettering pipeline already tries seed + 1 for suspect output.
    plan.ideogramLettering.seed =
      (plan.ideogramLettering.seed + 2) % 2_147_483_648;
    return resume();
  }
  return withImageRedactionReview(
    {
      jobId: input.id,
      kind: "sound-effect-translation",
      pages: chapter.pages.filter((page) => requested.has(page.id)),
      signal: input.abortController.signal,
      emit: input.emit,
      imageEdit: true,
    },
    resume,
  );
}

/** Text is already durable. Each completed image/region checkpoints independently. */
export async function runSoundEffectImageRecovery(
  input: SoundEffectTranslationJobInput,
  plan: SoundEffectImageRecoveryPlan,
  dependencies = productionDependencies,
  source: "confirmed" | "resume" = "resume",
): Promise<string[]> {
  const errors: string[] = [];
  const pages = plan.pages.filter((page) => !page.completed);
  const paths = await dependencies.getRunPaths(plan.chapterId, plan.runId);
  const positions = new Map(
    input.state.chapter?.pages.map((p, i) => [p.id, i + 1]),
  );
  let currentPage: number | undefined;
  const report = createCodexProgressReporter(
    input.id,
    pages.length,
    (event) =>
      input.emit({
        ...event,
        pageStep: {
          stage: "sfx",
          chapterId: plan.chapterId,
          page: currentPage,
        },
      }),
    "sound-effect-translation",
    plan.ideogramLettering ? ({ step }) => localImageLabel(step) : undefined,
  );
  if (source === "resume") await dependencies.saveRecovery(plan);
  for (const page of pages) page.error = undefined;
  await runSoundEffectImageStages(
    input,
    plan,
    pages,
    async (target, index, stage) => {
      currentPage = positions.get(target.pageId);
      const error = await recoverPageImage(
        input,
        plan,
        target,
        dependencies,
        paths.runDir,
        (update) =>
          report({
            ...update,
            stage: "images",
            page: index + 1,
            completed: index,
          }),
        stage,
      );
      if (stage?.kind === "erase") {
        if (error) await dependencies.saveRecovery(plan);
        return;
      }
      if (error) {
        errors.push(error);
        await dependencies.saveRecovery(plan);
      }
      if (!input.ownedByPageWorkflow)
        releaseJobPage(
          input.context.jobs,
          input.id,
          plan.chapterId,
          target.pageId,
          !target.completed,
        );
      emitSoundEffectImagePageDone(
        input,
        target.pageId,
        target.completed,
        index,
        pages.length,
        error,
      );
    },
    dependencies.imageSessions,
  );
  return errors;
}

function createImageCheckpoint(
  input: SoundEffectTranslationJobInput,
  plan: SoundEffectImageRecoveryPlan,
  target: SoundEffectImageRecoveryPlan["pages"][number],
  saved: { page: MangaPage },
  dependencies: SoundEffectImageRecoveryDependencies,
) {
  return async (page: MangaPage, erased?: string | readonly string[]) => {
    input.abortController.signal.throwIfAborted();
    const current = saved.page;
    const updates = new Map(
      page.blocks
        .filter((block) => target.blockIds.includes(block.id))
        .map((block) => [block.id, block]),
    );
    const next = {
      ...current,
      inpaintedImagePath: page.inpaintedImagePath,
      inpaintMaskPath: page.inpaintMaskPath,
      ...(plan.ideogramLettering && {
        maskProvenance: page.maskProvenance,
        translationCompletion: page.translationCompletion,
      }),
      blocks: current.blocks.map((block) => updates.get(block.id) ?? block),
    };
    // The local generator returns its last checkpoint on success or partial failure.
    if (
      plan.ideogramLettering &&
      !erased &&
      createPageRevision(next) === target.revision
    )
      return;
    const snapshot = createPageJobTargetSnapshot(plan.chapterId, current);
    let committed: typeof target | undefined;
    const options = {
      soundEffectRecovery: (chapter: ChapterSnapshot) => {
        const stored = chapter.pages.find((page) => page.id === target.pageId);
        if (!stored) throw new Error("효과음 저장 결과에 페이지가 없습니다.");
        const entry = nextSoundEffectImageTarget(plan, target, stored, erased);
        committed = entry;
        return {
          ...plan,
          pages: plan.pages.map((page) => (page === target ? entry : page)),
        };
      },
      expectedTargets: [snapshot],
      layoutPatches: [
        {
          pageId: next.id,
          states: [],
          replacementBlocks: next.blocks,
          expectedRevision: snapshot.revision,
        },
      ],
    };
    const chapter = plan.ideogramLettering
      ? await dependencies.saveImages(plan.chapterId, [next], options, () =>
          input.abortController.signal.throwIfAborted(),
        )
      : await dependencies.saveImages(plan.chapterId, [next], options);
    const stored = chapter.pages.find((page) => page.id === target.pageId);
    if (!stored || !committed)
      throw new Error("효과음 복구 기록을 저장하지 못했습니다.");
    saved.page = stored;
    input.state.chapter = chapter;
    Object.assign(target, committed);
  };
}

async function readCurrentRecoveryPage(
  input: SoundEffectTranslationJobInput,
  plan: SoundEffectImageRecoveryPlan,
  target: SoundEffectImageRecoveryPlan["pages"][number],
  dependencies: SoundEffectImageRecoveryDependencies,
): Promise<MangaPage> {
  const resource = pageContentResource(plan.chapterId, target.pageId);
  const held = input.context.jobs
    .get(input.id)
    ?.resources?.some(
      (item) => item.kind === resource.kind && item.scope === resource.scope,
    );
  const current =
    held || !input.context.jobs.get(input.id)?.resources
      ? (await dependencies.openChapter(plan.chapterId)).pages.find(
          (page) => page.id === target.pageId,
        )
      : await acquireJobPage(
          input.context.jobs,
          input.id,
          plan.chapterId,
          target.pageId,
          dependencies.openChapter,
        );
  if (current && createPageRevision(current) === target.revision)
    return current;
  const approved = input.request.targets.find(
    (entry) => entry.pageId === target.pageId,
  );
  if (
    !current ||
    input.request.resumeImageRunId !== plan.runId ||
    !matchesMovedSoundEffectRevision(
      plan,
      target,
      current,
      approved?.pageRevision,
    )
  )
    throw new Error(
      "효과음 페이지가 바뀌어 이전 이미지 결과 적용을 건너뛰었습니다.",
    );
  Object.assign(target, nextSoundEffectImageTarget(plan, target, current));
  await dependencies.saveRecovery(plan);
  input.abortController.signal.throwIfAborted();
  return current;
}

async function recoverPageImage(
  input: SoundEffectTranslationJobInput,
  plan: SoundEffectImageRecoveryPlan,
  target: SoundEffectImageRecoveryPlan["pages"][number],
  dependencies: SoundEffectImageRecoveryDependencies,
  directory: string,
  progress: Parameters<typeof editSoundEffectImages>[0]["progress"],
  localStage?: SoundEffectImageStage,
): Promise<string | undefined> {
  const current = await readCurrentRecoveryPage(
    input,
    plan,
    target,
    dependencies,
  );
  const saved = { page: current };
  const checkpoint = createImageCheckpoint(
    input,
    plan,
    target,
    saved,
    dependencies,
  );
  try {
    const edited = await dependencies.editImages({
      localStage,
      ideogramLettering: plan.ideogramLettering,
      chapterId: plan.chapterId,
      fullPage: current,
      page: {
        ...current,
        blocks: current.blocks.filter((block) =>
          target.blockIds.includes(block.id),
        ),
      },
      directory,
      signal: input.abortController.signal,
      eraseOriginal: plan.eraseOriginal,
      output: plan.output,
      reviewedReading: target.reading,
      erasedBlockIds: target.erasedBlockIds,
      decode: input.context.decodeImage,
      onCheckpoint: checkpoint,
      ...localImageProgress(input, input.abortController.signal),
      progress,
    });
    input.abortController.signal.throwIfAborted();
    if (localStage?.kind === "erase") return;
    await checkpoint(edited);
    if (target.error) return `${current.name}: ${target.error}`;
    if (!target.completed) {
      target.completed = true;
      await dependencies.saveRecovery(plan);
    }
  } catch (error) {
    input.abortController.signal.throwIfAborted();
    if (error instanceof CodexImageRedactionOverlapError) {
      target.error = error.message;
      return `${current.name}: 번역문 저장됨 · 이미지 보류. ${target.error}`;
    }
    if (!(error instanceof CodexImageEditError)) throw error;
    try {
      if (localStage?.kind !== "erase") await checkpoint(error.page);
    } catch (saveError) {
      throw new ImageCheckpointError(saveError);
    }
    target.error = [target.error, error.message]
      .filter(Boolean)
      .join("\n")
      .slice(0, 4000);
    return `${current.name}: ${target.error}`;
  }
  return undefined;
}
