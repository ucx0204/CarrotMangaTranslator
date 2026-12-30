import { describe, expect, it, vi } from "vitest";
import {
  buildWorkContextAnalysisPrompt,
  projectWorkTextChapter,
  selectWorkTextForAnalysis,
  type WorkTextSelection,
} from "../src/main/workContextAnalysisPrompt";
import type { ChapterSnapshot } from "../src/shared/libraryTypes";
import { resolveLanguagePair } from "../src/shared/translationLanguages";
import type { WorkStyleGuide } from "../src/shared/workContextTypes";

describe("AI work context analysis prompt", () => {
  it("retains speaker evidence, order and limited prompts without keeping page artwork", () => {
    const chapters = [
      makeResearchChapter(0, "最重要用語".repeat(60)),
      makeResearchChapter(1, "お兄様"),
      makeResearchChapter(2, "別の文章".repeat(40)),
    ];
    const page = chapters[1].pages[0];
    page.dataUrl = "data:image/png;base64,AA==";
    page.blocks[0].speakerId = "hero";
    page.blocks[0].translatedText = "오라버니";
    const text = chapters.map(projectWorkTextChapter);
    expect(text[1].pages[0]).toEqual({
      id: page.id,
      name: page.name,
      analysisStatus: "completed",
      blocks: [
        { sourceText: "お兄様", translatedText: "오라버니", speakerId: "hero" },
      ],
    });
    expect(page.dataUrl).toContain("AA==");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
      for (const scope of ["chapter", "work"] as const) {
        const options = {
          workId: "work-a",
          requestedChapterId: "chapter-1",
          scope,
          maxInputChars: 420,
          priorityTerms: ["最重要用語"],
          spreadAcrossWork: true,
          languagePair: resolveLanguagePair({
            sourceLanguage: "en",
            targetLanguage: "fr",
          }),
        };
        const result = selectWorkTextForAnalysis({
          ...options,
          chapters: text,
        });
        expect(result).toEqual(
          selectWorkTextForAnalysis({ ...options, chapters }),
        );
        if (scope === "chapter") {
          expect(result.text).toContain("CHAPTER 2: 2화");
          expect(result.text).toContain('target="오라버니"');
          expect(result.basePages[0].characterIds).toEqual(["hero"]);
          expect(result.coverage).toMatchObject({
            totalChapters: 3,
            totalPages: 1,
          });
        }
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not format other chapters again for a single sequential analysis step", () => {
    const previous = makeResearchChapter(0, "already processed");
    const readPrevious = vi.fn(() => previous.pages[0].blocks);
    const current = makeResearchChapter(1, "selected");
    const chapters = [previous, current].map(projectWorkTextChapter);
    Object.defineProperty(chapters[0].pages[0], "blocks", {
      get: readPrevious,
    });
    const selected = selectWorkTextForAnalysis({
      workId: "work-a",
      requestedChapterId: current.id,
      scope: "chapter",
      chapters,
      maxInputChars: 1000,
    });
    expect(readPrevious).not.toHaveBeenCalled();
    expect(selected.text).toContain("selected");
    expect(selected.coverage.includedChapters).toBe(1);
  });

  it("skips blank text but keeps translated-only pages at their original indices", () => {
    const chapter = makeResearchChapter(0, "");
    const translated = makeResearchChapter(1, "  ").pages[0];
    chapter.pages[0].blocks[0].translatedText = "  ";
    translated.blocks[0].translatedText = "여기야";
    chapter.pages.push(translated);
    chapter.pageOrder.push(translated.id);
    const result = selectWorkTextForAnalysis({
      workId: chapter.workId,
      requestedChapterId: chapter.id,
      chapters: [projectWorkTextChapter(chapter)],
      scope: "chapter",
      languagePair: resolveLanguagePair({
        sourceLanguage: "ja",
        targetLanguage: "ko",
      }),
      maxInputChars: 1_000,
    });
    expect(result.coverage).toMatchObject({
      totalPages: 2,
      includedPages: 1,
      truncated: false,
    });
    expect(result.text).toContain('B1: source="" | ko="여기야"');
    expect(result.basePages).toEqual([
      expect.objectContaining({
        pageId: translated.id,
        pageIndex: 1,
        translatedDigest: "여기야",
        sourceDigest: "",
      }),
    ]);
  });

  it("asks for glossary and characters from every included chapter", () => {
    const prompt = buildWorkContextAnalysisPrompt({
      guide: makeGuide(),
      selection: makeSelection(),
    });

    expect(prompt.userPrompt).toContain(
      "glossary와 characters는 포함된 모든 화에서 추출하라",
    );
    expect(prompt.userPrompt).toContain(
      "한 번만 등장해도 고유명사이거나 세계관 용어이면 포함하라",
    );
    expect(prompt.userPrompt).toContain(
      "pageSummaries는 requestedChapterId=chapter-b",
    );
    expect(prompt.userPrompt).toContain(
      "출력이 길어질 것 같으면 pageSummaries보다 glossary와 characters를 우선하라",
    );
    expect(prompt.userPrompt).toContain("AI confidence, confidence 1.00");
    expect(prompt.userPrompt).not.toContain('"confidence"');
    expect(prompt.userPrompt).not.toContain("confidence: 0.9");
  });

  it("keeps the Japanese -> Korean wording for the default language pair", () => {
    const prompt = buildWorkContextAnalysisPrompt({
      guide: makeGuide(),
      selection: makeSelection(),
      languagePair: resolveLanguagePair({
        sourceLanguage: "ja",
        targetLanguage: "ko",
      }),
    });

    expect(prompt.systemPrompt).toContain(
      "일본어/원문과 기존 한국어 번역을 함께 읽고",
    );
    expect(prompt.userPrompt).toContain(
      "아래 작품 텍스트를 분석해서 한국어 번역용 작품 메모리를 만들어라.",
    );
    expect(prompt.userPrompt).toContain("様/君/さん/ちゃん/先生/王/神");
    expect(prompt.userPrompt).toContain("한국어 확정 번역");
  });

  it("writes language-neutral instructions for other language pairs", () => {
    const prompt = buildWorkContextAnalysisPrompt({
      guide: makeGuide(),
      selection: makeSelection(),
      languagePair: resolveLanguagePair({
        sourceLanguage: "en",
        targetLanguage: "fr",
      }),
    });

    expect(prompt.systemPrompt).toContain(
      "원문(영어)과 기존 번역(프랑스어)을 함께 읽고",
    );
    expect(prompt.userPrompt).toContain(
      "아래 작품 텍스트를 분석해서 프랑스어 번역용 작품 메모리를 만들어라.",
    );
    expect(prompt.userPrompt).not.toContain("様/君/さん");
    expect(prompt.userPrompt).not.toContain("한국어 확정 번역");
    expect(prompt.userPrompt).toContain("프랑스어 확정 번역");
    expect(prompt.userPrompt).toContain(
      "다른 번역 언어로 작성됐을 수 있으므로",
    );
    expect(prompt.userPrompt).toContain(
      "Describe the character voice in natural language",
    );
    expect(prompt.userPrompt).toContain(
      "Do not propose changes to rules; return rules: {}.",
    );
    expect(prompt.userPrompt).not.toContain("rules.defaultTone =");
  });

  it("keeps distant glossary evidence and bounded samples for large works", () => {
    const chapters = Array.from({ length: 12 }, (_unused, index) =>
      makeResearchChapter(
        index,
        index === 11
          ? `最重要用語${"説明".repeat(80)}`
          : `一般文章${index}${"本文".repeat(80)}`,
      ),
    );

    const selection = selectWorkTextForAnalysis({
      workId: "work-a",
      requestedChapterId: "chapter-0",
      chapters,
      scope: "work",
      maxInputChars: 1_200,
      priorityTerms: ["最重要用語"],
      spreadAcrossWork: true,
    });

    expect(selection.text).toContain("最重要用語");
    expect(selection.coverage.includedPages).toBeLessThan(12);
    expect(selection.coverage.truncated).toBe(true);
  });
});

function makeResearchChapter(
  index: number,
  sourceText: string,
): ChapterSnapshot {
  const timestamp = "2026-01-01T00:00:00.000Z";
  const chapterId = `chapter-${index}`;
  const pageId = `page-${index}`;
  return {
    id: chapterId,
    workId: "work-a",
    title: `${index + 1}화`,
    sourceKind: "images",
    status: "completed",
    pageOrder: [pageId],
    pages: [
      {
        id: pageId,
        name: `${index + 1}.png`,
        imagePath: `C:/library/${index + 1}.png`,
        dataUrl: "",
        width: 100,
        height: 100,
        blocks: [
          {
            id: `block-${index}`,
            type: "nonsolid",
            bbox: { x: 0, y: 0, w: 100, h: 100 },
            sourceText,
            translatedText: "번역",
            confidence: 1,
            sourceDirection: "horizontal",
            renderDirection: "horizontal",
            fontSizePx: 24,
            lineHeight: 1.2,
            textAlign: "center",
            textColor: "#000000",
            backgroundColor: "transparent",
            opacity: 1,
          },
        ],
        analysisStatus: "completed",
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function makeGuide(): WorkStyleGuide {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    schemaVersion: 1,
    workId: "work-a",
    glossary: [],
    characters: [],
    rules: {
      honorifics: "adapt",
      sfxMode: "translate",
      defaultTone: "natural_korean",
    },
    createdAt: now,
    updatedAt: now,
  };
}

function makeSelection(): WorkTextSelection {
  return {
    text: [
      "CHAPTER 1: 1화",
      "chapterId=chapter-a",
      "PAGE 1: 001.png",
      "pageId=page-a",
      'B1: source="ステイシー様" | ko="스테이시 님"',
      "",
      "CHAPTER 2: 2화",
      "chapterId=chapter-b",
      "PAGE 1: 001.png",
      "pageId=page-b",
      'B1: source="レオン君" | ko="레온 군"',
    ].join("\n"),
    basePages: [],
    coverage: {
      scope: "work",
      workId: "work-a",
      requestedChapterId: "chapter-b",
      totalChapters: 2,
      includedChapters: 2,
      totalPages: 2,
      includedPages: 2,
      selectedChars: 120,
      maxInputChars: 12000,
      truncated: false,
    },
  };
}
