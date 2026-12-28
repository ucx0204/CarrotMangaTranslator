/** @vitest-environment jsdom */
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { codexConnection } from "../src/renderer/src/api/codexConnection";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import { ideogramMemoryPreference } from "../src/renderer/src/app/session/createTranslationModalProps";
import {
  SoundEffectTranslationModal,
  type SoundEffectTranslationModalProps,
} from "../src/renderer/src/components/SoundEffectTranslationModal";
import type { CodexAccountSnapshot } from "../src/shared/codexAccountTypes";
import { CODEX_TYPESETTING_MODEL } from "../src/shared/codexTypesettingDefaults";
import type { IdeogramLetteringSettings } from "../src/shared/ideogramModels";
import { makeChapter, makePage } from "./helpers/workspacePointerFixtures";
import {
  createSoundEffectReviewPageRevision,
  sameSoundEffectReviewSource,
} from "../src/shared/pageRevision";
import {
  buildPrepareRequest,
  createSoundEffectDraftPages,
  refreshSoundEffectDraftPages,
} from "../src/renderer/src/components/soundEffectTranslationDraft";

const previous = window.mangaApi;
afterEach(() => {
  cleanup();
  codexConnection.publish(null);
  window.mangaApi = previous;
});

const radio = (name: string) =>
  screen.getByRole<HTMLButtonElement>("radio", { name });
const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name });
const start = () => button("선택한 효과음 1개 번역");
const erase = () => screen.getByRole("switch", { name: "원문 지우기" });

async function openDialog(
  connected = false,
  lettering?: IdeogramLetteringSettings,
) {
  const page = makePage();
  page.blocks = [];
  page.dataUrl = "data:image/png;base64,AA==";
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    manualRegions: [],
    regionOverrides: [],
    resolvedRegions: [],
    regions: [
      {
        id: "sound",
        bbox: { x: 50, y: 40, w: 150, h: 80 },
        detectorConfidence: 0.9,
      },
    ],
  };
  const account: CodexAccountSnapshot = {
    authenticated: connected,
    accountKind: connected ? "chatgpt" : null,
    email: null,
    planType: null,
    requiresOpenaiAuth: true,
    appServerVersion: "test",
    models: [
      {
        id: CODEX_TYPESETTING_MODEL,
        displayName: "Astra",
        supportedReasoningEfforts: ["low"],
        defaultReasoningEffort: "low",
        isDefault: true,
      },
    ],
  };
  window.mangaApi = createTestMangaGatewayStub({
    getCodexAccount: async () => account,
  });
  const settings = resolveDefaultAppSettings({});
  settings.modelProvider = "openai-api";
  settings.runtimeHardware = {
    ...settings.runtimeHardware,
    gpuVendor: "nvidia",
  };
  settings.ideogramLettering = lettering;
  settings.inpainting = {
    model: lettering?.q4LowMemory ? "ideogram-4.6-q8" : "ideogram-4.6-q4",
    ideogramQ4LowMemory: !lettering?.q4LowMemory,
  };
  const original = structuredClone(settings);
  const props = {
    chapter: makeChapter(page),
    settings,
    jobActive: false,
    autoFontMatchingDefault: true,
    q4LowMemory: ideogramMemoryPreference(settings),
    onClose: vi.fn(),
    onStart: vi.fn(),
    onPersistDefaults: vi.fn(),
  };
  const view = render(<SoundEffectTranslationModal {...props} />);
  const update = (patch: Partial<SoundEffectTranslationModalProps>) =>
    view.rerender(<SoundEffectTranslationModal {...props} {...patch} />);
  await act(async () => {});
  return { ...props, update, original, account };
}

