import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PNG } from "pngjs";
import type { SoundEffectTranslationJobInput } from "../src/main/jobs/translationJobTypes";
import type { SoundEffectImageRecoveryDependencies } from "../src/main/jobs/soundEffectImageRecoveryRunner";
import type { SoundEffectImageRecoveryPlan } from "../src/main/soundEffectImageRecoveryPlan";
import type { editTranslatedPageWithIdeogram } from "../src/main/jobs/soundEffectIdeogramLettering";
import type { inpaintReviewedSoundEffectPage } from "../src/main/jobs/soundEffectTargetedInpainting";
import { withIdeogramLettering } from "../src/shared/ideogramLettering";
import type { MangaPage } from "../src/shared/libraryTypes";
import type { TranslationBlock } from "../src/shared/textTypes";
import {
  createPageRevision,
  createSoundEffectReviewPageRevision,
} from "../src/shared/pageRevision";
import { makeBlock, makeChapter } from "./unifiedInpaintingUiFixtures";

vi.mock("electron", () => ({ app: { isPackaged: false } }));
const roots: string[] = [];
const runId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
let currentFixture: Awaited<ReturnType<typeof fixture>>;
// Cold transformation of the main-process module graph and isolated disk setup
// are fixture work. Keep the recovery scenarios' existing 15s timeout separate.
beforeEach(async () => {
  currentFixture = await fixture();
}, 30_000);
afterEach(async () => {
  vi.resetModules();
  vi.doUnmock("../src/main/appPaths");
  for (const root of roots.splice(0)) await rm(root, { recursive: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "sfx-recovery-"));
  roots.push(root);
  vi.resetModules();
  vi.doMock("../src/main/appPaths", () => ({
    getAppPaths: () => ({ libraryDir: root, logFile: join(root, "app.log") }),
  }));
  const chapter = makeChapter();
  const directory = join(root, "works", chapter.workId, "chapters", chapter.id);
  await mkdir(directory, { recursive: true });
  const original = join(directory, "original.png");
  const generated = join(directory, "generated.png");
  const bytes = PNG.sync.write(new PNG({ width: 2, height: 2 }));
  await writeFile(original, bytes);
  await writeFile(generated, bytes);
  chapter.pages = [0, 1].map((i) => ({
    ...chapter.pages[0],
    id: `page-${i}`,
    imagePath: original,
    blocks: [
      {
        ...makeBlock(),
        id: `page-${i}-${runId}-sfx-block-1`,
        translatedText: `確定${i}`,
      },
      { ...makeBlock(), id: `other-${i}`, translatedText: "unrelated" },
    ],
  }));
  chapter.pageOrder = chapter.pages.map((page) => page.id);
  await writeFile(
    join(root, "index.json"),
    JSON.stringify({ workOrder: [chapter.workId] }),
  );
  await writeFile(
    join(root, "works", chapter.workId, "work.json"),
    JSON.stringify({
      id: chapter.workId,
      title: "fixture",
      chapterOrder: [chapter.id],
      createdAt: chapter.createdAt,
      updatedAt: chapter.updatedAt,
    }),
  );
  const chapterPath = join(directory, "chapter.json");
  await writeFile(
    chapterPath,
    JSON.stringify({
      ...chapter,
      pages: chapter.pages.map(({ dataUrl: _data, ...page }) => page),
    }),
  );
  const library = await import("../src/main/library");
  const store = await import("../src/main/soundEffectImageRecoveryStore");
  const images = await import("../src/main/codexImageEditing");
  const runner =
    await import("../src/main/jobs/soundEffectImageRecoveryRunner");
  const { ActiveJobStore } = await import("../src/main/jobs/activeJob");
  const stored = await library.openChapter(chapter.id);
  const plan = {
    version: 1 as const,
    runId,
    chapterId: chapter.id,
    eraseOriginal: true,
    output: "image" as const,
    pages: stored.pages.map((page) => ({
      pageId: page.id,
      revision: createPageRevision(page),
      blockIds: [page.blocks[0].id],
      reading: images.translatedPageReading(
        { ...page, blocks: [page.blocks[0]] },
        "image",
      ),
      erasedBlockIds: [] as string[],
      completed: false,
    })),
  };
  const input: SoundEffectTranslationJobInput = {
    id: runId,
    context: {
      jobs: new ActiveJobStore(),
      getMainWindow: () => null,
      decodeImage: async () => null,
    },
    request: {
      chapterId: chapter.id,
      targets: [],
      inpaintAfterTranslation: true,
    },
    abortController: new AbortController(),
    emit: vi.fn(),
    registerResourceCleanup: () => {},
    state: {
      chapter: stored,
      createdBlocksByPage: [],
      translatedRegionCount: 0,
      warnings: [],
    },
  };
  const editImages = vi.fn<SoundEffectImageRecoveryDependencies["editImages"]>(
    async ({ page }) => ({ ...page, inpaintedImagePath: generated }),
  );
  const dependencies = {
    editImages,
    openChapter: library.openChapter,
    saveImages: library.updatePagesAfterInpainting,
    getRunPaths: library.getRunPaths,
    saveRecovery: store.saveSoundEffectImageRecovery,
  };
  return {
    directory,
    png: `data:image/png;base64,${bytes.toString("base64")}`,
    chapterPath,
    generated,
    chapter: stored,
    plan,
    input,
    store,
    images,
    runner,
    dependencies,
    editImages,
  };
}

it("checkpoints a failed page, continues others, and reloads only unfinished images after restart", async () => {
  const f = currentFixture;
  f.editImages.mockImplementationOnce(async ({ page, onCheckpoint }) => {
    const erased = { ...page, inpaintedImagePath: f.generated };
    await onCheckpoint?.(erased, page.blocks[0].id);
    throw new f.images.CodexImageEditError(
      erased,
      new Error("bad generated dimensions"),
    );
  });
  expect(
    await f.runner.runSoundEffectImageRecovery(f.input, f.plan, f.dependencies),
  ).toHaveLength(1);
  expect(f.editImages).toHaveBeenCalledTimes(2);
  expect(f.plan.pages.map((page) => page.completed)).toEqual([false, true]);
  const completedEvents = vi
    .mocked(f.input.emit)
    .mock.calls.map(([event]) => event)
    .filter((event) => event.phase === "page_done");
  expect(completedEvents.map((event) => event.pageIndex)).toEqual([1, 2]);
  expect(completedEvents.map((event) => event.progressCurrent)).toEqual([1, 2]);
  expect(
    completedEvents.map((event) => event.codexProgress?.completed),
  ).toEqual([1, 2]);
  const saved = await f.dependencies.openChapter(f.chapter.id);
  expect(
    saved.pages.every((page) => page.inpaintedImagePath === f.generated),
  ).toBe(true);
  expect(
    saved.pages.map((page) => page.blocks.map((block) => block.translatedText)),
  ).toEqual(
    f.chapter.pages.map((page) =>
      page.blocks.map((block) => block.translatedText),
    ),
  );
  const recovery = await f.store.getSoundEffectImageRecovery(saved.id);
  expect(recovery?.targets.map((page) => page.pageId)).toEqual([
    saved.pages[0].id,
  ]);
  const reloaded = await f.store.loadSoundEffectImageRecovery(saved, runId);
  if (!reloaded) throw new Error("Missing durable checkpoint");
  f.editImages.mockClear();
  await f.runner.runSoundEffectImageRecovery(f.input, reloaded, f.dependencies);
  expect(f.editImages).toHaveBeenCalledOnce();
  expect(f.editImages.mock.calls[0][0].erasedBlockIds).toEqual([
    saved.pages[0].blocks[0].id,
  ]);
  expect(await f.store.getSoundEffectImageRecovery(saved.id)).toBeNull();
});

it("holds redacted images without changing their pages, continues, and resumes after redaction review", async () => {
  const f = currentFixture;
  const { withApprovedImageRedactions } =
    await import("../src/main/imageRedactionContext");
  f.editImages.mockImplementationOnce((input) =>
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
                { x: input.page.width, y: input.page.height },
              ],
            },
          ],
        },
      ],
      () => f.images.editTranslatedPageWithCodex(input),
    ),
  );
  const errors = await f.runner.runSoundEffectImageRecovery(
    f.input,
    f.plan,
    f.dependencies,
  );
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain("번역문 저장됨 · 이미지 보류");
  expect(errors[0]).toContain("가리기를 수정한 뒤");
  expect(f.editImages).toHaveBeenCalledTimes(2);
  expect(f.plan.pages.map((page) => page.completed)).toEqual([false, true]);
  const stored = await f.dependencies.openChapter(f.chapter.id);
  expect(createPageRevision(stored.pages[0])).toBe(
    createPageRevision(f.chapter.pages[0]),
  );
  const completedRevision = createPageRevision(stored.pages[1]);
  expect(f.input.emit).toHaveBeenCalledWith(
    expect.objectContaining({ phase: "page_done", detail: errors[0] }),
  );
  const reloaded = await f.store.loadSoundEffectImageRecovery(stored, runId);
  if (!reloaded) throw new Error("Missing recovery plan");
  expect(reloaded.pages[0].error).toContain("가리기");
  f.editImages.mockClear();
  f.editImages.mockImplementationOnce((input) =>
    withApprovedImageRedactions(
      [{ ...input.page, fingerprint: "test", strokes: [] }],
      () =>
        f.images.editTranslatedPageWithCodex({
          ...input,
          output: "text",
          eraseOriginal: false,
        }),
    ),
  );
  expect(
    await f.runner.runSoundEffectImageRecovery(
      f.input,
      reloaded,
      f.dependencies,
    ),
  ).toEqual([]);
  expect(f.editImages).toHaveBeenCalledOnce();
  const finished = await f.dependencies.openChapter(f.chapter.id);
  expect(createPageRevision(finished.pages[1])).toBe(completedRevision);
  expect(await f.store.getSoundEffectImageRecovery(finished.id)).toBeNull();
});

