import { describe, expect, it, vi } from "vitest";
import { createSaveSoundEffectText } from "../src/main/library/soundEffectTextFacade";
import { installLinkedWorkspaceSaveNotifier } from "../src/main/linkedWorkspace/linkedWorkspaceNotifications";
import { SaveSoundEffectTextRequestSchema } from "../src/shared/ipcSoundEffectReviewSchemas";
import {
  applyResolvedSoundEffectEntries,
  createPrepareSoundEffectTranslationMutation,
  type PrepareSoundEffectTranslationRuntime,
} from "../src/main/libraryStore/librarySoundEffectMutations";
import type { LibraryChapter } from "../src/shared/libraryTypes";
import { createSoundEffectReviewPageRevision } from "../src/shared/pageRevision";
import { resolveEffectiveSoundEffectReviewRegions } from "../src/shared/soundEffectReview";
import { createRestoreSoundEffectReviewMutation } from "../src/main/libraryStore/librarySoundEffectRestore";
import {
  buildPrepareRequest,
  createSoundEffectDraftPages,
} from "../src/renderer/src/components/soundEffectTranslationDraft";
import { summarizeSoundEffectReviewChapter } from "../src/renderer/src/lib/soundEffectReviewRegions";
import {
  countChapterPendingSoundEffectRegions,
  resolveStoredSoundEffectTargets,
} from "../src/main/jobs/soundEffectTranslationTargets";
import {
  PrepareSoundEffectTranslationRequestSchema,
  RestoreSoundEffectReviewRequestSchema,
} from "../src/shared/ipcSoundEffectReviewSchemas";