it("keeps review choices usable when the previous page job finishes editing dialogue", async () => {
  const run = await openDialog();
  const page = run.chapter.pages[0];
  run.update({ reservedPageIds: new Set([page.id]), workContextBusy: true });
  expect(start().disabled).toBe(true);
  fireEvent.click(erase());
  const changed = {
    ...page,
    blocks: [
      makePage({
        blockPatch: {
          bbox: { x: 680, y: 650, w: 200, h: 150 },
          translatedText: "변경된 대사",
        },
      }).blocks[0],
    ],
  };
  run.update({
    chapter: { ...run.chapter, pages: [changed] },
    reservedPageIds: new Set(),
    workContextBusy: false,
  });
  fireEvent.click(start());
  expect(run.onStart).toHaveBeenCalledOnce();
  const [draft, eraseOriginal] = run.onStart.mock.calls[0];
  expect(eraseOriginal).toBe(true);
  expect(draft.pages[0].includedRegionIds).toEqual(["sound"]);
  expect(draft.pages[0].pageRevision).toEqual(
    createSoundEffectReviewPageRevision(changed),
  );
});
it("uses a new full revision for the displayed page without resetting the user’s review choices", () => {
  const original = makePage();
  original.blocks = [];
  original.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    manualRegions: [],
    regionOverrides: [],
    resolvedRegions: [],
    regions: [
      {
        id: "FX001",
        bbox: { x: 80, y: 50, w: 130, h: 90 },
        detectorConfidence: 0.93,
      },
      {
        id: "FX002",
        bbox: { x: 450, y: 600, w: 120, h: 100 },
        detectorConfidence: 0.92,
      },
    ],
  };
  const drafts = createSoundEffectDraftPages(makeChapter(original));
  const draft = drafts[0];
  draft.regions[0].included = false;
  draft.regions[1].bbox.x += 5;
  draft.regions.push({
    ...draft.regions[1],
    id: "manual",
    manual: true,
    newlyAdded: true,
    bbox: { x: 850, y: 20, w: 80, h: 70 },
  });
  const latest = {
    ...structuredClone(original),
    inpaintedImagePath: "clean.png",
    blocks: [
      makePage({ blockPatch: { bbox: { x: 670, y: 680, w: 90, h: 140 } } })
        .blocks[0],
    ],
  };
  const refreshed = refreshSoundEffectDraftPages(drafts, [latest]);
  expect(refreshed[0].page).toBe(latest);
  expect(refreshed[0].regions).toBe(draft.regions);
  const prepared = buildPrepareRequest("chapter", refreshed);
  expect(prepared.pages[0]).toMatchObject({
    pageRevision: createSoundEffectReviewPageRevision(latest),
    excludedRegionIds: ["FX001"],
    includedRegionIds: ["FX002", "manual"],
    editedRegions: [{ regionId: "FX002" }],
    addedRegions: [{ regionId: "manual" }],
  });
  expect(refreshSoundEffectDraftPages(refreshed, [latest])).toBe(refreshed);
  expect(refreshSoundEffectDraftPages(drafts, [])).toBe(drafts);
  expect(
    refreshSoundEffectDraftPages(drafts, [structuredClone(original)]),
  ).toBe(drafts);
  for (const patch of [
    { width: 900 },
    { height: 1300 },
    { imagePath: "different.png" },
    { soundEffectReview: undefined },
    {
      soundEffectReview: {
        ...original.soundEffectReview,
        dismissedRegionIds: ["FX002"],
      },
    },
    {
      blocks: [
        makePage({ blockPatch: { bbox: { ...draft.regions[0].bbox } } })
          .blocks[0],
      ],
    },
  ]) {
    expect(
      refreshSoundEffectDraftPages(drafts, [{ ...original, ...patch }]),
    ).toBe(drafts);
  }
  expect(
    sameSoundEffectReviewSource(original, { ...original, id: "missing" }),
  ).toBe(false);
  expect(
    sameSoundEffectReviewSource(
      { ...original, soundEffectReview: undefined },
      latest,
    ),
  ).toBe(false);
  // Same count, different pending ids when newly translated dialogue moves.
  const overlap = (index: number) => ({
    ...original,
    blocks: [
      makePage({
        blockPatch: { bbox: { ...draft.regions[index].bbox } },
      }).blocks[0],
    ],
  });
  const firstHidden = createSoundEffectDraftPages(makeChapter(overlap(0)));
  expect(firstHidden[0].regions).toHaveLength(1);
  expect(refreshSoundEffectDraftPages(firstHidden, [overlap(1)])).toBe(
    firstHidden,
  );
});

it("keeps edits available while the target page or work is busy and allows unrelated jobs", async () => {
  const run = await openDialog();
  run.update({ reservedPageIds: new Set([run.chapter.pages[0].id]) });
  expect(start().disabled).toBe(true);
  expect(screen.getByText(/선택한 페이지를 다른 작업에서/)).toBeTruthy();
  fireEvent.click(erase());
  run.update({ workContextBusy: true });
  expect(start().disabled).toBe(true);
  expect(screen.getByText(/이 작품의 번역이 끝나면/)).toBeTruthy();
  run.update({ reservedPageIds: new Set(["another-page"]) });
  expect(start().disabled).toBe(false);
  expect(erase().getAttribute("aria-checked")).toBe("true");
});

