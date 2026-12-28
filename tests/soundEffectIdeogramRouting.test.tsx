/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import { createSoundEffectTranslationModalProps } from "../src/renderer/src/app/session/createSoundEffectReviewViewProps";
import { ideogramMemoryPreference } from "../src/renderer/src/app/session/createTranslationModalProps";
import {
  buildPrepareRequest,
  createSoundEffectDraftPages,
} from "../src/renderer/src/components/soundEffectTranslationDraft";
import { useTranslationActions } from "../src/renderer/src/hooks/useTranslationActions";
import type {
  SoundEffectIdeogramOptions,
  StartSoundEffectTranslationRequest,
} from "../src/shared/analysisTypes";
import { resolveCodexTypesettingOptions } from "../src/shared/codexTypesettingDefaults";
import { IdeogramLetteringRequestSchema } from "../src/shared/ideogramContracts";
import {
  SoundEffectImageRecoverySchema,
  StartSoundEffectTranslationRequestSchema,
} from "../src/shared/ipcJobSchemas";
import { createSoundEffectReviewPageRevision } from "../src/shared/pageRevision";
import { makeOptions } from "./translationWorkflowFixtures";

const chapterId = "00000000-0000-4000-8000-000000000001";
const pageId = "00000000-0000-4000-8000-000000000002";
const runId = "00000000-0000-4000-8000-000000000003";
const pageRevision = "page-v1:0000000000000000";
const request = {
  chapterId,
  targets: [{ pageId, pageRevision }],
  inpaintAfterTranslation: true,
};
const recovery = {
  chapterId,
  targets: request.targets,
  runId,
  blockCount: 1,
  output: "image" as const,
  eraseOriginal: false,
};
const regular = {
  variant: "ideogram-4.6-q4",
  q4LowMemory: false,
  seed: 42,
} as const;
const low = { ...regular, q4LowMemory: true, guideStyle: "current" } as const;
const high = { variant: "ideogram-4.6-q8", seed: 2_147_483_647 } as const;

afterEach(() => {
  cleanup();
  window.mangaApi = createTestMangaGatewayStub();
});

it("keeps the model, memory and seed contracts identical for previews, batch and resume", () => {
  function parse(options: object) {
    return [
      IdeogramLetteringRequestSchema.safeParse({
        requestId: runId,
        target: { chapterId, pageId, revision: pageRevision },
        blockIds: ["FX001"],
        ...options,
      }).success,
      StartSoundEffectTranslationRequestSchema.safeParse({
        ...request,
        ideogramLettering: options,
      }).success,
      SoundEffectImageRecoverySchema.safeParse({
        ...recovery,
        ideogramLettering: options,
      }).success,
    ];
  }
  for (const option of [
    regular,
    low,
    high,
    { ...high, seed: 0, guideStyle: "myeongjo-bold" },
  ]) {
    expect(parse(option)).toEqual([true, true, true]);
  }
  for (const option of [
    { ...high, q4LowMemory: false },
    { ...high, q4LowMemory: true },
    { ...low, q4LowMemory: undefined },
    { ...low, seed: 2_147_483_648 },
    { ...high, seed: -1 },
    { ...high, seed: 0.5 },
    { ...low, guideStyle: "other" },
    { ...high, unknown: 1 },
    { ...low, variant: "remote" },
  ])
    expect(parse(option)).toEqual([false, false, false]);
  expect(parse({ variant: "guide", seed: 42 })).toEqual([true, false, false]);
  const codexTypesetting = resolveCodexTypesettingOptions(undefined, "ko");
  expect(
    StartSoundEffectTranslationRequestSchema.safeParse({
      ...request,
      codexTypesetting,
    }).success,
  ).toBe(true);
  for (const mode of [{ codexTypesetting }, { autoFontMatching: true }]) {
    expect(
      StartSoundEffectTranslationRequestSchema.safeParse({
        ...request,
        ...mode,
        ideogramLettering: low,
      }).success,
    ).toBe(false);
  }
  expect(
    SoundEffectImageRecoverySchema.safeParse({
      ...recovery,
      output: "text",
      ideogramLettering: low,
    }).success,
  ).toBe(false);
  expect(SoundEffectImageRecoverySchema.parse(recovery)).toEqual(recovery);
});

