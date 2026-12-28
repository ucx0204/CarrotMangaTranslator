import type {
  RegionAnalysisRequest,
  StartSoundEffectTranslationRequest,
  StartSoundEffectTranslationResult,
} from "../src/shared/analysisTypes";
import type { BBox } from "../src/shared/textTypes";
import { buildRegionTranslationRequest } from "../src/renderer/src/lib/regionTranslationOptions";
import { RegionAnalysisRequestSchema } from "../src/shared/ipcJobSchemas";
import type { CodexAccountSnapshot } from "../src/shared/codexAccountTypes";
import React from "react";
import { render, fireEvent, screen, waitFor } from "@testing-library/react";
import { RegionTranslationModal } from "../src/renderer/src/components/RegionTranslationModal";
import { codexConnection } from "../src/renderer/src/api/codexConnection";
import { canUseCodexImages } from "../src/shared/codexCapabilities";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import type { JobEvent } from "../src/shared/jobTypes";
/** @vitest-environment jsdom */
import { useRegionTranslationDialog } from "../src/renderer/src/hooks/useRegionTranslationDialog";
import { makePage, makeChapter } from "./unifiedInpaintingUiFixtures";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  useTranslateRegionsAction,
  useTranslateSelectedRegionAction,
} from "../src/renderer/src/hooks/useTranslateSelectedRegionAction";
import {
  buildPrepareRequest,
  createSoundEffectDraftPages,
} from "../src/renderer/src/components/soundEffectTranslationDraft";
import { useTranslateSoundEffectsAction } from "../src/renderer/src/hooks/useTranslateSoundEffectsAction";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import {
  createPageRevision,
  createSoundEffectReviewPageRevision,
} from "../src/shared/pageRevision";
import type { MangaPage, ChapterSnapshot } from "../src/shared/libraryTypes";
import type { UseTranslationActionsOptions } from "../src/renderer/src/hooks/translationActionTypes";
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  codexConnection.publish(null);
  document
    .querySelectorAll(".work-center-handoff-ghost")
    .forEach((node) => node.remove());
});
function setupRegionAction() {
  const page: MangaPage = {
    id: "p",
    name: "page",
    imagePath: "original.png",
    dataUrl: "",
    width: 800,
    height: 1200,
    blocks: [],
    analysisStatus: "idle",
    createdAt: "",
    updatedAt: "",
  };
  const chapter: ChapterSnapshot = {
    id: "c",
    workId: "w",
    title: "chapter",
    pageOrder: [page.id],
    pages: [page],
    sourceKind: "images",
    status: "idle",
    createdAt: "",
    updatedAt: "",
  };
  const saved = {
    ...chapter,
    pages: [{ ...page, imagePath: "saved-new-version.png" }],
  };
  const currentChapterRef = { current: chapter };
  const recordImageEdit = vi.fn();
  const beforeTranslate = vi.fn(async () => {});
  const options: UseTranslationActionsOptions = {
    beforeTranslate,
    clearPageImageCache: vi.fn(),
    clearRetouchHistory: vi.fn(),
    library: { workOrder: [], works: [] },
    setCurrentChapter: vi.fn(),
    setFlowActive: vi.fn(),
    setShowBlockChrome: vi.fn(),
    currentChapter: chapter,
    currentChapterRef,
    selectedPage: page,
    jobActive: false,
    saveNow: async () => {
      currentChapterRef.current = saved;
    },
    recordImageEdit,
    setJobState: vi.fn(),
    mergeLiveChapter: vi.fn(),
    syncSavedPageVersion: vi.fn(),
    refreshLibrary: async () => undefined,
    pushStatus: vi.fn(),
    setSelectedBlockId: vi.fn(),
  };
  return {
    options,
    currentChapterRef,
    chapter,
    page,
    saved,
    recordImageEdit,
    beforeTranslate,
  };
}
it("sends just failed region IDs after saving the current revision on each attempt", async () => {
  const { options, saved, recordImageEdit, currentChapterRef } =
    setupRegionAction();
  const { finishRegionBatch } =
    await import("../src/renderer/src/lib/regionBatchSelection");
  const { makeBlock } = await import("./helpers/workspacePointerFixtures");
  const items = Array.from({ length: 10 }, (_, i) => ({
    id: crypto.randomUUID(),
    bbox: { x: i * 50, y: 0, w: 50, h: 60 },
    number: i + 1,
  }));
  const after = {
    ...saved,
    pages: [{ ...saved.pages[0], blocks: [makeBlock()] }],
  };
  const translateRegions = vi
    .fn()
    .mockResolvedValueOnce({
      status: "partial",
      history: { transactionId: "first" },
      chapter: after,
      blockIds: ["block-1"],
      pageId: "p",
      outcomes: items.map(({ id }, i) => ({
        id,
        status: i === 6 ? "failed" : "translated",
      })),
    })
    .mockResolvedValueOnce({
      status: "completed",
      outcomes: [{ id: items[6].id, status: "translated" }],
    });
  window.mangaApi = createTestMangaGatewayStub({ translateRegions });
  const hook = renderHook(() =>
    useTranslateRegionsAction(options, {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      success: vi.fn(),
    }),
  );
  const result = await hook.result.current(
    items.map(({ id, bbox }) => ({ id, bbox })),
  );
  expect(recordImageEdit).toHaveBeenCalledTimes(1);
  const selection = finishRegionBatch(
    { pageId: "p", selectedId: null, items },
    result,
  );
  expect(selection?.summary).toEqual({ done: 9, failed: 1, empty: 0 });
  expect(translateRegions.mock.calls[0][0].pageRevision).toBe(
    createPageRevision(saved.pages[0]),
  );
  options.saveNow = async () => {
    currentChapterRef.current = after;
  };
  hook.rerender();
  const retry = await hook.result.current(
    (selection?.items ?? []).map(({ id, bbox }) => ({ id, bbox })),
  );
  expect(translateRegions.mock.calls[1][0]).toEqual({
    chapterId: "c",
    pageId: "p",
    pageRevision: createPageRevision(after.pages[0]),
    regions: [{ id: items[6].id, bbox: items[6].bbox }],
  });
  expect(retry?.status).toBe("completed");
});

