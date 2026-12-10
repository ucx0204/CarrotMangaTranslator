import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WholePagePipelineDependencies } from "../src/main/pipeline/wholePagePipelinePorts";
import { makeAutomaticFontCandidate } from "./helpers/automaticFontCandidate";
import { makeBlock } from "./helpers/workspacePointerFixtures";
import { successTranslationResult } from "./helpers/wholePageTranslationResults";
import {
  basePipelineOptions,
  cleanupPipelineTempDirs,
  loadPipeline,
  makePage,
} from "./helpers/wholePagePipelineHarness";
afterEach(cleanupPipelineTempDirs);
describe("C18 chapter pipeline integration", () => {
  it("never schedules OCR for unselected pages during font matching", async () => {
    const prepare = vi.fn<
      NonNullable<
        WholePagePipelineDependencies["fontMatching"]["chapter"]
      >["prepare"]
    >(async () => undefined);
    const { dependencies, runtime, runWholePagePipeline } = await loadPipeline({
      fontMatchingChapter: { prepare },
    });
    const raw = makePage("raw", "before.png", {
      imagePath: join(dependencies.paths.dataRoot, "before.png"),
    });
    await writeFile(raw.imagePath, "existing original");
    const target = makePage("target", "target.png");
    await runWholePagePipeline({
      ...basePipelineOptions([target], []),
      autoFontMatching: true,
      fontContinuityPages: [raw, target],
    });
    expect(prepare.mock.calls[0][0].map((entry) => entry.page.id)).toEqual([
      "target",
    ]);
    expect(
      runtime.collectOcrHintsBatch.mock.calls.flatMap(([options]) =>
        options.map((o) => o.imagePath),
      ),
    ).not.toContain(raw.imagePath);
  });
  it("reads saved pages on either side of a retranslation while replacing only the target", async () => {
    const before = makePage("p1", "001.png", {
      blocks: [makeBlock(false, { sourceText: "前のページ" })],
    });
    const middle = makePage("p2", "002.png", {
      blocks: [makeBlock(false, { sourceText: "古い原文" })],
    });
    const blank = makePage("blank", "003.png");
    const after = makePage("p4", "004.png", {
      blocks: [makeBlock(false, { sourceText: "後のページ" })],
    });
    const originals = structuredClone([before, after]);
    const prepare = vi.fn<
      NonNullable<
        WholePagePipelineDependencies["fontMatching"]["chapter"]
      >["prepare"]
    >(async () => undefined);
    const { runWholePagePipeline } = await loadPipeline({
      fontMatchingChapter: { prepare },
    });
    const onPageComplete = vi.fn();
    const result = await runWholePagePipeline({
      ...basePipelineOptions([middle], []),
      autoFontMatching: true,
      aiFontSizeMatching: false,
      onPageComplete,
      fontContinuityPages: [before, middle, blank, after],
      canonicalPageIndexById: new Map([[middle.id, 1]]),
    });
    const [entries] = prepare.mock.calls[0];
    expect(
      entries.map(({ page, items }) => [
        page.id,
        items[0].jp ?? items[0].sourceText,
      ]),
    ).toEqual([
      ["p1", "前のページ"],
      ["p2", "こんにちは"],
      ["p4", "後のページ"],
    ]);
    expect(entries.map(({ pageOptions }) => pageOptions.pageIndex)).toEqual([
      0, 1, 3,
    ]);
    expect(onPageComplete).toHaveBeenCalledOnce();
    expect(result.pages.map((page) => page.id)).toEqual(["p2"]);
    expect([before, after]).toEqual(originals);
  });
  it.each(["ja", "auto"])(
    "prepares and applies the chapter palette with source language %s",
    async (sourceLanguage) => {
      const requestTranslation = vi
        .fn()
        .mockResolvedValue(successTranslationResult());
      const prepare = vi.fn<
        NonNullable<
          WholePagePipelineDependencies["fontMatching"]["chapter"]
        >["prepare"]
      >(async (pages) => {
        expect(requestTranslation).toHaveBeenCalledTimes(2);
        expect(pages).toHaveLength(2);
        expect(pages.every((page) => page.items.length > 0)).toBe(true);
        return () => ({
          fontId: "jua",
          fontWeight: 400,
          italic: false,
          groupId: "chapter-source-1",
          runtimeVersion: "c23.0",
        });
      });
      const { runWholePagePipeline, runtime } = await loadPipeline({
        sourceLanguage,
        requestTranslation,
        fontMatchingCandidates: [makeAutomaticFontCandidate({ fontId: "jua" })],
        fontMatchingChapter: { prepare },
      });
      const result = await runWholePagePipeline({
        ...basePipelineOptions(
          [makePage("p1", "001.png"), makePage("p2", "002.png")],
          [],
        ),
        autoFontMatching: true,
        aiFontSizeMatching: false,
      });
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(runtime.disposeEndpoint.mock.invocationCallOrder[0]).toBeLessThan(
        prepare.mock.invocationCallOrder[0] ?? 0,
      );
      for (const page of result.pages) {
        expect(page.blocks[0]).toMatchObject({
          fontFamily: "jua",
          fontWeight: 400,
          bold: false,
        });
        expect(page.fontContinuity).toBeUndefined();
      }
    },
  );

  it("does not report old page typography as successful when chapter analysis fails", async () => {
    const prepare = vi
      .fn()
      .mockRejectedValue(new Error("C18 asset bytes differ"));
    const onPageComplete = vi.fn();
    const { runWholePagePipeline } = await loadPipeline({
      fontMatchingChapter: { prepare },
      fontMatchingCandidates: [makeAutomaticFontCandidate()],
    });
    await expect(
      runWholePagePipeline({
        ...basePipelineOptions([makePage("p1", "001.png")], []),
        autoFontMatching: true,
        onPageComplete,
      }),
    ).rejects.toThrow("C18 asset bytes differ");
    expect(onPageComplete).not.toHaveBeenCalled();
  });
});
