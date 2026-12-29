import type { SoundEffectImageRecoveryPlan } from "../soundEffectImageRecoveryPlan";
import { withIdeogramImageBatch } from "../inpainting/ideogramEngine";
import { withPatternMaskBatch } from "../inpainting/patternMaskWorker";
import {
  type editTranslatedPageWithIdeogram,
  withSoundEffectIdeogramSession,
} from "./soundEffectIdeogramLettering";
import { openReviewedSoundEffectInpainting } from "./soundEffectTargetedInpainting";
import type { SoundEffectTranslationJobInput } from "./translationJobTypes";

type Target = SoundEffectImageRecoveryPlan["pages"][number];
type Eraser = Awaited<ReturnType<typeof openReviewedSoundEffectInpainting>>;
export type SoundEffectImageStage =
  | { kind: "erase"; inpaint: Eraser["inpaint"] }
  | { kind: "letter"; ideogram: typeof editTranslatedPageWithIdeogram };

const sessions = {
  openInpainting: openReviewedSoundEffectInpainting,
  withIdeogram: withSoundEffectIdeogramSession,
};
export type SoundEffectImageSessions = typeof sessions;

/** Pass only recovery records between stages. The page itself is re-read at its saved revision. */
export async function runSoundEffectImageStages(
  input: SoundEffectTranslationJobInput,
  plan: SoundEffectImageRecoveryPlan,
  pages: readonly Target[],
  visit: (
    target: Target,
    index: number,
    stage?: SoundEffectImageStage,
  ) => Promise<void>,
  runtime = sessions,
): Promise<void> {
  const { signal } = input.abortController;
  const finish = async (stage?: SoundEffectImageStage) => {
    for (const [index, target] of pages.entries()) {
      signal.throwIfAborted();
      await visit(target, index, stage);
    }
  };
  if (!plan.ideogramLettering) return finish();
  const erase = async () => {
    const pending = [...pages.entries()].filter(([, target]) =>
      target.blockIds.some((id) => !target.erasedBlockIds.includes(id)),
    );
    const pageIds = new Set(pending.map(([, target]) => target.pageId));
    let eraser: Eraser | undefined;
    // Acquire lazily after visibility checks, once for the whole selection.
    const inpaint: Eraser["inpaint"] = async (
      page,
      ids,
      decode,
      signal,
      options,
    ) => {
      eraser ??= await runtime.openInpainting(
        input.state.chapter?.pages.filter((page) => pageIds.has(page.id)) ?? [],
        input.context.decodeImage,
        signal,
        options.onGpuWait,
      );
      signal.throwIfAborted();
      return eraser.inpaint(page, ids, decode, signal, options);
    };
    try {
      for (const [index, target] of pending) {
        signal.throwIfAborted();
        await visit(target, index, { kind: "erase", inpaint });
      }
    } finally {
      await eraser?.release();
    }
  };
  const letter = () => {
    signal.throwIfAborted();
    return runtime.withIdeogram(signal, (ideogram) =>
      finish({ kind: "letter", ideogram }),
    );
  };
  if (!plan.eraseOriginal) return letter();
  await withIdeogramImageBatch(signal, async () => {
    await withPatternMaskBatch(erase);
    await letter();
  });
}