it("sends the saved region revision and registers the background/block undo transaction", async () => {
  const { options, chapter, page, saved, recordImageEdit, beforeTranslate } =
    setupRegionAction();
  const translateRegion = vi.fn(async () => ({
    status: "completed" as const,
    chapter: saved,
    pageId: page.id,
    blockIds: [],
    history: { transactionId: "region-undo" },
  }));
  window.mangaApi = createTestMangaGatewayStub({ translateRegion });
  const { result } = renderHook(() =>
    useTranslateSelectedRegionAction(options, {
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      success: vi.fn(),
    }),
  );
  await act(async () =>
    expect(
      await result.current(
        { x: 100, y: 100, w: 400, h: 400 },
        { eraseOriginal: true },
      ),
    ).toBe(true),
  );
  expect(translateRegion).toHaveBeenCalledWith(
    expect.objectContaining({
      eraseOriginal: true,
      pageRevision: createPageRevision(saved.pages[0]),
    }),
  );
  expect(recordImageEdit).toHaveBeenCalledWith(
    expect.objectContaining({
      transactionId: "region-undo",
      chapterId: chapter.id,
    }),
  );
  expect(beforeTranslate).toHaveBeenCalledOnce();
  const codexTypesetting = buildRegionTranslationRequest(
    resolveDefaultAppSettings({}),
    { output: "image", eraseOriginal: false },
  ).codexTypesetting;
  await act(async () => {
    await result.current(
      { x: 100, y: 100, w: 400, h: 400 },
      { codexTypesetting },
    );
  });
  expect(beforeTranslate).toHaveBeenCalledTimes(2);
});

it("passes image inversion through IPC and drops it for text output", () => {
  const options = buildRegionTranslationRequest(null, {
    output: "image",
    eraseOriginal: false,
    invertColors: true,
  });
  const request = RegionAnalysisRequestSchema.parse({
    ...options,
    chapterId: "11111111-1111-4111-8111-111111111111",
    pageId: "22222222-2222-4222-8222-222222222222",
    bbox: { x: 0, y: 0, w: 500, h: 500 },
  });
  expect(request.codexTypesetting?.invertColors).toBe(true);
  expect(request.eraseOriginal).toBe(false);
  for (const eraseOriginal of [false, true]) {
    expect(
      buildRegionTranslationRequest(null, {
        output: "text",
        eraseOriginal,
        eraseEngine: "codex",
        invertColors: true,
      }).codexTypesetting?.invertColors,
    ).toBeUndefined();
  }
});

