import { resolvePageBlockOrder } from "../src/shared/blockReadingOrder";
import { SOUND_EFFECT_REVIEW_CONTRACT_VERSION } from "../src/shared/soundEffectReview";
import { applyResolvedSoundEffectEntries } from "../src/main/libraryStore/librarySoundEffectMutations";
import { createPageRevision } from "../src/shared/pageRevision";
import { describe, expect, it, vi } from "vitest";
import {
  hashTranslationBlocks,
  hashStableValue,
} from "../src/shared/blockFingerprint";
import type {
  LibraryChapter,
  LibraryPageRecord,
} from "../src/shared/libraryTypes";
import type { SavePagesBlocksRequest } from "../src/shared/shareTypes";
import { createSavePagesBlocks } from "../src/main/library/libraryMutationFacade";
import {
  createSavePagesBlocksMutation,
  createSavePagesBlocksPatchMutation,
  type SavePagesBlocksMutationRuntime,
} from "../src/main/libraryStore/libraryPageBlockMutations";

// The service/transaction under test is real; Electron is only an external host boundary.
vi.mock("electron", () => ({ app: { isPackaged: false } }));

const BASE_TIME = "2026-01-01T00:00:00.000Z";
const SAVE_TIME = "2026-01-02T00:00:00.000Z";