function session(modelResourceBusy = false) {
  const options = makeOptions();
  const chapter = options.currentChapter;
  if (!chapter) throw new Error("Missing chapter");
  chapter.id = chapterId;
  chapter.pageOrder = [pageId];
  const page = chapter.pages[0];
  page.id = pageId;
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    manualRegions: [],
    resolvedRegions: [],
    regionOverrides: [],
    regions: [
      {
        id: "FX001",
        bbox: { x: 5, y: 7, w: 43, h: 42 },
        detectorConfidence: 0.96,
      },
    ],
  };
  const settings = resolveDefaultAppSettings({});
  settings.modelProvider = "gemma";
  settings.runtimeHardware = { gpuVendor: "nvidia" };
  settings.inpainting = {
    model: "qwen-image-2.1",
    fluxBackend: "cuda-native",
    ideogramQ4LowMemory: false,
  };
  settings.ideogramLettering = { model: "ideogram-4.6-q4", q4LowMemory: true };
  options.settings = settings;
  options.modelResourceBusy = modelResourceBusy;
  options.beforeTranslate = vi.fn(async () => {});
  const draft = buildPrepareRequest(
    chapter.id,
    createSoundEffectDraftPages(chapter),
  );
  const targets = [
    {
      pageId,
      pageRevision: createSoundEffectReviewPageRevision(page),
      regionIds: ["FX001"],
    },
  ];
  const prepare = vi.fn(async () => ({
    chapter,
    targets,
    includedRegionCount: 1,
    dismissedRegionCount: 0,
  }));
  const start = vi.fn(async (payload: StartSoundEffectTranslationRequest) => {
    StartSoundEffectTranslationRequestSchema.parse(payload);
    return {
      chapter,
      status: "completed" as const,
      createdBlocksByPage: [],
      translatedRegionCount: 1,
      remainingRegionCount: 0,
    };
  });
  const getCodexAccount = vi.fn();
  window.mangaApi = createTestMangaGatewayStub({
    startSoundEffectTranslation: start,
    prepareSoundEffectTranslation: prepare,
    getCodexAccount,
  });
  const notifications = {
    success: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
  };
  const { result } = renderHook(() =>
    useTranslationActions(options, notifications),
  );
  type Session = Parameters<typeof createSoundEffectTranslationModalProps>[0];
  const view: { [K in keyof Session]: Partial<Session[K]> } = {
    core: { currentChapter: chapter },
    libraryActions: {},
    derivedState: {
      selectedPage: page,
      translationModelBusy: false,
      modelResourceBusy,
    },
    settingsDialog: { settings },
    translationActions: result.current,
    uiState: {
      soundEffectTranslationOpen: true,
      setSoundEffectTranslationOpen: vi.fn(),
      setSelectedSoundEffectReviewRegionId: vi.fn(),
      setSoundEffectReviewVisible: vi.fn(),
    },
  };
  const modal = createSoundEffectTranslationModalProps(view as Session);
  if (!modal?.onResume) throw new Error("Missing SFX actions");
  return {
    modal,
    view,
    resume: modal.onResume,
    start,
    prepare,
    getCodexAccount,
    draft,
    settings,
    options,
    notifications,
  };
}

it("checks the same chapter page reservations and work context access as the SFX job", () => {
  const s = session();
  const held = new Set([pageId]);
  s.view.derivedState.removalLockedPageIds = held;
  const resource = {
    kind: "work-context" as const,
    scope: s.modal.chapter.workId,
    access: "write" as const,
  };
  const snapshot = {
    id: "work",
    kind: "page-workflow",
    category: "job" as const,
    mutatesLibrary: true,
    blocksQuit: false,
    startedAt: 1,
  };
  const recheck = (scope: string, access: "read" | "write") => {
    s.view.derivedState.activities = {
      version: 1,
      pages: [],
      activities: [
        { ...snapshot, resources: [{ ...resource, scope, access }] },
      ],
    };
    return createSoundEffectTranslationModalProps(
      s.view as Parameters<typeof createSoundEffectTranslationModalProps>[0],
    );
  };
  expect(recheck(resource.scope, "write")).toMatchObject({
    reservedPageIds: held,
    workContextBusy: true,
  });
  expect(recheck(resource.scope, "read")?.workContextBusy).toBe(false);
  expect(recheck("other", "write")?.workContextBusy).toBe(false);
});

