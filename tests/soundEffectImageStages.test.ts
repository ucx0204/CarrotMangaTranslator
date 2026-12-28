import { expect, it, vi } from "vitest";
import { translatedPageReading } from "../src/main/codexImageEditing";
import { withApprovedImageRedactions } from "../src/main/imageRedactionContext";
import { ActiveJobStore } from "../src/main/jobs/activeJob";
import {
  editSoundEffectImages,
  prepareSoundEffectPageEntries,
} from "../src/main/jobs/soundEffectImageEditing";
import { saveConfirmedSoundEffectImages } from "../src/main/jobs/soundEffectImageFinalization";
import { runSoundEffectImageStages } from "../src/main/jobs/soundEffectImageStages";
import type { inpaintReviewedSoundEffectPage } from "../src/main/jobs/soundEffectTargetedInpainting";
import type { DeferredSoundEffectPage } from "../src/main/jobs/soundEffectTranslationReview";
import type { SoundEffectTranslationJobInput } from "../src/main/jobs/translationJobTypes";
import type { SoundEffectImageRecoveryPlan } from "../src/main/soundEffectImageRecoveryPlan";
import {
  createPageRevision,
  createSoundEffectReviewPageRevision,
} from "../src/shared/pageRevision";
import {
  makeBlock,
  makeChapter,
  makePage,
} from "./unifiedInpaintingUiFixtures";

vi.mock("electron", () => ({ app: { isPackaged: false } }));

type Edit = Parameters<typeof editSoundEffectImages>[0];
type Editors = NonNullable<Parameters<typeof editSoundEffectImages>[1]>;
const lettering = { variant: "ideogram-4.6-q4", seed: 44 } as const;

function editingFixture() {
  const block = {
    ...makeBlock(),
    textRole: "sound" as const,
    sourceText: "ドン",
    translatedText: "쿵",
  };
  const page = { ...makePage(), width: 100, height: 100, blocks: [block] };
  const reading = translatedPageReading(page, "image");
  const inpaint = vi.fn<typeof inpaintReviewedSoundEffectPage>();
  const runtime = {
    codex: vi.fn<Editors["codex"]>(),
  };
  const edit: Edit = {
    chapterId: "chapter",
    page,
    fullPage: page,
    directory: "fixture",
    signal: new AbortController().signal,
    output: "image",
    eraseOriginal: true,
    decode: async () => null,
    reviewedReading: reading,
    ideogramLettering: lettering,
    localStage: { kind: "erase", inpaint },
    progress: vi.fn(),
    onCheckpoint: vi.fn(async () => {}),
    onPreparation: vi.fn(),
    onGpuWait: vi.fn(),
  };
  return { edit, runtime, inpaint, reading, block, page };
}

it("forwards the reviewed edit and checkpoints to Codex without local session fields", async () => {
  const { edit, runtime, inpaint, page, block } = editingFixture();
  const edited = { ...page, inpaintedImagePath: "clean.png" };
  runtime.codex.mockImplementation(async (request) => {
    await request.onCheckpoint?.(edited, block.id);
    return edited;
  });
  await expect(
    editSoundEffectImages({ ...edit, ideogramLettering: undefined }, runtime),
  ).resolves.toBe(edited);
  expect(runtime.codex).toHaveBeenCalledExactlyOnceWith({
    page,
    signal: edit.signal,
    directory: edit.directory,
    output: "image",
    eraseOriginal: true,
    decode: edit.decode,
    progress: edit.progress,
    reviewedReading: edit.reviewedReading,
    onCheckpoint: edit.onCheckpoint,
  });
  expect(edit.onCheckpoint).toHaveBeenCalledWith(edited, block.id);
  expect(inpaint).not.toHaveBeenCalled();
});

it.each([
  { localStage: undefined },
  { reviewedReading: undefined },
  { output: "text" },
] as const)(
  "rejects an incompatible local request %o without sending it to Codex",
  async (patch) => {
    const { edit, runtime, inpaint } = editingFixture();
    await expect(
      editSoundEffectImages({ ...edit, ...patch }, runtime),
    ).rejects.toThrow("확인한 효과음 이미지 영역을 찾지 못했습니다.");
    expect(runtime.codex).not.toHaveBeenCalled();
    expect(inpaint).not.toHaveBeenCalled();
    expect(edit.onCheckpoint).not.toHaveBeenCalled();
  },
);