describe("restore excluded sound-effect candidates", () => {
  it("persists restored decisions across reopening while retaining reviewed geometry and resolved candidates", async () => {
    const chapter = makeChapter();
    const first = chapter.pages[0];
    const review = requireReview(first);
    review.dismissedRegionIds = ["FX001", "FX002"];
    review.regionOverrides = [
      {
        regionId: "FX001",
        bbox: { x: 80, y: 90, w: 100, h: 110 },
        updatedAt: SAVE_TIME,
      },
    ];
    review.manualRegions = [
      {
        id: "manual-kept",
        bbox: { x: 400, y: 0, w: 50, h: 50 },
        detectorConfidence: 1,
        createdAt: SAVE_TIME,
      },
    ];
    review.resolvedRegions = [
      { regionId: "FX002", blockId: "translated", resolvedAt: SAVE_TIME },
    ];
    first.inpaintedImagePath = "C:/qa/kept.png";
    const storage = createStorageRuntime(chapter);
    const restore = createRestoreSoundEffectReviewMutation(storage.runtime);
    const request = {
      chapterId: chapter.id,
      pages: [
        {
          pageId: first.id,
          pageRevision: createSoundEffectReviewPageRevision(first),
          regionIds: ["FX001"],
        },
      ],
    };
    expect(
      RestoreSoundEffectReviewRequestSchema.safeParse(request).success,
    ).toBe(true);
    // The open review still refers to the page before auto-export.
    first.inpaintMaskPath = "C:/qa/derived.png";
    first.maskProvenance = "derived-diff";
    const result = await restore(request);
    expect(result.pages[0]?.soundEffectReview).toEqual({
      ...review,
      dismissedRegionIds: ["FX002"],
    });
    expect(storage.readStoredChapter().pages[0]).toEqual({
      ...first,
      soundEffectReview: result.pages[0]?.soundEffectReview,
      updatedAt: SAVE_TIME,
    });
    expect(storage.readStoredChapter().pages[1]).toEqual(chapter.pages[1]);
    expect(storage.commitChapterAndWork).toHaveBeenCalledOnce();
    await expect(restore(request)).rejects.toThrow(/변경되었습니다/);
    expect(storage.commitChapterAndWork).toHaveBeenCalledOnce();
  });

  it.each([
    "unknown",
    "resolved",
    "not-dismissed",
    "stale",
    "missing-page",
    "missing-review",
  ])("rejects %s targets without writing any page", async (kind) => {
    const chapter = makeChapter();
    chapter.pages.forEach((page) => {
      const review = requireReview(page);
      review.dismissedRegionIds = review.regions.map((region) => region.id);
    });
    const second = chapter.pages[1];
    if (kind === "resolved")
      requireReview(second).resolvedRegions = [
        { regionId: "FX003", blockId: "kept", resolvedAt: SAVE_TIME },
      ];
    if (kind === "not-dismissed") requireReview(second).dismissedRegionIds = [];
    if (kind === "missing-review") second.soundEffectReview = undefined;
    const storage = createStorageRuntime(chapter);
    const request = {
      chapterId: chapter.id,
      pages: chapter.pages.map((page) => ({
        pageId: page.id,
        pageRevision: createSoundEffectReviewPageRevision(page),
        regionIds: [page === second ? "FX003" : "FX001"],
      })),
    };
    if (kind === "unknown") request.pages[1].regionIds = ["unknown"];
    if (kind === "stale")
      request.pages[1].pageRevision = "page-v1:0000000000000000";
    if (kind === "missing-page") request.pages[1].pageId = "missing";
    await expect(
      createRestoreSoundEffectReviewMutation(storage.runtime)(request),
    ).rejects.toThrow();
    expect(storage.commitChapterAndWork).not.toHaveBeenCalled();
    expect(storage.readStoredChapter()).toEqual(chapter);
  });

  it("clears the last dismissal and propagates storage failures", async () => {
    const chapter = makeChapter();
    const page = chapter.pages[0];
    requireReview(page).dismissedRegionIds = ["FX001"];
    const storage = createStorageRuntime(chapter);
    const restore = createRestoreSoundEffectReviewMutation(storage.runtime);
    const request = {
      chapterId: chapter.id,
      pages: [
        {
          pageId: page.id,
          pageRevision: createSoundEffectReviewPageRevision(page),
          regionIds: ["FX001"],
        },
      ],
    };
    storage.commitChapterAndWork.mockRejectedValueOnce(new Error("disk full"));
    await expect(restore(request)).rejects.toThrow("disk full");
    expect(storage.readStoredChapter()).toEqual(chapter);
    expect(
      (await restore(request)).pages[0]?.soundEffectReview?.dismissedRegionIds,
    ).toBeUndefined();
  });

  it.each(["locator", "chapter"])(
    "reports a missing %s without committing",
    async (missing) => {
      const storage = createStorageRuntime(makeChapter());
      if (missing === "locator")
        storage.runtime.findChapterLocation.mockResolvedValueOnce(null);
      else storage.runtime.readChapterFile.mockResolvedValueOnce(null);
      await expect(
        createRestoreSoundEffectReviewMutation(storage.runtime)({
          chapterId: "missing",
          pages: [],
        }),
      ).rejects.toThrow(/화를 찾지/);
      expect(storage.commitChapterAndWork).not.toHaveBeenCalled();
    },
  );

  it("validates page and region identities at the IPC boundary", () => {
    const chapter = makeChapter();
    const page = {
      pageId: chapter.pages[0].id,
      pageRevision: createSoundEffectReviewPageRevision(chapter.pages[0]),
      regionIds: ["FX001"],
    };
    for (const pages of [
      [],
      [page, page],
      [{ ...page, regionIds: [] }],
      [{ ...page, regionIds: ["FX001", "FX001"] }],
      [{ ...page, pageRevision: "stale" }],
    ]) {
      expect(
        RestoreSoundEffectReviewRequestSchema.safeParse({
          chapterId: chapter.id,
          pages,
        }).success,
      ).toBe(false);
    }
  });
});

const SAVE_TIME = "2026-09-02T00:00:00.000Z";

function requireReview(page: LibraryChapter["pages"][number]) {
  if (!page.soundEffectReview) throw new Error("Expected review fixture");
  return page.soundEffectReview;
}

