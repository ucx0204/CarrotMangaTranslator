import { pendingSoundEffectErasures } from "../application/pageWorkflowReceipts";
import type { WorkflowSoundEffectFailure } from "../pageWorkflow/pageWorkflowRuntimeTypes";
import { maybeInpaintTranslatedSoundEffectBlocks } from "./soundEffectTranslationInpainting";
import { inpaintCreatedSoundEffectBlocks } from "./soundEffectTargetedInpainting";
import { isTerminalJobStatus } from "../../shared/jobContracts";
import type { ChapterSnapshot } from "../../shared/libraryTypes";
import {
  pendingSoundEffectTargets,
  recoverySoundEffectTargets,
} from "./soundEffectTranslationTargets";
import type { PageWorkflowPlan } from "../../shared/pageWorkflowTypes";
import { workflowSoundEffectRequestOptions } from "../pageWorkflow/pageWorkflowEffectOptions";
import { loadSoundEffectImageRecovery } from "../soundEffectImageRecoveryStore";
import type { StartSoundEffectTranslationResult } from "../../shared/analysisTypes";
import type { UiSettings } from "../../shared/settingsTypes";
import { resolvePendingSoundEffectReviewRegions } from "../../shared/soundEffectReview";
import type { SoundEffectTranslationJobInput } from "./translationJobTypes";
import {
  handleSoundEffectTranslationJobError,
  runSoundEffectTranslationJob,
} from "./soundEffectTranslationJobRunner";

type ParentJob = Pick<
  SoundEffectTranslationJobInput,
  "id" | "context" | "abortController" | "emit" | "registerResourceCleanup"
> & { plan?: PageWorkflowPlan; resuming?: boolean };

// A single pass per chapter. The workflow has already saved the dialogue and
// acquired the selected pages. The standalone SFX runner owns the new blocks,
// font matching and targeted erasure, but never the parent job's lifetime.
export async function runWorkflowSoundEffects(
  parent: ParentJob,
  chapter: ChapterSnapshot,
  pageIds: readonly string[],
  ui?: UiSettings,
  run = runSoundEffectTranslationJob,
  erase = inpaintCreatedSoundEffectBlocks,
) {
  const { input, images } = prepareWorkflowEffects(
    parent,
    chapter,
    pageIds,
    ui,
  );
  const failures = new Map<string, WorkflowSoundEffectFailure>();
  if (images && parent.resuming)
    await resumeWorkflowImages(input, chapter, pageIds, run, failures);
  parent.abortController.signal.throwIfAborted();
  const targets = pendingSoundEffectTargets(
    input.state.chapter ?? chapter,
    pageIds,
  );
  if (failures.size) return deferPendingTargets(failures, targets);
  input.request.targets = targets;
  if (targets.length) {
    const result = await runWithRecovery(input, run);
    recordPendingTranslations(failures, input, result);
    if (images) recordPendingImages(failures, input, result.error);
  } else if (input.state.createdBlocksByPage.length) {
    await maybeInpaintTranslatedSoundEffectBlocks({
      ...input,
      inpaintCreatedBlocks: erase,
      pageTotal: input.state.createdBlocksByPage.length,
    });
  }
  parent.abortController.signal.throwIfAborted();
  if (!images && input.request.inpaintAfterTranslation)
    recordPendingErasures(failures, input);
  return failures;
}

function deferPendingTargets(
  failures: Map<string, WorkflowSoundEffectFailure>,
  targets: ReturnType<typeof pendingSoundEffectTargets>,
) {
  for (const { pageId } of targets)
    if (!failures.has(pageId))
      failures.set(pageId, {
        message: "보류된 효과음 이미지를 마친 뒤 이어서 번역할 수 있습니다.",
      });
  return failures;
}

function runWithRecovery(
  input: SoundEffectTranslationJobInput,
  run: typeof runSoundEffectTranslationJob,
) {
  return run(input).catch((error: unknown) =>
    handleSoundEffectTranslationJobError({ ...input, error }),
  );
}

