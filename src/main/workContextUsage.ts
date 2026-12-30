import type { ChapterSnapshot, LibraryIndex } from "../shared/libraryTypes";
import type { WorkTextChapter, WorkTextSourcePage } from "./workContextAiTypes";
import type {
  ChapterStoryMemory,
  PageStoryMemory,
  WorkStyleGuide,
} from "../shared/workContextTypes";
import type {
  WorkContextUsage,
  WorkContextUsageLastSeen,
  WorkContextUsageMetric,
} from "../shared/workContextUsageTypes";
type MutableMetric = WorkContextUsageMetric;
type UsageMatcher = { id: string; keys: string[] };

export type WorkContextUsageRepository = {
  listLibrary: () => Promise<LibraryIndex>;
  getWorkStyleGuide: (workId: string) => Promise<WorkStyleGuide>;
  openChapter: (chapterId: string) => Promise<ChapterSnapshot>;
  getChapterStoryMemory: (chapterId: string) => Promise<ChapterStoryMemory>;
};

export async function buildWorkContextUsage(
  workId: string,
  repository: WorkContextUsageRepository,
): Promise<WorkContextUsage> {
  const [library, guide] = await Promise.all([
    repository.listLibrary(),
    repository.getWorkStyleGuide(workId),
  ]);
  return buildUsageFromLibrary(workId, guide, library, repository);
}

export async function buildWorkContextUsageForGuide(
  workId: string,
  guide: WorkStyleGuide,
  repository: WorkContextUsageRepository,
): Promise<WorkContextUsage> {
  return buildUsageFromLibrary(
    workId,
    guide,
    await repository.listLibrary(),
    repository,
  );
}

async function buildUsageFromLibrary(
  workId: string,
  guide: WorkStyleGuide,
  library: LibraryIndex,
  repository: WorkContextUsageRepository,
): Promise<WorkContextUsage> {
  const work = library.works.find((candidate) => candidate.id === workId);
  if (!work || (!guide.glossary.length && !guide.characters.length)) {
    return buildWorkContextUsageFromLoadedChapters(workId, guide, []);
  }
  const usage = createUsageCollector(workId, guide);
  await Promise.all(
    work.chapters.map(async (chapterSummary, index) => {
      const [chapter, memory] = await Promise.all([
        repository.openChapter(chapterSummary.id),
        repository.getChapterStoryMemory(chapterSummary.id),
      ]);
      usage.collect(index, chapter, memory);
    }),
  );
  return usage.result();
}

export function buildWorkContextUsageFromLoadedChapters(
  workId: string,
  guide: WorkStyleGuide,
  chapters: ReadonlyArray<{
    chapter: WorkTextChapter;
    memory: ChapterStoryMemory;
  }>,
  signal?: AbortSignal,
): WorkContextUsage {
  const usage = createUsageCollector(workId, guide);
  for (const [index, { chapter, memory }] of chapters.entries()) {
    usage.collect(index, chapter, memory, signal);
  }
  return usage.result();
}

function createUsageCollector(workId: string, guide: WorkStyleGuide) {
  const glossary = new Map<string, MutableMetric>(
    guide.glossary.map((entry) => [entry.id, emptyMetric(entry.id)]),
  );
  const characters = new Map<string, MutableMetric>(
    guide.characters.map((entry) => [entry.id, emptyMetric(entry.id)]),
  );
  const glossaryMatchers = guide.glossary.map((entry) =>
    makeUsageMatcher(entry.id, [entry.source, ...(entry.aliases ?? [])]),
  );
  const characterMatchers = guide.characters.map((entry) =>
    makeUsageMatcher(entry.id, [
      ...entry.sourceNames,
      ...(entry.aliases ?? []),
    ]),
  );
  function collect(
    chapterIndex: number,
    chapter: WorkTextChapter,
    memory: ChapterStoryMemory,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const memoriesByPageId = new Map(
      memory.pages.map((pageMemory) => [pageMemory.pageId, pageMemory]),
    );
    for (const [pageIndex, page] of chapter.pages.entries()) {
      signal?.throwIfAborted();
      collectPageUsage({
        page,
        pageMemory: memoriesByPageId.get(page.id),
        chapterId: chapter.id,
        chapterTitle: chapter.title,
        chapterIndex,
        pageIndex,
        glossaryMatchers,
        characterMatchers,
        glossary,
        characters,
      });
    }
  }

  return {
    collect,
    result: () => ({
      workId,
      glossary: [...glossary.values()],
      characters: [...characters.values()],
    }),
  };
}