it("keeps preparation conflicts in the review and does not dispatch a translation job", async () => {
  const s = session();
  s.prepare.mockRejectedValueOnce(
    new Error("[APP_ACTIVITY_BUSY] page in another job"),
  );
  await expect(s.modal.onStart(s.draft, false, false, regular)).resolves.toBe(
    false,
  );
  expect(s.view.uiState.setSoundEffectTranslationOpen).not.toHaveBeenCalled();
  expect(s.view.uiState.setSoundEffectReviewVisible).not.toHaveBeenCalled();
  expect(s.start).not.toHaveBeenCalled();
  await expect(s.modal.onStart(s.draft, false, false, regular)).resolves.toBe(
    true,
  );
  expect(s.start).toHaveBeenCalledOnce();
});

it.each([regular, low, high])(
  "preserves local SFX options from the review window to the job and its restart, $variant",
  async (ideogramLettering: SoundEffectIdeogramOptions) => {
    const s = session();
    const prior = structuredClone(s.settings);
    expect(s.modal.q4LowMemory).toBe("on");
    await act(async () => {
      await s.modal.onStart(s.draft, true, false, ideogramLettering);
    });
    expect(s.prepare).toHaveBeenCalledExactlyOnceWith(s.draft);
    expect(s.start).toHaveBeenCalledTimes(1);
    expect(s.start.mock.calls[0][0]).toMatchObject({
      ideogramLettering,
      inpaintAfterTranslation: true,
      autoFontMatching: false,
    });
    expect(s.start.mock.calls[0][0]).not.toHaveProperty("codexTypesetting");
    await act(async () => {
      s.resume({ ...recovery, ideogramLettering });
    });
    expect(s.start.mock.calls[1][0]).toMatchObject({
      ideogramLettering,
      inpaintAfterTranslation: false,
      resumeImageRunId: runId,
    });
    expect(s.start.mock.calls[1][0]).not.toHaveProperty("codexTypesetting");
    expect(s.getCodexAccount).not.toHaveBeenCalled();
    expect(s.options.beforeTranslate).toHaveBeenCalledOnce();
    expect(s.settings).toEqual(prior);
    expect(s.notifications.error).not.toHaveBeenCalled();
  },
);

it("protects local starts and retries while the model is busy and retains legacy Codex retries", async () => {
  const s = session(true);
  await act(async () => {
    await s.modal.onStart(s.draft, false, false, regular);
    s.resume({ ...recovery, ideogramLettering: regular });
  });
  expect(s.start).not.toHaveBeenCalled();
  expect(s.prepare).not.toHaveBeenCalled();
  for (const output of ["image", "text"] as const) {
    await act(async () => {
      s.resume({ ...recovery, output });
    });
    const payload = s.start.mock.calls.at(-1)?.[0];
    expect(payload?.codexTypesetting?.sfxRendering).toBe(
      output === "image" ? "image" : "font",
    );
    expect(payload).not.toHaveProperty("ideogramLettering");
  }
  expect(ideogramMemoryPreference({ ...s.settings, inpainting: {} })).toBe(
    "on",
  );
  expect(
    ideogramMemoryPreference({
      ...s.settings,
      inpainting: { model: "ideogram-4.6-q4", ideogramQ4LowMemory: true },
      ideogramLettering: undefined,
    }),
  ).toBe("off");
  expect(
    ideogramMemoryPreference({
      ...s.settings,
      runtimeHardware: { gpuVendor: "amd" },
    }),
  ).toBe("unavailable");
});
