import { assertRevisionLayoutPair } from "../src/main/inpainting/inpaintingRevisionHelpers";
import { existsSync, readFileSync } from "node:fs";
import { PNG } from "pngjs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  LibraryChapter,
  LibraryWork,
  MangaPage,
} from "../src/shared/libraryTypes";
import type { InpaintingMutationMaintenance } from "../src/main/libraryStore/libraryInpaintingMutations";
import {
  createPageRevision,
  createPageJobTargetSnapshot,
} from "../src/shared/pageRevision";

const tempDirs: string[] = [];

describe("InpaintingRevisionStore", () => {
  afterEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("saves a lettering bitmap, selected erasure and mask atomically and restores all three with one undo", async () => {
    const root = await createTempLibrary();
    const { afterA } = await seedLibrary(root);
    const { InpaintingRevisionStore, library } = await loadModules(root);
    const { createIdeogramEditorCommit } =
      await import("../src/main/jobs/ideogramEditorCommit");
    const { withIdeogramLettering } =
      await import("../src/shared/ideogramLettering");
    const { loadMaskArtifact } =
      await import("../src/main/inpainting/inpaintMaskArtifact");
    const history = new InpaintingRevisionStore();
    const openPage = async () =>
      firstPage(await library.openChapter(CHAPTER_A_ID));
    const before = await openPage();
    const image = new PNG({ width: 64, height: 96 });
    image.data.fill(255);
    const bytes = PNG.sync.write(image);
    await writeFile(before.imagePath, bytes);
    await writeFile(afterA, bytes);
    const block = before.blocks[0];
    const patch = new PNG({ width: 1, height: 1 });
    patch.data.set([31, 62, 93, 255]);
    const dataUrl =
      "data:image/png;base64," + PNG.sync.write(patch).toString("base64");
    const target = createPageJobTargetSnapshot(CHAPTER_A_ID, before);
    const approved = {
      target,
      patches: [
        {
          blockId: block.id,
          generatedLettering: withIdeogramLettering(block, dataUrl)
            .generatedLettering,
        },
      ],
    };
    const backgrounds = [{ rect: { x: 14, y: 13, w: 1, h: 1 }, dataUrl }];
    const commit = createIdeogramEditorCommit({
      openPage,
      history,
      save: library.updatePagesAfterInpainting,
    });
    const cancelled = vi
      .fn()
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {})
      .mockImplementation(() => {
        throw new Error("closed editor");
      });
    await expect(commit(approved, backgrounds, cancelled)).rejects.toThrow(
      "closed editor",
    );
    expect(createPageRevision(await openPage())).toBe(target.revision);
    const result = await commit(approved, backgrounds, () => {});
    const id = result.historyTransaction?.transactionId;
    if (!id) throw new Error("Expected transaction");
    const after = await openPage();
    expect(after.blocks).toEqual([
      { ...block, generatedLettering: approved.patches[0].generatedLettering },
    ]);
    if (!after.inpaintedImagePath || !after.inpaintMaskPath)
      throw new Error("Missing background");
    expect(after.inpaintedImagePath).not.toBe(afterA);
    const mask = await loadMaskArtifact(after.inpaintMaskPath, 64, 96);
    const at = 13 * 64 + 14;
    expect(mask.indexOf(1)).toBe(at);
    expect(mask.lastIndexOf(1)).toBe(at);
    const saved = PNG.sync.read(readFileSync(after.inpaintedImagePath));
    expect([...saved.data.subarray(at * 4, at * 4 + 4)]).toEqual([
      31, 62, 93, 255,
    ]);
    await expect(commit(approved, backgrounds, () => {})).rejects.toThrow(
      /페이지가 변경/,
    );
    await history.applyTransaction({ transactionId: id, direction: "undo" });
    expect(createPageRevision(await openPage())).toBe(target.revision);
    await history.applyTransaction({ transactionId: id, direction: "redo" });
    expect(createPageRevision(await openPage())).toBe(
      createPageRevision(after),
    );
    expect(readFileSync(before.imagePath)).toEqual(bytes);
    expect(readFileSync(afterA)).toEqual(bytes);
  });
  it("appends a text batch in one undo step and rejects stale replays", async () => {
    const root = await createTempLibrary();
    await seedLibrary(root);
    const { InpaintingRevisionStore, library } = await loadModules(root);
    const { recordRegionTranslationHistory } =
      await import("../src/main/jobs/translationRegionHistory");
    const store = new InpaintingRevisionStore();
    const read = async () => firstPage(await library.openChapter(CHAPTER_A_ID));
    const before = await read();
    const blocks = Array.from({ length: 9 }, (_, i) => ({
      ...before.blocks[0],
      id: crypto.randomUUID(),
      translatedText: "영역 " + (i + 1),
    }));
    const save = () =>
      library.appendAnalyzedPageBlocks(CHAPTER_A_ID, PAGE_A_ID, blocks, {
        expectedRevision: createPageRevision(before),
      });
    const after = firstPage(await save());
    expect(after.blocks).toHaveLength(before.blocks.length + 9);
    const history = recordRegionTranslationHistory(
      store,
      CHAPTER_A_ID,
      before,
      after,
    );
    if (!history) throw new Error("Missing region undo transaction");
    await expect(save()).rejects.toThrow(/페이지가 변경/);
    expect((await read()).blocks).toEqual(after.blocks);
    const { transactionId } = history;
    await store.applyTransaction({ transactionId, direction: "undo" });
    expect((await read()).blocks).toEqual(before.blocks);
    await store.applyTransaction({ transactionId, direction: "redo" });
    expect((await read()).blocks).toEqual(after.blocks);
  });
  it("undoes and redoes appended region blocks together with their background", async () => {
    const rootDir = await createTempLibrary();
    const paths = await seedLibrary(rootDir);
    const { InpaintingRevisionStore, library } = await loadModules(rootDir);
    const store = new InpaintingRevisionStore();
    const initial = firstPage(await library.openChapter(CHAPTER_A_ID));
    const before = { ...initial, inpaintedImagePath: paths.beforeA };
    await library.savePageBlocks({
      chapterId: CHAPTER_A_ID,
      pageId: PAGE_A_ID,
      blocks: [
        ...initial.blocks,
        {
          ...initial.blocks[0],
          id: "99999999-9999-4999-8999-999999999999",
          translatedText: "새 효과음",
        },
      ],
    });
    const after = firstPage(await library.openChapter(CHAPTER_A_ID));
    const transactionId = store.beginTransaction();
    store.addChange(transactionId, {
      chapterId: CHAPTER_A_ID,
      pageId: PAGE_A_ID,
      beforePath: before.inpaintedImagePath,
      afterPath: after.inpaintedImagePath,
      beforeRevision: createPageRevision(before),
      afterRevision: createPageRevision(after),
      beforeBlocks: before.blocks,
      afterBlocks: after.blocks,
    });
    await store.applyTransaction({ transactionId, direction: "undo" });
    const undone = firstPage(await library.openChapter(CHAPTER_A_ID));
    expect(undone.blocks).toEqual(before.blocks);
    expect(undone.inpaintedImagePath).toBe(paths.beforeA);
    await store.applyTransaction({ transactionId, direction: "redo" });
    const redone = firstPage(await library.openChapter(CHAPTER_A_ID));
    expect(redone.blocks).toEqual(after.blocks);
    expect(redone.inpaintedImagePath).toBe(paths.afterA);
  });
  it("undoes and redoes a multi-chapter transaction atomically", async () => {
    const rootDir = await createTempLibrary();
    const paths = await seedLibrary(rootDir);
    const { InpaintingRevisionStore, library } = await loadModules(rootDir);
    const store = new InpaintingRevisionStore();
    const transactionId = store.beginTransaction();
    store.addChange(transactionId, {
      chapterId: CHAPTER_A_ID,
      pageId: PAGE_A_ID,
      beforePath: paths.beforeA,
      afterPath: paths.afterA,
    });
    store.addChange(transactionId, {
      chapterId: CHAPTER_B_ID,
      pageId: PAGE_B_ID,
      beforePath: undefined,
      afterPath: paths.afterB,
    });

    const undone = await store.applyTransaction({
      transactionId,
      direction: "undo",
    });
    expect(undone.pagesChanged).toBe(2);
    expect(undone.invalidated).toBe(false);
    expect(undone.chapters.map((chapter) => chapter.id)).toEqual([
      CHAPTER_A_ID,
      CHAPTER_B_ID,
    ]);
    expect(
      firstPage(await library.openChapter(CHAPTER_A_ID)).inpaintedImagePath,
    ).toBe(paths.beforeA);
    expect(
      firstPage(await library.openChapter(CHAPTER_B_ID)).inpaintedImagePath,
    ).toBeUndefined();

    const redone = await store.applyTransaction({
      transactionId,
      direction: "redo",
    });
    expect(redone.pagesChanged).toBe(2);
    expect(redone.invalidated).toBe(false);
    expect(
      firstPage(await library.openChapter(CHAPTER_A_ID)).inpaintedImagePath,
    ).toBe(paths.afterA);
    expect(
      firstPage(await library.openChapter(CHAPTER_B_ID)).inpaintedImagePath,
    ).toBe(paths.afterB);
    expect(existsSync(paths.beforeA)).toBe(true);
    expect(existsSync(paths.afterA)).toBe(true);
    expect(existsSync(paths.afterB)).toBe(true);
  });

  it("rejects a preview redo when the page revision changed after preview", async () => {
    const rootDir = await createTempLibrary();
    const paths = await seedLibrary(rootDir);
    const { InpaintingRevisionStore, library } = await loadModules(rootDir);
    const store = new InpaintingRevisionStore();
    const afterPage = firstPage(await library.openChapter(CHAPTER_A_ID));
    const beforePage = {
      ...afterPage,
      inpaintedImagePath: paths.beforeA,
    };
    const transactionId = store.beginTransaction();
    store.addChange(transactionId, {
      chapterId: CHAPTER_A_ID,
      pageId: PAGE_A_ID,
      beforePath: paths.beforeA,
      afterPath: paths.afterA,
      beforeRevision: createPageRevision(beforePage),
      afterRevision: createPageRevision(afterPage),
    });

    await store.applyTransaction({ transactionId, direction: "undo" });
    const restored = firstPage(await library.openChapter(CHAPTER_A_ID));
    await library.savePageBlocks({
      chapterId: CHAPTER_A_ID,
      pageId: PAGE_A_ID,
      blocks: restored.blocks.map((block) => ({
        ...block,
        translatedText: "user edit after preview",
      })),
    });

    await expect(
      store.applyTransaction({ transactionId, direction: "redo" }),
    ).rejects.toThrow("미리보기 생성 후 변경");
    const current = firstPage(await library.openChapter(CHAPTER_A_ID));
    expect(current.inpaintedImagePath).toBe(paths.beforeA);
    expect(current.blocks[0]?.translatedText).toBe("user edit after preview");
  });

  it("undoes and redoes opt-in translated text with its layout state", async () => {
    const rootDir = await createTempLibrary();
    const paths = await seedLibrary(rootDir);
    const { InpaintingRevisionStore, library, mutationOperations } =
      await loadModules(rootDir);
    const { captureInpaintingLayoutStates } =
      await import("../src/main/inpainting/inpaintingLayoutState");
    const store = new InpaintingRevisionStore();
    const page = firstPage(await library.openChapter(CHAPTER_A_ID));
    const beforeLayout = captureInpaintingLayoutStates(page, ["seed-block"], {
      includeTranslatedText: true,
    });
    const beforeState = beforeLayout[0];
    if (!beforeState) {
      throw new Error("Expected a captured block layout.");
    }
    const afterLayout = [
      {
        ...beforeState,
        renderBbox: { x: 140, y: 160, w: 360, h: 300 },
        renderBboxSpace: "normalized_1000" as const,
        translatedText: "history generated translation",
      },
    ];
    await mutationOperations.updatePagesAfterInpaintingUnlocked(
      CHAPTER_A_ID,
      [page],
      {
        layoutPatches: [{ pageId: PAGE_A_ID, states: afterLayout }],
      },
    );
    const committed = firstPage(await library.openChapter(CHAPTER_A_ID));
    expect(committed.blocks[0]?.translatedText).toBe(
      "history generated translation",
    );
    expect(committed.blocks[0]?.renderBbox).toEqual(afterLayout[0]?.renderBbox);

    const transactionId = store.beginTransaction();
    store.addChange(transactionId, {
      chapterId: CHAPTER_A_ID,
      pageId: PAGE_A_ID,
      beforePath: paths.afterA,
      afterPath: paths.afterA,
      beforeLayout,
      afterLayout,
    });

    await store.applyTransaction({ transactionId, direction: "undo" });
    const undone = firstPage(await library.openChapter(CHAPTER_A_ID));
    expect(undone.blocks[0]?.translatedText).toBe("translated");
    expect(undone.blocks[0]?.renderBbox).toBeUndefined();

    await store.applyTransaction({ transactionId, direction: "redo" });
    const redone = firstPage(await library.openChapter(CHAPTER_A_ID));
    expect(redone.blocks[0]?.translatedText).toBe(
      "history generated translation",
    );
    expect(redone.blocks[0]?.renderBbox).toEqual(afterLayout[0]?.renderBbox);
  });

  it("undoes and redoes the image and bubble layout as one revision", async () => {
    const rootDir = await createTempLibrary();
    const paths = await seedLibrary(rootDir);
    const { InpaintingRevisionStore, library, mutationOperations } =
      await loadModules(rootDir);
    const { captureInpaintingLayoutStates } =
      await import("../src/main/inpainting/inpaintingLayoutState");
    const store = new InpaintingRevisionStore();
    const initialPage = firstPage(await library.openChapter(CHAPTER_A_ID));
    const originalBbox = initialPage.blocks[0]?.bbox;
    const beforeLayout = captureInpaintingLayoutStates(initialPage, [
      "seed-block",
    ]);
    const beforeState = beforeLayout[0];
    if (!beforeState) {
      throw new Error("Expected a captured block layout.");
    }
    const afterLayout = [
      {
        ...beforeState,
        renderBbox: { x: 120, y: 140, w: 400, h: 360 },
        renderBboxSpace: "normalized_1000" as const,
        bubbleLayout: {
          version: 1 as const,
          direction: "horizontal" as const,
          confidence: 0.94,
          insetRatio: 0.08,
          regions: [
            {
              spans: [
                {
                  blockStart: 0.1,
                  blockEnd: 0.9,
                  inlineStart: 0.12,
                  inlineEnd: 0.88,
                },
              ],
            },
          ],
        },
      },
    ];
    await mutationOperations.updatePagesAfterInpaintingUnlocked(
      CHAPTER_A_ID,
      [initialPage],
      {
        layoutPatches: [{ pageId: PAGE_A_ID, states: afterLayout }],
      },
    );
    const transactionId = store.beginTransaction();
    store.addChange(transactionId, {
      chapterId: CHAPTER_A_ID,
      pageId: PAGE_A_ID,
      beforePath: paths.beforeA,
      afterPath: paths.afterA,
      beforeLayout,
      afterLayout,
    });

    await store.applyTransaction({ transactionId, direction: "undo" });
    const undone = firstPage(await library.openChapter(CHAPTER_A_ID));
    expect(undone.inpaintedImagePath).toBe(paths.beforeA);
    expect(undone.blocks[0]?.bbox).toEqual(originalBbox);
    expect(undone.blocks[0]?.renderBbox).toBeUndefined();
    expect(undone.blocks[0]?.bubbleLayout).toBeUndefined();

    await store.applyTransaction({ transactionId, direction: "redo" });
    const redone = firstPage(await library.openChapter(CHAPTER_A_ID));
    expect(redone.inpaintedImagePath).toBe(paths.afterA);
    expect(redone.blocks[0]?.bbox).toEqual(originalBbox);
    expect(redone.blocks[0]?.renderBbox).toEqual(afterLayout[0]?.renderBbox);
    expect(redone.blocks[0]?.bubbleLayout).toEqual(
      afterLayout[0]?.bubbleLayout,
    );
  });

  it("replays a layout-only revision while keeping the image path unchanged", async () => {
    const rootDir = await createTempLibrary();
    const paths = await seedLibrary(rootDir);
    const { InpaintingRevisionStore, library, mutationOperations } =
      await loadModules(rootDir);
    const { captureInpaintingLayoutStates } =
      await import("../src/main/inpainting/inpaintingLayoutState");
    const store = new InpaintingRevisionStore();
    const page = firstPage(await library.openChapter(CHAPTER_A_ID));
    const beforeLayout = captureInpaintingLayoutStates(page, ["seed-block"]);
    const beforeState = beforeLayout[0];
    if (!beforeState) {
      throw new Error("Expected a captured block layout.");
    }
    const afterLayout = [
      {
        ...beforeState,
        renderBbox: { x: 160, y: 180, w: 320, h: 280 },
        renderBboxSpace: "normalized_1000" as const,
        bubbleLayout: {
          version: 1 as const,
          direction: "horizontal" as const,
          confidence: 1,
          origin: "manual" as const,
          modelId: "manual-shape-v1",
          insetRatio: 0.05,
          regions: [
            {
              spans: [
                {
                  blockStart: 0.05,
                  blockEnd: 0.95,
                  inlineStart: 0.1,
                  inlineEnd: 0.9,
                },
              ],
            },
          ],
        },
      },
    ];
    await mutationOperations.updatePagesAfterInpaintingUnlocked(
      CHAPTER_A_ID,
      [page],
      {
        layoutPatches: [{ pageId: PAGE_A_ID, states: afterLayout }],
      },
    );
    const transactionId = store.beginTransaction();
    expect(
      store.addChange(transactionId, {
        chapterId: CHAPTER_A_ID,
        pageId: PAGE_A_ID,
        beforePath: paths.afterA,
        afterPath: paths.afterA,
        beforeLayout,
        afterLayout,
      }),
    ).toBe(true);

    await store.applyTransaction({ transactionId, direction: "undo" });
    let replayed = firstPage(await library.openChapter(CHAPTER_A_ID));
    expect(replayed.inpaintedImagePath).toBe(paths.afterA);
    expect(replayed.blocks[0]?.renderBbox).toBeUndefined();
    expect(replayed.blocks[0]?.bubbleLayout).toBeUndefined();

    await store.applyTransaction({ transactionId, direction: "redo" });
    replayed = firstPage(await library.openChapter(CHAPTER_A_ID));
    expect(replayed.inpaintedImagePath).toBe(paths.afterA);
    expect(replayed.blocks[0]?.renderBbox).toEqual(afterLayout[0]?.renderBbox);
    expect(replayed.blocks[0]?.bubbleLayout).toEqual(
      afterLayout[0]?.bubbleLayout,
    );
  });

  it("refuses to overwrite a newer manual render layout during undo", async () => {
    const rootDir = await createTempLibrary();
    const paths = await seedLibrary(rootDir);
    const { InpaintingRevisionStore, library, mutationOperations } =
      await loadModules(rootDir);
    const { captureInpaintingLayoutStates } =
      await import("../src/main/inpainting/inpaintingLayoutState");
    const store = new InpaintingRevisionStore();
    const page = firstPage(await library.openChapter(CHAPTER_A_ID));
    const beforeLayout = captureInpaintingLayoutStates(page, ["seed-block"]);
    const beforeState = beforeLayout[0];
    if (!beforeState) {
      throw new Error("Expected a captured block layout.");
    }
    const afterLayout = [
      {
        ...beforeState,
        renderBbox: { x: 120, y: 120, w: 300, h: 300 },
        renderBboxSpace: "normalized_1000" as const,
      },
    ];
    await mutationOperations.updatePagesAfterInpaintingUnlocked(
      CHAPTER_A_ID,
      [page],
      {
        layoutPatches: [{ pageId: PAGE_A_ID, states: afterLayout }],
      },
    );
    const transactionId = store.beginTransaction();
    store.addChange(transactionId, {
      chapterId: CHAPTER_A_ID,
      pageId: PAGE_A_ID,
      beforePath: paths.beforeA,
      afterPath: paths.afterA,
      beforeLayout,
      afterLayout,
    });
    const current = firstPage(await library.openChapter(CHAPTER_A_ID));
    const generatedState = afterLayout[0];
    if (!generatedState) {
      throw new Error("Expected a generated block layout.");
    }
    await mutationOperations.updatePagesAfterInpaintingUnlocked(
      CHAPTER_A_ID,
      [current],
      {
        layoutPatches: [
          {
            pageId: PAGE_A_ID,
            states: [
              {
                ...generatedState,
                renderBbox: { x: 200, y: 200, w: 250, h: 250 },
              },
            ],
          },
        ],
      },
    );

    await expect(
      store.applyTransaction({ transactionId, direction: "undo" }),
    ).rejects.toThrow(/텍스트 배치가 다른 작업/);
    const preserved = firstPage(await library.openChapter(CHAPTER_A_ID));
    expect(preserved.inpaintedImagePath).toBe(paths.afterA);
    expect(preserved.blocks[0]?.renderBbox).toEqual({
      x: 200,
      y: 200,
      w: 250,
      h: 250,
    });
    expect(store.getReference(transactionId)).toEqual(
      expect.objectContaining({ transactionId, targets: expect.any(Array) }),
    );
  });

  it("rejects a stale postprocess patch at the chapter commit point", async () => {
    const rootDir = await createTempLibrary();
    const paths = await seedLibrary(rootDir);
    const { library, mutationOperations } = await loadModules(rootDir);
    const { captureInpaintingLayoutStates } =
      await import("../src/main/inpainting/inpaintingLayoutState");
    const original = firstPage(await library.openChapter(CHAPTER_A_ID));
    const expectedStates = captureInpaintingLayoutStates(original, [
      "seed-block",
    ]);
    const expectedState = expectedStates[0];
    if (!expectedState) {
      throw new Error("Expected a captured block layout.");
    }
    const manualStates = [
      {
        ...expectedState,
        renderBbox: { x: 220, y: 220, w: 260, h: 260 },
        renderBboxSpace: "normalized_1000" as const,
      },
    ];
    await mutationOperations.updatePagesAfterInpaintingUnlocked(
      CHAPTER_A_ID,
      [original],
      {
        layoutPatches: [{ pageId: PAGE_A_ID, states: manualStates }],
      },
    );

    await expect(
      mutationOperations.updatePagesAfterInpaintingUnlocked(
        CHAPTER_A_ID,
        [{ ...original, inpaintedImagePath: paths.otherA }],
        {
          layoutPatches: [
            {
              pageId: PAGE_A_ID,
              expectedStates,
              states: [
                {
                  ...expectedState,
                  renderBbox: { x: 100, y: 100, w: 400, h: 400 },
                  renderBboxSpace: "normalized_1000",
                },
              ],
            },
          ],
        },
      ),
    ).rejects.toThrow(/다른 작업으로 변경/);
    const preserved = firstPage(await library.openChapter(CHAPTER_A_ID));
    expect(preserved.inpaintedImagePath).toBe(paths.afterA);
    expect(preserved.blocks[0]?.renderBbox).toEqual(
      manualStates[0]?.renderBbox,
    );
    expect(preserved.blocks[0]?.bbox).toEqual(original.blocks[0]?.bbox);
  });

  it("rejects a stale transaction without moving or deleting it", async () => {
    const rootDir = await createTempLibrary();
    const paths = await seedLibrary(rootDir);
    const { InpaintingRevisionStore, library } = await loadModules(rootDir);
    const store = new InpaintingRevisionStore();
    const transactionId = store.beginTransaction();
    store.addChange(transactionId, {
      chapterId: CHAPTER_A_ID,
      pageId: PAGE_A_ID,
      beforePath: paths.beforeA,
      afterPath: paths.afterA,
    });
    await library.setPageInpaintingResult(
      CHAPTER_A_ID,
      PAGE_A_ID,
      paths.otherA,
      {
        retainedInpaintedArtifactPaths: store.getRetainedArtifactPaths(
          CHAPTER_A_ID,
          [paths.otherA],
        ),
      },
    );

    await expect(
      store.applyTransaction({ transactionId, direction: "undo" }),
    ).rejects.toThrow(/다른 작업/);
    expect(store.getReference(transactionId)).toEqual(
      expect.objectContaining({ transactionId, targets: expect.any(Array) }),
    );
    expect(
      firstPage(await library.openChapter(CHAPTER_A_ID)).inpaintedImagePath,
    ).toBe(paths.otherA);

    await library.setPageInpaintingResult(
      CHAPTER_A_ID,
      PAGE_A_ID,
      paths.afterA,
      {
        retainedInpaintedArtifactPaths:
          store.getRetainedArtifactPaths(CHAPTER_A_ID),
      },
    );
    await store.applyTransaction({ transactionId, direction: "undo" });
    expect(
      firstPage(await library.openChapter(CHAPTER_A_ID)).inpaintedImagePath,
    ).toBe(paths.beforeA);
  });

  it("garbage-collects released artifacts while preserving the live image", async () => {
    const rootDir = await createTempLibrary();
    const paths = await seedLibrary(rootDir);
    const { InpaintingRevisionStore } = await loadModules(rootDir);
    const store = new InpaintingRevisionStore();
    const transactionId = store.beginTransaction();
    store.addChange(transactionId, {
      chapterId: CHAPTER_A_ID,
      pageId: PAGE_A_ID,
      beforePath: paths.beforeA,
      afterPath: paths.afterA,
    });

    expect(
      await store.releaseTransactions([transactionId, transactionId]),
    ).toBe(1);
    expect(existsSync(paths.afterA)).toBe(true);
    expect(existsSync(paths.beforeA)).toBe(false);
    expect(store.getReference(transactionId)).toBeUndefined();
  });

  it.each(["releaseTransactions", "releaseAll"] as const)(
    "serializes %s behind an active apply before garbage collection",
    async (releaseMethod) => {
      const rootDir = await createTempLibrary();
      const paths = await seedLibrary(rootDir);
      const applyGate = createVoidDeferred();
      let mutationCount = 0;
      let cleanupCount = 0;
      const { InpaintingRevisionStore, library, revisionRepository } =
        await loadModules(rootDir);
      const repository = {
        ...revisionRepository,
        runArtifactCleanup: async <T>(operation: () => Promise<T>) => {
          cleanupCount += 1;
          if (!revisionRepository.runArtifactCleanup)
            throw new Error("Missing artifact cleanup port");
          return revisionRepository.runArtifactCleanup(operation);
        },
        runMutation: async <T>(operation: () => Promise<T>) => {
          mutationCount += 1;
          if (mutationCount === 1) {
            await applyGate.promise;
          }
          return operation();
        },
      };

      try {
        const store = new InpaintingRevisionStore(repository);
        const transactionId = store.beginTransaction();
        store.addChange(transactionId, {
          chapterId: CHAPTER_A_ID,
          pageId: PAGE_A_ID,
          beforePath: paths.beforeA,
          afterPath: paths.afterA,
        });

        const applying = store.applyTransaction({
          transactionId,
          direction: "undo",
        });
        await vi.waitFor(() => expect(mutationCount).toBe(1));
        const releasing =
          releaseMethod === "releaseAll"
            ? store.releaseAll()
            : store.releaseTransactions([transactionId]);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));

        expect(mutationCount).toBe(1);
        expect(cleanupCount).toBe(0);
        expect(store.getReference(transactionId)).toEqual(
          expect.objectContaining({
            transactionId,
            targets: expect.any(Array),
          }),
        );
        expect(existsSync(paths.beforeA)).toBe(true);

        applyGate.resolve();
        const [applied, released] = await Promise.all([applying, releasing]);
        expect(applied.invalidated).toBe(false);
        expect(released).toBe(1);
        expect(mutationCount).toBe(1);
        expect(cleanupCount).toBe(1);
        expect(
          firstPage(await library.openChapter(CHAPTER_A_ID)).inpaintedImagePath,
        ).toBe(paths.beforeA);
        expect(existsSync(paths.beforeA)).toBe(true);
        expect(existsSync(paths.afterA)).toBe(false);
      } finally {
        applyGate.resolve();
      }
    },
  );

  it("retains history across automatic image commits until every owner releases it", async () => {
    const rootDir = await createTempLibrary();
    const paths = await seedLibrary(rootDir);
    const { InpaintingRevisionStore, library } = await loadModules(rootDir);
    const first = new InpaintingRevisionStore();
    const second = new InpaintingRevisionStore();
    const change = {
      chapterId: CHAPTER_A_ID,
      pageId: PAGE_A_ID,
      beforePath: paths.beforeA,
      afterPath: paths.afterA,
    };
    const one = first.beginTransaction();
    const two = second.beginTransaction();
    first.addChange(one, change);
    second.addChange(two, change);
    const page = firstPage(await library.openChapter(CHAPTER_A_ID));
    await library.updatePagesAfterInpainting(CHAPTER_A_ID, [
      { ...page, inpaintedImagePath: paths.otherA },
    ]);
    expect(existsSync(paths.beforeA)).toBe(true);
    expect(existsSync(paths.afterA)).toBe(true);
    await first.releaseAll();
    expect(existsSync(paths.afterA)).toBe(true);
    await second.removeChange(two, CHAPTER_A_ID, PAGE_A_ID);
    second.discardIfEmpty(two);
    expect(existsSync(paths.beforeA)).toBe(false);
    expect(existsSync(paths.afterA)).toBe(false);
    expect(existsSync(paths.otherA)).toBe(true);
  });

  it("keeps a committed image revision when post-commit cleanup fails", async () => {
    const rootDir = await createTempLibrary();
    const paths = await seedLibrary(rootDir);
    const removeArtifacts = vi.fn().mockRejectedValue(new Error("locked"));
    const warn = vi.fn();
    const { InpaintingRevisionStore, library, mutationOperations } =
      await loadModules(rootDir, {
        removeUnreferencedArtifacts: removeArtifacts,
        warn,
      });
    const store = new InpaintingRevisionStore();
    const chapter = await library.openChapter(CHAPTER_A_ID);
    const page = firstPage(chapter);
    const transactionId = store.beginTransaction();
    store.addChange(transactionId, {
      chapterId: CHAPTER_A_ID,
      pageId: PAGE_A_ID,
      beforePath: page.inpaintedImagePath,
      afterPath: paths.otherA,
    });

    const saved = await mutationOperations.updatePagesAfterInpaintingUnlocked(
      CHAPTER_A_ID,
      [{ ...page, inpaintedImagePath: paths.otherA }],
      {
        retainedInpaintedArtifactPaths:
          store.getRetainedArtifactPaths(CHAPTER_A_ID),
      },
    );

    expect(firstPage(saved).inpaintedImagePath).toBe(paths.otherA);
    expect(store.getReference(transactionId)).toEqual(
      expect.objectContaining({ transactionId, targets: expect.any(Array) }),
    );
    expect(
      firstPage(await library.openChapter(CHAPTER_A_ID)).inpaintedImagePath,
    ).toBe(paths.otherA);
    expect(removeArtifacts).toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "Failed to clean artifacts after committing inpainting paths",
      expect.objectContaining({ chapterId: CHAPTER_A_ID }),
    );
  });
});

