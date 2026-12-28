import { ActiveJobStore } from "../src/main/jobs/activeJob";
import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";
import {
  CodexImageEditError,
  editTranslatedPageWithCodex,
} from "../src/main/codexImageEditing";
import { confirmSoundEffectTextReview } from "../src/main/application/soundEffectTextReview";
import { editSoundEffectImages } from "../src/main/jobs/soundEffectImageEditing";
import type { editTranslatedPageWithIdeogram } from "../src/main/jobs/soundEffectIdeogramLettering";
import { inpaintReviewedSoundEffectPage } from "../src/main/jobs/soundEffectTargetedInpainting";
import { withIdeogramLettering } from "../src/shared/ideogramLettering";
import { withApprovedImageRedactions } from "../src/main/imageRedactionContext";
import type { JobEvent } from "../src/shared/jobTypes";
import {
  runSoundEffectTranslationJob,
  type SoundEffectTranslationJobRunnerDependencies,
} from "../src/main/jobs/soundEffectTranslationJobRunner";
import { createDefaultWholePagePipelineDependencies } from "../src/main/pipeline/wholePagePipelinePorts";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { resolveCodexTypesettingOptions } from "../src/shared/codexTypesettingDefaults";
import {
  createPageRevision,
  createSoundEffectReviewPageRevision,
} from "../src/shared/pageRevision";
import type { SoundEffectTranslationJobInput } from "../src/main/jobs/translationJobTypes";
import { applyResolvedSoundEffectEntries } from "../src/main/libraryStore/librarySoundEffectMutations";
import { makeChapter } from "./unifiedInpaintingUiFixtures";
import { refreshSoundEffectTarget } from "../src/main/jobs/soundEffectTranslationPreparation";
import { resolveStoredSoundEffectTargets } from "../src/main/jobs/soundEffectTranslationTargets";
vi.mock("electron", () => ({ app: { isPackaged: false } }));
function fixture(pageCount = 1, regionCount = 1) {
  let chapter = makeChapter();
  const page = chapter.pages[0];
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: Array.from({ length: regionCount }, (_, index) => ({
      id: `FX00${index + 1}`,
      bbox: { x: 100 + index * 200, y: 100, w: 100, h: 100 },
      detectorConfidence: 1,
    })),
    resolvedRegions: [],
    regionOverrides: [],
    manualRegions: [],
  };
  chapter.pages = Array.from({ length: pageCount }, (_, index) => ({
    ...structuredClone(page),
    id: `${page.id}-${index}`,
  }));
  chapter.pageOrder = chapter.pages.map(({ id }) => id);
  const settings = resolveDefaultAppSettings({});
  settings.modelProvider = "gemma";
  const pipeline = createDefaultWholePagePipelineDependencies();
  pipeline.settings.getAppSettings = async () => settings;
  pipeline.runtime.isModelCached = () => true;
  const dispose = vi.fn(async () => {});
  pipeline.runtime.startEndpointSession = vi.fn(async () => ({
    handle: {
      baseUrl: "http://localhost",
      model: "gemma",
      child: null,
      startedByScript: false,
      provider: "openai-api" as const,
    },
    dispose,
  }));
  const input: SoundEffectTranslationJobInput = {
    id: "job",
    context: {
      jobs: new ActiveJobStore(),
      getMainWindow: () => null,
      decodeImage: async () => null,
    },
    abortController: new AbortController(),
    emit: vi.fn((event) => confirmReview(event)),
    registerResourceCleanup: () => {},
    request: {
      chapterId: chapter.id,
      targets: chapter.pages.map((page) => ({
        pageId: page.id,
        pageRevision: createSoundEffectReviewPageRevision(page),
      })),
      inpaintAfterTranslation: true,
      codexTypesetting: resolveCodexTypesettingOptions(undefined, "ko"),
    },
    state: {
      chapter: null,
      createdBlocksByPage: [],
      translatedRegionCount: 0,
      warnings: [],
    },
  };
  const editImages = vi.fn<
    NonNullable<SoundEffectTranslationJobRunnerDependencies["editImages"]>
  >(async ({ page }) => ({ ...page, inpaintedImagePath: "clean.png" }));
  const saveImageRecovery = vi.fn<
    NonNullable<
      SoundEffectTranslationJobRunnerDependencies["saveImageRecovery"]
    >
  >(async () => {});
  const appendResolvedPages = vi.fn<
    SoundEffectTranslationJobRunnerDependencies["appendResolvedPages"]
  >(async (chapterId, pages, recovery) => {
    expect(chapterId).toBe(chapter.id);
    const next = {
      ...chapter,
      pages: chapter.pages.map((page) => {
        const update = pages.find(({ pageId }) => pageId === page.id);
        if (!update) return page;
        expect(update.expectedRevision).toBe(
          createSoundEffectReviewPageRevision(page),
        );
        return {
          ...page,
          ...applyResolvedSoundEffectEntries(page, update.entries, "now"),
        };
      }),
    };
    await saveImageRecovery(structuredClone(recovery(next)));
    chapter = next;
    return structuredClone(chapter);
  });
  const dependencies: SoundEffectTranslationJobRunnerDependencies = {
    saveImageRecovery,
    appendResolvedPages,
    saveImages: vi.fn<
      NonNullable<SoundEffectTranslationJobRunnerDependencies["saveImages"]>
    >(async (_chapterId, pages, options, assertCanCommit) => {
      const next = {
        ...chapter,
        pages: chapter.pages.map(
          (page) => pages.find((next) => next.id === page.id) ?? page,
        ),
      };
      if (!options?.soundEffectRecovery)
        throw new Error("Missing image recovery");
      await saveImageRecovery(
        structuredClone(options.soundEffectRecovery(next)),
      );
      assertCanCommit?.();
      chapter = next;
      return structuredClone(chapter);
    }),
    createPipelineDependencies: () => pipeline,
    openChapter: async () => structuredClone(chapter),
    getRunPaths: async () =>
      ({ runDir: "fixture/run" }) as Awaited<
        ReturnType<SoundEffectTranslationJobRunnerDependencies["getRunPaths"]>
      >,
    resolveWorkContext: async () =>
      ({
        workId: "work",
        workTitle: "work",
        styleGuide: {},
        storyMemory: {},
      }) as Awaited<
        ReturnType<
          SoundEffectTranslationJobRunnerDependencies["resolveWorkContext"]
        >
      >,
    translateRegions: vi.fn<
      NonNullable<
        SoundEffectTranslationJobRunnerDependencies["translateRegions"]
      >
    >(async ({ run, target }) => {
      expect(run.baseOptions.modelProvider).toBe("gemma");
      return {
        items: target.regions.map((region) => ({
          regionId: region.id,
          verdict: "sound" as const,
          confirmedSource: "サッ",
          translation: "슥",
          confidence: 1,
        })),
        warnings: [],
      };
    }),
    editImages,
    inpaintCreatedBlocks: vi.fn(),
    appendResolvedBlocks: vi.fn(
      async (_chapterId, _pageId, _revision, entries, image) => {
        chapter = {
          ...chapter,
          pages: chapter.pages.map((page) =>
            page.id === _pageId
              ? {
                  ...applyResolvedSoundEffectEntries(page, entries, "now"),
                  ...image,
                }
              : page,
          ),
        };
        return structuredClone(chapter);
      },
    ),
  };
  return {
    input,
    dependencies,
    editImages,
    settings,
    dispose,
    appendResolvedPages,
    saveImageRecovery,
  };
}