it("leaves a review open for retry on a late save conflict and hands it off only after acceptance", async () => {
  const run = await openDialog();
  run.onStart.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  fireEvent.click(erase());
  fireEvent.click(start());
  expect(start().disabled).toBe(true);
  expect(run.onClose).not.toHaveBeenCalled();
  await act(async () => {});
  expect(start().disabled).toBe(false);
  expect(run.onClose).not.toHaveBeenCalled();
  fireEvent.click(start());
  await act(async () => {});
  expect(run.onClose).toHaveBeenCalledOnce();
  expect(run.onStart.mock.calls[0]).toEqual(run.onStart.mock.calls[1]);
});

it("uses the selected text provider to check login independently of the lettering model", async () => {
  const run = await openDialog();
  run.update({ settings: { ...run.settings, modelProvider: "openai-codex" } });
  fireEvent.click(radio("효과음 이미지"));
  expect(start().disabled).toBe(true);
  expect(screen.getByText(/ChatGPT로 로그인해 주세요/)).toBeTruthy();
  run.update({});
  expect(start().disabled).toBe(false);
});

it("retains the review and reports a rejected handoff without disabling another attempt", async () => {
  const run = await openDialog();
  const error = new Error("page save rejected");
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    run.onStart.mockRejectedValueOnce(error);
    fireEvent.click(start());
    await act(async () => {});
    expect(report).toHaveBeenCalledWith(expect.any(String), error);
    expect(
      screen.getByText(/효과음 변경 사항을 저장하지 못했습니다/),
    ).toBeTruthy();
    expect(start().disabled).toBe(false);
    expect(run.onClose).not.toHaveBeenCalled();
  } finally {
    report.mockRestore();
  }
});

it("starts local lettering on the first click with the selected regions and defaults", async () => {
  const run = await openDialog(false, {
    model: "ideogram-4.6-q4",
    q4LowMemory: true,
  });
  expect(radio("텍스트").getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("radiogroup", { name: "글자 생성" })).toBeNull();
  fireEvent.click(radio("효과음 이미지"));
  expect(radio("Codex").disabled).toBe(true);
  expect(radio("Ideogram 4.6").getAttribute("aria-checked")).toBe("true");
  expect(
    screen
      .getByRole("radiogroup", { name: "글자 생성" })
      .querySelectorAll('[role="radio"]'),
  ).toHaveLength(2);
  expect(screen.queryByRole("radiogroup", { name: "버전 (VRAM)" })).toBeNull();
  expect(screen.queryByText(/Codex를 연결하려면/)).toBeNull();
  expect(screen.queryByRole("switch", { name: "폰트 자동 맞춤" })).toBeNull();
  expect(erase().getAttribute("aria-checked")).toBe("false");
  fireEvent.click(erase());
  fireEvent.click(
    screen.getByRole("checkbox", { name: "다음 번역의 기본값으로 저장" }),
  );
  expect(run.onStart).not.toHaveBeenCalled();
  expect(run.onPersistDefaults).not.toHaveBeenCalled();
  fireEvent.click(start());
  expect(run.onStart).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: /동의|약관/ })).toBeNull();
  expect(run.onClose).toHaveBeenCalledOnce();
  expect(run.onPersistDefaults).toHaveBeenCalledWith({
    sfxAutoFontMatchingDefault: true,
    sfxInpaintAfterTranslationDefault: true,
  });
  expect(run.onStart).toHaveBeenCalledWith(
    expect.objectContaining({
      pages: [expect.objectContaining({ includedRegionIds: ["sound"] })],
    }),
    true,
    false,
    {
      variant: "ideogram-4.6-q4",
      q4LowMemory: true,
      guideStyle: "current",
      seed: 42,
    },
  );
  expect(run.settings).toEqual(run.original);
});

