import { rm } from "node:fs/promises";
import { applyApprovedIdeogramLettering } from "../../shared/ideogramLettering";
import { createPageRevision } from "../../shared/pageRevision";
import type { PublishLettering } from "../application/ideogramLetteringHold";
import type { IdeogramLetteringPorts } from "../application/ideogramLetteringPreview";
import type { InpaintingRevisionStore } from "../inpainting/inpaintingRevisionStore";
import type { updatePagesAfterInpainting } from "../library";
import type { ImageDecodeFallback } from "../regionCrop";
import { saveErasedLettering } from "./ideogramEditorBackground";
import { recordRegionTranslationHistory } from "./translationRegionHistory";

type Storage = Pick<IdeogramLetteringPorts, "openPage"> & {
  save: typeof updatePagesAfterInpainting;
  history: InpaintingRevisionStore;
  decode?: ImageDecodeFallback;
};

/** The caller owns the page edit lease. Use the same checked background
 * and block replacement as a reviewed region, including one undo record. */
export function createIdeogramEditorCommit({
  openPage,
  save,
  history,
  decode,
}: Storage): PublishLettering {
  return async (approved, backgrounds, assertCurrent) => {
    const { target } = approved;
    const { chapterId, pageId } = target;
    assertCurrent();
    const before = await openPage(target);
    assertCurrent();
    const lettered = applyApprovedIdeogramLettering(
      chapterId,
      before,
      approved,
      createPageRevision,
    );
    const next = await saveErasedLettering(lettered, backgrounds, decode);
    let historyTransaction: ReturnType<typeof recordRegionTranslationHistory>;
    try {
      assertCurrent();
      historyTransaction = recordRegionTranslationHistory(
        history,
        chapterId,
        before,
        next,
      );
      if (!historyTransaction)
        throw new Error("글자 생성 기록을 저장하지 못했습니다.");
      const chapter = await save(
        chapterId,
        [next],
        {
          expectedTargets: [target],
          layoutPatches: [
            {
              pageId,
              states: [],
              expectedRevision: target.revision,
              replacementBlocks: next.blocks,
            },
          ],
          retainedInpaintedArtifactPaths:
            history.getRetainedArtifactPaths(chapterId),
        },
        assertCurrent,
      );
      return { chapter, pageId, historyTransaction };
    } catch (error) {
      if (historyTransaction) {
        // The revision store checks the live chapter before removing unreferenced files.
        await history.releaseTransactions([historyTransaction.transactionId]);
      } else {
        if (
          next.inpaintedImagePath &&
          next.inpaintedImagePath !== before.inpaintedImagePath
        )
          await rm(next.inpaintedImagePath, { force: true });
        if (
          next.inpaintMaskPath &&
          next.inpaintMaskPath !== before.inpaintMaskPath
        )
          await rm(next.inpaintMaskPath, { force: true });
      }
      throw error;
    }
  };
}