const WORK_ID = "11111111-1111-4111-8111-111111111111";
const CHAPTER_A_ID = "22222222-2222-4222-8222-222222222222";
const CHAPTER_B_ID = "33333333-3333-4333-8333-333333333333";
const PAGE_A_ID = "44444444-4444-4444-8444-444444444444";
const PAGE_B_ID = "55555555-5555-4555-8555-555555555555";

async function createTempLibrary(): Promise<string> {
  const rootDir = await mkdtemp(join(tmpdir(), "manga-inpainting-revisions-"));
  tempDirs.push(rootDir);
  return rootDir;
}

async function loadModules(
  rootDir: string,
  maintenance?: InpaintingMutationMaintenance,
) {
  await mockAppPaths(rootDir);
  const [
    { InpaintingRevisionStore },
    library,
    { libraryInpaintingRevisionRepository: revisionRepository },
    {
      createInpaintingMutationOperations,
      setPageInpaintingResultUnlocked,
      updatePagesAfterInpaintingUnlocked,
    },
  ] = await Promise.all([
    import("../src/main/inpainting/inpaintingRevisionStore"),
    import("../src/main/library"),
    import("../src/main/inpainting/inpaintingRevisionRepository"),
    import("../src/main/libraryStore/libraryInpaintingMutations"),
  ]);
  return {
    InpaintingRevisionStore,
    library,
    revisionRepository,
    mutationOperations: maintenance
      ? createInpaintingMutationOperations(maintenance)
      : {
          updatePagesAfterInpaintingUnlocked,
          setPageInpaintingResultUnlocked,
        },
  };
}