it("protects a redaction even when no keep region or brush mask was submitted", async () => {
  const { edit, runtime, inpaint, page, block } = editingFixture();
  const erased = { ...page, inpaintedImagePath: "clean.png" };
  inpaint.mockResolvedValue({
    page: erased,
    erasedBlockIds: [block.id],
    warnings: [],
  });
  const result = await withApprovedImageRedactions(
    [
      {
        ...page,
        fingerprint: "test",
        strokes: [
          {
            shape: "rectangle",
            size: 1,
            points: [
              { x: 70, y: 70 },
              { x: 90, y: 90 },
            ],
          },
        ],
      },
    ],
    () => editSoundEffectImages(edit, runtime),
  );
  const [, ids, , , { protectedMask }] = inpaint.mock.calls[0];
  expect(ids).toEqual([block.id]);
  expect(protectedMask?.[80 * page.width + 80]).toBeTruthy();
  expect(protectedMask?.[5 * page.width + 5]).toBe(0);
  expect(edit.onCheckpoint).toHaveBeenCalledExactlyOnceWith(erased, ids);
  expect(result).toBe(erased);
});

it("reports a silent erasure failure against the unmodified page without a checkpoint", async () => {
  const { edit, runtime, inpaint, page } = editingFixture();
  inpaint.mockResolvedValue({ warnings: [] });
  await expect(editSoundEffectImages(edit, runtime)).rejects.toMatchObject({
    name: "CodexImageEditError",
    message: "효과음 원문을 지우지 못했습니다.",
    page,
  });
  expect(edit.onCheckpoint).not.toHaveBeenCalled();
});

function jobFixture() {
  const { page, block, reading } = editingFixture();
  const chapter = { ...makeChapter(), pages: [page] };
  const revision = createSoundEffectReviewPageRevision(page);
  const job: SoundEffectTranslationJobInput = {
    id: "run",
    context: {
      jobs: new ActiveJobStore(),
      getMainWindow: () => null,
      decodeImage: async () => null,
    },
    abortController: new AbortController(),
    emit: vi.fn(),
    registerResourceCleanup: vi.fn(),
    request: {
      chapterId: chapter.id,
      targets: [{ pageId: page.id, pageRevision: revision }],
      inpaintAfterTranslation: true,
    },
    state: {
      chapter,
      createdBlocksByPage: [],
      translatedRegionCount: 1,
      warnings: [],
    },
  };
  const deferred: DeferredSoundEffectPage = {
    target: { page, pageIndex: 0, revision, regions: [] },
    items: [
      {
        regionId: "FX001",
        verdict: "sound",
        confidence: 1,
        confirmedSource: block.sourceText,
        translation: block.translatedText,
      },
    ],
    pageIndex: 0,
    pageTotal: 1,
    entries: [{ regionId: "FX001", block }],
    reading,
  };
  const services = {
    appendResolvedPages:
      vi.fn<
        Parameters<
          typeof saveConfirmedSoundEffectImages
        >[1]["appendResolvedPages"]
      >(),
    openChapter: vi.fn(async () => chapter),
    getRunPaths: vi.fn(async () => ({
      chapterDir: "fixture",
      runDir: "fixture/run",
    })),
    editImages: vi.fn<typeof editSoundEffectImages>(),
    saveImages: vi.fn(async () => chapter),
    saveImageRecovery: vi.fn(async (_plan: SoundEffectImageRecoveryPlan) => {}),
  };
  return { job, services, deferred, page, block, reading };
}

it("keeps unreviewed entries intact and groups split children under the original region", () => {
  const { deferred, block, reading } = jobFixture();
  const entries = [{ regionId: "FX001", block }];
  expect(
    prepareSoundEffectPageEntries({ ...deferred, reading: undefined }, entries),
  ).toBe(entries);
  const original = reading.regions[0];
  reading.regions = [
    { ...original, translatedText: "쾅" },
    {
      ...original,
      id: "split",
      parentRegionId: block.id,
      translatedText: "탕",
    },
  ];
  expect(prepareSoundEffectPageEntries(deferred, entries)).toMatchObject([
    {
      regionId: "FX001",
      block: { id: block.id, translatedText: "쾅" },
      additionalBlocks: [{ id: "split", translatedText: "탕" }],
    },
  ]);
  reading.regions = [{ ...original, action: "keep" }];
  expect(prepareSoundEffectPageEntries(deferred, entries)).toEqual([]);
  expect(block.translatedText).toBe("쿵");
});