it.each(["cancel", "storage", "stale"])(
  "stops safely on %s without applying later pages",
  async (failure) => {
    const f = currentFixture;
    const before = await readFile(f.chapterPath, "utf8");
    if (failure === "stale")
      f.plan.pages[0].revision = "page-v1:0000000000000000";
    else
      f.editImages.mockImplementation(async ({ page }) => {
        if (failure === "cancel") {
          f.input.abortController.abort();
          return { ...page, inpaintedImagePath: f.generated };
        }
        const { ImageCheckpointError } =
          await import("../src/main/pipeline/imageJobFailure");
        throw new ImageCheckpointError(new Error("disk full"));
      });
    await expect(
      f.runner.runSoundEffectImageRecovery(f.input, f.plan, f.dependencies),
    ).rejects.toThrow();
    expect(f.editImages).toHaveBeenCalledTimes(failure === "stale" ? 0 : 1);
    expect(await readFile(f.chapterPath, "utf8")).toBe(before);
    expect(f.plan.pages.every((page) => !page.completed)).toBe(true);
  },
);

it("recovers legacy approved blocks only after evidence of an attempted ImageGen call", async () => {
  const f = currentFixture;
  expect(await f.store.getSoundEffectImageRecovery(f.chapter.id)).toBeNull();
  const images = join(
    f.directory,
    "runs",
    runId,
    "codex-image",
    f.chapter.pages[0].id,
  );
  await mkdir(images, { recursive: true });
  await writeFile(
    join(images, "image-call-exec-attempt.json"),
    JSON.stringify({ purpose: "background" }),
  );
  const recovery = await f.store.getSoundEffectImageRecovery(f.chapter.id);
  expect(recovery).toMatchObject({
    runId,
    blockCount: 2,
    eraseOriginal: true,
    output: "image",
  });
  const plan = await f.store.loadSoundEffectImageRecovery(f.chapter, runId);
  expect(plan?.pages[0].reading.regions[0].translatedText).toBe("確定0");
  await expect(
    f.store.loadSoundEffectImageRecovery(f.chapter, "../../elsewhere"),
  ).rejects.toThrow("ID");
  await f.store.saveSoundEffectImageRecovery(f.plan);
  await writeFile(
    join(f.directory, "runs", runId, "sound-effect-image-recovery.json"),
    JSON.stringify({ ...f.plan, pages: [{}] }),
  );
  await expect(
    f.store.loadSoundEffectImageRecovery(f.chapter, runId),
  ).rejects.toThrow("기록");
});

