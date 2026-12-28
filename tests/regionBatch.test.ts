import type { RegionJobRunnerDependencies } from "../src/main/jobs/translationJobTypes";
import { randomUUID } from "node:crypto";
import { afterEach, describe, it, expect, vi } from "vitest";
import { runRegionTranslationJob } from "../src/main/jobs/translationRegionJobRunner";
import { confirmRegionTranslation } from "../src/main/jobs/regionTranslationReview";
import type { JobEvent } from "../src/shared/jobTypes";
import { InpaintingRevisionStore } from "../src/main/inpainting/inpaintingRevisionStore";
import { ActiveJobStore } from "../src/main/jobs/activeJob";
import type { RegionBatchRequest } from "../src/shared/analysisTypes";
import { RegionBatchRequestSchema } from "../src/shared/ipcJobSchemas";
import { createPageRevision } from "../src/shared/pageRevision";
import type { TranslationOptions } from "../src/main/appSettings";
import {
  basePipelineOptions,
  cleanupPipelineTempDirs,
  loadPipeline,
  makeEmptyWorkContext,
  makePage,
} from "./helpers/wholePagePipelineHarness";
import {
  regionSuccessTranslationResult,
  regionNullTranslationResult,
} from "./helpers/wholePageTranslationResults";
import { makeBlock, makeChapter } from "./helpers/workspacePointerFixtures";
import { finishRegionBatch } from "../src/renderer/src/lib/regionBatchSelection";

vi.mock("electron", () => ({ app: { isPackaged: false } }));
afterEach(cleanupPipelineTempDirs);
function requestFor(count: number) {
  const page = makePage(randomUUID(), "source.png", {
    blocks: [makeBlock(false, { translatedText: "수동 편집" })],
  });
  const chapter = { ...makeChapter(page), id: randomUUID() };
  const request: RegionBatchRequest = {
    chapterId: chapter.id,
    pageId: page.id,
    pageRevision: createPageRevision(page),
    regions: Array.from({ length: count }, (_, index) => ({
      id: randomUUID(),
      bbox: { x: index * 90, y: 100, w: 90, h: 200 },
    })),
  };
  return { page, chapter, request };
}

async function setup(
  count: number,
  mode: "success" | "mixed" | "cancel" | "empty" = "success",
) {
  const { page, chapter, request } = requestFor(count);
  const abortController = new AbortController();
  const store = new InpaintingRevisionStore();
  const emit = vi.fn();
  const input = {
    id: randomUUID(),
    abortController,
    request,
    emit,
    context: {
      jobs: new ActiveJobStore(),
      decodeImage: vi.fn(),
      getMainWindow: () => null,
      inpaintingRevisionStore: store,
    },
    registerResourceCleanup: vi.fn(),
    state: { chapter: null, runPaths: null },
  };
  const requestTranslation = vi
    .fn()
    .mockImplementation(async (_server, opts: TranslationOptions) => {
      const x = opts.regionContextCropRect?.x;
      if (mode === "cancel") abortController.abort();
      if (mode === "mixed" && x === 540)
        return {
          ...regionSuccessTranslationResult(),
          outputText: "invalid model response",
        };
      if (mode === "empty" || (mode === "mixed" && x === 180))
        return regionNullTranslationResult();
      return regionSuccessTranslationResult();
    });
  const pipeline = await loadPipeline({ requestTranslation });
  const work = vi.fn(async () => ({
    ...makeEmptyWorkContext(),
    workTitle: "설경",
  }));
  const append = vi.fn<RegionJobRunnerDependencies["appendAnalyzedPageBlocks"]>(
    async (_chapterId, _pageId, blocks) => ({
      ...chapter,
      pages: [{ ...page, blocks: [...page.blocks, ...blocks] }],
    }),
  );
  const dependencies: RegionJobRunnerDependencies = {
    openChapter: async () => chapter,
    getRunPaths: async () => basePipelineOptions([], []).runPaths,
    resolveWorkContextForChapter: work,
    createRegionCropPage: async (_source, bbox, id) => ({
      cropPage: makePage(id, id + ".png", { width: bbox.w, height: bbox.h }),
      cropRect: bbox,
    }),
    runWholePagePipeline: pipeline.runWholePagePipeline,
    appendAnalyzedPageBlocks: append,
  };
  return {
    request,
    page,
    emit,
    append,
    work,
    pipeline,
    requestTranslation,
    run: () => runRegionTranslationJob(input, dependencies),
  };
}

