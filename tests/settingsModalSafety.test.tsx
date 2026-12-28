/** @vitest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import {
  initialSettings,
  renderSettings,
  setupSettingsModal,
} from "./testUtils/settingsModal";
import type { CodexAccountSnapshot } from "../src/shared/codexAccountTypes";
import type {
  DownloadedModel,
  DownloadedModelInventory,
  ModelRemovalResult,
} from "../src/shared/downloadedModelContracts";
import type { MangaApi } from "../src/shared/mangaApi";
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

setupSettingsModal();

describe("settings draft safety", () => {
  it("saves the page picker as a file list and can switch it back after reopening", async () => {
    const onSubmit = vi.fn<(settings: AppSettings) => void>();
    const first = renderSettings({ onSubmit });
    fireEvent.click(screen.getByRole("tab", { name: "일반" }));
    const show = () => screen.getByRole("radio", { name: "썸네일 보이기" });
    const hide = () => screen.getByRole("radio", { name: "썸네일 숨기기" });
    expect(show().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(hide());
    expect(hide().getAttribute("aria-checked")).toBe("true");
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    const saved = onSubmit.mock.calls[0][0];
    expect(saved.ui?.showPagePickerThumbnails).toBe(false);
    first.unmount();
    renderSettings({ settings: saved, onSubmit });
    fireEvent.click(screen.getByRole("tab", { name: "일반" }));
    expect(hide().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(show());
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1][0].ui?.showPagePickerThumbnails).toBe(true);
    expect(saved.ui?.showPagePickerThumbnails).toBe(false);
  });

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
    const modes = within(screen.getByRole("radiogroup", { name: "Flux 모드" }));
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
        screen.getByRole("group", { name: "Gemma 실행 방식" }),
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
    expect(screen.queryByRole("heading", { name: "번역 방식" })).toBeNull();

    fireEvent.click(within(settingsTabs).getByRole("tab", { name: "번역" }));
    expect(screen.getByRole("heading", { name: "번역 방식" })).toBeTruthy();

    fireEvent.click(within(settingsTabs).getByRole("tab", { name: "일반" }));
    expect(
      within(settingsTabs).getByRole("tab", { name: "일반" }),
    ).toHaveProperty("ariaSelected", "true");
    expect(screen.queryByRole("heading", { name: "번역 방식" })).toBeNull();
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

  it("uses the selected Metal files for both the first download estimate and the memory warning", () => {
    const settings = structuredClone(initialSettings);
    settings.modelProvider = "gemma";
    settings.runtimeHardware = {
      gpuVendor: "apple",
      unifiedMemoryMb: 16 * 1024,
    };
    settings.gemma = {
      ...settings.gemma,
      ...GEMMA_MODEL_PRESETS.qat12b,
      modelSource: "huggingface",
      llamaRuntimeProfile: "metal",
      allowUnsafeUnifiedMemory: false,
    };
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const choose = (name: string) =>
      fireEvent.click(screen.getByRole("button", { name }));
    const size = () => screen.getByText(/전체 다운로드 약/).textContent;
    try {
      renderSettings({ settings });
      fireEvent.click(screen.getByRole("tab", { name: "번역" }));
      expect(size()).toContain("7.56 GB");
      choose("26B (16GB)");
      expect(confirm).toHaveBeenLastCalledWith(
        expect.stringContaining("17.99 GB"),
      );
      expect(size()).toContain("7.56 GB");
      choose("31B (24GB)");
      expect(confirm).toHaveBeenLastCalledWith(
        expect.stringContaining("19.89 GB"),
      );
      choose("레거시");
      choose("26B (16GB)");
      expect(confirm).toHaveBeenLastCalledWith(
        expect.stringContaining("13.03 GB"),
      );
      confirm.mockReturnValue(true);
      choose("31B (24GB)");
      expect(confirm).toHaveBeenLastCalledWith(
        expect.stringContaining("15.87 GB"),
      );
      expect(size()).toContain("15.87 GB");
      choose("속도(추천)");
      expect(size()).toContain("19.89 GB");
      choose("26B (16GB)");
      expect(size()).toContain("17.99 GB");
      choose("26B (8GB)");
      expect(size()).toContain("17.99 GB");
      choose("12B (8GB)");
      expect(size()).toContain("7.56 GB");
    } finally {
      confirm.mockRestore();
    }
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

describe("downloaded model management", () => {
  const files: DownloadedModel[] = [
    {
      role: "translation",
      name: "Gemma current",
      path: "/models/current.gguf",
      id: "a".repeat(64),
      bytes: 4 * 1024 ** 3,
      selected: true,
      legacy: false,
    },
    {
      role: "speed",
      name: "DFlash",
      path: "/models/draft.gguf",
      id: "b".repeat(64),
      bytes: 1024 ** 3,
      selected: false,
      legacy: true,
    },
    {
      role: "vision",
      name: "Projector",
      path: "/models/vision.gguf",
      id: "c".repeat(64),
      bytes: 2 * 1024 ** 3,
      selected: false,
      legacy: false,
    },
    {
      role: "ocr",
      name: "Shared",
      path: "/models/shared.onnx",
      id: "d".repeat(64),
      bytes: 3 * 1024 ** 3,
      selected: false,
      legacy: false,
      protection: "shared",
    },
  ];
  const catalog: DownloadedModelInventory = {
    items: files,
    busy: false,
    incomplete: false,
  };
  const button = (name: string) => screen.getByRole("button", { name });
  const checkbox = (name: RegExp) =>
    screen.getByRole("checkbox", { name }) as HTMLInputElement;
  function openStorage(overrides: Partial<MangaApi>) {
    window.mangaApi = createTestMangaGatewayStub({
      getCodexAccount: window.mangaApi.getCodexAccount,
      listDownloadedModels: async () => catalog,
      ...overrides,
    });
    renderSettings();
    fireEvent.click(screen.getByRole("tab", { name: "다운로드한 모델" }));
  }

  it.each([
    ["Q4(12GB) / Q4(8GB)", "Q4_K_M", ["8gb", "Q4(12GB)"]],
    ["Q8(16GB)", "Q8_0", ["16GB"]],
  ] as const)("finds and reviews %s", async (label, precision, versions) => {
    const file: DownloadedModel = {
      ...files[2],
      role: "eraseLettering",
      name: `Ideogram 4.6 Dev · ${label}`,
      path: `/models/ideogram_4.6-${precision}.gguf`,
    };
    const items = [files[1], file];
    openStorage({ listDownloadedModels: async () => ({ ...catalog, items }) });
    const search = await screen.findByRole("searchbox");
    fireEvent.click(checkbox(/Ideogram/));
    for (const value of [...versions, precision]) {
      fireEvent.change(search, { target: { value } });
      expect(screen.getAllByRole("listitem")).toHaveLength(1);
      expect(checkbox(/Ideogram/).checked).toBe(true);
    }
    fireEvent.click(button("선택 삭제"));
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText(file.name)).toBeTruthy();
    expect(screen.getByText(file.path)).toBeTruthy();
  });

  it("sorts files, selects only visible removable items and reviews hidden selections", async () => {
    const remove = vi.fn();
    const reveal = vi.fn(async () => true);
    openStorage({
      removeDownloadedModels: remove,
      revealDownloadedModel: reveal,
    });
    await screen.findByText("DFlash");
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    fireEvent.click(button("Gemma current 세부 정보"));
    expect(screen.getByText("설정 › 번역")).toBeTruthy();
    fireEvent.click(button("Gemma current 세부 정보"));
    expect(screen.getAllByRole("listitem")[0].textContent).toContain(
      "Gemma current",
    );
    chooseCustomSelectOption("정렬 기준", "용량 작은 순");
    expect(screen.getAllByRole("listitem")[0].textContent).toContain("DFlash");
    fireEvent.click(button("DFlash 세부 정보"));
    expect(screen.getByText(files[1].path)).toBeTruthy();
    fireEvent.click(button("폴더에서 보기"));
    expect(reveal).toHaveBeenCalledWith(files[1].id);
    chooseCustomSelectOption("표시할 모델", "이전 버전");
    fireEvent.click(checkbox(/삭제 가능한 1개/));
    chooseCustomSelectOption("표시할 모델", "모든 모델");
    expect(checkbox(/삭제 가능한 2개/).indeterminate).toBe(true);
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "vision.gguf" },
    });
    expect(screen.getByText(/숨긴 1개 포함/)).toBeTruthy();
    fireEvent.click(checkbox(/Projector/));
    expect(screen.getByText("2개 선택 · 약 3.22 GB 확보")).toBeTruthy();
    fireEvent.click(button("선택 삭제"));
    expect(screen.getByText(files[1].path)).toBeTruthy();
    expect(screen.getByText(files[2].path)).toBeTruthy();
    expect(screen.getByText(/보관함과 원본, 결과물은 그대로/)).toBeTruthy();
    expect(
      screen.getByText(/이 파일은 삭제하면 앱에서 다시 받지/),
    ).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(button("취소")));
    fireEvent.keyDown(button("취소"), { key: "Escape" });
    await waitFor(() => expect(checkbox(/Projector/).checked).toBe(true));
    expect(remove).not.toHaveBeenCalled();
  });

  it("distinguishes a legacy preset from a retired file, and clears a hidden selection", async () => {
    const legacy = { ...files[1], name: "26B IQ3_S", availableInPreset: true };
    openStorage({
      listDownloadedModels: async () => ({
        ...catalog,
        items: [legacy, files[2]],
      }),
    });
    await screen.findByText(legacy.name);
    fireEvent.click(button("26B IQ3_S 세부 정보"));
    expect(screen.getByText(/배포처에서 계속 제공하는 동안은/)).toBeTruthy();
    fireEvent.click(checkbox(/26B IQ3_S/));
    fireEvent.click(button("선택 삭제"));
    expect(
      screen.queryByText(/이 파일은 삭제하면 앱에서 다시 받지/),
    ).toBeNull();
    fireEvent.click(button("취소"));
    await waitFor(() => expect(checkbox(/26B IQ3_S/).disabled).toBe(false));
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "Projector" },
    });
    expect(screen.getByText(/숨긴 1개 포함/)).toBeTruthy();
    fireEvent.click(button("선택 해제"));
    expect(screen.queryByRole("button", { name: "선택 삭제" })).toBeNull();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
    expect(checkbox(/26B IQ3_S/).checked).toBe(false);
  });

  it("confirms only IDs and refreshes after a partial deletion", async () => {
    const list = vi.fn(async () => catalog);
    const remove = vi.fn(async (): Promise<ModelRemovalResult> => {
      list.mockResolvedValue({
        ...catalog,
        items: files.filter((f) => f !== files[1]),
      });
      return {
        removed: [files[1].id],
        failures: [{ id: files[2].id, reason: "verification" }],
      };
    });
    openStorage({ listDownloadedModels: list, removeDownloadedModels: remove });
    await screen.findByText("DFlash");
    fireEvent.click(checkbox(/삭제 가능한 2개/));
    fireEvent.click(button("선택 삭제"));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(button("영구 삭제"));
    await screen.findByText(/원본과 달라/);
    expect(screen.getByText(/파일 1개 삭제/)).toBeTruthy();
    expect(remove).toHaveBeenCalledWith({
      ids: [files[1].id, files[2].id],
      confirmed: true,
    });
    expect(remove).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText("DFlash")).toBeNull());
    expect(checkbox(/Projector/).checked).toBe(true);
  });

  it("shows verification progress and allows cancellation before commit", async () => {
    let finish: ((value: ModelRemovalResult) => void) | undefined;
    let update: Parameters<MangaApi["onAppOperationActivity"]>[0] | undefined;
    const cancel = vi.fn(async () => ({ accepted: true }));
    openStorage({
      onAppOperationActivity: (listener) => {
        update = listener;
        return () => {
          update = undefined;
        };
      },
      cancelAppOperation: cancel,
      removeDownloadedModels: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await screen.findByText("DFlash");
    fireEvent.click(checkbox(/DFlash/));
    fireEvent.click(button("선택 삭제"));
    fireEvent.click(button("영구 삭제"));
    act(() =>
      update?.({
        id: "operation",
        kind: "model-removal",
        status: "running",
        cancellable: true,
        mutatesLibrary: false,
        startedAt: 1,
        updatedAt: 2,
        progressCurrent: 256,
        progressTotal: 512,
      }),
    );
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "256",
    );
    fireEvent.click(button("확인 중단"));
    expect(cancel).toHaveBeenCalledWith("operation");
    await act(async () =>
      finish?.({
        removed: [],
        failures: [{ id: files[1].id, reason: "cancelled" }],
      }),
    );
    expect(screen.getByText("삭제를 취소했습니다.")).toBeTruthy();
    expect(update).toBeUndefined();
  });

  it("retries list errors, disables busy selections and handles an empty cache", async () => {
    const list = vi
      .fn(async () => ({ ...catalog, items: [] as DownloadedModel[] }))
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValueOnce({ ...catalog, busy: true });
    openStorage({ listDownloadedModels: list });
    await screen.findByText(/목록을 불러오지 못했습니다/);
    fireEvent.click(button("새로고침"));
    await screen.findByText(/모델을 사용 중입니다/);
    expect(checkbox(/DFlash/).disabled).toBe(true);
    fireEvent.click(button("새로고침"));
    await screen.findByText("다운로드한 모델이 없습니다.");
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
