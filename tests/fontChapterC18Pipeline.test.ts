import { afterEach, describe, expect, it, vi } from "vitest";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { OcrBboxResult } from "../src/main/pipeline/types";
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
  it("compares untouched originals using cached local OCR, invalidating replaced pixels", async () => {
    const prepare = vi.fn<
      NonNullable<
        WholePagePipelineDependencies["fontMatching"]["chapter"]
      >["prepare"]
    >(async () => undefined);
    const readings = new Map<string, OcrBboxResult>();
    const { dependencies, runtime, runWholePagePipeline } = await loadPipeline({
      fontMatchingChapter: { prepare, readsUnprocessedPages: true },
      ocrHintsByImagePath: readings,
    });
    const raw = makePage("raw", "before.png", {
      imagePath: join(dependencies.paths.dataRoot, "before.png"),
    });
    const selected = makePage("target", "target.png");
    const completedEmpty = {
      ...raw,
      id: "removed",
      analysisStatus: "completed" as const,
    };
    const unavailable = makePage("missing", "missing.png", {
      imagePath: join(dependencies.paths.dataRoot, "missing.png"),
    });
    const chapter = [completedEmpty, raw, unavailable, selected];
    const snapshot = structuredClone(chapter);
    const hint = {
      x1: 5,
      y1: 20,
      x2: 45,
      y2: 90,
      ocrText: "そんな",
      direction: "vertical",
    };
    readings.set(raw.imagePath, {
      hints: [
        null,
        { ...hint, rolePrior: "sound" },
        hint,
        { ...hint, x2: -50 },
      ],
      diagnostics: [],
    });
    await writeFile(raw.imagePath, "first printed page");
    const run = (signal = new AbortController().signal) =>
      runWholePagePipeline({
        ...basePipelineOptions([selected], []),
        signal,
        autoFontMatching: true,
        aiFontSizeMatching: false,
        fontContinuityPages: chapter,
      });
    const contextCalls = () =>
      runtime.collectOcrHintsBatch.mock.calls.flatMap(([options]) =>
        options.filter((o) => o.imagePath === raw.imagePath),
      );
    expect((await run()).pages.map((p) => p.id)).toEqual(["target"]);
    await run();
    expect(contextCalls()).toHaveLength(1);
    expect(contextCalls()[0]).toMatchObject({
      ocrPipeline: "hayai",
      ocrDevice: "cpu",
    });
    expect(prepare.mock.calls[1][0].map((entry) => entry.page.id)).toEqual([
      "raw",
      "target",
    ]);
    expect(prepare.mock.calls[1][0][0].items).toMatchObject([
      { jp: "そんな", ko: "", direction: "vertical", bbox: { x: 5, w: 40 } },
    ]);
    await writeFile(unavailable.imagePath, "another original");
    const collect = runtime.collectOcrHintsBatch.getMockImplementation();
    if (!collect) throw Error("Missing OCR fixture");
    const controller = new AbortController();
    let cancel = false;
    runtime.collectOcrHintsBatch.mockImplementation(async (options) => {
      if (options.some((o) => o.imagePath === unavailable.imagePath)) {
        if (cancel) controller.abort();
        throw Error("OCR unavailable");
      }
      return collect(options);
    });
    await run();
    expect(prepare.mock.calls[2][0].map((entry) => entry.page.id)).toEqual([
      "raw",
      "target",
    ]);
    cancel = true;
    await expect(run(controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(prepare).toHaveBeenCalledTimes(3);
    runtime.collectOcrHintsBatch.mockImplementation(collect);
    await writeFile(raw.imagePath, "replacement print");
    readings.set(raw.imagePath, {
      hints: [],
      diagnostics: [],
      noTextDetected: true,
    });
    await run();
    expect(contextCalls()).toHaveLength(2);
    expect(prepare.mock.calls[3][0].map((entry) => entry.page.id)).toEqual([
      "target",
    ]);
    expect(chapter).toEqual(snapshot);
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
