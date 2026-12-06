import type { MangaPage } from "../../shared/libraryTypes";
import { normalizeBboxTo1000 } from "../../shared/bboxNormalization";
import { workflowRegionKey } from "../../shared/pageWorkflowPolicy";
import { buildKeepBlocksOcrResult } from "./keepBlocksResult";
import { applyOcrCandidateGeometryLocks } from "./overlayOcrGeometryLocks";
import { attachFontMatchingFixedBlockCandidateMembership } from "./fontMatchingOcrGeometryDirection";
import type { OverlayItem } from "./types";
import { buildPageOptions } from "./options";
import { buildPreviousBlocksForPrompt } from "./previousBlocksForPrompt";
import type { TranslationOptions } from "../appSettings";
import type { PreparedPageBuildResult } from "./pageResultBuilder";
import type {
  FontChapterC18Page,
  FontChapterC18Port,
} from "./fontChapterC18Types";
import type { AnalysisRun } from "./prepareAnalysisRun";
import { readUnprocessedChapterFontPages } from "./unprocessedChapterFontPages";
import { supportsChapterFontLanguagePair } from "../../shared/fontChapterSourcePolicy";

/** The persisted OCR and region geometry used by both selected and read-only chapter pages. */
export function storedChapterFontPage(
  page: MangaPage,
  index: number,
  base: TranslationOptions,
) {
  const hints = workflowOcrHints(page).hints;
  const pageOptions = {
    ...buildPageOptions(base, page, index, 1),
    keepBlocksMode: true,
    ocrBboxHints: hints,
    previousBlocksForPrompt: buildPreviousBlocksForPrompt(page, hints, {
      assignSequentialCandidateIds: true,
    }),
  };
  const items = workflowOverlayItems(page, hints);
  return { page, pageOptions, items };
}

/** Prefer fresh target evidence, including a fresh empty/failed target, over older saved blocks. */
export async function prepareChapterFontPages(
  port: FontChapterC18Port | undefined,
  results: Iterable<PreparedPageBuildResult>,
  selected: readonly MangaPage[],
  chapter: readonly MangaPage[] | undefined,
  run: AnalysisRun,
  signal: AbortSignal,
) {
  if (!port) return undefined;
  const base = run.baseOptions;
  const targets = Array.from(results).flatMap((result) =>
    result.kind === "translated"
      ? [
          {
            page: result.page,
            items: result.fontInferenceItems,
            pageOptions: result.pageOptions,
          },
        ]
      : [],
  );
  if (!base.autoFontMatching || !targets.length || !chapter?.length)
    return port.prepare(targets, signal);
  const selectedIds = new Set(selected.map((page) => page.id));
  const fresh = new Map(targets.map((entry) => [entry.page.id, entry]));
  const unread =
    port.readsUnprocessedPages &&
    supportsChapterFontLanguagePair(base.sourceLanguage, base.targetLanguage)
      ? await readUnprocessedChapterFontPages(chapter, selectedIds, run, signal)
      : new Map<string, FontChapterC18Page>();
  const result: FontChapterC18Page[] = [];
  const available = new Map([...unread, ...fresh]);
  for (const [index, page] of chapter.entries()) {
    const entry = available.get(page.id);
    if (entry) {
      result.push(entry);
      fresh.delete(page.id);
    } else if (
      !selectedIds.has(page.id) &&
      page.blocks.some((block) => block.sourceText.trim())
    ) {
      result.push(storedChapterFontPage(page, index, base));
    }
  }
  return port.prepare([...result, ...fresh.values()], signal);
}

function workflowOcrHints(page: MangaPage) {
  const result = buildKeepBlocksOcrResult(
    page,
    page.blocks.map((b) => b.sourceText),
  );
  return {
    ...result,
    hints: result.hints.map((hint, index) => ({
      ...(hint as Record<string, unknown>),
      recognitionSegments:
        page.blocks[index].workflowOrigin?.geometryKey ===
        workflowRegionKey(page, page.blocks[index])
          ? page.blocks[index].workflowOrigin?.recognitionSegments
          : undefined,
    })),
  };
}

function workflowOverlayItems(
  page: MangaPage,
  hints: ReturnType<typeof workflowOcrHints>["hints"],
): OverlayItem[] {
  const items: OverlayItem[] = page.blocks.map((block, index) => ({
    id: index + 1,
    candidateIds: [index + 1],
    type: "nonsolid",
    bbox: normalizeBboxTo1000(block.bbox, page, block.bboxSpace),
    jp: block.sourceText,
    ko: block.translatedText,
    confidence: block.confidence,
    textRole: block.textRole,
    fontRole: block.fontRole,
    fontRoleConfidence: block.fontRoleConfidence,
    visualClusterId: block.visualClusterId,
    direction: block.sourceDirection,
  }));
  return attachFontMatchingFixedBlockCandidateMembership(
    applyOcrCandidateGeometryLocks(items, page, hints),
    {
      fixedBlockTranslationVersion: 6,
      fixedBlockIds: items.map(
        (_, index) => `B${String(index + 1).padStart(3, "0")}`,
      ),
      fixedBlockCandidateIds: items.map((item) => [item.id]),
      fixedBlockDirectionVoterCandidateIds: items.map((item) => [item.id]),
    },
  );
}