describe("batch page block saves", () => {
  it("returns only saved pages while retaining the authoritative whole chapter status/order", async () => {
    const storage = createStorageRuntime(makeChapter());
    const result = await createSavePagesBlocksPatchMutation(storage.runtime)(
      makeRequest([updateFor("page-a", "changed")]),
    );
    expect(result.pages.map((page) => page.id)).toEqual(["page-a"]);
    expect(result.pages[0].blocks[0].translatedText).toBe("changed");
    expect(result.pageOrder).toEqual(storage.readStoredChapter().pageOrder);
    expect(result.status).toBe(storage.readStoredChapter().status);
    expect(storage.readStoredChapter().pages).toHaveLength(3);
    expect(storage.commitChapterAndWork).toHaveBeenCalledOnce();
  });
  it("keeps conflict checks before a partial save receipt", async () => {
    const chapter = makeChapter();
    const update = updateFor("page-a", "stale edit");
    chapter.pages[0].blocks[0].translatedText = "server edit";
    const storage = createStorageRuntime(chapter);
    await expect(
      createSavePagesBlocksPatchMutation(storage.runtime)(
        makeRequest([update]),
      ),
    ).rejects.toThrow(/다른 작업으로 갱신/);
    expect(storage.commitChapterAndWork).not.toHaveBeenCalled();
  });
  it("rejects a delayed save after only the server reading order changed", async () => {
    const chapter = makeChapter();
    const page = requirePage(chapter, "page-a");
    page.blocks = [makeBlock("one"), makeBlock("two")];
    const originalOrder = page.blocks.map((block) => block.id);
    page.blockOrder = [...originalOrder].reverse();
    page.updatedAt = SAVE_TIME;
    const storage = createStorageRuntime(chapter);
    const save = createSavePagesBlocksMutation(storage.runtime);
    await expect(
      save(
        makeRequest([
          {
            pageId: page.id,
            baseUpdatedAt: BASE_TIME,
            baseBlocksHash: hashTranslationBlocks(page.blocks),
            baseBlockOrderHash: hashStableValue(originalOrder),
            blocks: page.blocks,
            blockOrder: originalOrder,
          },
        ]),
      ),
    ).rejects.toThrow(/다른 작업으로 갱신/);
    expect(storage.commitChapterAndWork).not.toHaveBeenCalled();
  });

  it("accepts text edits across an image-only save without losing the new image", async () => {
    const chapter = makeChapter();
    const page = requirePage(chapter, "page-a");
    page.updatedAt = SAVE_TIME;
    page.inpaintedImagePath = "new-brush.png";
    const storage = createStorageRuntime(chapter);
    const saved = await createSavePagesBlocksMutation(storage.runtime)(
      makeRequest([
        {
          ...updateFor(page.id, "new text"),
          baseBlockOrderHash: hashStableValue(null),
        },
      ]),
    );
    expect(saved.pages[0]).toMatchObject({
      inpaintedImagePath: "new-brush.png",
      blocks: [expect.objectContaining({ translatedText: "new text" })],
    });
  });
  it("rejects a job acquiring the page before the remote save enters its transaction", async () => {
    const chapter = makeChapter();
    const page = chapter.pages[0];
    const revision = createPageRevision(page);
    page.analysisStatus = "running";
    const storage = createStorageRuntime(chapter);
    await expect(
      createSavePagesBlocksMutation(storage.runtime)(
        makeRequest([
          { ...updateFor("page-a", "remote edit"), expectedRevision: revision },
        ]),
      ),
    ).rejects.toThrow(/다른 작업으로 갱신/);
    expect(storage.commitChapterAndWork).not.toHaveBeenCalled();
  });

  it("rejects a simultaneous reading-order change even when blocks and timestamp match", async () => {
    const chapter = makeChapter();
    const page = chapter.pages[0];
    const oldOrder = hashStableValue(page.blockOrder ?? null);
    page.blockOrder = [page.blocks[0].id];
    const storage = createStorageRuntime(chapter);
    await expect(
      createSavePagesBlocksMutation(storage.runtime)(
        makeRequest([
          {
            ...updateFor("page-a", "remote edit"),
            expectedRevision: createPageRevision(page),
            baseBlockOrderHash: oldOrder,
          },
        ]),
      ),
    ).rejects.toThrow(/다른 작업으로 갱신/);
    expect(storage.commitChapterAndWork).not.toHaveBeenCalled();
  });

  it("rejects stale block contents even when the timestamp happens to be identical", async () => {
    const chapter = makeChapter();
    const update = updateFor("page-a", "remote edit");
    chapter.pages[0].blocks[0].translatedText = "simultaneous local edit";
    const before = structuredClone(chapter);
    const storage = createStorageRuntime(chapter);
    await expect(
      createSavePagesBlocksMutation(storage.runtime)(makeRequest([update])),
    ).rejects.toThrow(/다른 작업으로 갱신/);
    expect(storage.readStoredChapter()).toEqual(before);
    expect(storage.commitChapterAndWork).not.toHaveBeenCalled();
  });
  it("checks the full remote revision inside the same transaction boundary as ordinary saves", async () => {
    const chapter = makeChapter();
    const expectedRevision = createPageRevision(chapter.pages[0]);
    chapter.pages[0].inpaintMaskPath = "new-mask.png";
    const storage = createStorageRuntime(chapter);
    await expect(
      createSavePagesBlocksMutation(storage.runtime)(
        makeRequest([
          { ...updateFor("page-a", "remote edit"), expectedRevision },
        ]),
      ),
    ).rejects.toThrow(/다른 작업으로 갱신/);
    expect(storage.commitChapterAndWork).not.toHaveBeenCalled();
  });
  it("preserves mask/artwork fields and accepts an exact expected revision through the facade", async () => {
    const chapter = makeChapter();
    const page = chapter.pages[0];
    page.inpaintMaskPath = "mask.png";
    page.inpaintedImagePath = "clean.png";
    const storage = createStorageRuntime(chapter);
    const save = createSavePagesBlocks({
      runMutation: async (operation) => operation(),
      savePagesBlocks: createSavePagesBlocksMutation(storage.runtime),
    });
    const result = await save(
      makeRequest([
        {
          ...updateFor("page-a", "remote edit"),
          expectedRevision: createPageRevision(page),
        },
      ]),
    );
    expect(result.pages[0].inpaintMaskPath).toBe("mask.png");
    expect(result.pages[0].inpaintedImagePath).toBe("clean.png");
    expect(result.pages[0].imagePath).toBe(page.imagePath);
    expect(storage.commitChapterAndWork).toHaveBeenCalledOnce();
  });
  it("keeps legacy timestamp-only requests and unchanged-block timestamp drift compatible", async () => {
    const chapter = makeChapter();
    chapter.pages[0].updatedAt = SAVE_TIME;
    const storage = createStorageRuntime(chapter);
    const save = createSavePagesBlocksMutation(storage.runtime);
    await save(makeRequest([updateFor("page-a", "first edit")]));
    const page = storage.readStoredChapter().pages[0];
    await save(
      makeRequest([
        {
          pageId: page.id,
          baseUpdatedAt: page.updatedAt,
          blocks: [makeBlock("second edit")],
        },
      ]),
    );
    expect(storage.readStoredChapter().pages[0].blocks[0].translatedText).toBe(
      "second edit",
    );
  });

  it("applies multiple pages through one lock, read, write, and work touch", async () => {
    const storage = createStorageRuntime(makeChapter());
    let lockCalls = 0;
    const savePagesBlocks = createSavePagesBlocks({
      runMutation: async (operation) => {
        lockCalls += 1;
        return operation();
      },
      savePagesBlocks: createSavePagesBlocksMutation(storage.runtime),
    });

    const saved = await savePagesBlocks(
      makeRequest([
        updateFor("page-a", "첫 페이지 수정"),
        updateFor("page-b", "둘째 페이지 수정"),
      ]),
    );

    expect(lockCalls).toBe(1);
    expect(storage.findChapterLocation).toHaveBeenCalledOnce();
    expect(storage.readChapterFile).toHaveBeenCalledOnce();
    expect(storage.commitChapterAndWork).toHaveBeenCalledOnce();
    expect(saved.pages.map(firstTranslatedText)).toEqual([
      "첫 페이지 수정",
      "둘째 페이지 수정",
      "page-c original",
    ]);
    expect(saved.pages[0]?.updatedAt).toBe(SAVE_TIME);
    expect(saved.pages[1]?.updatedAt).toBe(SAVE_TIME);
    expect(saved.pages[2]?.updatedAt).toBe(BASE_TIME);
  });

  it("rejects a conflict on any page before writing any page", async () => {
    const chapter = makeChapter();
    const conflictedPage = requirePage(chapter, "page-b");
    conflictedPage.updatedAt = SAVE_TIME;
    conflictedPage.blocks = [makeBlock("server-side edit")];
    const before = structuredClone(chapter);
    const storage = createStorageRuntime(chapter);
    const savePagesBlocks = createSavePagesBlocksMutation(storage.runtime);

    await expect(
      savePagesBlocks(
        makeRequest([
          updateFor("page-a", "would otherwise save"),
          {
            ...updateFor("page-b", "stale renderer edit"),
            baseBlocksHash: hashTranslationBlocks([
              makeBlock("page-b original"),
            ]),
          },
        ]),
      ),
    ).rejects.toThrow(/다른 작업으로 갱신/);

    expect(storage.commitChapterAndWork).not.toHaveBeenCalled();
    expect(storage.readStoredChapter()).toEqual(before);
    expect(storage.logWarning).toHaveBeenCalledOnce();
  });

  it("keeps the stored chapter unchanged when the transactional chapter/work commit fails", async () => {
    const chapter = makeChapter();
    const before = structuredClone(chapter);
    const storage = createStorageRuntime(chapter);
    const failure = new Error("disk full");
    storage.commitChapterAndWork.mockRejectedValueOnce(failure);
    const savePagesBlocks = createSavePagesBlocksMutation(storage.runtime);

    await expect(
      savePagesBlocks(makeRequest([updateFor("page-a", "unsaved")])),
    ).rejects.toBe(failure);

    expect(storage.commitChapterAndWork).toHaveBeenCalledOnce();
    expect(storage.readStoredChapter()).toEqual(before);
  });

  it("marks a completed page pending when its source box changes", async () => {
    const chapter = makeChapter();
    const page = requirePage(chapter, "page-a");
    const block = { ...makeBlock("translated"), id: "stable-block" };
    page.blocks = [block];
    page.analysisStatus = "completed";
    page.translationCompletion = {
      workflow: "erase-original",
      status: "completed",
    };
    const storage = createStorageRuntime(chapter);
    const savePagesBlocks = createSavePagesBlocksMutation(storage.runtime);

    const saved = await savePagesBlocks(
      makeRequest([
        {
          pageId: page.id,
          baseUpdatedAt: BASE_TIME,
          baseBlocksHash: hashTranslationBlocks(page.blocks),
          blocks: [{ ...block, bbox: { ...block.bbox, x: 250 } }],
        },
      ]),
    );

    expect(saved.pages[0]?.translationCompletion).toEqual({
      workflow: "erase-original",
      status: "pending",
    });
  });
});

