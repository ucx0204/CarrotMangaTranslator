import { expect, it, vi } from "vitest";
import { createSoundEffectRoutingFixture as fixture } from "./soundEffectRoutingFixture";
import { runSoundEffectTranslationJob } from "../src/main/jobs/soundEffectTranslationJobRunner";
import type { SoundEffectTranslationJobInput } from "../src/main/jobs/translationJobTypes";
import { runWorkflowSoundEffects } from "../src/main/jobs/pageWorkflowSoundEffects";
import {
  failWorkflowReceipt,
  workflowReceipt,
  completeWorkflowReceipt,
  workflowStageComplete,
} from "../src/main/application/pageWorkflowReceipts";
import {
  inpaintCreatedSoundEffectBlocks,
  type SoundEffectInpaintingDependencies,
} from "../src/main/jobs/soundEffectTargetedInpainting";
import { makeBlock, makeChapter } from "./unifiedInpaintingUiFixtures";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";

vi.mock("electron", () => ({ app: { isPackaged: false } }));
it("runs page-workflow effects in one owned pass, suppresses nested completion and retries only uncleaned blocks", async () => {
  const f = fixture(3, 2);
  const chapter = await f.dependencies.openChapter(f.input.request.chapterId);
  const [first, second] = chapter.pages;
  const selected = [first.id, second.id];
  const parent = {
    ...f.input,
    context: { ...f.input.context, executionSettings: f.settings },
    emit: vi.fn(),
  };
  const ui = { sfxInpaintAfterTranslationDefault: true };
  const run = vi.fn(async (input: SoundEffectTranslationJobInput) => {
    const result = await runSoundEffectTranslationJob(input, f.dependencies);
    return { ...result, warnings: ["OCR 판독과 다릅니다."] };
  });
  vi.mocked(f.dependencies.inpaintCreatedBlocks).mockImplementationOnce(
    async (_, entries) => {
      expect(entries.map((entry) => entry.pageId)).toEqual(selected);
      return {
        changedPageIds: selected,
        warnings: ["partial erase"],
        partialPages: new Map([[second.id, [entries[1].blockIds[0]]]]),
      };
    },
  );
  const issues = await runWorkflowSoundEffects(
    parent,
    chapter,
    selected,
    ui,
    run,
  );
  expect(run).toHaveBeenCalledOnce();
  expect(f.dependencies.translateRegions).toHaveBeenCalledTimes(2);
  expect(f.dependencies.appendResolvedBlocks).toHaveBeenCalledTimes(2);
  expect(f.dependencies.inpaintCreatedBlocks).toHaveBeenCalledOnce();
  expect(f.editImages).not.toHaveBeenCalled();
  expect(f.dispose).toHaveBeenCalledOnce();
  expect(parent.emit).toHaveBeenCalledWith(
    expect.objectContaining({ phase: "inpainting_running" }),
  );
  expect(
    parent.emit.mock.calls.every(
      ([event]) => event.status === "running" || event.status === "starting",
    ),
  ).toBe(true);
  const saved = await f.dependencies.openChapter(chapter.id);
  const current = saved.pages[1];
  expect(current.blocks).toHaveLength(2);
  const retryBlockIds = [current.blocks[1].id];
  expect(Array.from(issues.keys())).toEqual([second.id]);
  expect(issues.get(second.id)?.retryBlockIds).toEqual(retryBlockIds);
  const config = {
    runId: parent.id,
    plan: createPageWorkflowPlan(["translate", "sfx"]),
  };
  const before = completeWorkflowReceipt(
    workflowReceipt(config, second),
    second,
    second,
    "translate",
  );
  saved.pages[1] = failWorkflowReceipt(
    workflowReceipt(config, before),
    current,
    current,
    "sfx",
    "partial",
    retryBlockIds,
  );
  expect(
    workflowStageComplete(
      workflowReceipt(config, saved.pages[1]),
      saved.pages[1],
      "translate",
    ),
  ).toBe(true);
  const erase = vi.fn(async () => ({
    changedPageIds: [second.id],
    partialPages: new Map([[second.id, retryBlockIds]]),
    warnings: [],
  }));
  expect(
    (await runWorkflowSoundEffects(parent, saved, selected, ui, run, erase))
      .size,
  ).toBe(0);
  expect(run).toHaveBeenCalledOnce();
  expect(erase).toHaveBeenCalledWith(
    chapter.id,
    [{ pageId: second.id, blockIds: retryBlockIds }],
    expect.any(Function),
    parent.abortController.signal,
    undefined,
    expect.any(Function),
  );
  expect(saved.pages[2].blocks).toHaveLength(0);
  await runWorkflowSoundEffects(
    { ...parent, id: "other" },
    saved,
    selected,
    ui,
    run,
    erase,
  );
  expect(erase).toHaveBeenCalledOnce();
});

