import { createIdeogramLetteringPreviewService } from "../../src/main/application/ideogramLetteringPreview";
import type { IdeogramLetteringProgress } from "../../src/shared/ideogramContracts";
import type { IdeogramLetteringCandidate } from "../../src/shared/ideogramLettering";
import type { MangaPage } from "../../src/shared/libraryTypes";
import { createPageRevision } from "../../src/shared/pageRevision";

type QaState = {
  preview?: ReturnType<typeof createIdeogramLetteringPreviewService>;
  listeners: Set<(event: IdeogramLetteringProgress) => void>;
};

/** QA-only page and sample PNGs. The production service owns validation,
 * one-shot review and cancellation. No files or model processes are opened. */
export async function installIdeogramQa(options: {
  chapterId: string;
  page: () => MangaPage;
  items: readonly IdeogramLetteringCandidate[];
  delayMs?: number;
}) {
  const state: QaState = Reflect.get(window, "__mangaQaIdeogram");
  if (!state) throw new Error("Use the qa:ui bridge.");
  await state.preview?.dispose();
  const samples = new Map(options.items.map((item) => [item.blockId, item]));
  state.preview = createIdeogramLetteringPreviewService({
    createPageRevision,
    async openPage(target) {
      if (options.chapterId !== target.chapterId)
        throw new Error("Unknown QA chapter.");
      return options.page();
    },
    async prepare(_page, request, signal) {
      const guide = request.variant === "guide";
      const count = request.blockIds.length;
      const progress = (completed: number) => {
        for (const send of state.listeners)
          send({
            requestId: request.requestId,
            phase: "rendering",
            completed,
            total: count,
          });
      };
      progress(0);
      if (options.delayMs) await waitForPreview(options.delayMs, signal);
      signal.throwIfAborted();
      const items = request.blockIds.map((id) => {
        const sample = samples.get(id);
        if (!sample) throw new Error("Missing QA lettering sample.");
        if (!guide || !sample.guide) return structuredClone(sample);
        const { blockId, sourceText, translatedText } = sample;
        return { blockId, sourceText, translatedText, guide: sample.guide };
      });
      progress(count);
      return items;
    },
  });
}

function waitForPreview(delayMs: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, delayMs);
    function cancel() {
      clearTimeout(timeout);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}
