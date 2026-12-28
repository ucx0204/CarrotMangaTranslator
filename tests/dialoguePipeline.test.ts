import { afterEach, describe, it, vi, expect } from "vitest";
import {
  basePipelineOptions,
  cleanupPipelineTempDirs,
  loadPipeline,
  makeEmptyWorkContext,
  makePage,
} from "./helpers/wholePagePipelineHarness";
import {
  successTranslationResult,
  translationWithPageContext,
} from "./helpers/wholePageTranslationResults";
import { makeBlock } from "./helpers/workspacePointerFixtures";

afterEach(async () => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  await cleanupPipelineTempDirs();
});

describe("rolling dialogue context", () => {
  it.each([false, true])(
    "passes an approved dialogue pair only to the next request (collect=%s)",
    async (collectPageContext) => {
      const first = makePage("first", "001.png");
      const next = makePage("next", "002.png");
      const dialoguePages = [first, next];
      const requestTranslation = vi
        .fn()
        .mockResolvedValueOnce(
          translationWithPageContext("お兄ちゃん、待って！", "형, 기다려!", {
            visualSummary: "두 사람이 달린다.",
            glossary: [],
            characters: [],
          }),
        )
        .mockResolvedValueOnce(successTranslationResult());
      const { runWholePagePipeline, runtime } = await loadPipeline({
        requestTranslation,
      });
      await runWholePagePipeline({
        ...basePipelineOptions(dialoguePages, []),
        workContext: {
          ...makeEmptyWorkContext(),
          dialoguePages,
        },
        collectPageContext,
      });
      expect(
        requestTranslation.mock.calls[0][1].workContext.dialogue,
      ).toBeUndefined();
      expect(
        requestTranslation.mock.calls[1][1].workContext.dialogue.turns,
      ).toEqual([
        { page: 1, source: "お兄ちゃん、待って！", target: "형, 기다려!" },
      ]);
      expect(
        requestTranslation.mock.calls[1][1].workContext.dialoguePages,
      ).toBeUndefined();
      expect(
        JSON.stringify(runtime.saveChapterStoryMemory.mock.calls),
      ).not.toContain('"turns"');
      expect(dialoguePages[0]).toBe(first);
    },
  );

  it("retries copied dialogue without supplying previous examples or saving them", async () => {
    vi.stubEnv("MANGA_TRANSLATOR_PAGE_RETRIES", "2");
    const keys = ["이제야 봄이 찾아왔구나.", "공원에서 산책이라도 할까?"];
    const prior = makePage("prior", "001.png", {
      analysisStatus: "completed",
      blocks: keys.map((translatedText, index) => ({
        ...makeBlock(false, { id: String(index) }),
        sourceText: index ? "公園で散歩しよう。" : "春が来たね。",
        translatedText,
        bbox: { x: 100, y: 100 + index * 300, w: 200, h: 100 },
      })),
    });
    const current = makePage("current", "002.png");
    const copy = successTranslationResult();
    const template = JSON.parse(copy.outputText).items[0];
    copy.outputText = JSON.stringify({
      items: keys.map((ko, index) => ({
        ...template,
        id: index + 1,
        jp: index ? "時間を守ろう。" : "明日は会議だ。",
        ko,
        y1: 100 + index * 300,
        y2: 200 + index * 300,
      })),
    });
    const requestTranslation = vi
      .fn()
      .mockResolvedValueOnce(copy)
      .mockResolvedValueOnce(successTranslationResult());
    const { runWholePagePipeline, runtime } = await loadPipeline({
      requestTranslation,
    });
    const result = await runWholePagePipeline({
      ...basePipelineOptions([current], []),
      canonicalPageIndexById: new Map([[current.id, 1]]),
      workContext: {
        ...makeEmptyWorkContext(),
        dialoguePages: [prior, current],
      },
    });
    expect(
      requestTranslation.mock.calls[0][1].workContext.dialogue.turns,
    ).toHaveLength(2);
    expect(requestTranslation).toHaveBeenCalledTimes(2);
    expect(
      requestTranslation.mock.calls[1][1].workContext.dialogue,
    ).toBeUndefined();
    expect(result.warnings.join(" ")).toContain("이전 페이지의 대사");
    expect(result.warnings.join(" ")).not.toContain(keys[0]);
    expect(runtime.saveChapterStoryMemory).toHaveBeenCalledOnce();
    expect(result.pages[0]?.blocks[0]?.translatedText).toBe("안녕");
  });
});
