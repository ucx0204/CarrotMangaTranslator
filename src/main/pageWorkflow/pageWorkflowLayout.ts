import type { MangaPage } from "../../shared/libraryTypes";
import { WorkflowLayoutDetections } from "../bubbleLayout/workflowLayoutDetections";
import type { BubbleLayoutRunner } from "../inpainting/bubbleLayoutRunner";
import { emitInpaintingMaskPreparation } from "../jobs/inpaintingJobProgress";
import { prepareHayaiRegions } from "../textDetection/hayaiRegionPrepass";
import { detectPageTextRegions } from "../textDetection/pageTextRegionDetector";
import type { PageWorkflowRuntimeContext } from "./pageWorkflowRuntimeTypes";

/** Keep original detections only when another stage will need the whole page.
 * Layout-only consumers (including LaMa and AOT) read directly on runPage. */
export function createWorkflowLayout(
  context: PageWorkflowRuntimeContext,
  needsRegionMasks: boolean,
) {
  const { plan } = context;
  const originals =
    plan.stages.includes("detect") &&
    ((needsRegionMasks && plan.stages.includes("erase")) ||
      (plan.bubbleLayout && plan.stages.includes("layout")))
      ? new WorkflowLayoutDetections(context.signal)
      : undefined;
  const prepareRegions: typeof prepareHayaiRegions | undefined = originals
    ? (options, detect = detectPageTextRegions, review) =>
        prepareHayaiRegions(
          options,
          (input) => detect({ ...input, layoutPass: { capture: originals } }),
          review,
        )
    : undefined;
  return {
    prepareRegions,
    replay: originals ? { consume: originals } : undefined,
    prepare: async (
      runner: BubbleLayoutRunner,
      pages: readonly MangaPage[],
    ) => {
      try {
        await runner.preparePages?.(pages, context.signal, (page, index) =>
          emitInpaintingMaskPreparation(
            context.runId,
            context.emit,
            page,
            index,
            pages.length,
            "gemma-analysis",
          ),
        );
      } finally {
        // The prepared runner owns the selected pages and any fresh crop
        // refinements. Discard unconsumed entries from failed/skipped pages.
        await originals?.dispose();
      }
    },
    dispose: () => originals?.dispose(),
  };
}