describe("sound-effect review preparation transaction", () => {
  it.each([undefined, "derived-diff"] as const)(
    "keeps a multi-page review usable when auto-export fills a missing mask (previous provenance %s)",
    async (provenance) => {
      const chapter = makeChapter();
      const first = chapter.pages[0];
      first.inpaintedImagePath = "C:/qa/background.png";
      first.maskProvenance = provenance;
      const draft = createSoundEffectDraftPages({
        ...chapter,
        pages: chapter.pages.map((page) => ({ ...page, dataUrl: "" })),
      });
      draft[0].regions[1].included = false;
      draft[1].regions[0].bbox.x += 8;
      const request = PrepareSoundEffectTranslationRequestSchema.parse(
        buildPrepareRequest(chapter.id, draft),
      );
      first.inpaintMaskPath = "C:/qa/derived.png";
      first.maskProvenance = "derived-diff";
      const storage = createStorageRuntime(chapter);
      const prepared = await createPrepareSoundEffectTranslationMutation(
        storage.runtime,
      )(request);
      expect(storage.commitChapterAndWork).toHaveBeenCalledOnce();
      expect(prepared.includedRegionCount).toBe(2);
      expect(prepared.targets.map((target) => target.regionIds)).toEqual([
        ["FX001"],
        ["FX003"],
      ]);
      const saved = storage.readStoredChapter().pages[0];
      expect(saved.inpaintMaskPath).toBe(first.inpaintMaskPath);
      expect(saved.maskProvenance).toBe("derived-diff");
      expect(prepared.targets[0].pageRevision).toBe(
        createSoundEffectReviewPageRevision(saved),
      );
      expect(prepared.targets[0].pageRevision).not.toBe(
        request.pages[0].pageRevision,
      );
      const targets = resolveStoredSoundEffectTargets(prepared.chapter, {
        chapterId: chapter.id,
        targets: prepared.targets,
        inpaintAfterTranslation: true,
      });
      expect(targets[1].regions[0].bbox.x).toBe(draft[1].regions[0].bbox.x);
    },
  );

  it("adopts the current revision when the mask appears between approval and job start", () => {
    const chapter = makeChapter();
    const page = {
      ...chapter.pages[0],
      dataUrl: "",
      inpaintedImagePath: "C:/qa/clean.png",
    };
    const target = {
      pageId: page.id,
      pageRevision: createSoundEffectReviewPageRevision(page),
      regionIds: ["FX001"],
    };
    const cached = {
      ...page,
      maskProvenance: "derived-diff" as const,
      inpaintMaskPath: "C:/qa/derived.png",
    };
    const resolve = () =>
      resolveStoredSoundEffectTargets(
        { ...chapter, pages: [cached] },
        {
          chapterId: chapter.id,
          targets: [target],
          inpaintAfterTranslation: false,
        },
      );
    const [stored] = resolve();
    expect(stored.revision).toBe(createSoundEffectReviewPageRevision(cached));
    expect(stored.revision).not.toBe(target.pageRevision);
    requireReview(cached).regions[0].bbox.x += 1;
    expect(resolve).toThrow(/변경되었습니다/);
  });

  it.each([
    "unknown",
    "included-overlap",
    "dismissed-overlap",
    "missing-decision",
    "duplicate",
  ])("rejects %s exclusions without writing the chapter", async (kind) => {
    const chapter = makeChapter();
    const storage = createStorageRuntime(chapter);
    const draft = createSoundEffectDraftPages({
      ...chapter,
      pages: chapter.pages.map((page) => ({ ...page, dataUrl: "" })),
    });
    draft[0].regions[0].included = false;
    const request = buildPrepareRequest(chapter.id, draft);
    const page = request.pages[0];
    if (kind === "unknown") page.excludedRegionIds?.push("unknown");
    if (kind === "included-overlap") page.includedRegionIds.push("FX001");
    if (kind === "dismissed-overlap") page.dismissedRegionIds.push("FX001");
    if (kind === "missing-decision") page.excludedRegionIds = [];
    if (kind === "duplicate") page.excludedRegionIds?.push("FX001");
    const prepare = async () =>
      createPrepareSoundEffectTranslationMutation(storage.runtime)(
        PrepareSoundEffectTranslationRequestSchema.parse(request),
      );
    await expect(prepare()).rejects.toThrow();
    expect(storage.commitChapterAndWork).not.toHaveBeenCalled();
    expect(storage.readStoredChapter()).toEqual(chapter);
  });

  it("keeps an all-excluded review pending with no translation targets, including after reopening", async () => {
    const chapter = makeChapter();
    const storage = createStorageRuntime(chapter);
    const draft = createSoundEffectDraftPages({
      ...chapter,
      pages: chapter.pages.map((page) => ({ ...page, dataUrl: "" })),
    });
    draft.forEach((item) =>
      item.regions.forEach((region) => {
        region.included = false;
      }),
    );
    const prepared = await createPrepareSoundEffectTranslationMutation(
      storage.runtime,
    )(
      PrepareSoundEffectTranslationRequestSchema.parse(
        buildPrepareRequest(chapter.id, draft),
      ),
    );
    expect(prepared.targets).toEqual([]);
    expect(prepared.includedRegionCount).toBe(0);
    expect(prepared.dismissedRegionCount).toBe(0);
    expect(countChapterPendingSoundEffectRegions(prepared.chapter)).toBe(3);
    expect(
      summarizeSoundEffectReviewChapter(prepared.chapter.pages).pendingCount,
    ).toBe(3);
    expect(
      storage.readStoredChapter().pages.map((page) => page.soundEffectReview),
    ).toEqual(chapter.pages.map((page) => page.soundEffectReview));
    expect(
      createSoundEffectDraftPages(prepared.chapter).flatMap((item) =>
        item.regions.map((region) => region.id),
      ),
    ).toEqual(["FX001", "FX002", "FX003"]);
  });

  it("persists newly drawn excluded regions but discards newly drawn deleted regions", async () => {
    const chapter = makeChapter();
    const storage = createStorageRuntime(chapter);
    const draft = createSoundEffectDraftPages({
      ...chapter,
      pages: chapter.pages.map((page) => ({ ...page, dataUrl: "" })),
    });
    const manual = {
      id: "manual-00000000-0000-4000-8000-000000000099",
      bbox: { x: 500, y: 200, w: 100, h: 100 },
      detectorConfidence: 1,
      manual: true,
      newlyAdded: true,
      included: false,
      deleted: false,
    };
    draft[0].regions.push(manual, {
      ...manual,
      id: "manual-00000000-0000-4000-8000-000000000098",
      deleted: true,
    });
    const prepared = await createPrepareSoundEffectTranslationMutation(
      storage.runtime,
    )(
      PrepareSoundEffectTranslationRequestSchema.parse(
        buildPrepareRequest(chapter.id, draft),
      ),
    );
    expect(prepared.includedRegionCount).toBe(3);
    expect(requireReview(prepared.chapter.pages[0]).manualRegions).toEqual([
      expect.objectContaining({ id: manual.id, bbox: manual.bbox }),
    ]);
    expect(
      prepared.targets.flatMap((target) => target.regionIds ?? []),
    ).not.toContain(manual.id);
    expect(
      createSoundEffectDraftPages(prepared.chapter)[0].regions.map(
        (region) => region.id,
      ),
    ).toEqual(["FX001", "FX002", manual.id]);
  });

  it("retains excluded candidates after translating included regions and hiding deleted regions", async () => {
    const chapter = makeChapter();
    const storage = createStorageRuntime(chapter);
    const draft = createSoundEffectDraftPages({
      ...chapter,
      pages: chapter.pages.map((page) => ({ ...page, dataUrl: "" })),
    });
    draft[0].regions[0].included = false;
    draft[0].regions[0].bbox = { x: 80, y: 90, w: 100, h: 110 };
    draft[1].regions[0].deleted = true;
    const request = PrepareSoundEffectTranslationRequestSchema.parse(
      buildPrepareRequest(chapter.id, draft),
    );
    const prepared = await createPrepareSoundEffectTranslationMutation(
      storage.runtime,
    )(request);
    expect(prepared.includedRegionCount).toBe(1);
    expect(prepared.dismissedRegionCount).toBe(1);
    const targets = resolveStoredSoundEffectTargets(prepared.chapter, {
      chapterId: chapter.id,
      targets: prepared.targets,
      inpaintAfterTranslation: false,
    });
    expect(
      targets.flatMap((target) => target.regions.map((region) => region.id)),
    ).toEqual(["FX002"]);
    const page = prepared.chapter.pages[0];
    const translated = applyResolvedSoundEffectEntries(
      page,
      [
        {
          regionId: "FX002",
          block: {
            id: "translated-sound",
            type: "nonsolid",
            textRole: "sound",
            bbox: targets[0].regions[0].bbox,
            sourceText: "ドン",
            translatedText: "쾅",
            confidence: 0.99,
            sourceDirection: "vertical",
            renderDirection: "vertical",
            fontSizePx: 24,
            lineHeight: 1.2,
            textAlign: "center",
            textColor: "#111111",
            backgroundColor: "#ffffff",
            opacity: 0.2,
          },
        },
      ],
      SAVE_TIME,
    );
    const reopened = {
      ...prepared.chapter,
      pages: [
        { ...translated, dataUrl: "" },
        ...prepared.chapter.pages.slice(1),
      ],
    };
    expect(countChapterPendingSoundEffectRegions(reopened)).toBe(1);
    expect(summarizeSoundEffectReviewChapter(reopened.pages)).toEqual({
      available: true,
      pendingCount: 1,
    });
    expect(
      createSoundEffectDraftPages(reopened).flatMap((item) => item.regions),
    ).toEqual([
      expect.objectContaining({ id: "FX001", bbox: draft[0].regions[0].bbox }),
    ]);
    expect(
      requireReview(storage.readStoredChapter().pages[0]).dismissedRegionIds,
    ).toBeUndefined();
    expect(requireReview(reopened.pages[1]).dismissedRegionIds).toEqual([
      "FX003",
    ]);
    expect(requireReview(reopened.pages[0]).regions).toEqual(
      requireReview(chapter.pages[0]).regions,
    );
  });

  it("stores two-page decisions atomically while preserving raw detector regions", async () => {
    const chapter = makeChapter();
    const storage = createStorageRuntime(chapter);
    const prepare = createPrepareSoundEffectTranslationMutation(
      storage.runtime,
    );
    const manualId = "manual-00000000-0000-4000-8000-000000000099";
    const result = await prepare({
      chapterId: chapter.id,
      pages: [
        {
          pageId: chapter.pages[0].id,
          pageRevision: createSoundEffectReviewPageRevision(chapter.pages[0]),
          includedRegionIds: ["FX001", manualId],
          editedRegions: [
            {
              regionId: "FX001",
              bbox: { x: 100, y: 110, w: 120, h: 130 },
            },
          ],
          addedRegions: [
            {
              regionId: manualId,
              bbox: { x: 400, y: 410, w: 90, h: 100 },
            },
          ],
          dismissedRegionIds: ["FX002"],
        },
        {
          pageId: chapter.pages[1].id,
          pageRevision: createSoundEffectReviewPageRevision(chapter.pages[1]),
          includedRegionIds: [],
          editedRegions: [],
          addedRegions: [],
          dismissedRegionIds: ["FX003"],
        },
      ],
    });

    expect(storage.commitChapterAndWork).toHaveBeenCalledOnce();
    expect(result.includedRegionCount).toBe(2);
    expect(result.dismissedRegionCount).toBe(2);
    expect(result.targets).toEqual([
      expect.objectContaining({
        pageId: chapter.pages[0].id,
        regionIds: ["FX001", manualId],
      }),
    ]);
    const stored = storage.readStoredChapter();
    const firstReview = stored.pages[0].soundEffectReview;
    if (!firstReview) throw new Error("Expected stored SFX review.");
    expect(firstReview.regions[0]).toMatchObject({
      id: "FX001",
      recognizedText: "ドン",
      bbox: { x: 10, y: 20, w: 100, h: 120 },
    });
    expect(firstReview.regionOverrides).toEqual([
      expect.objectContaining({
        regionId: "FX001",
        bbox: { x: 100, y: 110, w: 120, h: 130 },
      }),
    ]);
    expect(firstReview.manualRegions).toEqual([
      expect.objectContaining({
        id: manualId,
        bbox: { x: 400, y: 410, w: 90, h: 100 },
      }),
    ]);
    expect(firstReview.dismissedRegionIds).toEqual(["FX002"]);
    expect(resolveEffectiveSoundEffectReviewRegions(firstReview)).toEqual([
      expect.objectContaining({
        id: "FX001",
        bbox: { x: 100, y: 110, w: 120, h: 130 },
      }),
      expect.objectContaining({ id: "FX002" }),
      expect.objectContaining({ id: manualId }),
    ]);
    expect(
      resolveEffectiveSoundEffectReviewRegions(firstReview)[0],
    ).not.toHaveProperty("recognizedText");
  });

  it("rejects a stale page before publishing any page in the draft", async () => {
    const chapter = makeChapter();
    const storage = createStorageRuntime(chapter);
    const prepare = createPrepareSoundEffectTranslationMutation(
      storage.runtime,
    );
    await expect(
      prepare({
        chapterId: chapter.id,
        pages: [
          {
            pageId: chapter.pages[0].id,
            pageRevision: createSoundEffectReviewPageRevision(chapter.pages[0]),
            includedRegionIds: ["FX001"],
            editedRegions: [],
            addedRegions: [],
            dismissedRegionIds: ["FX002"],
          },
          {
            pageId: chapter.pages[1].id,
            pageRevision: "page-v1:0000000000000000",
            includedRegionIds: ["FX003"],
            editedRegions: [],
            addedRegions: [],
            dismissedRegionIds: [],
          },
        ],
      }),
    ).rejects.toThrow(/변경되었습니다/);
    expect(storage.commitChapterAndWork).not.toHaveBeenCalled();
    expect(storage.readStoredChapter()).toEqual(chapter);
  });

  it("rejects out-of-page edits before opening a transaction", async () => {
    const chapter = makeChapter();
    const storage = createStorageRuntime(chapter);
    const prepare = createPrepareSoundEffectTranslationMutation(
      storage.runtime,
    );
    await expect(
      prepare({
        chapterId: chapter.id,
        pages: [
          {
            pageId: chapter.pages[0].id,
            pageRevision: createSoundEffectReviewPageRevision(chapter.pages[0]),
            includedRegionIds: ["FX001"],
            editedRegions: [
              {
                regionId: "FX001",
                bbox: { x: 990, y: 20, w: 20, h: 120 },
              },
            ],
            addedRegions: [],
            dismissedRegionIds: ["FX002"],
          },
        ],
      }),
    ).rejects.toThrow(/페이지 범위/);
    expect(storage.commitChapterAndWork).not.toHaveBeenCalled();
  });
});