function reviewedBatch(f: ReturnType<typeof fixture>) {
  expect(f.dependencies.appendResolvedBlocks).not.toHaveBeenCalled();
  expect(f.appendResolvedPages).toHaveBeenCalledExactlyOnceWith(
    f.input.request.chapterId,
    f.input.request.targets.map(({ pageId, pageRevision }) =>
      expect.objectContaining({ pageId, expectedRevision: pageRevision }),
    ),
    expect.any(Function),
  );
  return f.appendResolvedPages.mock.calls[0][1];
}

function expectSingleReviewedEntry(f: ReturnType<typeof fixture>) {
  expect(reviewedBatch(f)[0].entries).toMatchObject([
    { regionId: "FX001", block: { translatedText: "슥" } },
  ]);
}

function confirmReview(event: JobEvent) {
  const review = event.soundEffectTextReview;
  if (!review) return;
  confirmSoundEffectTextReview({
    jobId: event.id,
    sessionId: review.sessionId,
    pages: review.pages.map((page) => ({
      pageId: page.pageId,
      translations: page.review.regions.map((region) => ({
        regionId: region.id,
        text: region.translatedText,
      })),
    })),
  });
}

function ideogramFixture(regionCount = 1, pageCount = 1) {
  const f = fixture(pageCount, regionCount);
  const options = {
    variant: "ideogram-4.6-q4",
    q4LowMemory: true,
    guideStyle: "current",
    seed: 42,
  } as const;
  f.input.request.codexTypesetting = undefined;
  f.input.request.ideogramLettering = options;
  const releaseFonts = vi.fn(async () => {});
  f.dependencies.createPipelineDependencies().fontMatching.pageInference = {
    inferPage: vi.fn(),
    dispose: releaseFonts,
  };
  type Editors = NonNullable<Parameters<typeof editSoundEffectImages>[1]>;
  const editors = {
    codex: vi.fn<Editors["codex"]>(),
    inpaint: vi.fn<typeof inpaintReviewedSoundEffectPage>(
      async (page, ids, _decode, _signal, { onGpuWait }) => {
        onGpuWait?.("waiting");
        return {
          page: { ...page, inpaintedImagePath: "local-erased.png" },
          warnings: [],
          erasedBlockIds: ids,
        };
      },
    ),
    ideogram: vi.fn<typeof editTranslatedPageWithIdeogram>(
      async ({ page, progress, onCheckpoint, onPreparation, onGpuWait }) => {
        onPreparation?.({ phase: "preparing" });
        onPreparation?.({
          phase: "downloading",
          progressBytes: 10,
          progressTotalBytes: 20,
          progressPercent: 0.5,
        });
        onGpuWait?.("waiting for lettering");
        progress({ stage: "images", step: "sfx" });
        const result = {
          ...page,
          blocks: page.blocks.map((block) =>
            withIdeogramLettering(block, "data:image/png;base64,AQID"),
          ),
        };
        await onCheckpoint?.(result);
        return result;
      },
    ),
  };
  f.editImages.mockImplementation((input) =>
    editSoundEffectImages(input, editors),
  );
  const release = vi.fn(async () => {});
  const letteringStart = vi.fn();
  const letteringEnd = vi.fn();
  f.dependencies.imageSessions = {
    openInpainting: vi.fn(async () => ({ inpaint: editors.inpaint, release })),
    async withIdeogram(signal, run) {
      expect(signal).toBe(f.input.abortController.signal);
      letteringStart();
      try {
        return await run(editors.ideogram);
      } finally {
        letteringEnd();
      }
    },
  };
  return {
    ...f,
    options,
    editors,
    releaseFonts,
    release,
    letteringStart,
    letteringEnd,
  };
}