it.each([
  ["default", undefined, { variant: "ideogram-4.6-q4", q4LowMemory: false }],
  [
    "Q4(12GB)",
    { model: "ideogram-4.6-q4", q4LowMemory: false },
    { variant: "ideogram-4.6-q4", q4LowMemory: false },
  ],
  [
    "Q8(16GB)",
    { model: "ideogram-4.6-q8", q4LowMemory: false },
    { variant: "ideogram-4.6-q8" },
  ],
] as const)(
  "applies %s only to lettering and respects model availability",
  async (_label, lettering, expected) => {
    const run = await openDialog(false, lettering);
    fireEvent.click(radio("효과음 이미지"));
    expect(screen.queryByRole("radio", { name: /Q[48]\(/ })).toBeNull();
    run.update({ modelResourceBusy: true });
    expect(start().disabled).toBe(true);
    fireEvent.click(start());
    run.update({ modelResourceBusy: false });
    fireEvent.click(start());
    await waitFor(() => expect(run.onStart).toHaveBeenCalledOnce());
    expect(run.onStart.mock.calls[0]).toStrictEqual([
      expect.any(Object),
      false,
      false,
      { ...expected, guideStyle: "current", seed: 42 },
    ]);
    expect(run.settings).toEqual(run.original);
  },
);

it("does not send an unavailable low-memory setting to the model", async () => {
  const run = await openDialog(false, {
    model: "ideogram-4.6-q4",
    q4LowMemory: true,
  });
  run.update({ q4LowMemory: "unavailable" });
  fireEvent.click(radio("효과음 이미지"));
  fireEvent.click(start());
  await waitFor(() =>
    expect(run.onStart).toHaveBeenCalledWith(
      expect.any(Object),
      false,
      false,
      expect.objectContaining({
        variant: "ideogram-4.6-q4",
        q4LowMemory: false,
      }),
    ),
  );
});

it("keeps an explicit Codex choice after disconnect until the user switches to Ideogram", async () => {
  const run = await openDialog(true);
  fireEvent.click(erase());
  fireEvent.click(radio("Codex"));
  fireEvent.click(radio("효과음 이미지"));
  expect(radio("Codex").getAttribute("aria-checked")).toBe("true");
  act(() => codexConnection.publish(null));
  expect(start().disabled).toBe(true);
  expect(screen.getByText(/Codex를 연결하려면/)).toBeTruthy();
  fireEvent.click(radio("Ideogram 4.6"));
  expect(start().disabled).toBe(false);
  expect(erase().getAttribute("aria-checked")).toBe("true");
  act(() => codexConnection.publish(run.account));
  expect(radio("Ideogram 4.6").getAttribute("aria-checked")).toBe("true");
  fireEvent.click(start());
  await waitFor(() =>
    expect(run.onStart).toHaveBeenCalledWith(
      expect.any(Object),
      true,
      false,
      expect.objectContaining({ variant: "ideogram-4.6-q4" }),
    ),
  );
});

it.each([
  ["Codex", false, ["image"]],
  ["텍스트", true, []],
] as const)(
  "drops local generation settings on switching back to %s",
  async (choice, font, rendering) => {
    const run = await openDialog(true);
    fireEvent.click(radio("효과음 이미지"));
    fireEvent.click(radio("Ideogram 4.6"));
    fireEvent.click(radio(choice));
    expect(
      screen.queryByRole("radiogroup", { name: "버전 (VRAM)" }),
    ).toBeNull();
    fireEvent.click(start());
    expect(run.onStart).toHaveBeenCalledWith(
      expect.any(Object),
      false,
      font,
      ...rendering,
    );
  },
);

it("keeps the selection while the local runtime is busy and starts only when available", async () => {
  const run = await openDialog();
  fireEvent.click(radio("효과음 이미지"));
  run.update({ modelResourceBusy: true });
  fireEvent.click(start());
  expect(run.onClose).not.toHaveBeenCalled();
  expect(run.onStart).not.toHaveBeenCalled();
  expect(start().disabled).toBe(true);
  run.update({ modelResourceBusy: false });
  expect(start().disabled).toBe(false);
  expect(radio("Ideogram 4.6").getAttribute("aria-checked")).toBe("true");
  fireEvent.click(start());
  expect(run.onStart).toHaveBeenCalledOnce();
});

it("finishes a review with no selected candidates without requiring an engine", async () => {
  const run = await openDialog();
  fireEvent.click(radio("효과음 이미지"));
  fireEvent.click(button("전체 해제"));
  fireEvent.click(button("검토 완료"));
  expect(run.onStart).toHaveBeenCalledOnce();
});
