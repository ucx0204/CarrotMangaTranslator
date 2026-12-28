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