const localOptions = {
  variant: "ideogram-4.6-q4",
  q4LowMemory: true,
  guideStyle: "myeongjo-bold",
  seed: 2_147_483_647,
} as const;

async function localFixture() {
  const f = currentFixture;
  const { editSoundEffectImages } =
    await import("../src/main/jobs/soundEffectImageEditing");
  const inpaint = vi.fn<typeof inpaintReviewedSoundEffectPage>(
    async (page, ids) => ({
      page: { ...page, inpaintedImagePath: f.generated },
      erasedBlockIds: ids,
      warnings: [],
    }),
  );
  const ideogram = vi.fn<typeof editTranslatedPageWithIdeogram>(
    async ({ page, onCheckpoint }) => {
      let next = page;
      for (const block of page.blocks) {
        next = {
          ...next,
          blocks: next.blocks.map((entry) =>
            entry.id === block.id ? withIdeogramLettering(entry, f.png) : entry,
          ),
        };
        await onCheckpoint?.(next);
      }
      return next;
    },
  );
  const release = vi.fn(async () => {});
  const openInpainting = vi.fn(async () => ({ inpaint, release }));
  const dependencies: SoundEffectImageRecoveryDependencies = {
    ...f.dependencies,
    imageSessions: {
      openInpainting,
      withIdeogram: async (_signal, run) => run(ideogram),
    },
  };
  f.editImages.mockImplementation((input) =>
    editSoundEffectImages(input, {
      codex: vi.fn(),
    }),
  );
  const plan = {
    ...f.plan,
    version: 2 as const,
    ideogramLettering: { ...localOptions },
  };
  return {
    ...f,
    dependencies,
    plan,
    inpaint,
    ideogram,
    release,
    openInpainting,
  };
}

async function movedFixture(space?: "normalized_1000") {
  const f = await localFixture();
  const source = f.chapter.pages[0];
  const effects: TranslationBlock[] = [0, 1].map((index) => ({
    ...source.blocks[0],
    id: `${source.id}-${runId}-sfx-block-${index + 1}`,
    textRole: "sound",
    bboxSpace: "normalized_1000",
    bbox: { x: 200 + index * 300, y: 350, w: 95, h: 115 },
    renderBbox: { x: 210 + index * 300, y: 355, w: 105, h: 125 },
    renderBboxSpace: space,
  }));
  const before: MangaPage = {
    ...source,
    inpaintedImagePath: f.generated,
    blocks: [...effects, source.blocks[1]],
  };
  const target = {
    ...f.plan.pages[0],
    revision: createPageRevision(before),
    reading: f.images.translatedPageReading(
      { ...before, blocks: effects },
      "image",
    ),
    blockIds: effects.map(({ id }) => id),
    erasedBlockIds: effects.map(({ id }) => id),
  };
  const page = structuredClone(before);
  for (const block of page.blocks.slice(0, 2))
    block.renderBboxSpace = "normalized_1000";
  const second = page.blocks[1].renderBbox;
  if (!second) throw new Error("Missing test position");
  second.y += 1000 / page.height;
  if (space) second.x -= 50;
  const plan = { ...f.plan, pages: [target] };
  const raw = JSON.parse(
    await readFile(f.chapterPath, "utf8"),
  ) as typeof f.chapter;
  raw.pages[0].blocks = page.blocks;
  raw.pages[0].inpaintedImagePath = page.inpaintedImagePath;
  await writeFile(f.chapterPath, JSON.stringify(raw));
  await f.store.saveSoundEffectImageRecovery(plan);
  const recovery = await f.store.getSoundEffectImageRecovery(f.chapter.id);
  if (!recovery) throw new Error("Missing moved recovery");
  f.input.request = {
    ...f.input.request,
    targets: recovery.targets,
    resumeImageRunId: runId,
    ideogramLettering: { ...localOptions },
  };
  return { ...f, page, before, target, plan };
}

it.each([undefined, "normalized_1000"] as const)(
  "reconstructs the exact saved revision with previous space %s and uses the current positions for generation and storage",
  async (space) => {
    const f = await movedFixture(space);
    const currentRevision = createPageRevision(f.page);
    expect(currentRevision).not.toBe(f.target.revision);
    const saveImages = vi.spyOn(f.dependencies, "saveImages");
    const saves: SoundEffectImageRecoveryPlan["pages"] = [];
    f.dependencies.saveRecovery = vi.fn(async (plan) => {
      saves.push(structuredClone(plan.pages[0]));
      await f.store.saveSoundEffectImageRecovery(plan);
    });
    const result = await f.runner.resumeSoundEffectImages(
      f.input,
      f.dependencies,
    );
    expect(result.status).toBe("completed");
    expect(f.openInpainting).not.toHaveBeenCalled();
    expect(f.ideogram).toHaveBeenCalledOnce();
    const [letter] = f.ideogram.mock.calls[0];
    const moved = f.page.blocks[1].renderBbox;
    expect(letter.page.blocks[1].renderBbox).toEqual(moved);
    expect(letter.reviewedReading?.regions[1].renderBbox).toEqual(moved);
    expect(saves[0]).toMatchObject({ revision: f.target.revision });
    expect(saves[1]).toMatchObject({
      revision: currentRevision,
      completed: false,
    });
    expect(saves[1].reading.regions[1].renderBbox).toEqual(moved);
    expect(
      vi.mocked(f.dependencies.saveRecovery).mock.invocationCallOrder[1],
    ).toBeLessThan(f.ideogram.mock.invocationCallOrder[0]);
    expect(saveImages.mock.calls[0][2]?.expectedTargets?.[0].revision).toBe(
      currentRevision,
    );
    expect(saveImages).toHaveBeenCalledTimes(2);
    const saved = await f.dependencies.openChapter(f.chapter.id);
    const [page] = saved.pages;
    expect(page.inpaintedImagePath).toBe(f.generated);
    expect(page.blocks[1]).toMatchObject({
      renderBbox: moved,
      renderBboxSpace: "normalized_1000",
      generatedLettering: { translatedText: f.page.blocks[1].translatedText },
    });
    expect(page.blocks[2]).toEqual(f.page.blocks[2]);
    // Initial retry and the moved position are the only standalone receipts.
    // The two image checkpoints are committed with their page transactions.
    expect(saves).toHaveLength(2);
    const final = await f.store.loadSoundEffectImageRecovery(saved, runId);
    expect(final?.pages[0]).toMatchObject({
      completed: true,
      revision: createPageRevision(page),
    });
  },
);