function prepareWorkflowEffects(
  parent: ParentJob,
  chapter: ChapterSnapshot,
  pageIds: readonly string[],
  ui?: UiSettings,
) {
  const { plan, ...job } = parent;
  const options = workflowSoundEffectRequestOptions(
    ui,
    plan,
    parent.context.executionSettings,
  );
  const images = Boolean(options.codexTypesetting || options.ideogramLettering);
  const retries =
    !images && options.inpaintAfterTranslation
      ? pendingSoundEffectErasures(chapter, pageIds, parent.id)
      : [];
  const input: SoundEffectTranslationJobInput = {
    ...job,
    ownedByPageWorkflow: true,
    reviewBeforeGeneration: plan?.soundEffects?.reviewBeforeGeneration,
    emit: (event) => {
      if (!isTerminalJobStatus(event.status)) parent.emit(event);
    },
    request: { chapterId: chapter.id, targets: [], ...options },
    state: {
      chapter,
      createdBlocksByPage: retries,
      translatedRegionCount: 0,
      warnings: [],
    },
  };
  return { input, images };
}

async function resumeWorkflowImages(
  input: SoundEffectTranslationJobInput,
  chapter: ChapterSnapshot,
  pageIds: readonly string[],
  run: typeof runSoundEffectTranslationJob,
  failures: Map<string, WorkflowSoundEffectFailure>,
) {
  const plan = await loadSoundEffectImageRecovery(chapter, input.id);
  const pending = plan?.pages.filter((page) => !page.completed);
  if (!plan || !pending?.length) return;
  const targets = recoverySoundEffectTargets(chapter, pageIds, pending);
  input.state.imageRecovery = plan;
  const retry = {
    ...input,
    request: {
      ...input.request,
      targets,
      resumeImageRunId: plan.runId,
      ...(plan.ideogramLettering
        ? { ideogramLettering: plan.ideogramLettering }
        : {}),
    },
  };
  const result = await runWithRecovery(retry, run);
  recordPendingImages(failures, retry, result.error);
  if (result.chapter) input.state.chapter = result.chapter;
}

function recordPendingImages(
  failures: Map<string, WorkflowSoundEffectFailure>,
  input: SoundEffectTranslationJobInput,
  error?: string,
) {
  for (const page of input.state.imageRecovery?.pages ?? []) {
    if (page.completed) continue;
    failures.set(page.pageId, {
      message:
        page.error ||
        error ||
        "효과음 글자 생성을 마치지 못했습니다. 이어서 작업해 주세요.",
    });
  }
}

function recordPendingTranslations(
  failures: Map<string, WorkflowSoundEffectFailure>,
  input: SoundEffectTranslationJobInput,
  result: StartSoundEffectTranslationResult,
) {
  // An OCR correction or model warning does not mean the page failed.
  // remainingRegionCount also counts pages outside the workflow selection.
  if (result.status === "completed") return;
  const pages = new Map(result.chapter?.pages.map((page) => [page.id, page]));
  for (const { pageId } of input.request.targets) {
    const page = pages.get(pageId);
    if (
      page &&
      !resolvePendingSoundEffectReviewRegions(
        page.soundEffectReview,
        page.blocks,
      ).length
    )
      continue;
    const reason =
      result.error ||
      result.warnings?.find(
        (warning) => page && warning.startsWith(page.name),
      ) ||
      "번역하지 못한 후보가 남아 있습니다.";
    failures.set(pageId, { message: `효과음 번역 · ${reason}` });
  }
}

function recordPendingErasures(
  failures: Map<string, WorkflowSoundEffectFailure>,
  { state }: SoundEffectTranslationJobInput,
) {
  const result = state.erasureResult;
  const changed = new Set(result?.changedPageIds);
  for (const { pageId, blockIds } of state.createdBlocksByPage) {
    const erased = result?.partialPages?.get(pageId);
    if (changed.has(pageId) && !erased) continue;
    const retryBlockIds = blockIds.filter((id) => !erased?.includes(id));
    if (!retryBlockIds.length) continue;
    const reason = failures.get(pageId)?.message;
    const message = [
      reason,
      "효과음 원문을 일부 지우지 못했습니다. 번역문은 유지했습니다.",
    ]
      .filter(Boolean)
      .join(" ");
    failures.set(pageId, { message, retryBlockIds });
  }
}