it.each([false, true])(
  "uses one eraser pass before one lettering session for the entire selection, erase=%s",
  async (erase) => {
    const f = ideogramFixture(3, 4);
    f.input.request.inpaintAfterTranslation = erase;
    const ids = f.input.request.targets.map(({ pageId }) => pageId);
    const saves: string[] = [];
    f.saveImageRecovery.mockImplementation(async (plan) => {
      const erased = plan.pages.filter((p) => p.erasedBlockIds.length === 3);
      const finished = plan.pages.filter((p) => p.completed);
      saves.push(`${erased.length}/${finished.length}`);
    });
    const result = await runSoundEffectTranslationJob(f.input, f.dependencies);
    expect(result.status).toBe("completed");
    const batch = reviewedBatch(f);
    for (const { entries } of batch) {
      expect(entries.map(({ regionId }) => regionId)).toEqual([
        "FX001",
        "FX002",
        "FX003",
      ]);
      expect(entries.map(({ block }) => block.translatedText)).toEqual([
        "슥",
        "슥",
        "슥",
      ]);
    }
    expect(f.appendResolvedPages).toHaveBeenCalledBefore(f.saveImageRecovery);
    expect(f.saveImageRecovery).toHaveBeenCalledBefore(f.editImages);
    expect(f.dependencies.imageSessions?.openInpainting).toHaveBeenCalledTimes(
      erase ? 1 : 0,
    );
    expect(f.release).toHaveBeenCalledTimes(erase ? 1 : 0);
    expect(f.letteringStart).toHaveBeenCalledOnce();
    expect(f.letteringEnd).toHaveBeenCalledOnce();
    expect(f.editors.inpaint.mock.calls.map(([page]) => page.id)).toEqual(
      erase ? ids : [],
    );
    expect(f.editors.ideogram.mock.calls.map(([edit]) => edit.page.id)).toEqual(
      ids,
    );
    expect(f.dependencies.saveImages).toHaveBeenCalledTimes(erase ? 8 : 4);
    expect(saves).toEqual(
      erase
        ? ["0/0", "1/0", "2/0", "3/0", "4/0", "4/1", "4/2", "4/3", "4/4"]
        : ["0/0", "0/1", "0/2", "0/3", "0/4"],
    );
    expect(
      f.saveImageRecovery.mock.calls
        .at(-1)?.[0]
        .pages.map(({ revision }) => revision),
    ).toEqual(result.chapter?.pages.map((page) => createPageRevision(page)));
    if (erase) {
      expect(f.dependencies.imageSessions?.openInpainting).toHaveBeenCalledWith(
        ids.map((id) => expect.objectContaining({ id })),
        f.input.context.decodeImage,
        f.input.abortController.signal,
        expect.any(Function),
      );
      expect(f.editors.inpaint.mock.invocationCallOrder[3]).toBeLessThan(
        f.release.mock.invocationCallOrder[0],
      );
      expect(f.release.mock.invocationCallOrder[0]).toBeLessThan(
        f.letteringStart.mock.invocationCallOrder[0],
      );
      for (const [edit] of f.editors.ideogram.mock.calls) {
        expect(edit.page.inpaintedImagePath).toBe("local-erased.png");
        expect(edit.page.blocks).toHaveLength(3);
      }
    }
    expect(
      vi
        .mocked(f.input.emit)
        .mock.calls.filter(
          ([event]) => event.phase === "page_done" && event.codexProgress,
        ),
    ).toHaveLength(ids.length);
    expect(f.editors.codex).not.toHaveBeenCalled();
  },
);

it("releases the eraser and starts no lettering when a checkpoint cannot be saved", async () => {
  const f = ideogramFixture(2, 3);
  f.saveImageRecovery.mockImplementation(async (plan) => {
    if (plan.pages[1].erasedBlockIds.length)
      throw new Error("checkpoint failed");
  });
  await expect(
    runSoundEffectTranslationJob(f.input, f.dependencies),
  ).rejects.toThrow("checkpoint failed");
  expect(f.release).toHaveBeenCalledOnce();
  expect(f.editors.inpaint).toHaveBeenCalledTimes(2);
  expect(f.letteringStart).not.toHaveBeenCalled();
  const stored = await f.dependencies.openChapter(f.input.request.chapterId);
  expect(stored.pages.map((page) => page.inpaintedImagePath)).toEqual([
    "local-erased.png",
    undefined,
    undefined,
  ]);
  expect(stored.pages.map((page) => page.blocks.length)).toEqual([2, 2, 2]);
});

