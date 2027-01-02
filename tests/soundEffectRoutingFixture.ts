import { expect, vi } from "vitest";
import { ActiveJobStore } from "../src/main/jobs/activeJob";
import { confirmSoundEffectTextReview } from "../src/main/application/soundEffectTextReview";
import type { JobEvent } from "../src/shared/jobTypes";
import type { SoundEffectTranslationJobRunnerDependencies } from "../src/main/jobs/soundEffectTranslationJobRunner";
import { createDefaultWholePagePipelineDependencies } from "../src/main/pipeline/wholePagePipelinePorts";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { resolveCodexTypesettingOptions } from "../src/shared/codexTypesettingDefaults";
import { createSoundEffectReviewPageRevision } from "../src/shared/pageRevision";
import type { SoundEffectTranslationJobInput } from "../src/main/jobs/translationJobTypes";
import { applyResolvedSoundEffectEntries } from "../src/main/libraryStore/librarySoundEffectMutations";
import { makeChapter } from "./unifiedInpaintingUiFixtures";

export function createSoundEffectRoutingFixture(
  pageCount = 1,
  regionCount = 1,
) {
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

export function confirmReview(event: JobEvent) {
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
