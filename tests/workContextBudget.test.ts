import { describe, expect, it } from "vitest";
import {
  buildWorkContextBudgetPreview,
  prunePromptWorkContextForBudget,
} from "../src/shared/workContextBudget";
import type {
  ChapterStoryMemory,
  PromptWorkContext,
  WorkStyleGuide,
} from "../src/shared/workContextTypes";

describe("work context token budget", () => {
  it("keeps all work context when output headroom is sufficient", () => {
    const context = makePromptWorkContext();
    const { budget, workContext } = prunePromptWorkContextForBudget(context, {
      ctx: 16384,
      maxTokens: 12000,
    });

    expect(budget.omittedParts).toEqual([]);
    expect(workContext.storyMemory.pages).toHaveLength(2);
    expect(workContext.styleGuide.glossary).toHaveLength(1);
    expect(workContext.styleGuide.characters).toHaveLength(1);
  });

  it("drops story memory first when it alone restores enough output headroom", () => {
    const context = makePromptWorkContext({ hugeStory: true });
    const { budget, workContext } = prunePromptWorkContextForBudget(context, {
      ctx: 8800,
      maxTokens: 12000,
    });

    expect(budget.omittedParts).toEqual(["storyMemory"]);
    expect(workContext.storyMemory.pages).toEqual([]);
    expect(workContext.styleGuide.glossary).toHaveLength(1);
    expect(workContext.styleGuide.characters).toHaveLength(1);
    expect(budget.effective.outputHeadroomTokens).toBeGreaterThanOrEqual(2048);
  });

  it("drops unvoiced character memory if the budget is still too tight", () => {
    const context = makePromptWorkContext({ hugeStory: true });
    context.styleGuide.characters[0].speechStyle = "neutral";
    const { budget, workContext } = prunePromptWorkContextForBudget(context, {
      ctx: 6400,
      maxTokens: 12000,
    });

    expect(budget.omittedParts).toEqual([
      "storyMemory",
      "glossary",
      "characters",
    ]);
    expect(workContext.storyMemory.pages).toEqual([]);
    expect(workContext.styleGuide.glossary).toEqual([]);
    expect(workContext.styleGuide.characters).toEqual([]);
  });

  it("refuses a request rather than dropping authored instructions and voices", () => {
    const context = makePromptWorkContext({ hugeStory: true });
    context.styleGuide.rules.prompt = "문장 끝 마침표 생략";
    expect(() =>
      prunePromptWorkContextForBudget(context, { ctx: 6400, maxTokens: 12000 }),
    ).toThrow(/번역 프롬프트와 캐릭터 말투/);
  });

  it("matches runtime character tokens for escaped voices and names beyond the cutoff", () => {
    const context = makePromptWorkContext();
    const guide = context.styleGuide;
    const [person] = guide.characters;
    guide.rules.prompt = "";
    guide.glossary = [];
    context.storyMemory.pages = [];
    guide.characters = [
      { ...person, enabled: false },
      {
        ...person,
        displayName: "",
        sourceNames: ["勇\t者", "ユウ\n   キ"],
        targetName: "  용사  ",
        speechStyle: "custom",
        customSpeechStyle: '친구에게는 "반말"\n선배에게는 존대 🌱',
      },
      { ...person, speechStyle: "custom", customSpeechStyle: "" },
      {
        ...person,
        sourceNames: ["あ".repeat(161)],
        displayName: "나".repeat(81),
        targetName: "너".repeat(81),
      },
      ...Array.from({ length: 38 }, (_, i) => ({
        ...person,
        displayName: "인물" + i,
        speechStyle: "neutral" as const,
      })),
      { ...person, speechStyle: "custom", customSpeechStyle: " " },
      { ...person, displayName: "마지막", speechStyle: "polite" },
    ];
    const { buildWorkContextSection } =
      require("../src/main/runtime/prompts/work-context.cjs") as {
        buildWorkContextSection(options: {
          workContext: PromptWorkContext;
          targetLanguage: string;
        }): string[];
      };
    const lines = buildWorkContextSection({
      workContext: context,
      targetLanguage: "ko",
    });
    const start = lines.findIndex((line) =>
      line.startsWith("Character/name memory."),
    );
    expect(start).toBeGreaterThanOrEqual(0);
    const section = lines.slice(start).filter(Boolean);
    expect(section).toHaveLength(42);
    expect(section[1]).toBe(
      '- 용사: sourceNames=勇 者, ユウ キ targetName=용사 speechStyle="친구에게는 \\"반말\\"\\n선배에게는 존대 🌱"',
    );
    expect(section[2]).toContain('speechStyle="custom"');
    expect(section.at(-1)).toContain("마지막");
    const tokens = Math.ceil(section.join("\n").length / 2);
    const options = { ctx: 16384, maxTokens: 12000 };
    const preview = buildWorkContextBudgetPreview({
      ...options,
      styleGuide: guide,
      storyMemory: context.storyMemory,
    });
    expect(preview.original.characterTokens).toBe(tokens);
    const ctx =
      preview.baseInputTokens +
      preview.original.totalTokens +
      preview.minOutputHeadroomTokens;
    const exact = prunePromptWorkContextForBudget(context, { ...options, ctx });
    expect(exact.budget.effective.characterCount).toBe(41);
    expect(exact.budget.effective.characterTokens).toBe(tokens);
    const short = prunePromptWorkContextForBudget(context, {
      ...options,
      ctx: ctx - 1,
    });
    expect(short.budget.omittedParts).toEqual(["characters"]);
    expect(short.budget.effective.characterCount).toBe(3);
  });

  it("builds the same budget preview shape used by the style guide modal", () => {
    const preview = buildWorkContextBudgetPreview({
      ctx: 16384,
      maxTokens: 12000,
      storyMemory: makeStoryMemory(),
      styleGuide: makeStyleGuide(),
    });

    expect(preview.original.totalTokens).toBeGreaterThan(0);
    expect(preview.original.storyPageCount).toBe(2);
    expect(preview.original.outputHeadroomPercent).toBeGreaterThan(0);
  });
});

