import { normalizeBboxTo1000 } from "../../shared/bboxNormalization";
import { resolveFontWeight } from "../../shared/blockFontWeight";
import { supportsChapterFontSource } from "../../shared/fontChapterSourcePolicy";
import type { ChapterSnapshot, MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";

function evenlySpaced<T>(values: readonly T[], limit: number): readonly T[] {
  if (values.length <= limit) return values;
  return Array.from(
    { length: limit },
    (_, index) =>
      values[Math.round((index * (values.length - 1)) / (limit - 1))],
  );
}

function isSourceExample(block: TranslationBlock, codexTypeset: boolean) {
  return (
    (codexTypeset || block.reviewStatus === "reviewed") &&
    (!block.textRole || block.textRole === "ordinary") &&
    !block.fontRole?.startsWith("sfx_") &&
    supportsChapterFontSource("auto", block.sourceText) &&
    /[가-힣]/u.test(block.translatedText) &&
    Boolean(block.fontFamily)
  );
}

function reviewedPage(page: MangaPage) {
  // A workflow may preserve the old review flag while replacing the actual font.
  if (page.pageWorkflow?.steps.typography?.status === "completed") return [];
  const codexTypeset = page.typesettingMethod === "codex";
  const blocks = page.blocks.filter((b) => isSourceExample(b, codexTypeset));
  if (!blocks.length) return [];
  return [
    {
      id: page.id,
      imagePath: page.imagePath,
      blocks: evenlySpaced(blocks, 32).map((block) => ({
        id: block.id,
        bbox: normalizeBboxTo1000(block.bbox, page, block.bboxSpace),
        bboxSpace: "normalized_1000" as const,
        sourceText: block.sourceText,
        sourceDirection: block.sourceDirection,
        fontFamily: block.fontFamily,
        fontWeight: resolveFontWeight(block),
      })),
    },
  ];
}

export function earlierEditorialReference(
  chapters: readonly ChapterSnapshot[],
  workId: string,
  target: string,
) {
  for (const chapter of chapters) {
    if (chapter.workId !== workId || chapter.id === target) continue;
    const pages = chapter.pages.flatMap(reviewedPage);
    if (pages.length >= 2)
      return { workId, chapterId: chapter.id, pages: evenlySpaced(pages, 8) };
  }
  return undefined;
}

export type EarlierEditorialReader = (
  workId: string,
  chapterId: string,
) => Promise<readonly ChapterSnapshot[]>;

export interface EarlierPrintedChapter {
  workId: string;
  chapterId: string;
  pages: { id: string; imagePath: string }[];
  blockCount: number;
}