it("uses the lettering version independently and rejects ambiguous region jobs", () => {
  const settings = resolveDefaultAppSettings({});
  settings.runtimeHardware = {
    ...settings.runtimeHardware,
    gpuVendor: "nvidia",
  };
  settings.inpainting = { model: "ideogram-4.6-q8" };
  settings.ideogramLettering = { model: "ideogram-4.6-q4", q4LowMemory: true };
  const choices = {
    output: "image",
    generator: "ideogram",
    eraseOriginal: true,
    eraseEngine: "codex",
    invertColors: true,
  } as const;
  const request = {
    chapterId: crypto.randomUUID(),
    pageId: crypto.randomUUID(),
    bbox: { x: 0, y: 0, w: 500, h: 500 },
    textReviewSessionId: crypto.randomUUID(),
    ...buildRegionTranslationRequest(settings, choices),
  };
  expect(RegionAnalysisRequestSchema.parse(request).ideogramLettering).toEqual({
    variant: "ideogram-4.6-q4",
    q4LowMemory: true,
    seed: 42,
    guideStyle: "current",
  });
  expect(request.codexTypesetting).toBeUndefined();
  expect(
    buildRegionTranslationRequest(null, choices).ideogramLettering,
  ).toEqual({
    variant: "ideogram-4.6-q4",
    q4LowMemory: false,
    seed: 42,
    guideStyle: "current",
  });
  const codex = buildRegionTranslationRequest(settings, {
    ...choices,
    generator: "codex",
  });
  expect(
    RegionAnalysisRequestSchema.safeParse({ ...request, ...codex }).success,
  ).toBe(false);
  expect(
    RegionAnalysisRequestSchema.safeParse({
      ...request,
      textReviewSessionId: undefined,
    }).success,
  ).toBe(false);
  settings.ideogramLettering = { model: "ideogram-4.6-q8", q4LowMemory: false };
  expect(
    buildRegionTranslationRequest(settings, choices).ideogramLettering,
  ).toEqual({
    variant: "ideogram-4.6-q8",
    seed: 42,
    guideStyle: "current",
  });
  expect(
    buildRegionTranslationRequest(settings, {
      ...choices,
      output: "text",
      eraseEngine: "default",
    }),
  ).toEqual({ eraseOriginal: true });
});

it.each(["before-save", "during-save", "changed-background"] as const)(
  "refreshes SFX approval only for the local receipt and automatic mask (%s)",
  async (timing) => {
    const options = regionOptions();
    const chapter = options.currentChapter;
    if (!chapter) throw new Error("Missing fixture chapter");
    const page = { ...chapter.pages[0], inpaintedImagePath: "background.png" };
    const before = { ...chapter, pages: [page] };
    const cached = {
      ...page,
      inpaintMaskPath: "derived.png",
      maskProvenance: "derived-diff" as const,
    };
    const saved: MangaPage = {
      ...cached,
      translationCompletion: { workflow: "erase-original", status: "pending" },
      inpaintedImagePath:
        timing === "changed-background" ? "edit.png" : page.inpaintedImagePath,
    };
    options.currentChapter = before;
    options.currentChapterRef.current =
      timing === "before-save" ? { ...before, pages: [cached] } : before;
    options.saveNow = async () => {
      options.currentChapterRef.current = { ...before, pages: [saved] };
    };
    const prepare = vi.fn(async () => ({
      chapter: before,
      targets: [],
      includedRegionCount: 0,
      dismissedRegionCount: 0,
    }));
    window.mangaApi = createTestMangaGatewayStub({
      prepareSoundEffectTranslation: prepare,
    });
    const { result } = renderHook(() =>
      useTranslateSoundEffectsAction(options, {
        success: vi.fn(),
        error: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
      }),
    );
    const draft = {
      pageId: page.id,
      pageRevision: createSoundEffectReviewPageRevision(page),
      includedRegionIds: ["FX001"],
      editedRegions: [],
      addedRegions: [],
      dismissedRegionIds: [],
    };
    await act(async () => {
      await result.current([], false, false, {
        chapterId: chapter.id,
        pages: [draft],
      });
    });
    expect(prepare).toHaveBeenCalledWith({
      chapterId: chapter.id,
      pages: [
        {
          ...draft,
          pageRevision: createSoundEffectReviewPageRevision(
            timing === "changed-background" ? page : saved,
          ),
        },
      ],
    });
  },
);