async function mockAppPaths(rootDir: string): Promise<void> {
  vi.resetModules();
  vi.doMock("electron", () => ({
    app: { isPackaged: false },
    nativeImage: {
      createFromPath: (path: string) => ({
        isEmpty: () => false,
        getSize: () => ({ width: 64, height: 96 }),
        toPNG: () => readFileSync(path),
        toBitmap: () => PNG.sync.read(readFileSync(path)).data,
      }),
    },
  }));
  vi.doMock("../src/main/appPaths", () => ({
    getAppPaths: () => ({
      isPackaged: false,
      repoRoot: rootDir,
      executableDir: rootDir,
      resourcesDir: rootDir,
      dataRoot: rootDir,
      settingsPath: join(rootDir, "settings.json"),
      libraryDir: rootDir,
      logsDir: join(rootDir, "logs"),
      logFile: join(rootDir, "logs", "app.log"),
      runtimeDir: join(rootDir, "runtime"),
      toolsDir: join(rootDir, "tools"),
      llamaRuntimeDir: join(rootDir, "tools", "llama"),
      llamaServerPath: join(rootDir, "tools", "llama", "llama-server.exe"),
    }),
  }));
  // Resolve the queued mock before concurrent imports traverse its dependents.
  expect((await import("../src/main/appPaths")).getAppPaths().libraryDir).toBe(
    rootDir,
  );
}