function createStorageRuntime(initialChapter: LibraryChapter) {
  let storedChapter = initialChapter;
  const findChapterLocation = vi.fn<
    SavePagesBlocksMutationRuntime["findChapterLocation"]
  >(async () => ({ workId: "work-a", chapterId: "chapter-a" }));
  const readChapterFile = vi.fn<
    SavePagesBlocksMutationRuntime["readChapterFile"]
  >(async () => storedChapter);
  const commitChapterAndWork = vi.fn<
    SavePagesBlocksMutationRuntime["commitChapterAndWork"]
  >(async (chapter) => {
    storedChapter = chapter;
  });
  const logWarning = vi.fn<SavePagesBlocksMutationRuntime["logWarning"]>();
  return {
    runtime: {
      findChapterLocation,
      logWarning,
      now: () => SAVE_TIME,
      readChapterFile,
      commitChapterAndWork,
    },
    findChapterLocation,
    logWarning,
    readChapterFile,
    readStoredChapter: () => storedChapter,
    commitChapterAndWork,
  };
}

function makeRequest(
  pages: SavePagesBlocksRequest["pages"],
): SavePagesBlocksRequest {
  return {
    chapterId: "chapter-a",
    dirtyVersion: 7,
    saveReason: "manual",
    pages,
  };
}

