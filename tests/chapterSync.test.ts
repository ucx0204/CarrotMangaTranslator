import { describe, expect, it } from "vitest";
import { sameSnapshot } from "../src/renderer/src/api/sameSnapshot";
import type { ChapterSnapshot } from "../src/shared/libraryTypes";
import {
  markChapterPagesRunning,
  mergeLiveChapterPreservingDirtyPages,
  resolveSelectionAfterChapterSync,
} from "../src/renderer/src/lib/chapterSync";

function makeChapter(): ChapterSnapshot {
  return {
    id: "chapter-1",
    workId: "work-1",
    title: "1화",
    sourceKind: "images",
    status: "idle",
    pageOrder: ["page-1", "page-2"],
    createdAt: "2026-04-19T00:00:00.000Z",
    updatedAt: "2026-04-19T00:00:00.000Z",
    pages: [
      {
        id: "page-1",
        name: "001.png",
        imagePath: "C:/page-1.png",
        dataUrl: "data:image/png;base64,aaa",
        width: 1200,
        height: 1800,
        blocks: [
          {
            id: "block-1",
            type: "nonsolid",
            bbox: { x: 100, y: 100, w: 300, h: 240 },
            sourceText: "JP",
            translatedText: "KO",
            confidence: 0.9,
            sourceDirection: "vertical",
            renderDirection: "horizontal",
            fontSizePx: 24,
            lineHeight: 1.4,
            textAlign: "center",
            textColor: "#111111",
            backgroundColor: "#fffdf5",
            opacity: 1,
          },
        ],
        analysisStatus: "completed",
        createdAt: "2026-04-19T00:00:00.000Z",
        updatedAt: "2026-04-19T00:00:00.000Z",
      },
      {
        id: "page-2",
        name: "002.png",
        imagePath: "C:/page-2.png",
        dataUrl: "data:image/png;base64,bbb",
        width: 1200,
        height: 1800,
        blocks: [],
        analysisStatus: "idle",
        createdAt: "2026-04-19T00:00:00.000Z",
        updatedAt: "2026-04-19T00:00:00.000Z",
      },
    ],
  };
}

