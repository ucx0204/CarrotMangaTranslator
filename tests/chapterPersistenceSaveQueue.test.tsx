// @vitest-environment jsdom

import React, { useCallback, useEffect, useRef, useState } from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChapterSnapshot, MangaPage } from "../src/shared/libraryTypes";
import type { SavePagesBlocksRequest } from "../src/shared/shareTypes";
import type { TranslationBlock } from "../src/shared/textTypes";
import {
  hashStableValue,
  hashTranslationBlocks,
} from "../src/shared/blockFingerprint";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import { useChapterPersistence } from "../src/renderer/src/hooks/useChapterPersistence";
import {
  createSavePagesBlocksMutation,
  type SavePagesBlocksMutationRuntime,
} from "../src/main/libraryStore/libraryPageBlockMutations";

type Deferred<T> = {
  promise: Promise<T>;
  reject: (reason?: unknown) => void;
  resolve: (value: T | PromiseLike<T>) => void;
};

type HarnessApi = {
  getChapter: () => ChapterSnapshot | null;
  getDirty: () => boolean;
  getPersistence: () => ReturnType<typeof useChapterPersistence>;
  refreshSameChapter: (timing?: MangaPage["processingTiming"]) => void;
  rerenderUnrelated: () => void;
  saveNow: () => Promise<void>;
  updateText: (text: string) => void;
  updateTwoPages: (firstText: string, secondText: string) => void;
};

const savePagesBlocksPatchMock =
  vi.fn<(request: SavePagesBlocksRequest) => Promise<ChapterSnapshot>>();

