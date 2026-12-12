/** @vitest-environment jsdom */

import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import exampleSettings from "../settings.example.json";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import { SettingsModal } from "../src/renderer/src/components/SettingsModal";
import { FontsContext } from "../src/renderer/src/fonts/fontsContextValue";
import type { SettingsOpenRequest } from "../src/renderer/src/hooks/useSettingsDialog";
import {
  DEFAULT_BLOCK_FONT_CATALOG,
  getBaseBlockFontOptions,
  getBlockFontOptions,
} from "../src/renderer/src/lib/fonts";
import type { CodexAccountSnapshot } from "../src/shared/codexAccountTypes";
import {
  GEMMA_MODEL_PRESETS,
  GEMMA_26B_MMPROJ_FILE,
  GEMMA_26B_MMPROJ_REPO,
  GEMMA_26B_MODEL_FILE_IQ3_S,
  GEMMA_26B_MODEL_REPO,
  GEMMA_26B_QAT_MMPROJ_FILE,
  GEMMA_26B_QAT_MMPROJ_REPO,
  GEMMA_26B_QAT_MODEL_FILE_Q4_K_M,
  GEMMA_26B_QAT_MODEL_REPO,
} from "../src/shared/modelPresets";
import type { AppSettings } from "../src/shared/settingsTypes";
import { chooseCustomSelectOption } from "./testUtils/customSelect";

const initialSettings = structuredClone(exampleSettings) as AppSettings;