it("combines old and new effects on the same background and reports a genuine partial erase", async () => {
  const chapter = makeChapter();
  const page = chapter.pages[0];
  page.blocks = ["already", "new", "dialogue"].map((id) => ({
    ...makeBlock(),
    id,
  }));
  const updatePages = vi.fn(async () => chapter);
  const release = vi.fn();
  const dependencies: SoundEffectInpaintingDependencies = {
    getAppPaths: () => ({}) as never,
    getAppSettings: async () => {
      const settings = resolveDefaultAppSettings({});
      settings.inpainting = { ...settings.inpainting, model: "flux-klein" };
      return settings;
    },
    acquireEngine: async () =>
      ({ engine: { model: "flux-klein" }, release }) as never,
    createBubbleLayoutRunner: () => ({
      runPage: async () => ({ patches: [] }),
    }),
    openChapter: async () => chapter,
    inpaintPage: async (input) => ({
      page: input,
      blocksErased: 1,
      erasedBlockIds: ["new"],
    }),
    updatePages,
  };
  const f = fixture();
  const emitter = vi.fn();
  const { maybeInpaintTranslatedSoundEffectBlocks } =
    await import("../src/main/jobs/soundEffectTranslationInpainting");
  const state = f.input.state;
  state.createdBlocksByPage = [
    { pageId: page.id, blockIds: ["already"] },
    { pageId: page.id, blockIds: ["new"] },
    { pageId: "missing", blockIds: ["absent"] },
  ];
  const inpaint = vi.fn<typeof inpaintCreatedSoundEffectBlocks>(
    async (chapterId, targets, decode, signal, _deps, progress) => {
      progress?.("준비 중");
      return inpaintCreatedSoundEffectBlocks(
        chapterId,
        targets,
        decode,
        signal,
        dependencies,
        progress,
      );
    },
  );
  await maybeInpaintTranslatedSoundEffectBlocks({
    ...f.input,
    emit: emitter,
    inpaintCreatedBlocks: inpaint,
    pageTotal: 2,
  });
  expect(inpaint).toHaveBeenCalledOnce();
  expect(inpaint.mock.calls[0][1]).toEqual([
    { pageId: page.id, blockIds: ["already", "new"] },
    { pageId: "missing", blockIds: ["absent"] },
  ]);
  expect(emitter).toHaveBeenCalledWith(
    expect.objectContaining({ detail: "준비 중" }),
  );
  expect(updatePages).toHaveBeenCalledOnce();
  expect(state.erasureResult?.partialPages?.get(page.id)).toEqual(["new"]);
  expect(state.warnings.join(" ")).toContain("already");
  expect(state.warnings.join(" ")).toContain("missing");
  expect(release).toHaveBeenCalledOnce();
});

it("skips blank and excluded pages, keeps only failed targets and honours cancellation", async () => {
  const f = fixture(2);
  const chapter = await f.dependencies.openChapter(f.input.request.chapterId);
  const [first, second] = chapter.pages;
  first.name = "001.webp";
  second.name = "002.webp";
  const run = vi.fn<typeof runSoundEffectTranslationJob>(async (input) => ({
    status: "partial",
    chapter: input.state.chapter ?? undefined,
    remainingRegionCount: 2,
    translatedRegionCount: 0,
    createdBlocksByPage: [],
    warnings: ["002.webp / FX001 보류"],
  }));
  expect(
    (await runWorkflowSoundEffects(f.input, chapter, [], undefined, run)).size,
  ).toBe(0);
  expect(run).not.toHaveBeenCalled();
  const failures = await runWorkflowSoundEffects(
    f.input,
    chapter,
    chapter.pageOrder,
    undefined,
    run,
  );
  expect(failures.get(first.id)?.message).toContain("후보가 남아");
  expect(failures.get(second.id)?.message).toContain("002.webp");
  expect(run.mock.calls[0][0].request).toMatchObject({
    autoFontMatching: false,
    inpaintAfterTranslation: false,
  });
  run.mockImplementationOnce(async () => {
    f.input.abortController.abort();
    return {
      status: "cancelled",
      chapter,
      createdBlocksByPage: [],
      remainingRegionCount: 2,
      translatedRegionCount: 0,
    };
  });
  await expect(
    runWorkflowSoundEffects(
      f.input,
      chapter,
      chapter.pageOrder,
      undefined,
      run,
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
});

it("keeps untranslated candidates pending without starting an empty image batch", async () => {
  const f = fixture();
  const chapter = await f.dependencies.openChapter(f.input.request.chapterId);
  const plan = createPageWorkflowPlan(["sfx"]);
  plan.soundEffects = {
    lettering: "ideogram",
    reviewBeforeGeneration: false,
    inpaintAfterTranslation: true,
    autoFontMatching: false,
  };
  f.dependencies.translateRegions = async () => ({
    items: [],
    warnings: ["보류"],
  });
  const failures = await runWorkflowSoundEffects(
    { ...f.input, plan },
    chapter,
    chapter.pageOrder,
    undefined,
    (input) => runSoundEffectTranslationJob(input, f.dependencies),
  );
  expect(failures.get(chapter.pages[0].id)?.message).toContain("후보를 남겨");
  expect(f.editImages).not.toHaveBeenCalled();
  expect(f.saveImageRecovery).not.toHaveBeenCalled();
  expect(f.appendResolvedPages).not.toHaveBeenCalled();
});