it.each(["no translations", "no entries", "all excluded"])(
  "does not mark a page resolved or start an empty image run with %s",
  async (reason) => {
    const { job, services, deferred, reading } = jobFixture();
    if (reason === "no translations") deferred.items = [];
    if (reason === "no entries") deferred.entries = [];
    if (reason === "all excluded") reading.regions[0].action = "keep";
    await saveConfirmedSoundEffectImages(job, services, [deferred]);
    expect(services.appendResolvedPages).not.toHaveBeenCalled();
    expect(services.getRunPaths).not.toHaveBeenCalled();
    expect(services.saveImageRecovery).not.toHaveBeenCalled();
    expect(services.editImages).not.toHaveBeenCalled();
    expect(job.state.createdBlocksByPage).toEqual([]);
  },
);

it("prevents an unreviewed effect from silently becoming a regular font", async () => {
  const { job, services, deferred } = jobFixture();
  deferred.reading = undefined;
  await expect(
    saveConfirmedSoundEffectImages(job, services, [deferred]),
  ).rejects.toThrow("확인 결과");
  expect(services.appendResolvedPages).not.toHaveBeenCalled();
  expect(services.editImages).not.toHaveBeenCalled();
});

it("rejects a missing page while building the first recovery record before commit", async () => {
  const { job, services, deferred } = jobFixture();
  const chapter = await services.openChapter();
  services.appendResolvedPages.mockImplementationOnce(async (_, __, build) => {
    build({ ...chapter, pages: [] });
    return chapter;
  });
  await expect(
    saveConfirmedSoundEffectImages(job, services, [deferred]),
  ).rejects.toThrow("저장 결과에 페이지");
  expect(job.state.createdBlocksByPage).toEqual([]);
  expect(services.editImages).not.toHaveBeenCalled();
});

it("requires a recovery record before starting the first image and keeps confirmed text on cancellation", async () => {
  const { job, services, deferred, page } = jobFixture();
  const stored = await services.openChapter();
  services.appendResolvedPages.mockImplementationOnce(
    async (chapterId, updates, build) => {
      expect(chapterId).toBe(stored.id);
      expect(updates).toMatchObject([
        { pageId: page.id, expectedRevision: deferred.target.revision },
      ]);
      const plan = build(stored);
      expect(plan).toMatchObject({
        chapterId,
        version: 1,
        output: "image",
        runId: job.id,
        eraseOriginal: true,
        pages: [
          {
            pageId: page.id,
            revision: createPageRevision(page),
            completed: false,
          },
        ],
      });
      job.abortController.abort();
      return stored;
    },
  );
  await expect(
    saveConfirmedSoundEffectImages(job, services, [deferred]),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(job.state.createdBlocksByPage).toHaveLength(1);
  expect(services.saveImageRecovery).not.toHaveBeenCalled();
  expect(services.editImages).not.toHaveBeenCalled();
});

it.each([
  "failed erasure after chapter close",
  "cancellation during acquisition",
])("releases the eraser and skips lettering on %s", async (reason) => {
  const { job, page, block, reading } = jobFixture();
  const plan: SoundEffectImageRecoveryPlan = {
    version: 2,
    output: "image",
    eraseOriginal: true,
    ideogramLettering: lettering,
    chapterId: job.request.chapterId,
    runId: job.id,
    pages: [
      {
        pageId: page.id,
        revision: createPageRevision(page),
        reading,
        blockIds: [block.id],
        erasedBlockIds: [],
        completed: false,
      },
    ],
  };
  const cancelled = reason === "cancellation during acquisition";
  const failure = new Error(reason);
  const inpaint = vi
    .fn<typeof inpaintReviewedSoundEffectPage>()
    .mockRejectedValue(failure);
  const release = vi.fn(async () => {});
  const openInpainting = vi.fn(async () => {
    if (cancelled) job.abortController.abort(failure);
    return { inpaint, release };
  });
  const withIdeogram = vi.fn(async () => {
    throw new Error("unexpected lettering");
  });
  const { signal } = job.abortController;
  const decode = job.context.decodeImage;
  await expect(
    runSoundEffectImageStages(
      job,
      plan,
      plan.pages,
      async (target, _, stage) => {
        if (stage?.kind !== "erase") throw new Error("expected erase stage");
        if (!cancelled) job.state.chapter = null;
        await stage.inpaint(page, target.blockIds, decode, signal, {});
      },
      { openInpainting, withIdeogram },
    ),
  ).rejects.toBe(failure);
  expect(openInpainting).toHaveBeenCalledExactlyOnceWith(
    cancelled ? [page] : [],
    decode,
    signal,
    undefined,
  );
  if (cancelled) expect(inpaint).not.toHaveBeenCalled();
  else expect(inpaint).toHaveBeenCalledBefore(release);
  expect(release).toHaveBeenCalledOnce();
  expect(withIdeogram).not.toHaveBeenCalled();
});