function createStorageRuntime(initialChapter: LibraryChapter) {
  let storedChapter = initialChapter;
  const findChapterLocation = vi.fn<
    PrepareSoundEffectTranslationRuntime["findChapterLocation"]
  >(async () => ({
    workId: initialChapter.workId,
    chapterId: initialChapter.id,
  }));
  const readChapterFile = vi.fn<
    PrepareSoundEffectTranslationRuntime["readChapterFile"]
  >(async () => storedChapter);
  const commitChapterAndWork = vi.fn<
    PrepareSoundEffectTranslationRuntime["commitChapterAndWork"]
  >(async (chapter) => {
    storedChapter = chapter;
  });
  return {
    runtime: {
      findChapterLocation,
      readChapterFile,
      commitChapterAndWork,
      now: () => SAVE_TIME,
    },
    commitChapterAndWork,
    readStoredChapter: () => storedChapter,
  };
}

function makeChapter(): LibraryChapter {
  const timestamp = "2026-09-01T00:00:00.000Z";
  const pages: LibraryChapter["pages"] = [
    makePage("00000000-0000-4000-8000-000000000011", "001.png", [
      {
        id: "FX001",
        bbox: { x: 10, y: 20, w: 100, h: 120 },
        detectorConfidence: 0.9,
        recognizedText: "ドン",
      },
      {
        id: "FX002",
        bbox: { x: 250, y: 20, w: 100, h: 120 },
        detectorConfidence: 0.8,
      },
    ]),
    makePage("00000000-0000-4000-8000-000000000012", "002.png", [
      {
        id: "FX003",
        bbox: { x: 40, y: 50, w: 100, h: 120 },
        detectorConfidence: 0.85,
      },
    ]),
  ];
  return {
    id: "00000000-0000-4000-8000-000000000001",
    workId: "00000000-0000-4000-8000-000000000002",
    title: "1화",
    sourceKind: "images",
    status: "completed",
    pageOrder: pages.map((page) => page.id),
    pages,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function makePage(
  id: string,
  name: string,
  regions: NonNullable<
    LibraryChapter["pages"][number]["soundEffectReview"]
  >["regions"],
): LibraryChapter["pages"][number] {
  const timestamp = "2026-09-01T00:00:00.000Z";
  return {
    id,
    name,
    imagePath: `C:/qa/${name}`,
    width: 1000,
    height: 1400,
    blocks: [],
    soundEffectReview: {
      contractVersion: 3,
      producer: "hayai-regions-v1",
      regions,
      regionOverrides: [],
      manualRegions: [],
      resolvedRegions: [],
    },
    analysisStatus: "completed",
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

describe("explicit manual sound-effect text", () => {
  function target(chapter: LibraryChapter) {
    const p = chapter.pages[0];
    return {
      chapterId: chapter.id,
      pageId: p.id,
      pageRevision: createSoundEffectReviewPageRevision(p),
      regionId: "FX001",
      sourceText: "例\n例",
      translatedText: "쨍!",
    };
  }
  it("serializes simultaneous submissions and announces only a committed page", async () => {
    const c = makeChapter(),
      storage = createStorageRuntime(c),
      save = createSaveSoundEffectText(storage.runtime),
      request = target(c);
    const notify = vi.fn(async () => {});
    const stop = installLinkedWorkspaceSaveNotifier(notify, vi.fn());
    try {
      const pair = await Promise.allSettled([save(request), save(request)]);
      expect(pair.map((v) => v.status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      expect(storage.commitChapterAndWork).toHaveBeenCalledExactlyOnceWith(
        storage.readStoredChapter(),
        SAVE_TIME,
        "save-sound-effect-text",
      );
      expect(notify).toHaveBeenCalledExactlyOnceWith(
        c.id,
        [request.pageId],
        undefined,
      );
    } finally {
      stop();
    }
  });
  it("requires two nonblank fields and rejects unrelated payloads", () => {
    const base = target(makeChapter());
    expect(SaveSoundEffectTextRequestSchema.parse(base)).toEqual(base);
    for (const input of [
      { sourceText: " " },
      { translatedText: "\t" },
      { sourceText: "글".repeat(8001) },
      { translatedText: "글".repeat(8001) },
      { dismissedRegionIds: ["FX002"] },
      { imagePath: "outside" },
      { edit: { kind: "delete" } },
    ]) {
      expect(
        SaveSoundEffectTextRequestSchema.safeParse({ ...base, ...input })
          .success,
      ).toBe(false);
    }
  });
  it("saves manually entered text after automatic export without replacing the new mask", async () => {
    const chapter = makeChapter();
    const page = chapter.pages[0];
    page.inpaintedImagePath = "C:/qa/clean.png";
    const input = target(chapter);
    page.inpaintMaskPath = "C:/qa/derived.png";
    page.maskProvenance = "derived-diff";
    const storage = createStorageRuntime(chapter);
    const save = createSaveSoundEffectText(storage.runtime);
    const result = await save(input);
    expect(result.pages[0]).toMatchObject({
      inpaintMaskPath: page.inpaintMaskPath,
      maskProvenance: "derived-diff",
      blocks: [{ translatedText: input.translatedText }],
    });
    await expect(save(input)).rejects.toThrow(/변경/);
    expect(storage.commitChapterAndWork).toHaveBeenCalledOnce();
  });
  it("records the one selected text without changing a failed job or consuming another pending candidate", async () => {
    const c = makeChapter(),
      p = c.pages[0];
    p.analysisStatus = "failed";
    p.lastError = "pending";
    p.inpaintedImagePath = "C:/qa/earlier.png";
    const prior = structuredClone(c),
      storage = createStorageRuntime(c),
      save = createSaveSoundEffectText(storage.runtime),
      input = target(c);
    const result = await save(input);
    const page = result.pages[0],
      block = page.blocks[0];
    expect(block).toMatchObject({
      textRole: "sound",
      bbox: requireReview(p).regions[0].bbox,
      rotationDeg: 0,
      sourceText: input.sourceText,
      translatedText: input.translatedText,
    });
    expect(page).toMatchObject({
      analysisStatus: "failed",
      lastError: "pending",
      inpaintedImagePath: p.inpaintedImagePath,
    });
    expect(page.soundEffectReview).toEqual({
      ...p.soundEffectReview,
      resolvedRegions: [
        { regionId: "FX001", blockId: block.id, resolvedAt: SAVE_TIME },
      ],
    });
    expect(storage.readStoredChapter().pages[1]).toEqual(prior.pages[1]);
    expect(c).toEqual(prior);
    expect(countChapterPendingSoundEffectRegions(result)).toBe(2);
    await expect(save(input)).rejects.toThrow(/변경/);
    await expect(save(target(storage.readStoredChapter()))).rejects.toThrow(
      /후보/,
    );
    expect(storage.commitChapterAndWork).toHaveBeenCalledTimes(1);
  });
  it.each(["adjust", "add"] as const)(
    "saves only the reviewed %s geometry in one transaction",
    async (kind) => {
      const c = makeChapter(),
        p = c.pages[0];
      const storage = createStorageRuntime(c),
        save = createSaveSoundEffectText(storage.runtime);
      const bbox = { x: 3.123, y: 2.345, w: 110.314, h: 250.718 };
      const regionId =
        kind === "adjust"
          ? "FX001"
          : "manual-00000000-0000-4000-8000-000000000056";
      const result = await save({
        ...target(c),
        regionId,
        edit: { kind, bbox },
      });
      const page = result.pages[0],
        review = requireReview(page);
      expect(page.blocks[0].bbox).toEqual(bbox);
      expect(review.regions).toEqual(requireReview(p).regions);
      expect(review.resolvedRegions[0].regionId).toBe(regionId);
      expect(review.manualRegions.length).toBe(kind === "add" ? 1 : 0);
      expect(review.regionOverrides.length).toBe(kind === "adjust" ? 1 : 0);
      expect(storage.commitChapterAndWork).toHaveBeenCalledTimes(1);
    },
  );
  it("does not persist invalid, stale or missing candidates", async () => {
    const c = makeChapter(),
      storage = createStorageRuntime(c),
      save = createSaveSoundEffectText(storage.runtime);
    const input = target(c);
    for (const patch of [
      { pageId: "missing" },
      { regionId: "missing" },
      { chapterId: "other" },
      { sourceText: " " },
      { translatedText: "" },
    ])
      await expect(save({ ...input, ...patch })).rejects.toThrow();
    const p = c.pages[0];
    requireReview(p).dismissedRegionIds = ["FX001"];
    await expect(save(target(c))).rejects.toThrow();
    delete requireReview(p).dismissedRegionIds;
    requireReview(p).regions[0].bbox.w = 0;
    await expect(save(target(c))).rejects.toThrow(/영역/);
    p.blocks = Array(500).fill({});
    await expect(save(target(c))).rejects.toThrow(/한도/);
    storage.runtime.findChapterLocation.mockResolvedValueOnce(null);
    await expect(save(input)).rejects.toThrow(/화/);
    expect(storage.commitChapterAndWork).not.toHaveBeenCalled();
  });
  it("leaves the original unchanged on failed commit", async () => {
    const c = makeChapter(),
      storage = createStorageRuntime(c),
      before = structuredClone(c);
    storage.commitChapterAndWork.mockRejectedValueOnce(new Error("offline"));
    await expect(
      createSaveSoundEffectText(storage.runtime)(target(c)),
    ).rejects.toThrow("offline");
    expect(storage.readStoredChapter()).toEqual(before);
  });
});