function makePromptWorkContext({
  hugeStory = false,
}: {
  hugeStory?: boolean;
} = {}): PromptWorkContext {
  return {
    styleGuide: makeStyleGuide(),
    storyMemory: makeStoryMemory(hugeStory),
    recentPageCount: 6,
  };
}

function makeStyleGuide(): WorkStyleGuide {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    schemaVersion: 1,
    workId: "work-a",
    glossary: [
      {
        id: "glossary-1",
        source: "魔王",
        target: "마왕",
        category: "term",
        aliases: ["魔王様"],
        note: "작중 칭호는 고정",
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
    characters: [
      {
        id: "character-1",
        displayName: "勇者",
        sourceNames: ["勇者"],
        targetName: "용사",
        speechStyle: "casual",
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
    rules: {
      honorifics: "adapt",
      sfxMode: "translate",
      defaultTone: "natural_korean",
    },
    createdAt: now,
    updatedAt: now,
  };
}

function makeStoryMemory(huge = false): ChapterStoryMemory {
  const summary = huge ? "긴 줄거리 ".repeat(900) : "이전 전투를 정리했다.";
  return {
    schemaVersion: 1,
    workId: "work-a",
    chapterId: "chapter-a",
    updatedAt: "2026-01-01T00:00:00.000Z",
    pages: [0, 1].map((pageIndex) => ({
      pageId: `page-${pageIndex}`,
      pageName: `${pageIndex + 1}.png`,
      pageIndex,
      sourceDigest: `source ${pageIndex}`,
      translatedDigest: `translated ${pageIndex}`,
      summary,
      updatedAt: "2026-01-01T00:00:00.000Z",
    })),
  };
}
