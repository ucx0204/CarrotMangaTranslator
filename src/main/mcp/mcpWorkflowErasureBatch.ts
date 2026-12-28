import { AsyncLocalStorage } from "node:async_hooks";
import type { MangaPage } from "../../shared/libraryTypes";
import type { McpOperationContext } from "../application/mcpOperationService";
import type {
  McpWorkflowPage,
  McpWorkflowRecord,
  McpWorkflowStep,
} from "../application/mcpWorkflowPolicy";
import type {
  BubbleLayoutRunner,
  BubbleLayoutRunnerFactory,
} from "../inpainting/bubbleLayoutRunner";
import type { McpOperationTarget } from "./mcpOperationTools";

type Batch = {
  pending: { step: McpWorkflowStep; page: McpWorkflowPage }[];
  pages: MangaPage[];
  runner?: BubbleLayoutRunner;
};
const current = new AsyncLocalStorage<Batch>();

export function hasWorkflowErasureBlocks(page: MangaPage) {
  return page.blocks.some(
    (block) => !block.inpaintExcluded && !block.generatedLettering,
  );
}

/** The native model group owns the prepared detections across its sequential children. */
export async function withMcpWorkflowErasureBatch<T>(
  record: McpWorkflowRecord,
  run: () => Promise<T>,
) {
  const pending = record.steps
    .filter((step) => step.stage === "erase" && step.status !== "completed")
    .slice(0, record.input.maxPageAttempts - record.pageAttemptsUsed)
    .map((step) => ({ step, page: record.pages[step.pageIndex] }));
  if (pending.length < 2) return run();
  const batch: Batch = { pending, pages: [] };
  try {
    return await current.run(batch, run);
  } finally {
    await batch.runner?.dispose?.();
  }
}

/** Only originals from a successful evidence pass may feed read-only detection.
 * Each native job still obtains its own page handoff and rechecks its revision. */
export function collectWorkflowErasurePages(verified: readonly MangaPage[]) {
  const batch = current.getStore();
  if (!batch || batch.runner) return;
  batch.pages = batch.pending
    .map(({ step }) => verified[step.pageIndex])
    .filter(hasWorkflowErasureBlocks);
}

export function workflowErasureRunner(
  factory: BubbleLayoutRunnerFactory | undefined,
  target: McpOperationTarget,
  operation: McpOperationContext,
): BubbleLayoutRunnerFactory | undefined {
  const batch = current.getStore();
  if (!batch || !factory) return factory;
  if (
    !batch.pending.some(
      ({ step, page }) =>
        step.status === "running" &&
        step.attemptId === target.requestId &&
        page.chapterId === target.chapterId &&
        page.pageId === target.pageId &&
        page.revision === target.revision,
    )
  )
    throw new Error(
      "Unexpected page erasure outside the admitted workflow step.",
    );
  return (options) => {
    const first = !batch.runner;
    const runner = (batch.runner ??= factory(options));
    return {
      preparePages: async ([page], signal, onProgress) => {
        operation.assertAuthorized();
        signal.throwIfAborted();
        onProgress?.(page, 0);
        if (!first) return;
        if (!runner.preparePages || !batch.pages.length)
          throw new Error("Workflow erasure requires detector preparation.");
        // Finish every original and weak-text crop before the first engine
        // lease. The following children read only the prepared results.
        await runner.preparePages(
          batch.pages,
          signal,
          operation.assertAuthorized,
        );
        batch.pages = [];
        operation.assertAuthorized();
      },
      runPage: (request) => runner.runPage(request),
    };
  };
}