describe("multi-region text translation", () => {
  it("reviews all translations in page coordinates once and saves only the confirmed text and added box", async () => {
    const h = await setup(2);
    const sessionId = randomUUID();
    h.request.textReviewSessionId = sessionId;
    expect(RegionBatchRequestSchema.parse(h.request)).toEqual(h.request);
    const extra = { x: 400, y: 650, w: 120, h: 85 };
    const edited = { x: 30, y: 180, w: 90, h: 110 };
    const reviews = vi.fn();
    h.emit.mockImplementation((event: JobEvent) => {
      const review = event.regionTextReview;
      if (!review) return;
      reviews();
      expect(h.append).not.toHaveBeenCalled();
      expect(h.requestTranslation).toHaveBeenCalledTimes(2);
      expect(review.regions).toHaveLength(2);
      const [a, b] = review.regions;
      expect(a.sourceBbox.x).toBeLessThan(b.sourceBbox.x);
      confirmRegionTranslation({
        jobId: event.id,
        sessionId,
        translations: [
          { regionId: a.id, text: "확인 후 수정", sourceBbox: edited },
          { regionId: b.id, text: b.translatedText, excluded: true },
          {
            regionId: randomUUID(),
            parentRegionId: a.id,
            sourceText: "",
            text: "직접 추가",
            sourceBbox: extra,
          },
        ],
      });
    });
    const result = await h.run();
    expect(reviews).toHaveBeenCalledOnce();
    expect(result.status).toBe("completed");
    expect(h.requestTranslation).toHaveBeenCalledTimes(2);
    expect(h.append).toHaveBeenCalledOnce();
    expect(h.append.mock.calls[0][2]).toMatchObject([
      { translatedText: "확인 후 수정", bbox: edited },
      { translatedText: "직접 추가", bbox: extra },
    ]);
    expect(result.chapter?.pages[0].blocks[0]).toEqual(h.page.blocks[0]);
    expect(result.history?.transactionId).toBeTruthy();
  });

  it("lets a user fill a missed region without asking the translator again", async () => {
    const h = await setup(1, "empty");
    const sessionId = randomUUID();
    h.request.textReviewSessionId = sessionId;
    h.emit.mockImplementation((event: JobEvent) => {
      if (!event.regionTextReview) return;
      const [box] = event.regionTextReview.regions;
      expect(box.sourceBbox).toEqual(h.request.regions[0].bbox);
      expect(box.translatedText).toBe("");
      confirmRegionTranslation({
        jobId: event.id,
        sessionId,
        translations: [{ regionId: box.id, text: "직접 쓴 번역" }],
      });
    });
    const result = await h.run();
    expect(result.chapter?.pages[0].blocks.at(-1)?.translatedText).toBe(
      "직접 쓴 번역",
    );
    expect(result.outcomes?.[0].status).toBe("translated");
    expect(h.requestTranslation).toHaveBeenCalledOnce();
  });

  it("retains each missed frame, counts drawn replacements and skips untouched blanks", async () => {
    const h = await setup(3, "empty");
    const sessionId = randomUUID();
    h.request.textReviewSessionId = sessionId;
    const box = { x: 195, y: 160, w: 60, h: 110 };
    h.emit.mockImplementation((event: JobEvent) => {
      if (!event.regionTextReview) return;
      const { regions } = event.regionTextReview;
      expect(regions.map((region) => region.sourceBbox)).toEqual(
        h.request.regions.map((item) => item.bbox),
      );
      confirmRegionTranslation({
        jobId: event.id,
        sessionId,
        translations: [
          { regionId: regions[0].id, text: "하나" },
          { regionId: regions[1].id, text: "", excluded: true },
          { regionId: regions[2].id, text: "", excluded: true },
          {
            regionId: randomUUID(),
            parentRegionId: regions[2].id,
            text: "셋",
            sourceBbox: box,
          },
        ],
      });
    });
    const result = await h.run();
    expect(result.outcomes?.map((item) => item.status)).toEqual([
      "translated",
      "empty",
      "translated",
    ]);
    expect(h.append.mock.calls[0][2]).toMatchObject([
      { translatedText: "하나", bbox: h.request.regions[0].bbox },
      { translatedText: "셋", bbox: box },
    ]);
  });

  it("accepts unique region IDs, bounded coordinates and exact page revisions only", () => {
    const { request } = requestFor(10);
    expect(RegionBatchRequestSchema.parse(request)).toEqual(request);
    const item = request.regions[0];
    for (const patch of [
      { regions: [] },
      { regions: [item, item] },
      { regions: [{ ...item, bbox: { ...item.bbox, x: 999 } }] },
      { pageRevision: "old" },
      { eraseOriginal: true },
      { codexTypesetting: {} },
    ]) {
      expect(
        RegionBatchRequestSchema.safeParse({ ...request, ...patch }).success,
      ).toBe(false);
    }
  });
  it.each([1, 10])(
    "shares one OCR pass and runs %i independent model requests in order",
    async (count) => {
      const h = await setup(count);
      const result = await h.run();
      expect(result.status).toBe("completed");
      expect(h.work).toHaveBeenCalledTimes(1);
      const runtime = h.pipeline.dependencies.runtime;
      expect(
        runtime.collectOcrHintsBatch.mock.calls.length +
          runtime.collectOcrHints.mock.calls.length,
      ).toBe(1);
      expect(
        h.requestTranslation.mock.calls.map(([, o]) => o.regionContextCropRect),
      ).toEqual(h.request.regions.map((r) => r.bbox));
      expect(h.pipeline.runtime.saveChapterStoryMemory).not.toHaveBeenCalled();
      expect(h.append).toHaveBeenCalledExactlyOnceWith(
        h.request.chapterId,
        h.page.id,
        expect.any(Array),
        { expectedRevision: h.request.pageRevision },
      );
      expect(result.chapter?.pages[0].blocks[0]).toEqual(h.page.blocks[0]);
      expect(result.chapter?.pages[0].blocks).toHaveLength(count + 1);
      expect(result.blockIds).toHaveLength(count);
      expect(result.history?.transactionId).toBeTruthy();
    },
  );
  it("preserves successes after a failed crop, retries only its original number and separates empty regions", async () => {
    const h = await setup(10, "mixed");
    const result = await h.run();
    expect(result.status).toBe("partial");
    expect(result.blockIds).toHaveLength(8);
    expect(h.append).toHaveBeenCalledTimes(1);
    expect(
      h.requestTranslation.mock.calls.filter(
        ([, o]) => o.regionContextCropRect.x === 540,
      ).length,
    ).toBeGreaterThan(1);
    const remaining = finishRegionBatch(
      {
        pageId: h.page.id,
        selectedId: null,
        items: h.request.regions.map((r, i) => ({ ...r, number: i + 1 })),
      },
      result,
    );
    expect(remaining?.summary).toEqual({ done: 8, failed: 1, empty: 1 });
    expect(remaining?.items).toEqual([{ ...h.request.regions[6], number: 7 }]);
  });
  it("can translate another batch after auto-export fills a missing mask", async () => {
    const h = await setup(2);
    h.page.inpaintedImagePath = "background.png";
    h.request.pageRevision = createPageRevision(h.page);
    h.page.maskProvenance = "derived-diff";
    h.page.inpaintMaskPath = "derived.png";
    await h.run();
    expect(h.requestTranslation).toHaveBeenCalledTimes(2);
    expect(h.append).toHaveBeenCalledOnce();
    h.page.inpaintedImagePath = "different.png";
    await expect(h.run()).rejects.toThrow();
    expect(h.requestTranslation).toHaveBeenCalledTimes(2);
  });
  it("leaves empty and stale pages untouched", async () => {
    const h = await setup(1, "empty");
    expect((await h.run()).outcomes?.[0].status).toBe("empty");
    expect(h.append).not.toHaveBeenCalled();
    h.request.pageRevision = "page-v1:0000000000000000";
    await expect(h.run()).rejects.toThrow();
    expect(h.requestTranslation).toHaveBeenCalledTimes(1);
    expect(h.append).not.toHaveBeenCalled();
  });
  it("does not append a cancelled batch", async () => {
    const h = await setup(10, "cancel");
    await expect(h.run()).rejects.toMatchObject({ name: "AbortError" });
    expect(h.append).not.toHaveBeenCalled();
  });
  it("refuses an overfull page after review without changing previous edits", async () => {
    const h = await setup(1);
    h.page.blocks = Array.from({ length: 500 }, () =>
      makeBlock(false, { id: randomUUID() }),
    );
    h.request.pageRevision = createPageRevision(h.page);
    const sessionId = randomUUID();
    h.request.textReviewSessionId = sessionId;
    h.emit.mockImplementation((event: JobEvent) => {
      if (!event.regionTextReview) return;
      confirmRegionTranslation({
        jobId: event.id,
        sessionId,
        translations: [
          { regionId: event.regionTextReview.regions[0].id, text: "확인함" },
        ],
      });
    });
    await expect(h.run()).rejects.toThrow();
    expect(h.append).not.toHaveBeenCalled();
  });
});