it("does not apply lettering to a page changed between image passes", async () => {
  const f = ideogramFixture(1, 2);
  const read = f.dependencies.openChapter;
  f.dependencies.openChapter = async (id) => {
    const chapter = await read(id);
    if (f.release.mock.calls.length)
      chapter.pages[0].blocks[0].translatedText = "edited by user";
    return chapter;
  };
  await expect(
    runSoundEffectTranslationJob(f.input, f.dependencies),
  ).rejects.toThrow("페이지가 바뀌어");
  expect(f.editors.inpaint).toHaveBeenCalledTimes(2);
  expect(f.editors.ideogram).not.toHaveBeenCalled();
  expect(f.letteringEnd).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "confirms and saves local SFX using the selected image engine, erase=%s",
  async (erase) => {
    const f = ideogramFixture();
    f.input.request.inpaintAfterTranslation = erase;
    const result = await runSoundEffectTranslationJob(f.input, f.dependencies);
    expect(result.status).toBe("completed");
    expect(f.input.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        soundEffectTextReview: expect.objectContaining({
          pages: expect.any(Array),
        }),
      }),
    );
    expect(f.dispose).toHaveBeenCalledOnce();
    expect(f.releaseFonts).toHaveBeenCalledOnce();
    expect(f.editors.codex).not.toHaveBeenCalled();
    expect(f.dependencies.inpaintCreatedBlocks).not.toHaveBeenCalled();
    expect(f.editors.inpaint).toHaveBeenCalledTimes(erase ? 1 : 0);
    expect(f.editors.ideogram).toHaveBeenCalledOnce();
    expect(f.dependencies.saveImages).toHaveBeenCalledTimes(erase ? 2 : 1);
    const started = f.editors.ideogram.mock.invocationCallOrder[0];
    expect(f.releaseFonts.mock.invocationCallOrder[0]).toBeLessThan(started);
    expectSingleReviewedEntry(f);
    expect(f.appendResolvedPages.mock.invocationCallOrder[0]).toBeLessThan(
      started,
    );
    const edited = f.editors.ideogram.mock.calls[0][0];
    expect(edited.ideogramLettering).toEqual(f.options);
    expect(edited.reviewedReading?.regions[0]).toMatchObject({
      action: "image",
      translatedText: "슥",
    });
    if (erase) {
      expect(edited.page.inpaintedImagePath).toBe("local-erased.png");
      expect(f.input.emit).toHaveBeenCalledWith(
        expect.objectContaining({ detail: "waiting" }),
      );
      const saveImages = f.dependencies.saveImages;
      if (!saveImages) throw new Error("Missing image checkpoint");
      expect(vi.mocked(saveImages).mock.invocationCallOrder[0]).toBeLessThan(
        started,
      );
    }
    expect(f.input.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        progressText: "Ideogram 효과음 글자 생성 중",
        detail: "waiting for lettering",
      }),
    );
    expect(f.input.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        phase: "model_downloading",
        progressMode: "determinate",
        progressBytes: 10,
        progressTotalBytes: 20,
        progressPercent: 0.5,
      }),
    );
    expect(f.input.emit).toHaveBeenCalledWith(
      expect.objectContaining({
        progressText: "Ideogram 모델 준비 중",
        progressMode: "indeterminate",
      }),
    );
    expect(f.dependencies.saveImageRecovery).toHaveBeenLastCalledWith(
      expect.objectContaining({
        version: 2,
        ideogramLettering: f.options,
        pages: [
          expect.objectContaining({
            completed: true,
            erasedBlockIds: erase ? result.createdBlocksByPage[0].blockIds : [],
          }),
        ],
      }),
    );
    expect(
      result.chapter?.pages[0].blocks.some(
        (block) => block.generatedLettering?.translatedText === "슥",
      ),
    ).toBe(true);
  },
);

it("does not start a local image edit or save a draft if text confirmation is cancelled", async () => {
  const f = ideogramFixture();
  f.input.emit = (event) => {
    if (event.soundEffectTextReview) f.input.abortController.abort();
  };
  await expect(
    runSoundEffectTranslationJob(f.input, f.dependencies),
  ).rejects.toThrow();
  expect(f.dependencies.appendResolvedBlocks).not.toHaveBeenCalled();
  expect(f.appendResolvedPages).not.toHaveBeenCalled();
  expect(f.dependencies.saveImageRecovery).not.toHaveBeenCalled();
  expect(f.editImages).not.toHaveBeenCalled();
  expect(f.releaseFonts).toHaveBeenCalledOnce();
});

it("checkpoints approved text before honoring cancellation after review", async () => {
  const f = ideogramFixture();
  f.input.emit = (event) => {
    confirmReview(event);
    if (event.soundEffectTextReview) f.input.abortController.abort();
  };
  await expect(
    runSoundEffectTranslationJob(f.input, f.dependencies),
  ).rejects.toThrow();
  expectSingleReviewedEntry(f);
  expect(f.saveImageRecovery).toHaveBeenCalledOnce();
  expect(f.dependencies.saveImageRecovery).toHaveBeenCalledWith(
    expect.objectContaining({
      version: 2,
      pages: [expect.objectContaining({ completed: false })],
    }),
  );
  expect(f.editImages).not.toHaveBeenCalled();
});

it("runs local erasure before lettering without switching to Codex", async () => {
  const f = ideogramFixture();
  await runSoundEffectTranslationJob(f.input, f.dependencies);
  expect(f.editors.inpaint).toHaveBeenCalledOnce();
  expect(f.editors.ideogram).toHaveBeenCalledOnce();
  expect(f.editors.inpaint).toHaveBeenCalledBefore(f.editors.ideogram);
  expect(f.editors.codex).not.toHaveBeenCalled();
});

