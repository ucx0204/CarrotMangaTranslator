import { mkdir } from "node:fs/promises";
import type {
  AnalyzeWorkContextRequest,
  AnalyzeWorkContextResult,
  WorkContextAnalysisScope,
} from "../shared/workContextAnalysisTypes";
import type { WorkTextChapter } from "./workContextAiTypes";
import type {
  ChapterStoryMemory,
  WorkStyleGuide,
} from "../shared/workContextTypes";
import { resolveLanguagePair } from "../shared/translationLanguages";
import { getAppPaths } from "./appPaths";
import { getAppSettings } from "./settingsStore";
import {
  getChapterStoryMemory,
  getRunPaths,
  getWorkStyleGuide,
  listLibrary,
  openChapter,
  saveChapterStoryMemory,
  saveWorkStyleGuide,
} from "./library";
import { buildBaseOptions } from "./pipeline/options";
import { loadTranslationRuntimePort } from "./translationRuntime";
import type { ModelEndpointHandle } from "./pipeline/types";
import { runSequentialWorkAnalysis } from "./workContextSequentialAnalysis";
import {
  buildWorkContextAnalysisPrompt,
  buildWorkContextJsonRepairPrompt,
  projectWorkTextChapter,
  selectWorkTextForAnalysis,
  type WorkTextSelection,
} from "./workContextAnalysisPrompt";
import { mergeAiWorkContextSuggestions } from "./workContextAiMerge";
import {
  buildAlreadyAnalyzedResult,
  filterUnanalyzedChapters,
} from "./workContextMissingScope";
import { normalizeAiWorkContextSuggestions } from "./workContextAiNormalize";
import { parseWorkContextModelJson } from "./workContextJsonParser";
import { requestWorkContextAnalysisText } from "./workContextModelRequest";
import { logInfo, logWarn } from "./logger";
import { tMain } from "./i18n";
import {
  resolveAnalysisInputBudget,
  resolveAnalysisOutputTokens,
} from "./workContextAnalysisBudget";

export async function analyzeWorkContextWithAi(
  request: AnalyzeWorkContextRequest,
  signal?: AbortSignal,
): Promise<AnalyzeWorkContextResult> {
  signal?.throwIfAborted();
  const chapters = await loadWorkChapters(request.chapterId, signal);
  signal?.throwIfAborted();
  const currentChapter = chapters.find(
    (chapter) => chapter.id === request.chapterId,
  );
  if (!currentChapter) {
    throw new Error(tMain("workContext.errors.chapterNotFound"));
  }
  const guide = await getWorkStyleGuide(currentChapter.workId);
  const settings = await getAppSettings();
  const options = await buildAnalysisOptions(request.chapterId, settings);
  options.abortSignal = signal;
  signal?.throwIfAborted();
  const maxInputChars = resolveAnalysisInputBudget({
    options,
    override: request.maxInputChars,
  });
  if (request.scope === "work") {
    return runSequentialWorkAnalysis({
      guide,
      request,
      chapters,
      workId: currentChapter.workId,
      options,
      maxInputChars,
      runChapterAnalysis: runAiAnalysisWithEndpoint,
    });
  }
  if (request.scope === "missing") {
    const unanalyzed = await filterUnanalyzedChapters(chapters);
    if (unanalyzed.length === 0) {
      return buildAlreadyAnalyzedResult({
        guide,
        chapterId: request.chapterId,
        workId: currentChapter.workId,
        totalChapters: chapters.length,
        maxInputChars,
      });
    }
    return runSequentialWorkAnalysis({
      guide,
      request,
      chapters: unanalyzed,
      workId: currentChapter.workId,
      options,
      maxInputChars,
      runChapterAnalysis: runAiAnalysisWithEndpoint,
    });
  }
  const selection = selectWorkTextForAnalysis({
    workId: currentChapter.workId,
    requestedChapterId: request.chapterId,
    chapters,
    scope: "chapter",
    maxInputChars,
    languagePair: resolveLanguagePair(options),
  });
  logAnalysisSelection(selection);
  if (!selection.text.trim()) {
    return buildEmptyAnalysisResult(guide, request.chapterId, selection);
  }
  return runAiAnalysis({
    guide,
    request,
    selection,
    options,
  });
}

