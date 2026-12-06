import type { MangaPage } from "../../shared/libraryTypes";
import { buildKeepBlocksFontInferenceBlocks } from "../pipeline/keepBlocksAssignment";
import type { TranslationOptions } from "../appSettings";
import type { PageWorkflowRuntimeContext } from "./pageWorkflowRuntimeTypes";
import type { PreparedPageBuildResult } from "../pipeline/pageResultBuilder";
import { storedChapterFontPage } from "../pipeline/storedChapterFontPages";

export function prepareWorkflowTypographyPage(
  page: MangaPage,
  index: number,
  base: TranslationOptions,
  context: PageWorkflowRuntimeContext,
): Extract<PreparedPageBuildResult, { kind: "translated" }> {
  const { items, pageOptions } = storedChapterFontPage(page, index, base);
  pageOptions.fontSizeAutoFit = context.plan.autoSize;
  pageOptions.abortSignal = context.signal;
  return {
    kind: "translated",
    jobId: context.runId,
    page,
    pageOptions,
    items,
    fontInferenceItems: items,
    keepBlocksInferenceBlocks: buildKeepBlocksFontInferenceBlocks({
      page,
      items,
      previousBlocks: pageOptions.previousBlocksForPrompt,
    }),
    soundDroppedCount: 0,
    validationDroppedCount: 0,
    validationReasons: {},
    remappedCount: 0,
    contextWarnings: [],
  };
}