it("reports excluded SFX as remaining without starting a model when every candidate is excluded", async () => {
  const options = regionOptions();
  const chapter = options.currentChapter;
  if (!chapter) throw new Error("Missing fixture chapter");
  chapter.pages = [
    {
      ...chapter.pages[0],
      blocks: [],
      soundEffectReview: {
        contractVersion: 3,
        producer: "hayai-regions-v1",
        regionOverrides: [],
        manualRegions: [],
        resolvedRegions: [],
        regions: [
          {
            id: "FX-excluded",
            bbox: { x: 50, y: 50, w: 100, h: 100 },
            detectorConfidence: 0.9,
          },
        ],
      },
    },
  ];
  options.currentChapterRef.current = chapter;
  options.mergeLiveChapter = vi.fn();
  options.beforeTranslate = vi.fn(async () => {});
  const draft = createSoundEffectDraftPages(chapter);
  draft[0].regions[0].included = false;
  const request = buildPrepareRequest(chapter.id, draft);
  const prepareSoundEffectTranslation = vi.fn(async () => ({
    chapter,
    targets: [],
    includedRegionCount: 0,
    dismissedRegionCount: 0,
  }));
  const startSoundEffectTranslation = vi.fn();
  window.mangaApi = createTestMangaGatewayStub({
    prepareSoundEffectTranslation,
    startSoundEffectTranslation,
  });
  const { result } = renderHook(() =>
    useTranslateSoundEffectsAction(options, {
      success: vi.fn(),
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
    }),
  );
  await act(async () => {
    expect(await result.current([], false, false, request)).toMatchObject({
      status: "completed",
      translatedRegionCount: 0,
      remainingRegionCount: 1,
      chapter,
    });
  });
  expect(prepareSoundEffectTranslation).toHaveBeenCalledWith(request);
  expect(options.mergeLiveChapter).toHaveBeenCalledWith(chapter);
  expect(startSoundEffectTranslation).not.toHaveBeenCalled();
  expect(options.beforeTranslate).not.toHaveBeenCalled();
});

function regionOptions(): UseTranslationActionsOptions {
  const page = makePage();
  const chapter = makeChapter();
  const noop = () => {};
  const options: UseTranslationActionsOptions = {
    currentChapter: chapter,
    currentChapterRef: { current: chapter },
    selectedPage: page,
    jobActive: false,
    library: { workOrder: [], works: [] },
    clearPageImageCache: noop,
    clearRetouchHistory: noop,
    mergeLiveChapter: noop,
    pushStatus: noop,
    refreshLibrary: async () => {},
    saveNow: async () => {},
    syncSavedPageVersion: noop,
    recordImageEdit: noop,
    setJobState: noop,
    setCurrentChapter: noop,
    setFlowActive: noop,
    setShowBlockChrome: noop,
    setSelectedBlockId: noop,
  };

  return options;
}

it("routes an explicit SFX output to Codex while preserving ordinary preparation and saved settings", async () => {
  const options = regionOptions();
  const settings = resolveDefaultAppSettings({});
  settings.modelProvider = "openai-api";
  options.settings = settings;
  options.beforeTranslate = vi.fn(async () => {});
  const chapter = options.currentChapter;
  if (!chapter) throw new Error("Missing fixture chapter");
  const startSoundEffectTranslation = vi.fn<
    (
      request: StartSoundEffectTranslationRequest,
    ) => Promise<StartSoundEffectTranslationResult>
  >(async () => ({
    status: "completed" as const,
    chapter,
    createdBlocksByPage: [],
    translatedRegionCount: 1,
    remainingRegionCount: 0,
  }));
  window.mangaApi = createTestMangaGatewayStub({ startSoundEffectTranslation });
  const original = structuredClone(settings);
  const { result } = renderHook(() =>
    useTranslateSoundEffectsAction(options, {
      success: vi.fn(),
      error: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
    }),
  );
  const targets = [
    {
      pageId: chapter.pages[0].id,
      pageRevision: createSoundEffectReviewPageRevision(chapter.pages[0]),
    },
  ];
  await act(() => result.current(targets, true, false, undefined, "image"));
  expect(startSoundEffectTranslation).toHaveBeenLastCalledWith(
    expect.objectContaining({
      codexTypesetting: expect.objectContaining({ sfxRendering: "image" }),
      inpaintAfterTranslation: true,
    }),
  );
  expect(options.beforeTranslate).toHaveBeenCalledOnce();
  await act(() => result.current(targets, false, false, undefined, "font"));
  expect(startSoundEffectTranslation).toHaveBeenLastCalledWith(
    expect.objectContaining({
      codexTypesetting: expect.objectContaining({ sfxRendering: "font" }),
      inpaintAfterTranslation: false,
    }),
  );
  await act(() => result.current(targets));
  expect(options.beforeTranslate).toHaveBeenCalledTimes(3);
  expect(startSoundEffectTranslation.mock.calls.at(-1)?.[0]).not.toHaveProperty(
    "codexTypesetting",
  );
  expect(settings).toEqual(original);
});