beforeEach(() => {
  window.mangaApi = createTestMangaGatewayStub({
    getCodexAccount: vi.fn(async () => ({
      authenticated: false,
      accountKind: null,
      email: null,
      planType: null,
      requiresOpenaiAuth: true,
      appServerVersion: "0.150.1",
      models: [],
    })),
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  Reflect.deleteProperty(window, "mangaApi");
});

describe("settings draft safety", () => {
  it("saves a manual FLUX mode independently of the backend on an 8 GB Radeon", async () => {
    const settings: AppSettings = {
      ...initialSettings,
      runtimeHardware: {
        gpuVendor: "amd",
        gpuMemoryMb: 8192,
        supportsVulkan: true,
      },
      inpainting: { model: "flux-klein", fluxBackend: "vulkan-native" },
    };
    const onSubmit = vi.fn();
    renderSettings({ settings, onSubmit });
    fireEvent.click(screen.getByRole("tab", { name: "이미지 · 원문 제거" }));
    const modes = within(
      screen.getByRole("radiogroup", { name: "FLUX 인페인팅 모드" }),
    );
    expect(
      modes.getByRole("radio", { name: "경량" }).getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(modes.getByRole("radio", { name: "일반" }));
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0].inpainting).toMatchObject({
      fluxBackend: "vulkan-native",
      fluxMode: "normal",
    });
  });
  it.each([
    { gpuName: "Intel Arc A770", gpuMemoryMb: 16384, supportsVulkan: true },
    { gpuName: "Intel Iris Xe", gpuMemoryMb: null, supportsVulkan: false },
  ])(
    "keeps OCR and translation choices valid on $gpuName across tabs",
    async (hardware) => {
      const settings: AppSettings = {
        ...initialSettings,
        modelProvider: "gemma",
        ocr: { ...initialSettings.ocr, pipeline: "hayai", device: "cpu" },
        gemma: { ...initialSettings.gemma, llamaRuntimeProfile: "rocm" },
        inpainting: { model: "flux-klein", fluxBackend: "rocm-native" },
        runtimeHardware: { gpuVendor: "intel", ...hardware },
      };
      const onSubmit = vi.fn();
      renderSettings({ settings, onSubmit });
      const tab = (name: string) =>
        fireEvent.click(screen.getByRole("tab", { name }));
      const button = (name: string) => screen.getByRole("button", { name });
      tab("하드웨어");
      expect(screen.getByText(hardware.gpuName)).toBeTruthy();
      tab("번역");
      const runtime = within(
        screen.getByRole("group", { name: "llama.cpp 런타임" }),
      );
      expect(
        runtime.getByRole("button", {
          name: hardware.supportsVulkan ? "Vulkan" : "CPU",
        }),
      ).toHaveProperty("ariaPressed", "true");
      fireEvent.click(runtime.getByRole("button", { name: "CPU" }));
      tab("이미지 · 원문 제거");
      expect(button("Vulkan")).toHaveProperty(
        "disabled",
        !hardware.supportsVulkan,
      );
      tab("OCR");
      if (hardware.supportsVulkan) {
        fireEvent.click(button("Intel XPU"));
        fireEvent.click(button("PaddleOCR(레거시)"));
        expect(screen.queryByRole("button", { name: "Intel XPU" })).toBeNull();
        expect(button("CPU")).toHaveProperty("ariaPressed", "true");
        fireEvent.click(button("HayaiOCR"));
        fireEvent.click(button("Intel XPU"));
      } else {
        expect(screen.queryByRole("button", { name: "Intel XPU" })).toBeNull();
      }
      fireEvent.click(button("저장"));
      await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
      const saved = onSubmit.mock.calls[0][0] as AppSettings;
      expect(saved.gemma.llamaRuntimeProfile).toBe("cpu");
      expect(saved.ocr.device).toBe(hardware.supportsVulkan ? "gpu" : "cpu");
    },
  );

  it("saves Hayai ROCm from a previously CPU-only RX 7600 setup", async () => {
    const settings: AppSettings = {
      ...initialSettings,
      ocr: {
        ...initialSettings.ocr,
        pipeline: "hayai",
        device: "cpu",
        gpuBackend: "cuda",
      },
      runtimeHardware: {
        gpuVendor: "amd",
        gpuName: "AMD Radeon RX 7600",
        gpuMemoryMb: 8192,
        supportsHayaiOcrRocm: true,
        supportsOcrRocm: false,
      },
    };
    const onSubmit = vi.fn();
    renderSettings({ settings, onSubmit });
    fireEvent.click(screen.getByRole("tab", { name: "OCR" }));
    const button = (name: string) => screen.getByRole("button", { name });
    const rocm = () => button("AMD ROCm");
    expect(button("CPU").getAttribute("aria-pressed")).toBe("true");
    expect(rocm()).toHaveProperty("disabled", false);
    fireEvent.click(rocm());
    fireEvent.click(button("PaddleOCR(레거시)"));
    expect(rocm()).toHaveProperty("disabled", true);
    expect(button("CPU").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button("HayaiOCR"));
    fireEvent.click(rocm());
    fireEvent.click(button("저장"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0].ocr).toMatchObject({
      pipeline: "hayai",
      device: "gpu",
      gpuBackend: "rocm-transformers",
    });
  });

  it("keeps 12B first and offers CPU-expert 26B second with tooltip-only guidance", async () => {
    const settings = resolveDefaultAppSettings(
      {},
      {
        name: "RTX 4060",
        vendor: "nvidia",
        memoryMb: 8192,
        rtxGeneration: 40,
        computeCapability: 8.9,
      },
    );
    const onSubmit = vi.fn();
    renderSettings({ settings, onSubmit });
    fireEvent.click(screen.getByRole("tab", { name: "번역" }));
    const presets = within(
      screen.getByRole("group", { name: "모델 프리셋" }),
    ).getAllByRole("button");
    expect(presets.slice(0, 2).map((button) => button.textContent)).toEqual([
      "12B (8GB)",
      "26B (8GB)",
    ]);
    expect(presets[0]).toHaveProperty("ariaPressed", "true");
    fireEvent.click(presets[1]);
    fireEvent.focus(presets[1]);
    expect(await screen.findByRole("tooltip")).toHaveProperty(
      "textContent",
      "RAM이 넉넉할 때 선택하세요. RAM 24GB 이상(여유 약 16GB)을 권장하며, 12B보다 느릴 수 있습니다.",
    );
    expect(document.querySelector('.modal-note[role="status"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0].gemma).toMatchObject({
      ...GEMMA_MODEL_PRESETS.lowVram26b,
      mmprojOffload: true,
    });
  });

  it.each([false, true])(
    "applies local model recommendations transactionally, load failure=%s",
    async (fails) => {
      const defaults = resolveDefaultAppSettings({});
      const getDefaultSettings = vi.fn(async () => {
        if (fails) throw new Error("recommendation unavailable");
        return defaults;
      });
      window.mangaApi = createTestMangaGatewayStub({
        getCodexAccount: window.mangaApi.getCodexAccount,
        getDefaultSettings,
      });
      const onSubmit = vi.fn();
      renderSettings({ onSubmit });
      fireEvent.click(screen.getByRole("tab", { name: "하드웨어" }));
      const apply = screen.getByRole("button", { name: "권장값 적용" });
      fireEvent.click(apply);
      await waitFor(() => expect(apply).not.toHaveProperty("disabled", true));
      expect(getDefaultSettings).toHaveBeenCalledOnce();
      if (fails) expect(screen.getByRole("alert")).toBeTruthy();
      else {
        fireEvent.click(screen.getByRole("button", { name: "저장" }));
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({
            modelProvider: initialSettings.modelProvider,
            gemma: expect.objectContaining({
              vramMode: defaults.gemma.vramMode,
            }),
          }),
        );
      }
    },
  );
  it("opens the requested preset manager and returns to general settings", () => {
    renderSettings({
      openRequest: { revision: 1, target: "style-presets" },
    });

    expect(screen.getByRole("tab", { name: "기본 서식" })).toHaveProperty(
      "ariaSelected",
      "true",
    );
    expect(screen.getByRole("button", { name: "편집 화면으로" })).toBeTruthy();

    cleanup();
    renderSettings({ openRequest: { revision: 2, target: "general" } });
    expect(screen.getByRole("tab", { name: "일반" })).toHaveProperty(
      "ariaSelected",
      "true",
    );
  });

  it("lists every AI page in the one grouped settings navigation", () => {
    renderSettings();

    const settingsTabs = screen.getByRole("tablist", { name: "설정 영역" });
    expect(settingsTabs.getAttribute("aria-orientation")).toBe("vertical");
    for (const name of [
      "번역",
      "OCR",
      "이미지 · 원문 제거",
      "인터넷 조사",
      "하드웨어",
    ])
      expect(within(settingsTabs).getByRole("tab", { name })).toBeTruthy();
    expect(screen.queryByRole("tablist", { name: "AI" })).toBeNull();

    fireEvent.click(
      within(settingsTabs).getByRole("tab", { name: "인터넷 조사" }),
    );
    expect(screen.getByRole("heading", { name: "Tavily" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Codex" })).toBeTruthy();
    expect(screen.queryByText("조사 방식")).toBeNull();
    expect(
      within(settingsTabs).getByRole("tab", { name: "인터넷 조사" }),
    ).toHaveProperty("ariaSelected", "true");
    expect(screen.queryByRole("heading", { name: "번역 엔진" })).toBeNull();

    fireEvent.click(within(settingsTabs).getByRole("tab", { name: "번역" }));
    expect(screen.getByRole("heading", { name: "번역 엔진" })).toBeTruthy();

    fireEvent.click(within(settingsTabs).getByRole("tab", { name: "일반" }));
    expect(
      within(settingsTabs).getByRole("tab", { name: "일반" }),
    ).toHaveProperty("ariaSelected", "true");
    expect(screen.queryByRole("heading", { name: "번역 엔진" })).toBeNull();
  });

  it("falls back to vertical navigation without media queries", () => {
    vi.stubGlobal("matchMedia", undefined);
    try {
      renderSettings();
      const navigation = screen.getByRole("tablist", { name: "설정 영역" });
      expect(navigation.getAttribute("aria-orientation")).toBe("vertical");
      fireEvent.click(within(navigation).getByRole("tab", { name: "일반" }));
      expect(screen.getByRole("tabpanel", { name: "일반" })).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the format controls and the last tab reachable in horizontal navigation", () => {
    const query = Object.assign(new EventTarget(), { matches: true });
    vi.stubGlobal("matchMedia", () => query);
    try {
      renderSettings();
      const navigation = screen.getByRole("tablist", { name: "설정 영역" });
      expect(navigation.getAttribute("aria-orientation")).toBe("horizontal");
      const previous = screen.getByRole("button", { name: "이전 페이지" });
      expect(previous).toHaveProperty("disabled", true);
      fireEvent.click(previous);
      expect(screen.getByRole("tabpanel", { name: "일반" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "기본 서식" }));
      const format = within(navigation).getByRole("tab", { name: "기본 서식" });
      expect(document.activeElement).toBe(format);
      const panel = screen.getByRole("tabpanel", { name: "기본 서식" });
      expect(
        within(panel).getByRole("region", { name: "적용 미리보기" }),
      ).toBeTruthy();
      const manage = within(panel).getByRole("button", { name: "프리셋 관리" });
      manage.focus();
      fireEvent.click(manage);
      const back = within(panel).getByRole("button", { name: "편집 화면으로" });
      expect(document.activeElement).toBe(back);
      fireEvent.click(back);
      expect(document.activeElement).toBe(manage);
      format.focus();
      fireEvent.keyDown(format, { key: "End" });
      const last = within(navigation).getAllByRole("tab").at(-1);
      expect(document.activeElement).toBe(last);
      expect(last?.getAttribute("aria-selected")).toBe("true");
      expect(
        screen.getByRole("button", { name: "다음 페이지" }),
      ).toHaveProperty("disabled", true);
      query.matches = false;
      act(() => {
        query.dispatchEvent(new Event("change"));
      });
      expect(navigation.getAttribute("aria-orientation")).toBe("vertical");
      expect(document.activeElement).toBe(last);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps pending preferences available when switching to immediate MCP management", () => {
    const onSubmit = vi.fn();
    renderSettings({ onSubmit });
    fireEvent.click(screen.getByRole("tab", { name: "AI 앱 연결 (MCP)" }));
    expect(screen.queryByRole("button", { name: "저장" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "일반" }));
    chooseCustomSelectOption("앱 언어", "English");
    fireEvent.click(screen.getByRole("tab", { name: "AI 앱 연결 (MCP)" }));
    const save = screen.getByRole("button", { name: "저장" });
    expect(save).toHaveProperty("disabled", false);
    fireEvent.click(save);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        ui: expect.objectContaining({ locale: "en" }),
      }),
    );
  });

  it("disables Save until the draft changes and protects dirty close", () => {
    const onCancel = vi.fn();
    renderSettings({ onCancel });

    const save = screen.getByRole("button", { name: "저장" });
    expect(save).toHaveProperty("disabled", true);

    chooseCustomSelectOption("앱 언어", "English");
    expect(save).toHaveProperty("disabled", false);

    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(onCancel).not.toHaveBeenCalled();
    const confirmDialog = screen.getAllByRole("dialog").at(-1);
    if (!confirmDialog) throw new Error("discard confirmation not found");
    expect(
      within(confirmDialog).getByText("변경한 설정을 버리고 닫을까요?"),
    ).toBeTruthy();
    fireEvent.click(
      within(confirmDialog).getByRole("button", {
        name: "변경 사항 버리기",
      }),
    );
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("keeps conflicting settings controls disabled while an external save is active", () => {
    renderSettings({ busy: true });

    expect(
      screen.getByRole("button", { name: "전체 설정 기본값 복원" }),
    ).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "저장" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("loads defaults into the draft without applying them until Save", async () => {
    const onSubmit = vi.fn();
    const defaultSettings = {
      ...structuredClone(initialSettings),
      ui: { ...initialSettings.ui, locale: "en" as const },
    };
    const onReset = vi.fn(() => Promise.resolve(defaultSettings));
    renderSettings({ onReset, onSubmit });

    fireEvent.click(
      screen.getByRole("button", { name: "전체 설정 기본값 복원" }),
    );

    expect(onReset).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(await screen.findByText("기본값 미리보기")).toBeTruthy();
    expect(
      screen.getByText("기본값을 적용하려면 ‘저장’을 누르세요."),
    ).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "앱 언어" })).toHaveProperty(
        "value",
        "en",
      ),
    );

    const save = screen.getByRole("button", { name: "저장" });
    expect(save).toHaveProperty("disabled", false);
    fireEvent.click(save);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        ui: expect.objectContaining({ locale: "en" }),
      }),
    );
  });

  it("leaves the draft unchanged when loading defaults is cancelled", async () => {
    const onReset = vi.fn(async () => null);
    renderSettings({ onReset });

    fireEvent.click(
      screen.getByRole("button", { name: "전체 설정 기본값 복원" }),
    );

    await waitFor(() => expect(onReset).toHaveBeenCalledOnce());
    expect(screen.queryByText("기본값 미리보기")).toBeNull();
    expect(screen.getByRole("button", { name: "저장" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("keeps log access and offers the shareable error report", () => {
    const onOpenLogFolder = vi.fn();
    const onOpenModelFolder = vi.fn();
    const onOpenErrorReport = vi.fn();
    renderSettings({ onOpenErrorReport, onOpenLogFolder, onOpenModelFolder });
    expect(screen.queryByRole("button", { name: "로그 폴더 열기" })).toBe(null);
    fireEvent.click(screen.getByRole("tab", { name: "확인 · 업데이트" }));

    fireEvent.click(screen.getByRole("button", { name: "로그 폴더 열기" }));
    expect(onOpenLogFolder).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "모델 폴더 열기" }));
    expect(onOpenModelFolder).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "오류 보고" }));
    expect(onOpenErrorReport).toHaveBeenCalledOnce();
  });

  it("separates speed and legacy models while preserving existing tuning", async () => {
    const onSubmit = vi.fn();
    const qatSettings = structuredClone(initialSettings);
    qatSettings.gemma = {
      ...qatSettings.gemma,
      modelSource: "huggingface",
      modelRepo: GEMMA_26B_QAT_MODEL_REPO,
      modelFile: GEMMA_26B_QAT_MODEL_FILE_Q4_K_M,
      mmprojRepo: GEMMA_26B_QAT_MMPROJ_REPO,
      mmprojFile: GEMMA_26B_QAT_MMPROJ_FILE,
      vramMode: "economy26b",
      fitTargetMb: 512,
    };
    renderSettings({ onSubmit, settings: qatSettings });

    fireEvent.click(screen.getByRole("tab", { name: "번역" }));
    const familyGroup = screen.getByRole("group", { name: "모델 계열" });
    const presetGroup = screen.getByRole("group", { name: "모델 프리셋" });

    expect(
      within(familyGroup).getByRole("button", { name: "속도(추천)" }),
    ).toHaveProperty("ariaPressed", "true");
    expect(within(presetGroup).getAllByRole("button")).toHaveLength(5);
    expect(
      within(presetGroup).getByRole("button", { name: "26B (16GB)" }),
    ).toHaveProperty("ariaPressed", "true");

    fireEvent.click(
      within(familyGroup).getByRole("button", { name: "레거시" }),
    );
    expect(
      within(familyGroup).getByRole("button", { name: "레거시" }),
    ).toHaveProperty("ariaPressed", "true");
    expect(
      within(presetGroup).getByRole("button", { name: "26B (16GB)" }),
    ).toHaveProperty("ariaPressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        gemma: expect.objectContaining({
          modelRepo: GEMMA_26B_MODEL_REPO,
          modelFile: GEMMA_26B_MODEL_FILE_IQ3_S,
          mmprojRepo: GEMMA_26B_MMPROJ_REPO,
          mmprojFile: GEMMA_26B_MMPROJ_FILE,
          fitTargetMb: 512,
        }),
      }),
    );
  });

  it("shows a 24 GB GPU default as the speed-family 26B preset", () => {
    const settings = resolveDefaultAppSettings(
      {},
      {
        name: "NVIDIA GeForce RTX 4090",
        memoryMb: 24564,
        rtxGeneration: 40,
        computeCapability: 8.9,
        vendor: "nvidia",
      },
    );
    renderSettings({ settings });

    fireEvent.click(screen.getByRole("tab", { name: "번역" }));
    const familyGroup = screen.getByRole("group", { name: "모델 계열" });
    const presetGroup = screen.getByRole("group", { name: "모델 프리셋" });

    expect(
      within(familyGroup).getByRole("button", { name: "속도(추천)" }),
    ).toHaveProperty("ariaPressed", "true");
    expect(
      within(presetGroup).getByRole("button", { name: "26B (16GB)" }),
    ).toHaveProperty("ariaPressed", "true");
  });

  it("warns when the selected model needs more VRAM than the detected GPU", () => {
    const settings = structuredClone(initialSettings);
    settings.runtimeHardware = {
      gpuVendor: "nvidia",
      gpuMemoryMb: 8 * 1024,
    };
    renderSettings({ settings });

    fireEvent.click(screen.getByRole("tab", { name: "번역" }));
    const presetGroup = screen.getByRole("group", { name: "모델 프리셋" });
    fireEvent.click(
      within(presetGroup).getByRole("button", { name: "26B (16GB)" }),
    );

    expect(screen.getByText("선택한 모델에 VRAM이 부족합니다.")).toBeTruthy();
    expect(
      screen.getByText(/현재 VRAM은 8 GB이고 이 모델은 16 GB급 GPU용입니다/),
    ).toBeTruthy();

    fireEvent.click(
      within(presetGroup).getByRole("button", { name: "12B (8GB)" }),
    );
    expect(screen.queryByText("선택한 모델에 VRAM이 부족합니다.")).toBeNull();
  });

  it("accepts arbitrary MiB reserve input and additive quick buttons", async () => {
    const onSubmit = vi.fn();
    const settings = structuredClone(initialSettings);
    settings.gemma = { ...settings.gemma, fitTargetMb: 777 };
    renderSettings({ onSubmit, settings });

    fireEvent.click(screen.getByRole("tab", { name: "번역" }));
    const input = screen.getByRole("spinbutton", {
      name: "여유 VRAM (MiB)",
    });
    expect(input).toHaveProperty("value", "777");

    fireEvent.click(
      screen.getByRole("button", { name: "여유 VRAM에 128 MiB 추가" }),
    );
    expect(input).toHaveProperty("value", "905");
    fireEvent.click(
      screen.getByRole("button", { name: "여유 VRAM에 256 MiB 추가" }),
    );
    expect(input).toHaveProperty("value", "1161");

    fireEvent.change(input, { target: { value: "1235" } });
    expect(input).toHaveProperty("value", "1235");
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        gemma: expect.objectContaining({ fitTargetMb: 1235 }),
      }),
    );
  });

  it("reveals Codex catalog controls and generation limits only after login", async () => {
    const models = [
      {
        id: "gpt-5.6-sol",
        displayName: "GPT-5.6-Sol",
        supportedReasoningEfforts: ["low", "medium", "high"],
        defaultReasoningEffort: "low",
        isDefault: true,
      },
    ] satisfies CodexAccountSnapshot["models"];
    const signedOut = {
      authenticated: false,
      accountKind: null,
      email: null,
      planType: null,
      requiresOpenaiAuth: true,
      appServerVersion: "0.150.1",
      models: [],
    } satisfies CodexAccountSnapshot;
    const signedIn = {
      ...signedOut,
      authenticated: true,
      accountKind: "chatgpt",
      email: "reader@example.com",
      planType: "plus",
      models,
    } satisfies CodexAccountSnapshot;
    window.mangaApi = createTestMangaGatewayStub({
      getCodexAccount: vi.fn(async () => signedOut),
      loginCodexAccount: vi.fn(async () => signedIn),
      logoutCodexAccount: vi.fn(async () => signedOut),
    });
    const settings: AppSettings = {
      ...structuredClone(initialSettings),
      modelProvider: "openai-codex",
      codex: { model: "gpt-5.6-sol", reasoningEffort: "low" },
      maxTokens: 32768,
      ctx: 65536,
    };
    renderSettings({ settings });
    fireEvent.click(screen.getByRole("tab", { name: "번역" }));

    await screen.findByText("로그인되지 않음");
    expect(screen.queryByRole("combobox", { name: "Codex 모델" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "생성 한도" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "ChatGPT로 로그인" }));

    await screen.findByRole("combobox", { name: "Codex 모델" });
    expect(screen.getByRole("combobox", { name: /추론 강도/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "생성 한도" })).toBeTruthy();
  });
});