describe("chapter sync helpers", () => {
  it.each([false, true])(
    "keeps a newer saved B page when A's older response arrives (dirty=%s)",
    (dirty) => {
      const local = makeChapter();
      const live = makeChapter();
      local.updatedAt = "2026-04-19T00:02:00.000Z";
      local.pages[1] = {
        ...local.pages[1],
        updatedAt: local.updatedAt,
        inpaintedImagePath: "B-new-paint.png",
      };
      live.updatedAt = "2026-04-19T00:01:00.000Z";
      live.pages[0] = {
        ...live.pages[0],
        updatedAt: live.updatedAt,
        inpaintedImagePath: "A-translated.png",
      };
      const result = mergeLiveChapterPreservingDirtyPages(
        live,
        local,
        dirty ? ["page-2"] : [],
      );
      expect(result.chapter.pages[0]).toBe(live.pages[0]);
      expect(result.chapter.pages[1]).toBe(local.pages[1]);
      expect(result.preservedDirtyPageIds).toEqual(dirty ? ["page-2"] : []);
      expect(result.chapter.updatedAt).toBe(local.updatedAt);
    },
  );

  it("applies changed reading order and completion metadata even when block text is unchanged", () => {
    const local = makeChapter();
    const live = makeChapter();
    live.pages[0].blockOrder = ["block-1"];
    live.pages[0].translationCompletion = {
      workflow: "erase-original",
      status: "completed",
    };
    expect(
      mergeLiveChapterPreservingDirtyPages(live, local, []).chapter.pages[0],
    ).toBe(live.pages[0]);
  });
  it("keeps the current page and block selection when they still exist after a live refresh", () => {
    const selection = resolveSelectionAfterChapterSync(
      makeChapter(),
      "page-1",
      "block-1",
    );

    expect(selection).toEqual({
      selectedPageId: "page-1",
      selectedBlockId: "block-1",
    });
  });

  it("falls back to the first page and clears block selection when the current target disappeared", () => {
    const chapter = makeChapter();
    chapter.pages[0].blocks = [];

    const selection = resolveSelectionAfterChapterSync(
      chapter,
      "missing-page",
      "block-1",
    );

    expect(selection).toEqual({
      selectedPageId: "page-1",
      selectedBlockId: null,
    });
  });

  it("marks only pending pages as running for 이어서 번역", () => {
    const next = markChapterPagesRunning(makeChapter(), "pending");

    expect(next.status).toBe("running");
    expect(next.pages.map((page) => page.analysisStatus)).toEqual([
      "completed",
      "running",
    ]);
    expect(next.pages[1].lastError).toBeUndefined();
  });

  it("marks the requested page as running for single-page retranslation", () => {
    const next = markChapterPagesRunning(
      makeChapter(),
      "single-page",
      "page-1",
    );

    expect(next.pages.map((page) => page.analysisStatus)).toEqual([
      "running",
      "idle",
    ]);
  });

  it("marks only the requested pages as running for a page-set run", () => {
    const next = markChapterPagesRunning(makeChapter(), "page-set", undefined, [
      "page-2",
    ]);

    expect(next.status).toBe("running");
    expect(next.pages.map((page) => page.analysisStatus)).toEqual([
      "completed",
      "running",
    ]);
  });

  it("leaves the chapter untouched for an empty page-set", () => {
    const chapter = makeChapter();
    const next = markChapterPagesRunning(chapter, "page-set", undefined, []);

    expect(next).toBe(chapter);
  });

  it("preserves local edits for dirty completed pages during live refresh", () => {
    const local = makeChapter();
    local.pages[0] = {
      ...local.pages[0],
      blocks: [
        {
          ...local.pages[0].blocks[0],
          translatedText: "수정된 번역문",
        },
      ],
    };

    const live = makeChapter();
    live.pages[0] = {
      ...live.pages[0],
      processingTiming: {
        version: 2,
        sessionId: "00000000-0000-4000-8000-000000000001",
        state: "running",
        checkpoint: 3,
        measuredAt: "2026-04-19T00:00:03.000Z",
        stages: { preparing: 250, ocr: 500 },
      },
    };
    live.pages[1] = {
      ...live.pages[1],
      analysisStatus: "completed",
      blocks: [
        {
          id: "block-2",
          type: "nonsolid",
          bbox: { x: 10, y: 20, w: 30, h: 40 },
          sourceText: "JP2",
          translatedText: "KO2",
          confidence: 0.8,
          sourceDirection: "vertical",
          renderDirection: "horizontal",
          fontSizePx: 20,
          lineHeight: 1.2,
          textAlign: "center",
          textColor: "#111111",
          backgroundColor: "#fffdf5",
          opacity: 1,
        },
      ],
    };

    const merged = mergeLiveChapterPreservingDirtyPages(live, local, [
      "page-1",
    ]);

    expect(merged.preservedDirtyPageIds).toEqual(["page-1"]);
    expect(merged.chapter.pages[0]?.blocks[0]?.translatedText).toBe(
      "수정된 번역문",
    );
    expect(merged.chapter.pages[1]?.analysisStatus).toBe("completed");
    expect(merged.chapter.pages[1]?.blocks[0]?.translatedText).toBe("KO2");
    expect(merged.chapter.pages[0]?.processingTiming).toEqual(
      live.pages[0]?.processingTiming,
    );
  });

  it("appends new live blocks to a preserved dirty page when requested (영역 번역 결과)", () => {
    const local = makeChapter();
    local.pages[0] = {
      ...local.pages[0],
      blocks: [
        {
          ...local.pages[0].blocks[0],
          translatedText: "수정된 번역문",
        },
      ],
    };

    const live = makeChapter();
    const regionBlock = {
      ...live.pages[0].blocks[0],
      id: "page-1-region-block-1",
      sourceText: "JP-REGION",
      translatedText: "영역 번역",
    };
    live.pages[0] = {
      ...live.pages[0],
      updatedAt: "2026-04-19T00:01:00.000Z",
      blocks: [...live.pages[0].blocks, regionBlock],
    };

    const merged = mergeLiveChapterPreservingDirtyPages(
      live,
      local,
      ["page-1"],
      {
        appendLiveBlocks: {
          pageId: "page-1",
          blockIds: ["page-1-region-block-1"],
        },
      },
    );

    expect(merged.preservedDirtyPageIds).toEqual(["page-1"]);
    const blocks = merged.chapter.pages[0]?.blocks ?? [];
    expect(blocks.map((block) => block.id)).toEqual([
      "block-1",
      "page-1-region-block-1",
    ]);
    expect(blocks[0]?.translatedText).toBe("수정된 번역문");
    expect(blocks[1]?.translatedText).toBe("영역 번역");
  });

  it("preserves local block edits made while a translated page is running and adopts live status", () => {
    const local = makeChapter();
    local.pages[0] = {
      ...local.pages[0],
      analysisStatus: "running",
      blocks: [
        {
          ...local.pages[0].blocks[0],
          translatedText: "수정된 번역문",
        },
      ],
    };

    const live = makeChapter();
    live.pages[0] = {
      ...live.pages[0],
      analysisStatus: "completed",
      updatedAt: "2026-04-19T00:01:00.000Z",
      blocks: [
        {
          ...live.pages[0].blocks[0],
          translatedText: "새 번역 결과",
        },
      ],
    };

    const merged = mergeLiveChapterPreservingDirtyPages(live, local, [
      "page-1",
    ]);

    expect(merged.preservedDirtyPageIds).toEqual(["page-1"]);
    expect(merged.chapter.pages[0]?.analysisStatus).toBe("completed");
    expect(merged.chapter.pages[0]?.updatedAt).toBe("2026-04-19T00:00:00.000Z");
    expect(merged.chapter.pages[0]?.blocks[0]?.translatedText).toBe(
      "수정된 번역문",
    );
  });

  it("preserves object identity for unchanged non-dirty pages to avoid re-layout storms", () => {
    const local = makeChapter();
    const live = makeChapter(); // same content, fresh objects from IPC

    const merged = mergeLiveChapterPreservingDirtyPages(live, local, [
      "page-1",
    ]);

    // page-1 is dirty → fresh merged object (local edits + live status).
    expect(merged.chapter.pages[0]).not.toBe(local.pages[0]);
    expect(merged.chapter.pages[0]).not.toBe(live.pages[0]);
    // page-2 is non-dirty and content-equal → local object reused → downstream
    // memoization (OverlayBlockView / layout / font revision) stays effective.
    expect(merged.chapter.pages[1]).toBe(local.pages[1]);
    expect(merged.preservedDirtyPageIds).toEqual(["page-1"]);
  });

  it("reuses a whole identical refresh with optional fields but notices a changed block even at the same timestamp", () => {
    const local = makeChapter(),
      live = makeChapter();
    const page = live.pages[0];
    page.lastError = undefined;
    expect(mergeLiveChapterPreservingDirtyPages(live, local, []).chapter).toBe(
      local,
    );
    page.blocks[0] = { ...page.blocks[0], translatedText: "새 문장" };
    const merged = mergeLiveChapterPreservingDirtyPages(
      live,
      local,
      [],
    ).chapter;
    expect(merged.pages[0]).toBe(page);
    expect(merged.pages[1]).toBe(local.pages[1]);
    const renamed = { ...local, title: "renamed" };
    expect(
      mergeLiveChapterPreservingDirtyPages(renamed, local, []).chapter.title,
    ).toBe("renamed");
  });

  it("uses the fresh live page when a non-dirty page changed server-side", () => {
    const local = makeChapter();
    const live = makeChapter();
    live.pages[1] = {
      ...live.pages[1],
      updatedAt: "2026-04-19T00:02:00.000Z",
      analysisStatus: "completed",
      blocks: [
        {
          id: "block-2",
          type: "nonsolid",
          bbox: { x: 10, y: 20, w: 30, h: 40 },
          sourceText: "JP2",
          translatedText: "새 번역",
          confidence: 0.8,
          sourceDirection: "vertical",
          renderDirection: "horizontal",
          fontSizePx: 20,
          lineHeight: 1.2,
          textAlign: "center",
          textColor: "#111111",
          backgroundColor: "#fffdf5",
          opacity: 1,
        },
      ],
    };

    const merged = mergeLiveChapterPreservingDirtyPages(live, local, [
      "page-1",
    ]);

    // updatedAt + analysisStatus + blocks differ → cannot reuse local.
    expect(merged.chapter.pages[1]).toBe(live.pages[1]);
    expect(merged.chapter.pages[1]?.analysisStatus).toBe("completed");
  });

  it("treats v1 and v2 timing checkpoints as live page content", () => {
    const localV2 = makeChapter();
    const liveV2 = makeChapter();
    liveV2.pages[1] = {
      ...liveV2.pages[1],
      processingTiming: {
        version: 2,
        sessionId: "00000000-0000-4000-8000-000000000001",
        state: "running",
        checkpoint: 1,
        measuredAt: "2026-04-19T00:00:01.000Z",
        stages: { preparing: 100 },
      },
    };
    expect(
      mergeLiveChapterPreservingDirtyPages(liveV2, localV2, []).chapter
        .pages[1],
    ).toBe(liveV2.pages[1]);

    const localV1 = makeChapter();
    const liveV1 = makeChapter();
    localV1.pages[1] = {
      ...localV1.pages[1],
      processingTiming: {
        version: 1,
        measuredAt: "2026-04-19T00:00:01.000Z",
        stages: { ocr: 100 },
      },
    };
    liveV1.pages[1] = {
      ...liveV1.pages[1],
      processingTiming: {
        version: 1,
        measuredAt: "2026-04-19T00:00:02.000Z",
        stages: { ocr: 100 },
      },
    };
    expect(
      mergeLiveChapterPreservingDirtyPages(liveV1, localV1, []).chapter
        .pages[1],
    ).toBe(liveV1.pages[1]);
  });

  it("invalidates unknown bridge values and distinguishes missing fields from actual changes", () => {
    expect(sameSnapshot({ a: undefined, b: 3 }, { b: 3 })).toBe(true);
    expect(sameSnapshot({ a: undefined }, { a: 0 })).toBe(false);
    expect(sameSnapshot(new Map(), {})).toBe(false);
    expect(sameSnapshot({}, new Date(0))).toBe(false);
    const loop: unknown[] = [];
    loop.push(loop);
    const other: unknown[] = [];
    other.push(other);
    expect(sameSnapshot(loop, other)).toBe(false);
  });

  it("keeps a newly imported page when a refresh overlaps an older snapshot", () => {
    const local = makeChapter();
    const live = makeChapter();
    local.pages.pop();
    local.pageOrder.pop();
    const fresh = mergeLiveChapterPreservingDirtyPages(live, local, []);
    expect(fresh.chapter.pages[1]).toBe(live.pages[1]);
    live.updatedAt = "2026-04-19T01:00:00.000Z";
    const delayed = mergeLiveChapterPreservingDirtyPages(local, live, []);
    expect(delayed.chapter).toBe(live);
  });

  it("ignores duplicate live blocks in a dirty region translation", () => {
    const local = makeChapter();
    const live = makeChapter();
    const merged = mergeLiveChapterPreservingDirtyPages(
      live,
      local,
      ["page-1"],
      { appendLiveBlocks: { pageId: "page-1", blockIds: ["block-1"] } },
    );
    expect(merged.chapter.pages[0].blocks).toBe(local.pages[0].blocks);
    expect(merged.preservedDirtyPageIds).toEqual(["page-1"]);
  });

  it("clears the selection for an empty chapter and waits for valid page targets", () => {
    const chapter = makeChapter();
    expect(markChapterPagesRunning(chapter, "page-set")).toBe(chapter);
    expect(markChapterPagesRunning(chapter, "single-page")).toBe(chapter);
    expect(
      markChapterPagesRunning(chapter, "all").pages.map(
        (x) => x.analysisStatus,
      ),
    ).toEqual(["running", "running"]);
    expect(
      resolveSelectionAfterChapterSync(
        { ...chapter, pages: [], pageOrder: [] },
        "page-1",
        "block-1",
      ),
    ).toEqual({ selectedPageId: null, selectedBlockId: null });
  });

  it("still merges page-by-page when no page is dirty (no early return)", () => {
    const local = makeChapter();
    const live = makeChapter();

    const merged = mergeLiveChapterPreservingDirtyPages(live, local, []);

    expect(merged.preservedDirtyPageIds).toEqual([]);
    expect(merged.chapter).toBe(local);
    // Every page is content-equal → local objects reused (identity preserved).
    expect(merged.chapter.pages[0]).toBe(local.pages[0]);
    expect(merged.chapter.pages[1]).toBe(local.pages[1]);
  });
});