it("reviews one batch on the full page and lets the user cancel without saving", async () => {
  const listeners = new Set<(event: JobEvent) => void>();
  const cancelJob = vi.fn(async () => true);
  window.mangaApi = createTestMangaGatewayStub({
    cancelJob,
    onJobEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  const options = regionOptions();
  let finish: () => void = () => {};
  const batch = vi.fn<
    NonNullable<Parameters<typeof useRegionTranslationDialog>[2]>
  >(async (_items, sessionId) => {
    listeners.forEach((listener) =>
      listener({
        id: "batch-job",
        status: "running",
        kind: "gemma-analysis",
        progressText: "번역문 확인",
        regionRequestId: sessionId,
        regionTextReview: {
          sessionId,
          regions: [
            {
              id: "r",
              sourceText: "ハイ",
              translatedText: "네",
              sourceBbox: { x: 25, y: 85, w: 250, h: 240 },
            },
          ],
        },
      }),
    );
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return { status: "cancelled" };
  });
  const { result } = renderHook(() =>
    useRegionTranslationDialog(options, vi.fn(), batch),
  );
  const selected = [
    { id: crypto.randomUUID(), bbox: { x: 10, y: 75, w: 320, h: 330 } },
  ];
  let pending: ReturnType<typeof result.current.runBatch> | undefined;
  act(() => {
    pending = result.current.runBatch(selected);
  });
  expect(result.current.dialog?.bbox).toEqual({ x: 0, y: 0, w: 1000, h: 1000 });
  expect(result.current.dialog?.initial.output).toBe("text");
  expect(result.current.dialog?.review?.regions[0].translatedText).toBe("네");
  await act(async () => {
    await result.current.runBatch(selected);
  });
  expect(batch).toHaveBeenCalledOnce();
  act(() => result.current.dialog?.onClose());
  expect(cancelJob).toHaveBeenCalledOnce();
  await act(async () => {
    finish();
    await pending;
  });
  expect(result.current.dialog).toBeNull();
  expect(listeners.size).toBe(0);
});

it.each(["codex", "ideogram", "text"])(
  "keeps the submitted %s generator through page changes and failed review edits",
  async (generator) => {
    const settings = resolveDefaultAppSettings({});
    settings.modelProvider = "openai-api";
    settings.codex.reasoningEffort = "low";
    const account: CodexAccountSnapshot = {
      authenticated: true,
      accountKind: "chatgpt" as const,
      email: null,
      planType: null,
      requiresOpenaiAuth: true,
      appServerVersion: "test",
      models: [
        {
          id: "gpt-6-astra",
          displayName: "Astra",
          supportedReasoningEfforts: ["low"],
          defaultReasoningEffort: "low",
          isDefault: true,
        },
      ],
    };
    if (generator !== "codex") account.authenticated = false;
    expect(canUseCodexImages(settings, account)).toBe(generator === "codex");
    expect(canUseCodexImages(settings, { ...account, models: [] })).toBe(false);
    const listeners = new Set<(event: JobEvent) => void>();
    const confirmRegionTranslation = vi
        .fn()
        .mockRejectedValueOnce(Error("offline"))
        .mockResolvedValue(true),
      cancelJob = vi.fn().mockResolvedValue(true);
    window.mangaApi = createTestMangaGatewayStub({
      getCodexAccount: async () => account,
      getPageImageDataUrl: async () => "data:image/png;base64,cHJldmlldw==",
      onJobEvent: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      confirmRegionTranslation,
      cancelJob,
    });
    codexConnection.publish(account);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        return new DOMRect(
          this.hasAttribute("data-work-center-handoff-target") ? 900 : 100,
          100,
          300,
          300,
        );
      },
    );
    let finish!: (value: boolean) => void;
    const execute = vi.fn<
      (bbox: BBox, request?: Partial<RegionAnalysisRequest>) => Promise<boolean>
    >(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    const options = {
      ...regionOptions(),
      settings,
    };
    function Harness({ input }: { input: UseTranslationActionsOptions }) {
      const controller = useRegionTranslationDialog(input, execute);
      return (
        <>
          <button
            onClick={() => void controller.open({ x: 0, y: 0, w: 500, h: 500 })}
          >
            select
          </button>
          <button data-work-center-handoff-target="">work center</button>
          {controller.dialog ? (
            <RegionTranslationModal {...controller.dialog} />
          ) : null}
        </>
      );
    }
    const view = render(<Harness input={options} />);
    fireEvent.click(screen.getByText("select"));
    if (generator !== "text")
      fireEvent.click(
        await screen.findByRole("radio", { name: "효과음 이미지" }),
      );
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "실행" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "실행" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".work-center-handoff-ghost")).not.toBeNull();
    document
      .querySelector(".work-center-handoff-ghost")
      ?.dispatchEvent(new Event("animationend"));
    fireEvent.click(screen.getByText("select"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(execute).toHaveBeenCalledOnce();
    const request = execute.mock.calls[0][1];
    if (!request?.textReviewSessionId)
      throw new Error("Missing review session");
    if (generator === "text") {
      expect(request).toEqual({
        eraseOriginal: false,
        textReviewSessionId: expect.any(String),
      });
    } else if (generator === "ideogram") {
      expect(request.codexTypesetting).toBeUndefined();
      expect(request.ideogramLettering?.variant).toBe("ideogram-4.6-q4");
    } else expect(request.codexTypesetting?.regionOutput).toBe("image");
    view.rerender(
      <Harness
        input={{
          ...options,
          modelResourceBusy: true,
          selectedPage: { ...makePage(), id: "another" },
        }}
      />,
    );
    expect(cancelJob).not.toHaveBeenCalled();
    act(() =>
      listeners.forEach((listener) =>
        listener({
          id: "job",
          kind: "gemma-analysis",
          status: "running",
          progressText: "review",
          regionRequestId: request.textReviewSessionId,
          regionTextReview: {
            sessionId: request.textReviewSessionId,
            regions: [
              {
                id: "sfx",
                sourceText: "source",
                translatedText: "draft",
                sourceBbox: { x: 0, y: 0, w: 500, h: 500 },
              },
            ],
          },
        } as JobEvent),
      ),
    );
    expect(await screen.findByRole("dialog")).toBeTruthy();
    const action = generator === "text" ? "적용" : "생성";
    expect(screen.getByRole("radio", { name: "영역 추가" })).toBeTruthy();
    if (generator !== "text") {
      fireEvent.change(screen.getByRole("textbox", { name: "원문 1" }), {
        target: { value: "ドン" },
      });
    }
    fireEvent.change(screen.getByRole("textbox", { name: "번역문 1" }), {
      target: { value: "confirmed wording" },
    });
    fireEvent.click(screen.getByRole("button", { name: action }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "offline",
    );
    expect(
      (screen.getByRole("textbox", { name: "번역문 1" }) as HTMLInputElement)
        .value,
    ).toBe("confirmed wording");
    expect(document.querySelector(".work-center-handoff-ghost")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: action }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.querySelector(".work-center-handoff-ghost")).not.toBeNull();
    expect(confirmRegionTranslation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        translations: [
          {
            regionId: "sfx",
            text: "confirmed wording",
            sourceText: generator === "text" ? "source" : "ドン",
            styleGroupId: "sfx",
            sourceBbox: { x: 0, y: 0, w: 500, h: 500 },
          },
        ],
      }),
    );
    await act(async () => finish(true));
    expect(cancelJob).not.toHaveBeenCalled();
    expect(settings.modelProvider).toBe("openai-api");
  },
);