function collectPageUsage({
  page,
  pageMemory,
  chapterId,
  chapterTitle,
  chapterIndex,
  pageIndex,
  glossaryMatchers,
  characterMatchers,
  glossary,
  characters,
}: {
  page: WorkTextSourcePage;
  pageMemory?: PageStoryMemory;
  chapterId: string;
  chapterTitle: string;
  chapterIndex: number;
  pageIndex: number;
  glossaryMatchers: UsageMatcher[];
  characterMatchers: UsageMatcher[];
  glossary: Map<string, MutableMetric>;
  characters: Map<string, MutableMetric>;
}): void {
  const sourceText = normalizeMatchText(
    page.blocks.map((block) => block.sourceText).join("\n"),
  );
  const lastSeen: WorkContextUsageLastSeen = {
    chapterId,
    chapterTitle,
    chapterIndex,
    pageId: page.id,
    pageName: page.name,
    pageIndex,
  };
  const glossaryEvidence = new Set(pageMemory?.glossaryEntryIds ?? []);
  const characterEvidence = new Set(pageMemory?.characterIds ?? []);

  collectGlossaryUsage({
    matchers: glossaryMatchers,
    evidence: glossaryEvidence,
    lastSeen,
    metrics: glossary,
    sourceText,
  });
  collectCharacterUsage({
    matchers: characterMatchers,
    evidence: characterEvidence,
    lastSeen,
    metrics: characters,
    page,
    sourceText,
  });
}

function collectGlossaryUsage({
  matchers,
  evidence,
  lastSeen,
  metrics,
  sourceText,
}: {
  matchers: UsageMatcher[];
  evidence: Set<string>;
  lastSeen: WorkContextUsageLastSeen;
  metrics: Map<string, MutableMetric>;
  sourceText: string;
}): void {
  for (const matcher of matchers) {
    const mentionCount = countNormalizedMentions(sourceText, matcher.keys);
    if (mentionCount > 0 || evidence.has(matcher.id)) {
      recordPage(metrics.get(matcher.id), mentionCount, lastSeen);
    }
  }
}

function collectCharacterUsage({
  matchers,
  evidence,
  lastSeen,
  metrics,
  page,
  sourceText,
}: {
  matchers: UsageMatcher[];
  evidence: Set<string>;
  lastSeen: WorkContextUsageLastSeen;
  metrics: Map<string, MutableMetric>;
  page: WorkTextSourcePage;
  sourceText: string;
}): void {
  for (const matcher of matchers) {
    const mentionCount = countNormalizedMentions(sourceText, matcher.keys);
    const speakerMatch = page.blocks.some(
      (block) => block.speakerId === matcher.id,
    );
    if (mentionCount > 0 || speakerMatch || evidence.has(matcher.id)) {
      recordPage(metrics.get(matcher.id), mentionCount, lastSeen);
    }
  }
}

function emptyMetric(id: string): MutableMetric {
  return { id, pageCount: 0, mentionCount: 0 };
}

function recordPage(
  metric: MutableMetric | undefined,
  mentionCount: number,
  lastSeen: WorkContextUsageLastSeen,
): void {
  if (!metric) return;
  metric.pageCount += 1;
  metric.mentionCount += Math.max(0, mentionCount);
  // Chapter reads may finish out of order. Pages within one chapter stay ordered.
  if (
    !metric.lastSeen ||
    lastSeen.chapterIndex >= metric.lastSeen.chapterIndex
  ) {
    metric.lastSeen = lastSeen;
  }
}

export function countTextMentions(text: string, rawKeys: string[]): number {
  const normalizedText = normalizeMatchText(text);
  const keys = normalizeMatchKeys(rawKeys);
  return countNormalizedMentions(normalizedText, keys);
}

function countNormalizedMentions(
  normalizedText: string,
  keys: string[],
): number {
  if (!normalizedText || keys.length === 0) return 0;
  if (keys.length === 1) {
    return countSingleKeyMentions(normalizedText, keys[0]);
  }
  const occupied = new Uint8Array(normalizedText.length);
  let count = 0;
  for (const key of keys) {
    let fromIndex = 0;
    while (fromIndex < normalizedText.length) {
      const index = normalizedText.indexOf(key, fromIndex);
      if (index < 0) break;
      const end = index + key.length;
      const overlaps = occupied.subarray(index, end).includes(1);
      if (!overlaps) {
        occupied.fill(1, index, end);
        count += 1;
      }
      fromIndex = index + Math.max(1, key.length);
    }
  }
  return count;
}

function countSingleKeyMentions(text: string, key: string): number {
  let count = 0;
  let fromIndex = 0;
  while (fromIndex < text.length) {
    const index = text.indexOf(key, fromIndex);
    if (index < 0) break;
    count += 1;
    fromIndex = index + Math.max(1, key.length);
  }
  return count;
}

function makeUsageMatcher(id: string, rawKeys: string[]): UsageMatcher {
  return { id, keys: normalizeMatchKeys(rawKeys) };
}

function normalizeMatchKeys(rawKeys: string[]): string[] {
  return [...new Set(rawKeys.map(normalizeMatchText).filter(Boolean))].sort(
    (left, right) => right.length - left.length,
  );
}

function normalizeMatchText(value: unknown): string {
  let normalized = String(value ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  const hasJapaneseLayoutGap =
    /([\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}々〆ヶ】》」』）])\s+(?=[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}々〆ヶ【《「『（])/u;
  const japaneseLayoutGaps =
    /([\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}々〆ヶ】》」』）])\s+(?=[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}々〆ヶ【《「『（])/gu;
  while (hasJapaneseLayoutGap.test(normalized)) {
    normalized = normalized.replace(japaneseLayoutGaps, "$1");
  }
  return normalized;
}