it("combines review brush, exclusions, blocked neighbors and redaction for local erasure", async () => {
  const f = ideogramFixture(2);
  f.input.emit = (event) => {
    const review = event.soundEffectTextReview;
    if (!review) return;
    confirmSoundEffectTextReview({
      jobId: event.id,
      sessionId: review.sessionId,
      pages: review.pages.map(({ pageId, width, height, review }) => {
        const mask = new PNG({ width, height });
        mask.data.fill(255);
        mask.data[(200 * width + 320) * 4] = 0;
        return {
          pageId,
          translations: review.regions.map((region, index) => ({
            regionId: region.id,
            text: region.translatedText,
            excluded: index === 0,
          })),
          protection: {
            strokes: [],
            maskDataUrl: `data:image/png;base64,${PNG.sync.write(mask).toString("base64")}`,
          },
        };
      }),
    });
  };
  f.editImages.mockImplementation((input) => {
    const blocked = {
      ...input.page.blocks[0],
      id: "other-block",
      imageGenerationBlocked: "sexual" as const,
      bbox: { x: 600, y: 100, w: 100, h: 100 },
    };
    return withApprovedImageRedactions(
      [
        {
          ...input.fullPage,
          fingerprint: "test",
          strokes: [
            {
              shape: "rectangle",
              size: 1,
              points: [
                { x: 800, y: 100 },
                { x: 900, y: 300 },
              ],
            },
          ],
        },
      ],
      () =>
        editSoundEffectImages(
          {
            ...input,
            fullPage: {
              ...input.fullPage,
              blocks: [...input.fullPage.blocks, blocked],
            },
          },
          f.editors,
        ),
    );
  });
  await runSoundEffectTranslationJob(f.input, f.dependencies);
  const [page, ids, , , { protectedMask }] = f.editors.inpaint.mock.calls[0];
  expect(ids).toHaveLength(1);
  expect(protectedMask).toBeDefined();
  for (const x of [150, 320, 650, 850])
    expect(protectedMask?.[200 * page.width + x]).toBeTruthy();
  expect(protectedMask?.[200 * page.width + 321]).toBe(0);
});

it("holds a local edit if the confirmed source box overlaps the approved redaction", async () => {
  const f = ideogramFixture();
  f.editImages.mockImplementation((input) =>
    withApprovedImageRedactions(
      [
        {
          ...input.page,
          fingerprint: "test",
          strokes: [
            {
              shape: "rectangle",
              size: 1,
              points: [
                { x: 0, y: 0 },
                { x: 300, y: 400 },
              ],
            },
          ],
        },
      ],
      () => editSoundEffectImages(input, f.editors),
    ),
  );
  await expect(
    runSoundEffectTranslationJob(f.input, f.dependencies),
  ).rejects.toThrow("가리기");
  expect(f.editors.inpaint).not.toHaveBeenCalled();
  expect(f.editors.ideogram).not.toHaveBeenCalled();
  expect(f.editors.codex).not.toHaveBeenCalled();
});

it("only generates lettering over successful erasures and retains the failed selection", async () => {
  const f = ideogramFixture(2);
  f.editors.inpaint.mockImplementationOnce(async (page, ids) => ({
    page: { ...page, inpaintedImagePath: "partly-erased.png" },
    erasedBlockIds: ids.slice(0, 1),
    warnings: ["second erasure failed"],
  }));
  await expect(
    runSoundEffectTranslationJob(f.input, f.dependencies),
  ).rejects.toThrow("second erasure failed");
  const [first, second] = f.input.state.createdBlocksByPage[0].blockIds;
  expect(
    f.editors.ideogram.mock.calls[0][0].page.blocks.map(({ id }) => id),
  ).toEqual([first]);
  const saved = f.input.state.chapter?.pages[0];
  expect(
    saved?.blocks.find(({ id }) => id === first)?.generatedLettering,
  ).toBeDefined();
  expect(
    saved?.blocks.find(({ id }) => id === second)?.generatedLettering,
  ).toBeUndefined();
  expect(f.dependencies.saveImageRecovery).toHaveBeenLastCalledWith(
    expect.objectContaining({
      pages: [
        expect.objectContaining({
          completed: false,
          erasedBlockIds: [first],
        }),
      ],
    }),
  );
});

it("does not generate over a failed erasure, or lose the approved text", async () => {
  const f = ideogramFixture();
  f.editors.inpaint.mockResolvedValue({ warnings: ["local model failed"] });
  await expect(
    runSoundEffectTranslationJob(f.input, f.dependencies),
  ).rejects.toThrow("local model failed");
  expect(f.editors.ideogram).not.toHaveBeenCalled();
  expect(f.editors.codex).not.toHaveBeenCalled();
  expect(f.input.state.translatedRegionCount).toBe(1);
});