async function runAiAnalysis({
  guide,
  request,
  selection,
  options,
}: {
  guide: WorkStyleGuide;
  request: AnalyzeWorkContextRequest;
  selection: WorkTextSelection;
  options: Awaited<ReturnType<typeof buildAnalysisOptions>>;
}): Promise<AnalyzeWorkContextResult> {
  const runtime = loadTranslationRuntimePort();
  const session = await runtime.startEndpointSession(options);
  try {
    return await runAiAnalysisWithEndpoint({
      guide,
      request,
      selection,
      options,
      endpoint: session.handle,
    });
  } finally {
    await session.dispose();
  }
}

async function runAiAnalysisWithEndpoint({
  guide,
  request,
  selection,
  options,
  endpoint,
}: {
  guide: WorkStyleGuide;
  request: AnalyzeWorkContextRequest;
  selection: WorkTextSelection;
  options: Awaited<ReturnType<typeof buildAnalysisOptions>>;
  endpoint: ModelEndpointHandle;
}): Promise<AnalyzeWorkContextResult> {
  options.abortSignal?.throwIfAborted();
  const prompt = buildWorkContextAnalysisPrompt({
    guide,
    selection,
    languagePair: resolveLanguagePair(options),
  });
  const rawText = await requestWorkContextAnalysisText({
    endpoint,
    options,
    systemPrompt: prompt.systemPrompt,
    userPrompt: prompt.userPrompt,
    maxOutputTokens: resolveAnalysisOutputTokens(options, 1),
  });
  options.abortSignal?.throwIfAborted();
  const parsed = await parseOrRepairAnalysisResponse({
    rawText,
    endpoint,
    options,
  });
  options.abortSignal?.throwIfAborted();
  return persistAiAnalysisResult({
    guide,
    request,
    selection,
    parsed,
  });
}

async function persistAiAnalysisResult({
  guide,
  request,
  selection,
  parsed,
}: {
  guide: WorkStyleGuide;
  request: AnalyzeWorkContextRequest;
  selection: WorkTextSelection;
  parsed: unknown;
}): Promise<AnalyzeWorkContextResult> {
  const memories = await loadSelectedMemories(selection);
  const suggestions = normalizeAiWorkContextSuggestions(parsed);
  const merged = mergeAiWorkContextSuggestions({
    styleGuide: guide,
    memories,
    basePages: selection.basePages,
    suggestions,
  });
  const savedGuide = await saveWorkStyleGuide(merged.styleGuide);
  const savedMemories = await saveMemories(merged.memories);
  return {
    styleGuide: savedGuide,
    storyMemory:
      savedMemories.find((memory) => memory.chapterId === request.chapterId) ??
      (await getChapterStoryMemory(request.chapterId)),
    coverage: selection.coverage,
    counts: merged.counts,
    warnings: buildResultWarnings(selection, merged.warnings),
  };
}

async function loadWorkChapters(
  chapterId: string,
  signal?: AbortSignal,
): Promise<WorkTextChapter[]> {
  const currentChapter = projectWorkTextChapter(await openChapter(chapterId));
  signal?.throwIfAborted();
  const library = await listLibrary();
  const work = library.works.find((item) => item.id === currentChapter.workId);
  if (!work) {
    return [currentChapter];
  }
  const chapters: WorkTextChapter[] = [];
  for (const chapter of work.chapters) {
    signal?.throwIfAborted();
    chapters.push(projectWorkTextChapter(await openChapter(chapter.id)));
  }
  return chapters;
}

async function buildAnalysisOptions(
  chapterId: string,
  settings: Awaited<ReturnType<typeof getAppSettings>>,
) {
  const jobId = `context-${Date.now().toString(36)}`;
  const paths = getAppPaths();
  const runPaths = await getRunPaths(chapterId, jobId);
  await mkdir(runPaths.runDir, { recursive: true });
  return buildBaseOptions(jobId, runPaths.runDir, settings, paths);
}