beforeEach(() => {
  savePagesBlocksPatchMock.mockReset();
  window.mangaApi = createTestMangaGatewayStub({
    savePagesBlocksPatch: savePagesBlocksPatchMock,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "mangaApi");
});

describe("chapter persistence save queue", () => {
  it.each(["other-page", "page-1"])(
    "keeps the current draft baseline when a different chapter acknowledges %s",
    async (completedPageId) => {
      const initial = makeChapter("base", "2026-01-01T00:00:00.000Z");
      initial.pages[0].blockOrder = ["block-1"];
      const { api } = renderHarness(undefined, initial);
      act(() => api.current.updateText("unsaved local edit"));

      const completed = makeChapter(
        "background result",
        "2026-01-01T00:00:02.000Z",
      );
      completed.id = "background-chapter";
      completed.pages[0].id = completedPageId;
      act(() => {
        api.current
          .getPersistence()
          .syncSavedPageVersion(completed, completedPageId);
        api.current.refreshSameChapter();
      });

      const commitChapterAndWork = vi
        .fn<SavePagesBlocksMutationRuntime["commitChapterAndWork"]>()
        .mockResolvedValue(undefined);
      const logWarning = vi.fn();
      savePagesBlocksPatchMock.mockImplementation(
        createSavePagesBlocksMutation({
          findChapterLocation: async () => ({
            workId: initial.workId,
            chapterId: initial.id,
          }),
          readChapterFile: async () => initial,
          now: () => "2026-01-01T00:00:03.000Z",
          commitChapterAndWork,
          logWarning,
        }),
      );
      await act(async () => api.current.saveNow());

      expect(savePagesBlocksPatchMock.mock.calls[0][0]).toMatchObject({
        chapterId: initial.id,
        pages: [
          {
            pageId: "page-1",
            baseUpdatedAt: initial.pages[0].updatedAt,
            baseBlocksHash: hashTranslationBlocks(initial.pages[0].blocks),
            baseBlockOrderHash: hashStableValue(initial.pages[0].blockOrder),
            blocks: [{ translatedText: "unsaved local edit" }],
          },
        ],
      });
      expect(logWarning).not.toHaveBeenCalled();
      expect(commitChapterAndWork).toHaveBeenCalledOnce();
      expect(api.current.getChapter()?.pages[0].blocks[0].translatedText).toBe(
        "unsaved local edit",
      );
      expect(api.current.getDirty()).toBe(false);
    },
  );

  it("accepts a current-chapter acknowledgement while preserving newer local edits", async () => {
    const { api } = renderHarness();
    act(() => api.current.updateText("local edit after translation"));
    const completed = makeChapter(
      "translated result",
      "2026-01-01T00:00:02.000Z",
    );
    act(() => {
      api.current.getPersistence().syncSavedPageVersion(completed, "page-1");
      api.current.refreshSameChapter();
    });
    savePagesBlocksPatchMock.mockResolvedValue(
      makeChapter("local edit after translation", "2026-01-01T00:00:03.000Z"),
    );
    await act(async () => api.current.saveNow());
    expect(savePagesBlocksPatchMock.mock.calls[0][0].pages[0]).toMatchObject({
      baseUpdatedAt: completed.pages[0].updatedAt,
      baseBlocksHash: hashTranslationBlocks(completed.pages[0].blocks),
      blocks: [{ translatedText: "local edit after translation" }],
    });
  });

  it("reports a missing dirty page instead of retrying forever", async () => {
    const { api } = renderHarness();
    act(() => api.current.getPersistence().markDirty("removed-page"));
    await act(async () => {
      await expect(api.current.saveNow()).rejects.toThrow("페이지");
    });
    expect(savePagesBlocksPatchMock).not.toHaveBeenCalled();
    expect(api.current.getDirty()).toBe(true);
  });
  it("preserves the draft when a save response omits its page", async () => {
    const { api } = renderHarness();
    act(() => api.current.updateText("keep this draft"));
    const saved = makeChapter("server", "2026-01-01T00:00:01.000Z");
    saved.pages = saved.pages.filter((page) => page.id !== "page-1");
    savePagesBlocksPatchMock.mockResolvedValue(saved);
    await act(async () => {
      await expect(api.current.saveNow()).rejects.toThrow("페이지");
    });
    expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
    expect(api.current.getChapter()?.pages[0].blocks[0].translatedText).toBe(
      "keep this draft",
    );
    expect(api.current.getDirty()).toBe(true);
  });
  it("does not rehash unchanged clean pages after a local edit and saves the latest blocks", async () => {
    savePagesBlocksPatchMock.mockResolvedValue(
      makeChapter("latest local edit", "2026-01-01T00:00:01.000Z"),
    );
    const initialChapter = makeChapter("base", "2026-01-01T00:00:00.000Z");
    let cleanBlockReads = 0;
    observeTranslatedTextReads(initialChapter.pages[1].blocks[0], () => {
      cleanBlockReads += 1;
    });
    const { api } = renderHarness(undefined, initialChapter);
    cleanBlockReads = 0;

    act(() => {
      api.current.updateText("latest local edit");
    });

    expect(cleanBlockReads).toBe(0);
    expect(api.current.getPersistence().saveStatus).toBe("dirty");

    await act(async () => {
      await api.current.saveNow();
    });

    expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
    expect(savePagesBlocksPatchMock.mock.calls[0][0]).toMatchObject({
      pages: [
        {
          baseUpdatedAt: "2026-01-01T00:00:00.000Z",
          blocks: [{ translatedText: "latest local edit" }],
          pageId: "page-1",
        },
      ],
    });
    expect(api.current.getChapter()?.pages[0].blocks[0].translatedText).toBe(
      "latest local edit",
    );
    expect(api.current.getDirty()).toBe(false);
    expect(api.current.getPersistence().saveStatus).toBe("saved");
  });

  it.each(["none", "local", "updated"])(
    "reuses verified receipt fingerprints without replacing timing (%s)",
    async (timing) => {
      const initial = makeChapter("old", "2026-01-01T00:00:00.000Z");
      const receipt = makeChapter("normalized", "2026-01-01T00:00:01.000Z");
      const page = receipt.pages[0];
      receipt.pages = [page];
      page.blockOrder = ["block-1"];
      const measured = (
        ms: number,
      ): NonNullable<MangaPage["processingTiming"]> => ({
        version: 1,
        stages: { ocr: ms },
        measuredAt: initial.updatedAt,
      });
      if (timing !== "none") {
        page.processingTiming = measured(1);
        initial.pages[0].processingTiming = measured(2);
      }
      const originalReceiptTime = page.processingTiming;
      const latestTime =
        timing === "updated" ? measured(3) : initial.pages[0].processingTiming;
      let reads = 0;
      observeTranslatedTextReads(page.blocks[0], () => {
        reads++;
      });
      const baseBlocksHash = hashTranslationBlocks(page.blocks);
      const readsPerHash = reads;
      reads = 0;
      const first = createDeferred<ChapterSnapshot>();
      savePagesBlocksPatchMock
        .mockReturnValueOnce(first.promise)
        .mockResolvedValue(makeChapter("second", "2026-01-01T00:00:02.000Z"));
      const { api } = renderHarness(undefined, initial);
      act(() => api.current.updateText("draft"));
      let save!: Promise<void>;
      await act(async () => {
        save = api.current.saveNow();
        await flushMicrotasks();
      });
      expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
      if (timing === "updated")
        act(() => api.current.refreshSameChapter(latestTime));
      await act(async () => {
        first.resolve(receipt);
        await save;
      });
      if (timing !== "updated") expect(reads).toBe(readsPerHash);
      expect(page.processingTiming).toBe(originalReceiptTime);
      expect(api.current.getChapter()?.pages[1]).toBe(initial.pages[1]);
      expect(api.current.getChapter()?.pages[0].processingTiming).toBe(
        latestTime,
      );
      expect(api.current.getChapter()?.pages[0].blocks).toBe(page.blocks);
      act(() => api.current.updateText("second"));
      await act(async () => api.current.saveNow());
      expect(savePagesBlocksPatchMock.mock.calls[1][0].pages[0]).toMatchObject({
        baseBlocksHash,
        baseBlockOrderHash: hashStableValue(page.blockOrder),
        baseUpdatedAt: page.updatedAt,
        blocks: [{ translatedText: "second" }],
      });
    },
  );

  it("serializes overlapping manual saves and resaves the latest chapter state", async () => {
    const firstSave = createDeferred<ChapterSnapshot>();
    const secondSave = createDeferred<ChapterSnapshot>();
    savePagesBlocksPatchMock
      .mockReturnValueOnce(firstSave.promise)
      .mockReturnValueOnce(secondSave.promise);
    const { api } = renderHarness();

    act(() => {
      api.current.updateText("first");
    });
    const firstSaveNow = api.current.saveNow();

    await waitFor(() => {
      expect(savePagesBlocksPatchMock).toHaveBeenCalledTimes(1);
    });
    expect(savePagesBlocksPatchMock.mock.calls[0][0]).toMatchObject({
      dirtyVersion: 1,
      pages: [
        {
          baseUpdatedAt: "2026-01-01T00:00:00.000Z",
          pageId: "page-1",
        },
      ],
      saveReason: "manual",
    });
    expect(
      savePagesBlocksPatchMock.mock.calls[0][0].pages[0]?.blocks[0]
        ?.translatedText,
    ).toBe("first");

    act(() => {
      api.current.updateText("second");
    });
    const secondSaveNow = api.current.saveNow();
    await flushMicrotasks();

    expect(savePagesBlocksPatchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstSave.resolve(makeChapter("first", "2026-01-01T00:00:01.000Z"));
      await firstSave.promise;
    });

    await waitFor(() => {
      expect(savePagesBlocksPatchMock).toHaveBeenCalledTimes(2);
    });
    expect(savePagesBlocksPatchMock.mock.calls[1][0]).toMatchObject({
      dirtyVersion: 2,
      pages: [
        {
          baseUpdatedAt: "2026-01-01T00:00:01.000Z",
          pageId: "page-1",
        },
      ],
      saveReason: "manual",
    });
    expect(
      savePagesBlocksPatchMock.mock.calls[1][0].pages[0]?.blocks[0]
        ?.translatedText,
    ).toBe("second");

    await act(async () => {
      secondSave.resolve(makeChapter("second", "2026-01-01T00:00:02.000Z"));
      await Promise.all([firstSaveNow, secondSaveNow]);
    });

    expect(api.current.getChapter()?.pages[0].blocks[0].translatedText).toBe(
      "second",
    );
    expect(api.current.getDirty()).toBe(false);
  });

  it("coalesces identical overlapping manual saves into one persistence call", async () => {
    const saveGate = createDeferred<ChapterSnapshot>();
    savePagesBlocksPatchMock.mockReturnValue(saveGate.promise);
    const { api } = renderHarness();

    act(() => {
      api.current.updateText("one draft");
    });
    const firstSave = api.current.saveNow();
    const duplicateSave = api.current.saveNow();

    await waitFor(() => {
      expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
    });
    await act(async () => {
      saveGate.resolve(makeChapter("one draft", "2026-01-01T00:00:01.000Z"));
      await Promise.all([firstSave, duplicateSave]);
    });

    expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
    expect(api.current.getDirty()).toBe(false);
    expect(api.current.getChapter()?.pages[0].blocks[0].translatedText).toBe(
      "one draft",
    );
  });

  it("rejects every waiter on queue failure and allows a later retry", async () => {
    const failure = new Error("storage unavailable");
    savePagesBlocksPatchMock
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(
        makeChapter("retry draft", "2026-01-01T00:00:01.000Z"),
      );
    const { api } = renderHarness();

    act(() => {
      api.current.updateText("retry draft");
    });
    const firstSave = api.current.saveNow();
    const waitingSave = api.current.saveNow();

    await act(async () => {
      await expect(Promise.all([firstSave, waitingSave])).rejects.toBe(failure);
    });
    expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
    expect(api.current.getDirty()).toBe(true);
    expect(api.current.getPersistence().saveStatus).toBe("error");
    expect(api.current.getChapter()?.pages[0].blocks[0].translatedText).toBe(
      "retry draft",
    );

    await act(async () => {
      await api.current.saveNow();
    });

    expect(savePagesBlocksPatchMock).toHaveBeenCalledTimes(2);
    expect(savePagesBlocksPatchMock.mock.calls[1][0]).toMatchObject({
      dirtyVersion: 1,
      pages: [
        {
          baseUpdatedAt: "2026-01-01T00:00:00.000Z",
          pageId: "page-1",
        },
      ],
      saveReason: "manual",
    });
    expect(api.current.getDirty()).toBe(false);
    expect(api.current.getPersistence().saveStatus).toBe("saved");
  });

  it("persists every dirty page in one batch request", async () => {
    savePagesBlocksPatchMock.mockResolvedValue(
      makeChapterWithPageTexts(
        "first page saved",
        "second page saved",
        "2026-01-01T00:00:01.000Z",
      ),
    );
    const { api } = renderHarness();

    act(() => {
      api.current.updateTwoPages("first page saved", "second page saved");
    });
    await act(async () => {
      await api.current.saveNow();
    });

    expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
    expect(savePagesBlocksPatchMock.mock.calls[0][0]).toMatchObject({
      dirtyVersion: 2,
      pages: [
        {
          baseUpdatedAt: "2026-01-01T00:00:00.000Z",
          pageId: "page-1",
          blocks: [{ translatedText: "first page saved" }],
        },
        {
          baseUpdatedAt: "2026-01-01T00:00:00.000Z",
          pageId: "page-2",
          blocks: [{ translatedText: "second page saved" }],
        },
      ],
      saveReason: "manual",
    });
    expect(api.current.getChapter()?.pages.map(firstTranslatedText)).toEqual([
      "first page saved",
      "second page saved",
    ]);
    expect(api.current.getDirty()).toBe(false);
  });

  it("hands off only the requested page and leaves another page's draft dirty", async () => {
    savePagesBlocksPatchMock.mockResolvedValueOnce(
      makeChapterWithPageTexts("base", "B saved", "2026-01-01T00:00:01.000Z"),
    );
    const { api } = renderHarness();
    act(() => api.current.updateTwoPages("A draft", "B saved"));
    await act(async () => {
      await api.current
        .getPersistence()
        .savePageNow("22222222-2222-4222-8222-222222222222", "page-2");
    });
    expect(
      savePagesBlocksPatchMock.mock.calls[0][0].pages.map(
        (page) => page.pageId,
      ),
    ).toEqual(["page-2"]);
    expect(api.current.getChapter()?.pages.map(firstTranslatedText)).toEqual([
      "A draft",
      "B saved",
    ]);
    expect([...api.current.getPersistence().dirtyPageIdsRef.current]).toEqual([
      "page-1",
    ]);
    expect(api.current.getDirty()).toBe(true);
    await act(async () => {
      await api.current
        .getPersistence()
        .savePageNow("22222222-2222-4222-8222-222222222222", "page-2");
      await api.current
        .getPersistence()
        .savePageNow("different-chapter", "page-1");
    });
    expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
  });

  it("lets a queued page handoff retry after another page's failed save", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failedSave = createDeferred<ChapterSnapshot>();
    savePagesBlocksPatchMock
      .mockReturnValueOnce(failedSave.promise)
      .mockResolvedValueOnce(
        makeChapterWithPageTexts("base", "B draft", "2026-01-01T00:00:01.000Z"),
      );
    const { api } = renderHarness();
    act(() => api.current.updateTwoPages("A draft", "B draft"));
    const first = api.current
      .getPersistence()
      .savePageNow("22222222-2222-4222-8222-222222222222", "page-1");
    const rejected = expect(first).rejects.toThrow("A save failed");
    await waitFor(() =>
      expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce(),
    );
    const handoff = api.current
      .getPersistence()
      .savePageNow("22222222-2222-4222-8222-222222222222", "page-2");
    await act(async () => {
      failedSave.reject(new Error("A save failed"));
      await rejected;
      await handoff;
    });
    expect(savePagesBlocksPatchMock).toHaveBeenCalledTimes(2);
    expect(
      savePagesBlocksPatchMock.mock.calls[1][0].pages.map(
        (page) => page.pageId,
      ),
    ).toEqual(["page-2"]);
    expect(api.current.getChapter()?.pages.map(firstTranslatedText)).toEqual([
      "A draft",
      "B draft",
    ]);
    expect([...api.current.getPersistence().dirtyPageIdsRef.current]).toEqual([
      "page-1",
    ]);
  });

  it("converts a stale server version into a page-save conflict without losing edits", async () => {
    const staleError = Object.assign(new Error("stale version"), {
      code: "STALE_PAGE_SAVE",
    });
    savePagesBlocksPatchMock.mockRejectedValue(staleError);
    const { api } = renderHarness();

    act(() => {
      api.current.updateText("unsaved conflict draft");
    });

    await act(async () => {
      await expect(api.current.saveNow()).rejects.toMatchObject({
        code: "PAGE_SAVE_CONFLICT",
        message:
          "페이지 내용이 바뀌어 저장하지 못했습니다. 최신 내용을 확인한 뒤 다시 저장해 주세요.",
      });
    });

    expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
    expect(api.current.getDirty()).toBe(true);
    expect(api.current.getPersistence().saveStatus).toBe("conflict");
    expect(api.current.getChapter()?.pages[0].blocks[0].translatedText).toBe(
      "unsaved conflict draft",
    );
  });

  it("cancels a scheduled autosave when the editor unmounts", async () => {
    vi.useFakeTimers();
    const { api, unmount } = renderHarness();

    act(() => {
      api.current.updateText("unmounted draft");
    });
    expect(api.current.getDirty()).toBe(true);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(savePagesBlocksPatchMock).not.toHaveBeenCalled();
  });

  it.each(["unmount", "edit"])(
    "keeps a newer autosave cancellable after an in-flight save fails (%s)",
    async (next) => {
      vi.useFakeTimers();
      const first = createDeferred<ChapterSnapshot>();
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      savePagesBlocksPatchMock
        .mockReturnValueOnce(first.promise)
        .mockResolvedValue(makeChapter("latest", "2026-01-01T00:00:05.000Z"));
      const { api, unmount } = renderHarness();
      act(() => api.current.updateText("first"));
      await act(async () => vi.advanceTimersByTimeAsync(400));
      expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
      act(() => api.current.updateText("pending"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
        first.reject(new Error("save failed"));
      });
      expect(error).toHaveBeenCalled();
      expect(api.current.getDirty()).toBe(true);
      if (next === "unmount") unmount();
      else act(() => api.current.updateText("latest"));
      await act(async () => vi.advanceTimersByTimeAsync(150));
      expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
      await act(async () => vi.advanceTimersByTimeAsync(250));
      if (next === "edit") {
        expect(savePagesBlocksPatchMock).toHaveBeenCalledTimes(2);
        expect(
          savePagesBlocksPatchMock.mock.calls[1][0].pages[0].blocks[0]
            .translatedText,
        ).toBe("latest");
        expect(api.current.getDirty()).toBe(false);
      } else expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
    },
  );

  it("does not postpone autosave when unrelated session state rerenders", async () => {
    vi.useFakeTimers();
    savePagesBlocksPatchMock.mockResolvedValue(
      makeChapter("stable timer draft", "2026-01-01T00:00:01.000Z"),
    );
    const { api } = renderHarness();

    act(() => {
      api.current.updateText("stable timer draft");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    act(() => {
      api.current.rerenderUnrelated();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });

    expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
  });

  it("does not postpone autosave for a same-chapter job snapshot refresh", async () => {
    vi.useFakeTimers();
    savePagesBlocksPatchMock.mockResolvedValue(
      makeChapter("stable timer draft", "2026-01-01T00:00:01.000Z"),
    );
    const { api } = renderHarness();

    act(() => {
      api.current.updateText("stable timer draft");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    act(() => {
      api.current.refreshSameChapter();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });

    expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
  });

  it("still debounces from the latest semantic edit", async () => {
    vi.useFakeTimers();
    savePagesBlocksPatchMock.mockResolvedValue(
      makeChapter("second edit", "2026-01-01T00:00:01.000Z"),
    );
    const { api } = renderHarness();

    act(() => {
      api.current.updateText("first edit");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    act(() => {
      api.current.updateText("second edit");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(savePagesBlocksPatchMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
  });

  it("keeps the persistence action boundary stable on unrelated root rerenders", () => {
    const chapter = makeChapter("base", "2026-01-01T00:00:00.000Z");
    const pagesIterator = vi.spyOn(chapter.pages, Symbol.iterator);
    const { api } = renderHarness(undefined, chapter);
    const initialPersistence = api.current.getPersistence();
    pagesIterator.mockClear();

    act(() => {
      api.current.rerenderUnrelated();
    });

    expect(api.current.getPersistence()).toBe(initialPersistence);
    expect(pagesIterator).not.toHaveBeenCalled();
  });

  it("deduplicates repeated autosave error notifications within the cooldown", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const onSaveError = vi.fn();
    savePagesBlocksPatchMock.mockRejectedValue(
      new Error("storage unavailable"),
    );
    const { api } = renderHarness(onSaveError);

    act(() => {
      api.current.updateText("first failing autosave");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(savePagesBlocksPatchMock).toHaveBeenCalledOnce();
    expect(onSaveError).toHaveBeenCalledWith("storage unavailable");

    act(() => {
      api.current.updateText("second failing autosave");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(savePagesBlocksPatchMock).toHaveBeenCalledTimes(2);
    expect(onSaveError).toHaveBeenCalledOnce();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5001);
    });
    act(() => {
      api.current.updateText("third failing autosave");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(savePagesBlocksPatchMock).toHaveBeenCalledTimes(3);
    expect(onSaveError).toHaveBeenCalledTimes(2);
  });
});

function renderHarness(
  onSaveError?: (message: string) => void,
  initialChapter = makeChapter("base", "2026-01-01T00:00:00.000Z"),
): {
  api: React.MutableRefObject<HarnessApi>;
  unmount: () => void;
} {
  const api = React.createRef<HarnessApi>();

  const { unmount } = render(
    React.createElement(ChapterPersistenceHarness, {
      initialChapter,
      onSaveError,
      onReady: (nextApi: HarnessApi) => {
        api.current = nextApi;
      },
    }),
  );

  if (!api.current) {
    throw new Error("Chapter persistence harness did not initialize.");
  }
  return {
    api: api as React.MutableRefObject<HarnessApi>,
    unmount,
  };
}

function ChapterPersistenceHarness({
  initialChapter,
  onSaveError,
  onReady,
}: {
  initialChapter: ChapterSnapshot;
  onSaveError?: (message: string) => void;
  onReady: (api: HarnessApi) => void;
}): React.JSX.Element | null {
  const [chapter, setChapterState] = useState<ChapterSnapshot | null>(
    initialChapter,
  );
  const [, setUnrelatedRevision] = useState(0);
  const currentChapterRef = useRef<ChapterSnapshot | null>(chapter);
  const setCurrentChapter = useCallback<
    React.Dispatch<React.SetStateAction<ChapterSnapshot | null>>
  >((value) => {
    setChapterState((previous) => {
      const next = typeof value === "function" ? value(previous) : value;
      currentChapterRef.current = next;
      return next;
    });
  }, []);
  const persistence = useChapterPersistence({
    currentChapter: chapter,
    currentChapterRef,
    onSaveError: (message) => onSaveError?.(message),
    setCurrentChapter,
  });

  const updateText = useCallback(
    (text: string) => {
      const chapter = currentChapterRef.current;
      if (!chapter) {
        return;
      }
      const next = updateChapterText(chapter, text);
      currentChapterRef.current = next;
      setChapterState(next);
      persistence.markDirty("page-1");
    },
    [persistence],
  );

  const updateTwoPages = useCallback(
    (firstText: string, secondText: string) => {
      const chapter = currentChapterRef.current;
      if (!chapter) {
        return;
      }
      const next = updateChapterTexts(
        chapter,
        new Map([
          ["page-1", firstText],
          ["page-2", secondText],
        ]),
      );
      currentChapterRef.current = next;
      setChapterState(next);
      persistence.markDirty("page-1");
      persistence.markDirty("page-2");
    },
    [persistence],
  );

  useEffect(() => {
    onReady({
      getChapter: () => currentChapterRef.current,
      getDirty: () => persistence.dirty,
      getPersistence: () => persistence,
      refreshSameChapter: (timing) => {
        const current = currentChapterRef.current;
        if (current) {
          const refreshed = { ...current };
          if (timing)
            refreshed.pages = current.pages.map((page, i) =>
              i ? page : { ...page, processingTiming: timing },
            );
          currentChapterRef.current = refreshed;
          setChapterState(refreshed);
        }
      },
      rerenderUnrelated: () => setUnrelatedRevision((revision) => revision + 1),
      saveNow: persistence.saveNow,
      updateText,
      updateTwoPages,
    });
  }, [
    onReady,
    persistence.dirty,
    persistence.saveNow,
    persistence.saveStatus,
    updateText,
    updateTwoPages,
  ]);

  return null;
}

function updateChapterText(
  chapter: ChapterSnapshot,
  text: string,
): ChapterSnapshot {
  return updateChapterTexts(chapter, new Map([["page-1", text]]));
}

function updateChapterTexts(
  chapter: ChapterSnapshot,
  textsByPageId: ReadonlyMap<string, string>,
): ChapterSnapshot {
  return {
    ...chapter,
    pages: chapter.pages.map((page) => {
      const text = textsByPageId.get(page.id);
      return text !== undefined
        ? {
            ...page,
            updatedAt: new Date().toISOString(),
            blocks: page.blocks.map((block) => ({
              ...block,
              translatedText: text,
            })),
          }
        : page;
    }),
  };
}

function createDeferred<T>(): Deferred<T> {
  let resolvePromise: Deferred<T>["resolve"] | undefined;
  let rejectPromise: Deferred<T>["reject"] | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  if (!resolvePromise || !rejectPromise) {
    throw new Error("Failed to initialize deferred promise.");
  }
  return {
    promise,
    reject: rejectPromise,
    resolve: resolvePromise,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function makeChapter(text: string, updatedAt: string): ChapterSnapshot {
  return makeChapterWithPageTexts(text, "base page two", updatedAt);
}

function makeChapterWithPageTexts(
  firstText: string,
  secondText: string,
  updatedAt: string,
): ChapterSnapshot {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    workId: "11111111-1111-4111-8111-111111111111",
    title: "1화",
    sourceKind: "images",
    status: "idle",
    pageOrder: ["page-1", "page-2"],
    pages: [
      makePage("page-1", firstText, updatedAt),
      makePage("page-2", secondText, updatedAt),
    ],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt,
  };
}

function makePage(id: string, text: string, updatedAt: string): MangaPage {
  return {
    id,
    name: `${id}.png`,
    imagePath: `${id}.png`,
    dataUrl: "",
    width: 1000,
    height: 1000,
    blocks: [makeBlock(text)],
    analysisStatus: "idle",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt,
  };
}

function firstTranslatedText(page: MangaPage): string | undefined {
  return page.blocks[0]?.translatedText;
}

function observeTranslatedTextReads(
  block: TranslationBlock,
  onRead: () => void,
): void {
  const translatedText = block.translatedText;
  Object.defineProperty(block, "translatedText", {
    configurable: true,
    enumerable: true,
    get: () => {
      onRead();
      return translatedText;
    },
  });
}

function makeBlock(text: string): TranslationBlock {
  return {
    id: "block-1",
    type: "nonsolid",
    bbox: { x: 100, y: 100, w: 200, h: 200 },
    sourceText: "source",
    translatedText: text,
    confidence: 1,
    sourceDirection: "horizontal",
    renderDirection: "horizontal",
    fontSizePx: 32,
    lineHeight: 1.2,
    textAlign: "center",
    textColor: "#ffffff",
    backgroundColor: "transparent",
    opacity: 1,
  };
}