async function seedLibrary(rootDir: string) {
  const work: LibraryWork = {
    id: WORK_ID,
    title: "원본 작품",
    chapterOrder: [CHAPTER_A_ID, CHAPTER_B_ID],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  await writeJson(join(rootDir, "index.json"), { workOrder: [WORK_ID] });
  await writeJson(join(rootDir, "works", WORK_ID, "work.json"), work);

  const beforeA = await seedImage(rootDir, CHAPTER_A_ID, "a-before.png");
  const afterA = await seedImage(rootDir, CHAPTER_A_ID, "a-after.png");
  const otherA = await seedImage(rootDir, CHAPTER_A_ID, "a-other.png");
  const afterB = await seedImage(rootDir, CHAPTER_B_ID, "b-after.png");
  await seedChapter(rootDir, CHAPTER_A_ID, PAGE_A_ID, afterA);
  await seedChapter(rootDir, CHAPTER_B_ID, PAGE_B_ID, afterB);
  return { beforeA, afterA, otherA, afterB };
}

async function seedChapter(
  rootDir: string,
  chapterId: string,
  pageId: string,
  inpaintedImagePath: string,
): Promise<void> {
  const pagesDir = join(
    rootDir,
    "works",
    WORK_ID,
    "chapters",
    chapterId,
    "pages",
  );
  await mkdir(pagesDir, { recursive: true });
  const imagePath = join(pagesDir, `${pageId}.png`);
  await writeFile(imagePath, "source");
  const chapter: LibraryChapter = {
    id: chapterId,
    workId: WORK_ID,
    title: chapterId,
    sourceKind: "images",
    status: "completed",
    pageOrder: [pageId],
    pages: [
      {
        id: pageId,
        name: `${pageId}.png`,
        imagePath,
        inpaintedImagePath,
        width: 64,
        height: 96,
        blocks: [
          {
            id: "seed-block",
            type: "nonsolid",
            bbox: { x: 100, y: 100, w: 500, h: 400 },
            sourceText: "source",
            translatedText: "translated",
            confidence: 1,
            sourceDirection: "horizontal",
            renderDirection: "horizontal",
            fontSizePx: 16,
            lineHeight: 1.2,
            textAlign: "center",
            textColor: "#000000",
            backgroundColor: "#ffffff",
            opacity: 1,
          },
        ],
        analysisStatus: "completed",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  await writeJson(
    join(rootDir, "works", WORK_ID, "chapters", chapterId, "chapter.json"),
    chapter,
  );
}

async function seedImage(
  rootDir: string,
  chapterId: string,
  fileName: string,
): Promise<string> {
  const imagePath = join(
    rootDir,
    "works",
    WORK_ID,
    "chapters",
    chapterId,
    "inpainted",
    fileName,
  );
  await mkdir(dirname(imagePath), { recursive: true });
  await writeFile(imagePath, fileName);
  return imagePath;
}

function firstPage(chapter: { pages: MangaPage[] }): MangaPage {
  const page = chapter.pages[0];
  if (!page) {
    throw new Error("Expected a page");
  }
  return page;
}

function createVoidDeferred(): {
  promise: Promise<void>;
  resolve: () => void;
} {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function writeJson(filePath: string, payload: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

it("rejects incomplete region history before it can enter the undo store", () => {
  expect(() =>
    assertRevisionLayoutPair({
      chapterId: "chapter",
      pageId: "page",
      beforeBlocks: [],
    }),
  ).toThrow("블록과 revision");
  expect(() =>
    assertRevisionLayoutPair({
      chapterId: "chapter",
      pageId: "page",
      beforeBlocks: [],
      afterBlocks: [],
    }),
  ).toThrow("블록과 revision");
});