function updateFor(
  pageId: string,
  translatedText: string,
): SavePagesBlocksRequest["pages"][number] {
  return {
    pageId,
    baseUpdatedAt: BASE_TIME,
    baseBlocksHash: hashTranslationBlocks([makeBlock(`${pageId} original`)]),
    blocks: [makeBlock(translatedText)],
  };
}

function makeChapter(): LibraryChapter {
  const pages = ["page-a", "page-b", "page-c"].map(makePage);
  return {
    id: "chapter-a",
    workId: "work-a",
    title: "1화",
    sourceKind: "images",
    status: "idle",
    pageOrder: pages.map((page) => page.id),
    pages,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  };
}

function makePage(id: string): LibraryPageRecord {
  return {
    id,
    name: `${id}.png`,
    imagePath: `${id}.png`,
    width: 1000,
    height: 1000,
    blocks: [makeBlock(`${id} original`)],
    analysisStatus: "idle",
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  };
}

function makeBlock(
  translatedText: string,
): LibraryPageRecord["blocks"][number] {
  return {
    id: `block-${translatedText}`,
    type: "nonsolid",
    bbox: { x: 100, y: 100, w: 200, h: 200 },
    sourceText: "source",
    translatedText,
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

function requirePage(
  chapter: LibraryChapter,
  pageId: string,
): LibraryPageRecord {
  const page = chapter.pages.find((candidate) => candidate.id === pageId);
  if (!page) {
    throw new Error(`Expected page ${pageId}`);
  }
  return page;
}

function firstTranslatedText(page: LibraryPageRecord): string | undefined {
  return page.blocks[0]?.translatedText;
}

function reviewedPage() {
  const chapter = makeChapter();
  const page = chapter.pages[0];
  page.blocks = [makeBlock("left"), makeBlock("right")];
  page.blockOrder = page.blocks.map((b) => b.id).reverse();
  const effects = [100, 650].map((x, i) => ({
    ...makeBlock("sound-" + i),
    textRole: "sound" as const,
    bbox: { x, y: 500, w: 120, h: 120 },
  }));
  page.soundEffectReview = {
    contractVersion: SOUND_EFFECT_REVIEW_CONTRACT_VERSION,
    producer: "hayai-regions-v1",
    regions: effects.map((effect) => ({
      id: effect.id,
      bbox: effect.bbox,
      detectorConfidence: 1,
    })),
    regionOverrides: [],
    manualRegions: [],
    resolvedRegions: [],
  };
  const entries = effects.map((block) => ({ regionId: block.id, block }));
  return { chapter, page, entries, effects };
}

describe("saving the reading order after reviewing sound effects", () => {
  it("retains the user's prefix and the dynamic RTL/LTR tail through autosave, explicit reorder and undo", async () => {
    const { chapter, page, entries, effects } = reviewedPage();
    const pending = applyResolvedSoundEffectEntries(
      page,
      entries.slice(0, 1),
      BASE_TIME,
    );
    const reviewed = applyResolvedSoundEffectEntries(
      pending,
      entries.slice(1),
      BASE_TIME,
    );
    chapter.pages[0] = reviewed;
    const { runtime, readStoredChapter } = createStorageRuntime(chapter);
    const update = {
      pageId: page.id,
      blocks: reviewed.blocks,
      blockOrder: page.blockOrder,
    };
    const patch = await createSavePagesBlocksPatchMutation(runtime)(
      makeRequest([update]),
    );
    const saved = patch.pages[0];
    const prefix = page.blockOrder ?? [];
    expect(prefix).toEqual(["block-right", "block-left"]);
    expect(saved.blockOrder).toEqual(prefix);
    expect(saved.blocks).toEqual(reviewed.blocks);
    expect(saved.soundEffectReview).toEqual(reviewed.soundEffectReview);
    expect(resolvePageBlockOrder(saved, "rtl")).toEqual([
      ...prefix,
      effects[1].id,
      effects[0].id,
    ]);
    expect(resolvePageBlockOrder(saved, "ltr")).toEqual([
      ...prefix,
      effects[0].id,
      effects[1].id,
    ]);
    const save = createSavePagesBlocksMutation(runtime);
    const custom = [effects[0].id, prefix[0], effects[1].id, prefix[1]];
    await save(makeRequest([{ ...update, blockOrder: custom }]));
    expect(readStoredChapter().pages[0].blockOrder).toEqual(custom);
    const undo = await save(makeRequest([update]));
    expect(createPageRevision(undo.pages[0])).toBe(
      createPageRevision(reviewed),
    );
  });

  it("restores an empty explicit order for a reviewed split after adding another block", async () => {
    const { chapter, page, entries, effects } = reviewedPage();
    const reviewed = applyResolvedSoundEffectEntries(
      { ...page, blocks: [], blockOrder: [] },
      [{ ...entries[0], additionalBlocks: [effects[1]] }],
      BASE_TIME,
    );
    const added = makeBlock("added");
    const blocks = [...reviewed.blocks, added];
    chapter.pages[0] = {
      ...reviewed,
      blocks,
      blockOrder: blocks.map((b) => b.id),
    };
    const storage = createStorageRuntime(chapter);
    const restored = await createSavePagesBlocksMutation(storage.runtime)(
      makeRequest([
        {
          pageId: page.id,
          blocks: reviewed.blocks,
          blockOrder: [],
        },
      ]),
    );
    expect(restored.pages[0].blockOrder).toEqual([]);
    expect(resolvePageBlockOrder(restored.pages[0])).toEqual([
      effects[1].id,
      effects[0].id,
    ]);
    expect(createPageRevision(restored.pages[0])).toBe(
      createPageRevision(reviewed),
    );
  });

  it("keeps legacy repair for invalid, ordinary, mixed or unreviewed omissions and keeps implicit order implicit", async () => {
    const { chapter, page, entries, effects } = reviewedPage();
    const reviewed = applyResolvedSoundEffectEntries(page, entries, BASE_TIME);
    const prefix = page.blockOrder ?? [];
    const [a, b] = effects.map((e) => e.id);
    const saveOrder = async (
      current: LibraryPageRecord,
      blockOrder?: string[],
    ) => {
      chapter.pages[0] = current;
      const storage = createStorageRuntime(chapter);
      const saved = await createSavePagesBlocksMutation(storage.runtime)(
        makeRequest([
          {
            pageId: current.id,
            blocks: current.blocks,
            blockOrder,
          },
        ]),
      );
      return saved.pages[0].blockOrder;
    };
    expect(await saveOrder(reviewed)).toBeUndefined();
    const full = [...prefix, a, b];
    for (const order of [
      [...prefix, prefix[0]],
      [...prefix, "unknown"],
    ]) {
      expect(await saveOrder(reviewed, order)).toEqual(full);
    }
    expect(await saveOrder(reviewed, [prefix[0], b])).toEqual([
      prefix[0],
      b,
      prefix[1],
      a,
    ]);
    expect(
      await saveOrder({ ...reviewed, soundEffectReview: undefined }, prefix),
    ).toEqual(full);
    expect(
      await saveOrder(
        { ...reviewed, soundEffectReview: page.soundEffectReview },
        prefix,
      ),
    ).toEqual(full);
    const more = makeBlock("other");
    expect(
      await saveOrder(
        { ...reviewed, blocks: [...reviewed.blocks, more] },
        prefix,
      ),
    ).toEqual([...full, more.id]);
    const duplicate = { ...reviewed, blocks: [...reviewed.blocks, effects[1]] };
    expect(new Set(await saveOrder(duplicate, prefix))).toEqual(new Set(full));
  });
});