it("stops before generation if the accepted position checkpoint cannot be persisted", async () => {
  const f = await movedFixture();
  f.dependencies.saveRecovery = async (plan) => {
    if (plan.pages[0].revision !== f.target.revision)
      throw new Error("position save failed");
    await f.store.saveSoundEffectImageRecovery(plan);
  };
  await expect(
    f.runner.resumeSoundEffectImages(f.input, f.dependencies),
  ).rejects.toThrow("position save failed");
  const stored = await f.store.loadSoundEffectImageRecovery(f.chapter, runId);
  expect(stored?.pages[0].revision).toBe(f.target.revision);
  expect(f.editImages).not.toHaveBeenCalled();
});

it("keeps the approved coordinates on cancellation and resumes without a second position correction", async () => {
  const f = await movedFixture();
  const revision = createPageRevision(f.page);
  f.dependencies.saveRecovery = async (plan) => {
    await f.store.saveSoundEffectImageRecovery(plan);
    if (plan.pages[0].revision === revision) f.input.abortController.abort();
  };
  await expect(
    f.runner.resumeSoundEffectImages(f.input, f.dependencies),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(f.editImages).not.toHaveBeenCalled();
  const stored = await f.store.loadSoundEffectImageRecovery(f.chapter, runId);
  expect(stored?.pages[0]).toMatchObject({
    revision,
    completed: false,
    erasedBlockIds: f.target.blockIds,
  });
  expect(stored?.pages[0].reading.regions[1].renderBbox).toEqual(
    f.page.blocks[1].renderBbox,
  );
  f.input.abortController = new AbortController();
  f.dependencies.saveRecovery = f.store.saveSoundEffectImageRecovery;
  const result = await f.runner.resumeSoundEffectImages(
    f.input,
    f.dependencies,
  );
  expect(result.status).toBe("completed");
  expect(f.ideogram).toHaveBeenCalledOnce();
  expect(f.openInpainting).not.toHaveBeenCalled();
});

it("keeps position-only recovery exclusive to an explicit approval of the current page", async () => {
  const f = await movedFixture();
  f.input.request.resumeImageRunId = undefined;
  await expect(
    f.runner.runSoundEffectImageRecovery(f.input, f.plan, f.dependencies),
  ).rejects.toThrow("페이지가 바뀌어");
  f.input.request.resumeImageRunId = runId;
  f.input.request.targets[0].pageRevision = createSoundEffectReviewPageRevision(
    f.before,
  );
  await expect(
    f.runner.resumeSoundEffectImages(f.input, f.dependencies),
  ).rejects.toThrow("페이지가 바뀌어");
  expect(f.editImages).not.toHaveBeenCalled();
  expect(f.openInpainting).not.toHaveBeenCalled();
});

it("rejects a moved position unless every selected target is an ungenerated, erased Ideogram effect", async () => {
  const f = await movedFixture();
  const match = f.store.matchesMovedSoundEffectRevision;
  const approved = createSoundEffectReviewPageRevision(f.page);
  const codex = { ...currentFixture.plan, pages: [f.target] };
  const normalized = structuredClone(f.before);
  for (const block of normalized.blocks.slice(0, 2))
    block.renderBboxSpace = "normalized_1000";
  expect(
    match(
      f.plan,
      f.target,
      normalized,
      createSoundEffectReviewPageRevision(normalized),
    ),
  ).toBe(true);
  const pixelSource = structuredClone(f.before);
  pixelSource.blocks[0].renderBboxSpace = "pixels";
  expect(
    match(
      f.plan,
      { ...f.target, revision: createPageRevision(pixelSource) },
      f.page,
      approved,
    ),
  ).toBe(false);
  expect(match(codex, f.target, f.page, approved)).toBe(false);
  expect(
    match({ ...f.plan, eraseOriginal: false }, f.target, f.page, approved),
  ).toBe(false);
  expect(match(f.plan, f.target, f.page, undefined)).toBe(false);
  for (const update of [
    { pageId: "other" },
    { completed: true },
    { blockIds: [], erasedBlockIds: [] },
    { erasedBlockIds: f.target.blockIds.slice(1) },
    { erasedBlockIds: [f.target.blockIds[0], f.target.blockIds[0]] },
    { blockIds: ["absent"], erasedBlockIds: ["absent"] },
    { reading: { ...f.target.reading, regions: [] } },
  ]) {
    expect(
      match(f.plan, { ...f.target, ...update }, f.page, approved),
      JSON.stringify(update),
    ).toBe(false);
  }
  const artwork = withIdeogramLettering(
    f.page.blocks[0],
    f.png,
  ).generatedLettering;
  const alterations: Partial<TranslationBlock>[] = [
    { textRole: "ordinary" },
    { bboxSpace: "pixels" },
    { bboxSpace: undefined },
    { sourceText: "different source" },
    { translatedText: "new translation" },
    { renderBboxSpace: "pixels" },
    { renderBboxSpace: undefined },
    { renderBbox: undefined },
    { imageGenerationBlocked: "sexual" },
    { generatedLettering: artwork },
    { generatedLettering: { ...artwork, enabled: false } },
  ];
  for (const alteration of alterations) {
    const before = structuredClone(f.before);
    const page = structuredClone(f.page);
    Object.assign(before.blocks[0], alteration);
    Object.assign(page.blocks[0], alteration);
    const target = { ...f.target, revision: createPageRevision(before) };
    expect(
      match(f.plan, target, page, createSoundEffectReviewPageRevision(page)),
      Object.keys(alteration)[0],
    ).toBe(false);
  }
});

it("requires exact reviewed source, size, authorizations and full-page content after reversing display x/y", async () => {
  const f = await movedFixture();
  type Target = SoundEffectImageRecoveryPlan["pages"][number];
  const rejected = (
    label: string,
    change: (page: MangaPage, target: Target) => void,
  ) => {
    const page = structuredClone(f.page);
    const target = structuredClone(f.target);
    change(page, target);
    const accepted = f.store.matchesMovedSoundEffectRevision(
      f.plan,
      target,
      page,
      createSoundEffectReviewPageRevision(page),
    );
    expect(accepted, label).toBe(false);
  };
  for (const key of ["x", "y", "w", "h"] as const) {
    rejected(`source ${key}`, (page) => {
      page.blocks[0].bbox[key] += 0.001;
    });
    rejected(`reviewed display ${key}`, (_, target) => {
      target.reading.regions[0].renderBbox[key] += 0.001;
    });
  }
  rejected("missing source", (_, target) =>
    Reflect.deleteProperty(target.reading.regions[0], "sourceBbox"),
  );
  rejected("missing display", (_, target) =>
    Reflect.deleteProperty(target.reading.regions[0], "renderBbox"),
  );
  rejected("invalid coordinate", (_, target) => {
    target.reading.regions[0].renderBbox.x = Number.NaN;
  });
  rejected("unapproved", (_, target) => {
    target.reading.regions[0].action = "keep";
  });
  rejected("ordinary reading", (_, target) => {
    target.reading.regions[0].role = "ordinary";
  });
  rejected("other block moved", (page) => {
    page.blocks[2].bbox.y++;
  });
  rejected("other block text", (page) => {
    page.blocks[2].translatedText = "dialogue";
  });
  rejected("style", (page) => {
    page.blocks[1].fontSizePx++;
  });
  rejected("source file", (page) => {
    page.imagePath = "different.png";
  });
  rejected("erased image", (page) => {
    page.inpaintedImagePath = "different.png";
  });
  rejected("mask", (page) => {
    page.inpaintMaskPath = "different-mask.png";
  });
  rejected("page size", (page) => {
    page.width++;
  });
});

it("preserves the existing stop-on-stale-page policy even if later local pages are valid", async () => {
  const f = await movedFixture();
  const raw = JSON.parse(
    await readFile(f.chapterPath, "utf8"),
  ) as typeof f.chapter;
  raw.pages[0].blocks[2].translatedText = "ordinary dialogue changed";
  raw.pages[1].inpaintedImagePath = f.generated;
  await writeFile(f.chapterPath, JSON.stringify(raw));
  const second = currentFixture.plan.pages[1];
  f.plan.pages.push({
    ...second,
    revision: createPageRevision(raw.pages[1]),
    erasedBlockIds: second.blockIds,
  });
  await f.store.saveSoundEffectImageRecovery(f.plan);
  const recovery = await f.store.getSoundEffectImageRecovery(f.chapter.id);
  if (!recovery) throw new Error("Missing stale recovery");
  f.input.request.targets = recovery.targets;
  await expect(
    f.runner.resumeSoundEffectImages(f.input, f.dependencies),
  ).rejects.toThrow("페이지가 바뀌어");
  expect(f.editImages).not.toHaveBeenCalled();
  const retained = await f.store.loadSoundEffectImageRecovery(f.chapter, runId);
  expect(retained?.pages.map((page) => page.completed)).toEqual([false, false]);
  expect(retained?.pages[0].revision).toBe(f.target.revision);
});

it("defers new candidates while a previous image batch still needs recovery", async () => {
  const f = currentFixture;
  const { createPageWorkflowPlan } =
    await import("../src/shared/pageWorkflowTypes");
  const { runWorkflowSoundEffects } =
    await import("../src/main/jobs/pageWorkflowSoundEffects");
  const plan = createPageWorkflowPlan(["sfx"]);
  plan.soundEffects = {
    lettering: "codex",
    reviewBeforeGeneration: false,
    inpaintAfterTranslation: true,
    autoFontMatching: false,
  };
  await f.store.saveSoundEffectImageRecovery(f.plan);
  const extra = {
    ...f.chapter.pages[0],
    id: "extra",
    blocks: [],
    blockOrder: [],
    soundEffectReview: {
      contractVersion: 3 as const,
      producer: "hayai-regions-v1" as const,
      manualRegions: [],
      resolvedRegions: [],
      regionOverrides: [],
      regions: [
        {
          id: "FX001",
          detectorConfidence: 1,
          bbox: { x: 20, y: 20, w: 45, h: 45 },
        },
      ],
    },
  };
  const chapter = {
    ...f.chapter,
    // A new candidate can be on a page which already has a recovery error.
    pages: [
      { ...f.chapter.pages[0], soundEffectReview: extra.soundEffectReview },
      ...f.chapter.pages.slice(1),
      extra,
    ],
    pageOrder: [...f.chapter.pageOrder, extra.id],
  };
  const retry = vi.fn(async (input: SoundEffectTranslationJobInput) => {
    expect(input.request.resumeImageRunId).toBe(runId);
    expect(input.request.targets.map((t) => t.pageId)).toEqual(
      f.chapter.pageOrder,
    );
    return {
      status: "partial" as const,
      createdBlocksByPage: [],
      translatedRegionCount: 0,
      remainingRegionCount: 2,
    };
  });
  const failures = await runWorkflowSoundEffects(
    { ...f.input, plan, resuming: true },
    chapter,
    chapter.pageOrder,
    undefined,
    retry,
  );
  expect(retry).toHaveBeenCalledOnce();
  expect(failures.get(extra.id)?.message).toContain("보류된 효과음");
  for (const id of f.chapter.pageOrder)
    expect(failures.get(id)?.message).toContain("글자 생성");
});

it("resumes only the failed page in a workflow without asking for text or erasing twice", async () => {
  const f = await localFixture();
  const { createPageWorkflowPlan } =
    await import("../src/shared/pageWorkflowTypes");
  const { runWorkflowSoundEffects } =
    await import("../src/main/jobs/pageWorkflowSoundEffects");
  const plan = createPageWorkflowPlan(["sfx"]);
  plan.soundEffects = {
    lettering: "ideogram",
    reviewBeforeGeneration: true,
    inpaintAfterTranslation: true,
    autoFontMatching: false,
  };
  f.ideogram.mockImplementationOnce(async ({ page }) => {
    throw new f.images.CodexImageEditError(page, new Error("partial"));
  });
  await f.runner.runSoundEffectImageRecovery(f.input, f.plan, f.dependencies);
  const latest = await f.dependencies.openChapter(f.chapter.id);
  const [failed, done] = latest.pageOrder;
  const resume = vi.fn(async (input: SoundEffectTranslationJobInput) => {
    expect(input.ownedByPageWorkflow).toBe(true);
    expect(input.request.resumeImageRunId).toBe(runId);
    expect(input.request.targets.map((t) => t.pageId)).toEqual([failed]);
    return f.runner.resumeSoundEffectImages(input, f.dependencies);
  });
  const parent = { ...f.input, plan, resuming: true };
  f.editImages.mockClear();
  await expect(
    runWorkflowSoundEffects(parent, latest, [done], undefined, resume),
  ).rejects.toThrow("작업 범위");
  expect(resume).not.toHaveBeenCalled();
  const failedAgain = await runWorkflowSoundEffects(
    parent,
    latest,
    latest.pageOrder,
    undefined,
    resume,
  );
  expect([...failedAgain]).toEqual([]);
  expect(resume).toHaveBeenCalledOnce();
  expect(f.editImages).toHaveBeenCalledOnce();
  expect(f.editImages.mock.calls[0][0].page.id).toBe(failed);
  expect(f.openInpainting).toHaveBeenCalledOnce();
  expect(f.inpaint).toHaveBeenCalledTimes(2);
  expect(f.input.emit).not.toHaveBeenCalledWith(
    expect.objectContaining({ soundEffectTextReview: expect.anything() }),
  );
  expect(await f.store.getSoundEffectImageRecovery(f.chapter.id)).toBeNull();
  const finished = await f.dependencies.openChapter(f.chapter.id);
  await runWorkflowSoundEffects(
    parent,
    finished,
    finished.pageOrder,
    undefined,
    resume,
  );
  expect(resume).toHaveBeenCalledOnce();
});

it("resumes only the unfinished local page, preserving confirmed erasures and advancing the saved seed", async () => {
  const f = await localFixture();
  const { plan } = f;
  f.ideogram.mockImplementationOnce(async ({ page }) => {
    throw new f.images.CodexImageEditError(page, new Error("incomplete"));
  });
  const errors = await f.runner.runSoundEffectImageRecovery(
    f.input,
    plan,
    f.dependencies,
  );
  expect(errors).toHaveLength(1);
  const recovery = await f.store.getSoundEffectImageRecovery(f.chapter.id);
  if (!recovery) throw new Error("Missing Ideogram recovery");
  expect(recovery.ideogramLettering).toEqual(localOptions);
  expect(recovery.targets).toHaveLength(1);
  f.input.request = {
    ...f.input.request,
    targets: recovery.targets,
    resumeImageRunId: recovery.runId,
    ideogramLettering: { variant: localOptions.variant, seed: 777 },
  };
  f.editImages.mockClear();
  const result = await f.runner.resumeSoundEffectImages(
    f.input,
    f.dependencies,
  );
  expect(result.status).toBe("completed");
  expect(f.inpaint).toHaveBeenCalledTimes(2);
  expect(f.openInpainting).toHaveBeenCalledOnce();
  expect(f.release).toHaveBeenCalledOnce();
  expect(f.editImages).toHaveBeenCalledOnce();
  const [edit] = f.editImages.mock.calls[0];
  expect(edit.ideogramLettering).toEqual({ ...localOptions, seed: 1 });
  expect(edit.erasedBlockIds).toEqual(plan.pages[0].blockIds);
  expect(edit.page.blocks).toHaveLength(1);
  expect(edit.fullPage.blocks).toHaveLength(2);
  expect(edit.page.blocks[0].translatedText).toBe("確定0");
  expect(await f.store.getSoundEffectImageRecovery(f.chapter.id)).toBeNull();
});

function cancelAfterImageCommit(
  f: Awaited<ReturnType<typeof localFixture>>,
  shouldCancel: (page: MangaPage) => boolean,
) {
  const save = f.dependencies.saveImages;
  f.dependencies.saveImages = async (...args) => {
    const stored = await save(...args);
    if (shouldCancel(stored.pages[0])) {
      f.dependencies.saveImages = save;
      f.input.abortController.abort();
    }
    return stored;
  };
}

it("keeps a local erasure checkpoint on cancellation and rejects a late image", async () => {
  const f = await localFixture();
  const { plan } = f;
  cancelAfterImageCommit(f, (page) => page.inpaintedImagePath === f.generated);
  await expect(
    f.runner.runSoundEffectImageRecovery(f.input, plan, f.dependencies),
  ).rejects.toThrow();
  expect(f.editImages).toHaveBeenCalledOnce();
  expect(f.release).toHaveBeenCalledOnce();
  expect(f.ideogram).not.toHaveBeenCalled();
  const saved = await f.dependencies.openChapter(f.chapter.id);
  expect(saved.pages[0].inpaintedImagePath).toBe(f.generated);
  expect(saved.pages[1].inpaintedImagePath).toBeUndefined();
  const stored = await f.store.loadSoundEffectImageRecovery(saved, runId);
  expect(stored).toMatchObject({ version: 2, ideogramLettering: localOptions });
  expect(stored?.pages[0]).toMatchObject({
    erasedBlockIds: [saved.pages[0].blocks[0].id],
    completed: false,
    revision: createPageRevision(saved.pages[0]),
  });
  const recovery = await f.store.getSoundEffectImageRecovery(saved.id);
  if (!recovery) throw new Error("Missing Ideogram recovery");
  f.input.abortController = new AbortController();
  f.input.request = {
    ...f.input.request,
    targets: recovery.targets,
    resumeImageRunId: runId,
    ideogramLettering: { ...localOptions },
  };
  const resumed = await f.runner.resumeSoundEffectImages(
    f.input,
    f.dependencies,
  );
  expect(resumed.status).toBe("completed");
  expect(f.inpaint.mock.calls.map(([page]) => page.id)).toEqual([
    "page-0",
    "page-1",
  ]);
  expect(f.ideogram.mock.calls.map(([edit]) => edit.page.id)).toEqual([
    "page-0",
    "page-1",
  ]);
  expect(f.release.mock.invocationCallOrder[1]).toBeLessThan(
    f.ideogram.mock.invocationCallOrder[0],
  );
});

it("loads a pre-batch v2 run and reuses its erased pages, approved lettering and model options", async () => {
  const f = await localFixture();
  // The earlier per-page flow could stop after lettering part of page one,
  // leaving the next page entirely untouched.
  const raw = JSON.parse(
    await readFile(f.chapterPath, "utf8"),
  ) as typeof f.chapter;
  raw.pages[0].inpaintedImagePath = f.generated;
  raw.pages[0].blocks[0] = withIdeogramLettering(raw.pages[0].blocks[0], f.png);
  await writeFile(f.chapterPath, JSON.stringify(raw));
  const stored = await f.dependencies.openChapter(f.chapter.id);
  const first = stored.pages[0];
  const plan = {
    ...f.plan,
    pages: [
      {
        ...f.plan.pages[0],
        revision: createPageRevision(first),
        blockIds: first.blocks.map((block) => block.id),
        erasedBlockIds: first.blocks.map((block) => block.id),
        reading: f.images.translatedPageReading(first, "image"),
        error: "missing shared weights",
      },
      f.plan.pages[1],
    ],
  };
  const { runDir } = await f.dependencies.getRunPaths(stored.id, runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(
    join(runDir, "sound-effect-image-recovery.json"),
    JSON.stringify(plan),
  );
  const recovery = await f.store.getSoundEffectImageRecovery(stored.id);
  if (!recovery) throw new Error("Missing earlier local recovery");
  expect(recovery.blockCount).toBe(2);
  f.input.request = {
    ...f.input.request,
    targets: recovery.targets,
    resumeImageRunId: recovery.runId,
    inpaintAfterTranslation: false,
    ideogramLettering: {
      variant: localOptions.variant,
      seed: 25,
      guideStyle: "current",
    },
  };
  const result = await f.runner.resumeSoundEffectImages(
    f.input,
    f.dependencies,
  );
  expect(result.status).toBe("completed");
  expect(f.openInpainting).toHaveBeenCalledWith(
    [expect.objectContaining({ id: stored.pages[1].id })],
    f.input.context.decodeImage,
    f.input.abortController.signal,
    expect.any(Function),
  );
  expect(f.inpaint).toHaveBeenCalledOnce();
  expect(f.inpaint.mock.calls[0][1]).toEqual(plan.pages[1].blockIds);
  expect(f.release.mock.invocationCallOrder[0]).toBeLessThan(
    f.ideogram.mock.invocationCallOrder[0],
  );
  expect(
    f.ideogram.mock.calls.map(([edit]) =>
      edit.page.blocks.map((block) => block.id),
    ),
  ).toEqual([[first.blocks[1].id], plan.pages[1].blockIds]);
  for (const [edit] of f.ideogram.mock.calls) {
    expect(edit.ideogramLettering).toEqual({ ...localOptions, seed: 1 });
    expect(edit.fullPage.inpaintedImagePath).toBe(f.generated);
  }
  const chapter = await f.dependencies.openChapter(stored.id);
  expect(chapter.pages[0].blocks[0]).toEqual(first.blocks[0]);
  expect(chapter.pages[1].blocks[1]).toEqual(stored.pages[1].blocks[1]);
  expect(await f.store.getSoundEffectImageRecovery(stored.id)).toBeNull();
});

it("retries only a failed erasure within a partially lettered page and protects its saved neighbor", async () => {
  const f = await localFixture();
  const page = f.chapter.pages[0];
  const [accepted, failed] = page.blocks;
  f.plan.pages[0].blockIds = [accepted.id, failed.id];
  f.plan.pages[0].reading = f.images.translatedPageReading(page, "image");
  f.inpaint.mockImplementationOnce(async (page) => ({
    page: { ...page, inpaintedImagePath: f.generated },
    erasedBlockIds: [accepted.id],
    warnings: ["second region failed"],
  }));
  const errors = await f.runner.runSoundEffectImageRecovery(
    f.input,
    f.plan,
    f.dependencies,
  );
  expect(errors).toHaveLength(1);
  expect(errors[0]).toContain("second region failed");
  expect(f.ideogram.mock.calls[0][0].page.blocks.map(({ id }) => id)).toEqual([
    accepted.id,
  ]);
  expect(f.ideogram.mock.calls[0][0].reviewedReading?.regions[1].action).toBe(
    "keep",
  );
  expect(f.ideogram.mock.calls[1][0].page.id).toBe(f.chapter.pages[1].id);
  const saved = await f.dependencies.openChapter(f.chapter.id);
  const recovery = await f.store.getSoundEffectImageRecovery(f.chapter.id);
  if (!recovery) throw new Error("Missing failed erasure");
  expect(recovery.targets.map(({ pageId }) => pageId)).toEqual([page.id]);
  expect(recovery.blockCount).toBe(1);
  f.input.request = {
    ...f.input.request,
    targets: recovery.targets,
    resumeImageRunId: runId,
    ideogramLettering: { ...localOptions },
  };
  const resumed = await f.runner.resumeSoundEffectImages(
    f.input,
    f.dependencies,
  );
  expect(resumed.status).toBe("completed");
  expect(f.inpaint).toHaveBeenCalledTimes(3);
  expect(f.ideogram).toHaveBeenCalledTimes(3);
  const [current, blockIds, , , options] = f.inpaint.mock.calls[2];
  expect(blockIds).toEqual([failed.id]);
  expect(current.inpaintedImagePath).toBe(f.generated);
  expect(options.protectedMask?.some(Boolean)).toBe(true);
  const [edit] = f.ideogram.mock.calls[2];
  expect(edit.page.blocks.map(({ id }) => id)).toEqual([failed.id]);
  expect(edit.reviewedReading?.regions[0].action).toBe("keep");
  const final = await f.dependencies.openChapter(f.chapter.id);
  expect(final.pages[0].blocks[0]).toEqual(saved.pages[0].blocks[0]);
  expect(final.pages[0].blocks[1].generatedLettering).toBeDefined();
  expect(final.pages[1]).toEqual(saved.pages[1]);
  expect(await f.store.getSoundEffectImageRecovery(f.chapter.id)).toBeNull();
});

it("persists each letter and resumes after one cancelled candidate without repeating either erasure", async () => {
  const f = await localFixture();
  const first = f.chapter.pages[0];
  f.plan.pages[0].blockIds = first.blocks.map(({ id }) => id);
  f.plan.pages[0].reading = f.images.translatedPageReading(first, "image");
  cancelAfterImageCommit(f, (page) =>
    Boolean(page.blocks[0].generatedLettering),
  );
  await expect(
    f.runner.runSoundEffectImageRecovery(f.input, f.plan, f.dependencies),
  ).rejects.toMatchObject({ name: "AbortError" });
  const chapter = await f.dependencies.openChapter(f.chapter.id);
  expect(
    chapter.pages.every((page) => page.inpaintedImagePath === f.generated),
  ).toBe(true);
  expect(chapter.pages[0].blocks[0].generatedLettering).toBeDefined();
  expect(chapter.pages[0].blocks[1].generatedLettering).toBeUndefined();
  const recovery = await f.store.getSoundEffectImageRecovery(f.chapter.id);
  if (!recovery) throw new Error("Missing partial lettering recovery");
  expect(recovery.blockCount).toBe(2);
  f.input.abortController = new AbortController();
  f.input.request = {
    ...f.input.request,
    targets: recovery.targets,
    resumeImageRunId: runId,
    ideogramLettering: { ...localOptions },
  };
  f.ideogram.mockClear();
  const result = await f.runner.resumeSoundEffectImages(
    f.input,
    f.dependencies,
  );
  expect(result.status).toBe("completed");
  expect(f.openInpainting).toHaveBeenCalledOnce();
  expect(f.inpaint).toHaveBeenCalledTimes(2);
  expect(
    f.ideogram.mock.calls.map(([edit]) => edit.page.blocks.map(({ id }) => id)),
  ).toEqual([[first.blocks[1].id], f.plan.pages[1].blockIds]);
  expect(await f.store.getSoundEffectImageRecovery(f.chapter.id)).toBeNull();
});

it("excludes a fully lettered page when cancelled immediately after its final image checkpoint", async () => {
  const f = await localFixture();
  cancelAfterImageCommit(f, (page) =>
    Boolean(page.blocks[0].generatedLettering),
  );
  await expect(
    f.runner.runSoundEffectImageRecovery(f.input, f.plan, f.dependencies),
  ).rejects.toMatchObject({ name: "AbortError" });
  const recovery = await f.store.getSoundEffectImageRecovery(f.chapter.id);
  expect(recovery?.targets.map((target) => target.pageId)).toEqual(["page-1"]);
  expect(recovery?.blockCount).toBe(1);
});

it("refuses mismatched Codex, Q4 and Q8 resumes before any image edit", async () => {
  const f = currentFixture;
  f.input.request.resumeImageRunId = runId;
  const local = {
    ...f.plan,
    version: 2 as const,
    ideogramLettering: localOptions,
  };
  await f.store.saveSoundEffectImageRecovery(local);
  const resume = () =>
    f.runner.resumeSoundEffectImages(f.input, f.dependencies);
  await expect(resume()).rejects.toThrow("모델");
  f.input.request.ideogramLettering = { variant: "ideogram-4.6-q8", seed: 42 };
  await expect(resume()).rejects.toThrow("모델");
  await f.store.saveSoundEffectImageRecovery(f.plan);
  await expect(resume()).rejects.toThrow("모델");
  expect(f.editImages).not.toHaveBeenCalled();
});

it("rejects malformed local checkpoints instead of falling back to legacy Codex image evidence", async () => {
  const f = currentFixture;
  const runDir = join(f.directory, "runs", runId);
  const images = join(runDir, "codex-image", f.chapter.pages[0].id);
  await mkdir(images, { recursive: true });
  await writeFile(
    join(images, "image-call-legacy.json"),
    JSON.stringify({ purpose: "background" }),
  );
  for (const patch of [
    null,
    { version: 2 },
    { version: 2, ideogramLettering: null },
    { version: 2, ideogramLettering: { variant: "guide", seed: 42 } },
    {
      version: 2,
      ideogramLettering: { ...localOptions, variant: "ideogram-4.6-q8" },
    },
    { version: 2, ideogramLettering: localOptions, output: "text" },
    { version: 1, ideogramLettering: localOptions },
    { version: 3, ideogramLettering: localOptions },
  ]) {
    await writeFile(
      join(runDir, "sound-effect-image-recovery.json"),
      JSON.stringify(patch && { ...f.plan, ...patch }),
    );
    await expect(
      f.store.loadSoundEffectImageRecovery(f.chapter, runId),
    ).rejects.toThrow("기록");
  }
});
