import type { StartSoundEffectTranslationRequest } from "../../shared/analysisTypes";
import type { JobEvent } from "../../shared/jobTypes";
import type { inpaintCreatedSoundEffectBlocks } from "./soundEffectTargetedInpainting";
import type {
  TranslationJobContext,
  SoundEffectTranslationJobState,
} from "./translationJobTypes";

export async function maybeInpaintTranslatedSoundEffectBlocks({
  abortController,
  context,
  emit,
  id,
  inpaintCreatedBlocks,
  pageTotal,
  request,
  state,
}: {
  abortController: AbortController;
  context: TranslationJobContext;
  emit: (event: JobEvent) => void;
  id: string;
  inpaintCreatedBlocks: typeof inpaintCreatedSoundEffectBlocks;
  pageTotal: number;
  request: StartSoundEffectTranslationRequest;
  state: Pick<
    SoundEffectTranslationJobState,
    "createdBlocksByPage" | "warnings" | "erasureResult"
  >;
}): Promise<void> {
  if (
    !request.inpaintAfterTranslation ||
    state.createdBlocksByPage.length === 0
  ) {
    return;
  }
  const running: JobEvent = {
    id,
    kind: "sound-effect-translation",
    status: "running",
    progressText: "효과음 원문 지우는 중",
    phase: "inpainting_running",
    progressCurrent: pageTotal,
    progressTotal: pageTotal,
    pageTotal,
  };
  emit(running);
  state.createdBlocksByPage = mergeErasureTargets(state.createdBlocksByPage);
  const result = await inpaintCreatedBlocks(
    request.chapterId,
    state.createdBlocksByPage,
    context.decodeImage,
    abortController.signal,
    undefined,
    (detail, transfer) => emit({ ...running, detail, ...transfer }),
  );
  state.erasureResult = result;
  state.warnings.push(...result.warnings);
}

// A resumed page can have both previously translated effects needing erasure
// and freshly translated candidates. They must share one input image.
function mergeErasureTargets(
  entries: SoundEffectTranslationJobState["createdBlocksByPage"],
) {
  const targets = new Map<string, string[]>();
  for (const { pageId, blockIds } of entries) {
    const existing = targets.get(pageId);
    if (existing) existing.push(...blockIds);
    else targets.set(pageId, [...blockIds]);
  }
  return Array.from(targets, ([pageId, blockIds]) => ({ pageId, blockIds }));
}