async function loadSelectedMemories(
  selection: WorkTextSelection,
): Promise<ChapterStoryMemory[]> {
  const chapterIds = [
    ...new Set(selection.basePages.map((page) => page.chapterId)),
  ];
  return Promise.all(
    chapterIds.map((chapterId) => getChapterStoryMemory(chapterId)),
  );
}

async function saveMemories(
  memories: ChapterStoryMemory[],
): Promise<ChapterStoryMemory[]> {
  const saved: ChapterStoryMemory[] = [];
  for (const memory of memories) {
    saved.push(await saveChapterStoryMemory(memory));
  }
  return saved;
}

async function buildEmptyAnalysisResult(
  guide: WorkStyleGuide,
  chapterId: string,
  selection: WorkTextSelection,
): Promise<AnalyzeWorkContextResult> {
  return {
    styleGuide: guide,
    storyMemory: await getChapterStoryMemory(chapterId),
    coverage: selection.coverage,
    counts: {
      glossaryAdded: 0,
      glossaryUpdated: 0,
      charactersAdded: 0,
      charactersUpdated: 0,
      rulesUpdated: 0,
      pageSummariesUpserted: 0,
    },
    warnings: [tMain("workContext.warnings.noText")],
  };
}

function buildResultWarnings(
  selection: WorkTextSelection,
  warnings: string[],
): string[] {
  return [
    ...(selection.coverage.truncated
      ? [buildTruncatedWarning(selection.coverage.scope)]
      : []),
    ...warnings,
  ];
}

function buildTruncatedWarning(scope: WorkContextAnalysisScope): string {
  return scope === "work"
    ? tMain("workContext.warnings.workTruncated")
    : tMain("workContext.warnings.chapterTruncated");
}

function logAnalysisSelection(selection: WorkTextSelection): void {
  const pagesByChapter = new Map<string, number>();
  for (const page of selection.basePages) {
    pagesByChapter.set(
      page.chapterId,
      (pagesByChapter.get(page.chapterId) ?? 0) + 1,
    );
  }
  logInfo("AI work context selected text", {
    coverage: selection.coverage,
    pagesByChapter: Object.fromEntries(pagesByChapter),
  });
}

async function parseOrRepairAnalysisResponse({
  rawText,
  endpoint,
  options,
}: {
  rawText: string;
  endpoint: ModelEndpointHandle;
  options: Awaited<ReturnType<typeof buildAnalysisOptions>>;
}): Promise<unknown> {
  try {
    return parseWorkContextModelJson(rawText);
  } catch (error) {
    logWarn("AI work context JSON parse failed", {
      error,
      outputPreview: rawText.slice(0, 4000),
      outputLength: rawText.length,
    });
    if (["openai-codex", "claude-code"].includes(options.modelProvider))
      throw error;
    return repairAnalysisResponse({
      rawText,
      endpoint,
      options,
      parseError: error,
    });
  }
}

async function repairAnalysisResponse({
  rawText,
  endpoint,
  options,
  parseError,
}: {
  rawText: string;
  endpoint: ModelEndpointHandle;
  options: Awaited<ReturnType<typeof buildAnalysisOptions>>;
  parseError: unknown;
}): Promise<unknown> {
  const prompt = buildWorkContextJsonRepairPrompt(
    rawText,
    resolveLanguagePair(options),
  );
  const repairedText = await requestWorkContextAnalysisText({
    endpoint,
    options,
    systemPrompt: prompt.systemPrompt,
    userPrompt: prompt.userPrompt,
    maxOutputTokens: resolveAnalysisOutputTokens(options, 2),
  });
  try {
    return parseWorkContextModelJson(repairedText);
  } catch (repairError) {
    logWarn("AI work context JSON repair failed", {
      parseError,
      repairError,
      repairedOutputPreview: repairedText.slice(0, 4000),
      repairedOutputLength: repairedText.length,
    });
    throw repairError;
  }
}