function renderSettings({
  busy = false,
  openRequest,
  onCancel = vi.fn(),
  onOpenErrorReport = vi.fn(),
  onOpenLogFolder = vi.fn(),
  onOpenModelFolder = vi.fn(),
  onReset = vi.fn(() => Promise.resolve(initialSettings)),
  onSubmit = vi.fn(),
  settings = initialSettings,
}: {
  busy?: boolean;
  openRequest?: SettingsOpenRequest;
  onCancel?: () => void;
  onOpenErrorReport?: () => void;
  onOpenLogFolder?: () => void;
  onOpenModelFolder?: () => void;
  onReset?: () => Promise<AppSettings | null>;
  onSubmit?: (settings: AppSettings) => void;
  settings?: AppSettings;
} = {}): ReturnType<typeof render> {
  return render(
    <FontsContext.Provider
      value={{
        catalog: DEFAULT_BLOCK_FONT_CATALOG,
        baseOptions: getBaseBlockFontOptions(DEFAULT_BLOCK_FONT_CATALOG),
        options: getBlockFontOptions(DEFAULT_BLOCK_FONT_CATALOG),
        ready: true,
        busy: false,
        registerFont: () => Promise.resolve(),
        removeFont: () => Promise.resolve(),
        savePreferences: () => Promise.resolve(),
      }}
    >
      <SettingsModal
        initialSettings={settings}
        busy={busy}
        jobActive={false}
        openRequest={openRequest}
        onCancel={onCancel}
        onOpenErrorReport={onOpenErrorReport}
        onOpenLogFolder={onOpenLogFolder}
        onOpenModelFolder={onOpenModelFolder}
        onReset={onReset}
        onSubmit={onSubmit}
      />
    </FontsContext.Provider>,
  );
}
