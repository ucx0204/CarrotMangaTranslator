import { pendingSoundEffectErasures } from "../application/pageWorkflowReceipts";
import type { WorkflowSoundEffectFailure } from "../pageWorkflow/pageWorkflowRuntimeTypes";
import { maybeInpaintTranslatedSoundEffectBlocks } from "./soundEffectTranslationInpainting";
import { inpaintCreatedSoundEffectBlocks } from "./soundEffectTargetedInpainting";
import { isTerminalJobStatus } from "../../shared/jobContracts";
import type { ChapterSnapshot } from "../../shared/libraryTypes";
import { pendingSoundEffectTargets } from "./soundEffectTranslationTargets";
import { workflowSoundEffectOptions } from "../../shared/pageWorkflowSettings";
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
>;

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
  const targets = pendingSoundEffectTargets(chapter, pageIds);
  const options = workflowSoundEffectOptions(ui);
  const failures = new Map<string, WorkflowSoundEffectFailure>();
  const retries = options.inpaintAfterTranslation
    ? pendingSoundEffectErasures(chapter, pageIds, parent.id)
    : [];
  if (!targets.length && !retries.length) return failures;
  const input: SoundEffectTranslationJobInput = {
    ...parent,
    ownedByPageWorkflow: true,
    emit: (event) => {
      if (!isTerminalJobStatus(event.status)) parent.emit(event);
    },
    request: { chapterId: chapter.id, targets, ...options },
    state: {
      chapter,
      createdBlocksByPage: retries,
      translatedRegionCount: 0,
      warnings: [],
    },
  };
  if (targets.length) {
    const result = await run(input).catch((error: unknown) =>
      handleSoundEffectTranslationJobError({ ...input, error }),
    );
    recordPendingTranslations(failures, input, result);
  } else {
    await maybeInpaintTranslatedSoundEffectBlocks({
      ...input,
      inpaintCreatedBlocks: erase,
      pageTotal: retries.length,
    });
  }
  parent.abortController.signal.throwIfAborted();
  if (options.inpaintAfterTranslation) recordPendingErasures(failures, input);
  return failures;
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