it("stops a local erasure cancelled at the transaction commit boundary", async () => {
  const f = ideogramFixture();
  const saveImages = f.dependencies.saveImages;
  if (!saveImages) throw new Error("Missing image checkpoint");
  vi.mocked(saveImages).mockImplementationOnce(
    async (id, pages, options, assertCanCommit) => {
      const chapter = await f.dependencies.openChapter(id);
      const staged = options?.soundEffectRecovery?.({ ...chapter, pages });
      expect(staged?.pages[0].erasedBlockIds).toEqual(
        f.input.state.createdBlocksByPage[0].blockIds,
      );
      expect(staged?.pages[0].revision).toBe(createPageRevision(pages[0]));
      f.input.abortController.abort();
      assertCanCommit?.();
      throw new Error("Missing cancellation guard");
    },
  );
  await expect(
    runSoundEffectTranslationJob(f.input, f.dependencies),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(f.editors.ideogram).not.toHaveBeenCalled();
  const stored = await f.dependencies.openChapter(f.input.request.chapterId);
  expect(stored.pages[0].inpaintedImagePath).toBeUndefined();
  expect(stored.pages[0].blocks[0].translatedText).toBe("슥");
  expect(f.dependencies.saveImageRecovery).toHaveBeenCalledOnce();
  expect(f.dependencies.saveImageRecovery).toHaveBeenCalledWith(
    expect.objectContaining({
      pages: [
        expect.objectContaining({
          completed: false,
          erasedBlockIds: [],
        }),
      ],
    }),
  );
});

it("releases the configured eraser and leaves storage to the reviewed SFX checkpoint", async () => {
  const f = ideogramFixture();
  const release = vi.fn(async () => {});
  const updatePages = vi.fn();
  f.editors.inpaint.mockImplementation((page, ids, decode, signal, options) =>
    inpaintReviewedSoundEffectPage(page, ids, decode, signal, options, {
      getAppPaths: () => f.dependencies.createPipelineDependencies().paths,
      getAppSettings: async () => ({
        ...f.settings,
        inpainting: { ...f.settings.inpainting, model: "lama-manga" },
      }),
      acquireEngine: async ({ model }) => {
        expect(model).toBe("lama-manga");
        return { engine: { model }, release } as never;
      },
      createBubbleLayoutRunner: vi.fn(),
      openChapter: vi.fn(),
      inpaintPage: async (page, options) => {
        expect(options?.blockIds).toEqual(ids);
        expect(options?.preserveExistingInpainting).toBe(true);
        return { page, blocksErased: ids.length, erasedBlockIds: ids };
      },
      updatePages,
    }),
  );
  await runSoundEffectTranslationJob(f.input, f.dependencies);
  expect(release).toHaveBeenCalledOnce();
  expect(release.mock.invocationCallOrder[0]).toBeLessThan(
    f.editors.ideogram.mock.invocationCallOrder[0],
  );
  expect(updatePages).not.toHaveBeenCalled();
});

it.each([true, false])(
  "refreshes SFX coordinates after handoff and fails if chapter state is missing: %s",
  async (hasChapter) => {
    const f = fixture();
    const chapter = await f.dependencies.openChapter(f.input.request.chapterId);
    const initial = resolveStoredSoundEffectTargets(
      chapter,
      f.input.request,
    )[0];
    f.input.state.chapter = hasChapter ? chapter : null;
    f.input.context.jobs.start({
      id: f.input.id,
      kind: "sound-effect-translation",
      resources: [],
      abortController: f.input.abortController,
    });
    const handoffs = f.input.context.jobs.pageHandoffs;
    const unsubscribe = handoffs.subscribe(() => {
      for (const page of handoffs.activities)
        if (page.requestId && page.phase === "finishing-edits")
          handoffs.respond({ requestId: page.requestId });
    });
    const latest = structuredClone(chapter);
    if (!latest.pages[0].soundEffectReview)
      throw new Error("Missing SFX review fixture");
    latest.pages[0].soundEffectReview.regions[0].bbox.x = 321;
    try {
      const result = refreshSoundEffectTarget(
        f.input,
        initial,
        async () => latest,
      );
      if (!hasChapter) await expect(result).rejects.toThrow("화");
      else expect((await result).regions[0].bbox.x).toBe(321);
    } finally {
      unsubscribe();
      f.input.context.jobs.clearIfCurrent(f.input.id);
    }
  },
);

it("waits for the whole batch, then preserves edited text, boxes, and added blocks", async () => {
  const f = fixture(2);
  let reviewEvent: JobEvent | undefined;
  f.input.emit = (event) => {
    if (event.soundEffectTextReview) reviewEvent = event;
  };
  f.editImages.mockImplementation((input) =>
    editTranslatedPageWithCodex({
      ...input,
      output: "text",
      eraseOriginal: false,
    }),
  );
  const running = runSoundEffectTranslationJob(f.input, f.dependencies);
  await vi.waitFor(() =>
    expect(reviewEvent?.soundEffectTextReview?.pages).toHaveLength(2),
  );
  expect(f.dispose).toHaveBeenCalledOnce();
  expect(f.editImages).not.toHaveBeenCalled();
  expect(f.dependencies.appendResolvedBlocks).not.toHaveBeenCalled();
  expect(f.appendResolvedPages).not.toHaveBeenCalled();
  expect(f.saveImageRecovery).not.toHaveBeenCalled();
  const review = reviewEvent?.soundEffectTextReview;
  if (!review) throw new Error("Missing batch review");
  confirmSoundEffectTextReview({
    jobId: f.input.id,
    sessionId: review.sessionId,
    pages: review.pages.map((page, index) => {
      const original = page.review.regions[0];
      return {
        pageId: page.pageId,
        translations: [
          {
            regionId: original.id,
            text: `수정 ${index}`,
            sourceText: "ササッ",
            sourceBbox: { x: 150, y: 200, w: 250, h: 300 },
          },
          {
            regionId: `added-${index}`,
            parentRegionId: original.id,
            text: "추가",
            sourceText: "",
            sourceBbox: { x: 500, y: 100, w: 100, h: 100 },
          },
        ],
      };
    }),
  });
  const result = await running;
  expect(result.status).toBe("completed");
  const batch = reviewedBatch(f);
  expect(f.appendResolvedPages).toHaveBeenCalledBefore(f.editImages);
  for (const [index, { entries }] of batch.entries()) {
    expect(entries).toMatchObject([
      {
        regionId: "FX001",
        block: {
          translatedText: `수정 ${index}`,
          sourceText: "ササッ",
          bbox: { x: 150, y: 200, w: 250, h: 300 },
        },
        additionalBlocks: [
          {
            id: `added-${index}`,
            translatedText: "추가",
            bbox: { x: 500, y: 100, w: 100, h: 100 },
          },
        ],
      },
    ]);
  }
  expect(
    result.createdBlocksByPage.every((page) => page.blockIds.length === 2),
  ).toBe(true);
  if (!result.chapter) throw new Error("Missing saved chapter");
  for (const [index, page] of result.chapter.pages.entries()) {
    expect(
      page.blocks.some(
        (block) =>
          block.translatedText === `수정 ${index}` &&
          block.bbox.x === 150 &&
          block.sourceText === "ササッ",
      ),
    ).toBe(true);
    expect(
      page.blocks.some(
        (block) =>
          block.id === `added-${index}` && block.translatedText === "추가",
      ),
    ).toBe(true);
  }
});

it("cancels a pending review without image calls or committing unconfirmed edits", async () => {
  const f = fixture();
  f.input.emit = (event) => {
    if (event.soundEffectTextReview) f.input.abortController.abort();
  };
  await expect(
    runSoundEffectTranslationJob(f.input, f.dependencies),
  ).rejects.toThrow();
  expect(f.editImages).not.toHaveBeenCalled();
  expect(f.dependencies.appendResolvedBlocks).not.toHaveBeenCalled();
  expect(f.appendResolvedPages).not.toHaveBeenCalled();
  expect(f.saveImageRecovery).not.toHaveBeenCalled();
});

it("leaves an excluded candidate pending without creating its translated block", async () => {
  const f = fixture(1, 2);
  f.editImages.mockImplementation((input) =>
    editTranslatedPageWithCodex({
      ...input,
      output: "text",
      eraseOriginal: false,
    }),
  );
  f.input.emit = (event) => {
    const review = event.soundEffectTextReview;
    if (!review) return;
    confirmSoundEffectTextReview({
      jobId: event.id,
      sessionId: review.sessionId,
      pages: review.pages.map((page) => ({
        pageId: page.pageId,
        translations: page.review.regions.map((region, index) => ({
          regionId: region.id,
          text: region.translatedText,
          excluded: index === 0,
        })),
      })),
    });
  };
  const result = await runSoundEffectTranslationJob(f.input, f.dependencies);
  expect(result.status).toBe("partial");
  expect(result.remainingRegionCount).toBe(1);
  expect(result.createdBlocksByPage[0].blockIds).toHaveLength(1);
  const [{ entries }] = reviewedBatch(f);
  expect(entries.map((entry) => entry.regionId)).toEqual(["FX002"]);
  expect(
    result.chapter?.pages[0].soundEffectReview?.resolvedRegions.map(
      (region) => region.regionId,
    ),
  ).toEqual(["FX002"]);
});

it("checks reviewed boxes against the approved redaction mask before image generation", async () => {
  const f = fixture();
  f.input.emit = (event) => {
    const review = event.soundEffectTextReview;
    if (!review) return;
    confirmSoundEffectTextReview({
      jobId: event.id,
      sessionId: review.sessionId,
      pages: review.pages.map((page) => ({
        pageId: page.pageId,
        translations: page.review.regions.map((region) => ({
          regionId: region.id,
          text: "수정",
          sourceBbox: { x: 500, y: 500, w: 100, h: 100 },
        })),
      })),
    });
  };
  f.editImages.mockImplementation((input) =>
    withApprovedImageRedactions(
      [
        {
          ...input.page,
          fingerprint: "test",
          strokes: [
            {
              shape: "rectangle",
              size: 1,
              points: [
                { x: input.page.width * 0.5, y: input.page.height * 0.5 },
                { x: input.page.width * 0.6, y: input.page.height * 0.6 },
              ],
            },
          ],
        },
      ],
      () =>
        editTranslatedPageWithCodex({
          ...input,
          output: "text",
          eraseOriginal: false,
        }),
    ),
  );
  await expect(
    runSoundEffectTranslationJob(f.input, f.dependencies),
  ).rejects.toThrow("가리기와 겹치는");
});
it("keeps completed source erasure and translated blocks when subsequent lettering fails", async () => {
  const f = fixture();
  f.editImages.mockImplementation(async ({ page }) => {
    throw new CodexImageEditError(
      {
        ...page,
        inpaintedImagePath: "completed-clean.png",
        inpaintMaskPath: "completed-mask.png",
      },
      new Error("lettering unavailable"),
    );
  });
  await expect(
    runSoundEffectTranslationJob(f.input, f.dependencies),
  ).rejects.toThrow("lettering unavailable");
  expect(f.input.state.translatedRegionCount).toBe(1);
  expect(f.dependencies.saveImages).toHaveBeenCalledWith(
    expect.any(String),
    [
      expect.objectContaining({
        inpaintedImagePath: "completed-clean.png",
        inpaintMaskPath: "completed-mask.png",
      }),
    ],
    expect.objectContaining({ soundEffectRecovery: expect.any(Function) }),
  );
});
it("translates with the configured engine, saves approved text before generating and checkpointing images", async () => {
  const f = fixture();
  const before = structuredClone(f.settings);
  const result = await runSoundEffectTranslationJob(f.input, f.dependencies);
  expect(result.status).toBe("completed");
  expect(f.editImages).toHaveBeenCalledOnce();
  expect(f.editImages.mock.calls[0][0].page.blocks[0].translatedText).toBe(
    "슥",
  );
  expect(f.dependencies.inpaintCreatedBlocks).not.toHaveBeenCalled();
  expect(f.dependencies.saveImages).toHaveBeenCalledWith(
    expect.any(String),
    [expect.objectContaining({ inpaintedImagePath: "clean.png" })],
    expect.objectContaining({ soundEffectRecovery: expect.any(Function) }),
  );
  expectSingleReviewedEntry(f);
  expect(f.appendResolvedPages).toHaveBeenCalledBefore(f.editImages);
  expect(f.saveImageRecovery).toHaveBeenCalledBefore(f.editImages);
  expect(f.settings).toEqual(before);
  expect(f.dispose).toHaveBeenCalledOnce();
});
it("does not retry image failure and preserves translated text for inspection", async () => {
  const f = fixture();
  f.editImages.mockRejectedValue(new Error("image failed"));
  await expect(
    runSoundEffectTranslationJob(f.input, f.dependencies),
  ).rejects.toThrow("image failed");
  expect(f.editImages).toHaveBeenCalledOnce();
  expect(f.input.state.translatedRegionCount).toBe(1);
});
it("preserves confirmed text if the image adapter is unavailable", async () => {
  const f = fixture();
  f.dependencies.editImages = undefined;
  await expect(
    runSoundEffectTranslationJob(f.input, f.dependencies),
  ).rejects.toThrow("이미지 저장 서비스를 사용할 수 없습니다");
  expect(f.input.state.translatedRegionCount).toBe(1);
  expectSingleReviewedEntry(f);
  expect(f.saveImageRecovery).toHaveBeenCalledOnce();
});
it("preserves confirmed text but does not commit a late image result after cancellation", async () => {
  const f = fixture();
  f.editImages.mockImplementation(async ({ page }) => {
    f.input.abortController.abort();
    return { ...page, inpaintedImagePath: "late-image.png" };
  });
  await expect(
    runSoundEffectTranslationJob(f.input, f.dependencies),
  ).rejects.toThrow();
  expectSingleReviewedEntry(f);
  expect(f.dependencies.saveImages).not.toHaveBeenCalled();
  expect(f.saveImageRecovery).toHaveBeenCalledOnce();
});

it("preserves confirmed edits on every page when the first image request fails", async () => {
  const f = fixture(2);
  f.input.emit = (event) => {
    const review = event.soundEffectTextReview;
    if (!review) return;
    confirmSoundEffectTextReview({
      jobId: event.id,
      sessionId: review.sessionId,
      pages: review.pages.map((page) => ({
        pageId: page.pageId,
        translations: page.review.regions.flatMap((region) => [
          {
            regionId: region.id,
            text: "확정된 번역",
            sourceText: "修正",
            sourceBbox: { x: 110, y: 120, w: 130, h: 140 },
          },
          {
            regionId: `new-${page.pageId}`,
            parentRegionId: region.id,
            text: "추가됨",
            sourceText: "",
            sourceBbox: { x: 400, y: 300, w: 200, h: 100 },
          },
        ]),
      })),
    });
  };
  f.editImages.mockImplementationOnce(async ({ page }) => {
    throw new CodexImageEditError(page, new Error("image unavailable"));
  });
  await expect(
    runSoundEffectTranslationJob(f.input, f.dependencies),
  ).rejects.toThrow("image unavailable");
  expect(f.editImages).toHaveBeenCalledTimes(2);
  expect(f.input.state.chapter?.pages[1].inpaintedImagePath).toBe("clean.png");
  const batch = reviewedBatch(f);
  expect(f.appendResolvedPages).toHaveBeenCalledBefore(f.editImages);
  for (const { pageId, entries } of batch) {
    expect(entries).toMatchObject([
      {
        regionId: "FX001",
        block: {
          translatedText: "확정된 번역",
          sourceText: "修正",
          bbox: { x: 110, y: 120, w: 130, h: 140 },
        },
        additionalBlocks: [{ id: `new-${pageId}`, translatedText: "추가됨" }],
      },
    ]);
  }
});

it("keeps text-only SFX on the same durable text path without requesting an image", async () => {
  const f = fixture();
  f.input.request.codexTypesetting = undefined;
  f.input.request.autoFontMatching = false;
  f.input.request.inpaintAfterTranslation = false;
  const result = await runSoundEffectTranslationJob(f.input, f.dependencies);
  expect(result.status).toBe("completed");
  expect(f.dependencies.appendResolvedBlocks).toHaveBeenCalledOnce();
  expect(f.appendResolvedPages).not.toHaveBeenCalled();
  expect(f.saveImageRecovery).not.toHaveBeenCalled();
  expect(f.dependencies.editImages).not.toHaveBeenCalled();
});
