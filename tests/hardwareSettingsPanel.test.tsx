/** @vitest-environment jsdom */

import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HardwareSettingsPanel as GpuSettingsPanel,
  OcrSettingsSection,
  InpaintingSettingsSection,
} from "../src/renderer/src/components/settingsModal/HardwareSettingsPanel";
function HardwareSettingsPanel(
  props: React.ComponentProps<typeof GpuSettingsPanel>,
) {
  return (
    <>
      <GpuSettingsPanel {...props} />
      <OcrSettingsSection {...props} />
      <InpaintingSettingsSection {...props} />
    </>
  );
}

import { RuntimeHardwareNote } from "../src/renderer/src/components/settingsModal/GemmaMemorySummary";
import { FluxHardwareContextNote } from "../src/renderer/src/components/settingsModal/HardwareContextNotes";
import { resolveHardwareRecommendation } from "../src/renderer/src/components/settingsModal/hardwareRecommendation";
import { OCR_FULL_RECOMMENDED_GPU_MEMORY_MB } from "../src/shared/ocrMemoryPolicy";
import {
  FluxBackendSettings,
  QwenBackendSettings,
} from "../src/renderer/src/components/settingsModal/FluxBackendSettings";
import type { FluxBackend } from "../src/shared/inpaintingSettingsTypes";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "mangaApi");
});

describe("HardwareSettingsPanel", () => {
  it("lets AMD users select Vulkan and return to ROCm without an unrelated compatibility alert", () => {
    function Fixture() {
      const [backend, setBackend] = React.useState<FluxBackend>("rocm-native");
      return (
        <FluxBackendSettings
          clearTestState={() => {}}
          controlsBusy={false}
          fluxBackend={backend}
          inpaintingModel="flux-klein"
          isFluxBackendOptionDisabled={() => false}
          setFluxBackend={setBackend}
          supportsFluxZluda={false}
          usesAmdHardware
          usesAppleHardware={false}
        />
      );
    }
    render(<Fixture />);
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Vulkan" }));
    expect(
      screen
        .getByRole("button", { name: "Vulkan" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "AMD ROCm" }));
    expect(
      screen
        .getByRole("button", { name: "AMD ROCm" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByRole("alert")).toBeTruthy();
  });
  it("separates the auto-detected GPU from a manually selected runtime device", () => {
    render(
      <HardwareSettingsPanel
        fluxMode="normal"
        setFluxMode={vi.fn()}
        allowUnsafeLowMemoryFlux={false}
        clearTestState={vi.fn()}
        computeGpuIndex={1}
        controlsBusy={false}
        detectedGpuName="AMD Radeon RX 7600M XT"
        fluxBackend="cpu-native"
        gpuMemoryMb={8192}
        graphicsGpuPreference="high-performance"
        inpaintingModel="lama-manga"
        isFluxBackendOptionDisabled={() => false}
        ocrDevice="cpu"
        ocrGpuBackend="cuda"
        ocrPipeline="paddle-legacy"
        ocrQualityMode="economy"
        setFluxBackend={vi.fn()}
        setAllowUnsafeLowMemoryFlux={vi.fn()}
        setComputeGpuIndex={vi.fn()}
        setGraphicsGpuPreference={vi.fn()}
        setInpaintingModel={vi.fn()}
        setOcrDevice={vi.fn()}
        setOcrGpuBackend={vi.fn()}
        setOcrPipeline={vi.fn()}
        setOcrQualityMode={vi.fn()}
        supportsFluxZluda={false}
        supportsOcrRocm={false}
        usesAmdHardware
        usesAppleHardware={false}
        usesAmdOcrContext
        usesNvidiaHardware={false}
        usesNvidiaOcrContext={false}
        unifiedMemoryMb={null}
      />,
    );

    expect(screen.getByText("자동 감지한 GPU")).toBeTruthy();
    expect(screen.getByText("AMD Radeon RX 7600M XT")).toBeTruthy();
    expect(screen.getByText("로컬 AI 작업 장치")).toBeTruthy();
    expect(screen.getByText("장치 1 (수동)")).toBeTruthy();
    const apply = screen.getByRole("button", { name: "권장값 적용" });
    fireEvent.focus(apply);
    expect(screen.getByRole("tooltip").textContent).toContain(
      "일부 설정이 이 기기의 권장값과 다릅니다.",
    );
  });

  it("omits generic Flux runtime context notes outside Apple Silicon", () => {
    const { container, rerender } = render(
      <RuntimeHardwareNote usesAppleHardware={false} />,
    );
    expect(container.textContent).toBe("");

    rerender(<FluxHardwareContextNote usesAppleHardware={false} />);
    expect(container.textContent).toBe("");

    rerender(<FluxHardwareContextNote usesAppleHardware />);
    expect(container.textContent).toContain("Apple Silicon");
  });

  it("keeps OCR on CPU for detected AMD adapters outside the ROCm allowlist", () => {
    const unsupported = resolveHardwareRecommendation({
      gpuMemoryMb: 12 * 1024,
      supportsFluxZluda: false,
      supportsOcrRocm: false,
      unifiedMemoryMb: null,
      usesAmdHardware: true,
      usesAppleHardware: false,
      usesNvidiaHardware: false,
    });
    const supported = resolveHardwareRecommendation({
      gpuMemoryMb: 12 * 1024,
      supportsFluxZluda: true,
      supportsOcrRocm: true,
      unifiedMemoryMb: null,
      usesAmdHardware: true,
      usesAppleHardware: false,
      usesNvidiaHardware: false,
    });
    const manualUnknown = resolveHardwareRecommendation({
      gpuMemoryMb: 12 * 1024,
      unifiedMemoryMb: null,
      usesAmdHardware: true,
      usesAppleHardware: false,
      usesNvidiaHardware: false,
    });

    expect(unsupported).toMatchObject({
      fluxBackend: "vulkan-native",
      inpaintingModel: "qwen-image-2.1",
      ocrDevice: "cpu",
      ocrGpuBackend: "cuda",
      ocrQualityMode: "economy",
    });
    expect(supported).toMatchObject({
      fluxBackend: "rocm-native",
      ocrDevice: "gpu",
      ocrGpuBackend: "rocm-transformers",
      ocrQualityMode: "full",
    });
    expect(manualUnknown).toMatchObject({
      fluxBackend: "vulkan-native",
      inpaintingModel: "qwen-image-2.1",
      ocrDevice: "cpu",
      ocrGpuBackend: "cuda",
      ocrQualityMode: "economy",
    });
  });

  it("warns when AMD Flux runtime compatibility is unverified and offers CPU", () => {
    const setFluxBackend = vi.fn();
    const clearTestState = vi.fn();
    render(
      <HardwareSettingsPanel
        fluxMode="normal"
        setFluxMode={vi.fn()}
        allowUnsafeLowMemoryFlux={false}
        clearTestState={clearTestState}
        computeGpuIndex={null}
        controlsBusy={false}
        detectedGpuName="AMD Radeon RX 6700 XT"
        fluxBackend="rocm-native"
        graphicsGpuPreference="high-performance"
        inpaintingModel="flux-klein"
        isFluxBackendOptionDisabled={() => false}
        ocrDevice="cpu"
        ocrGpuBackend="cuda"
        ocrPipeline="paddle-legacy"
        ocrQualityMode="economy"
        setFluxBackend={setFluxBackend}
        setAllowUnsafeLowMemoryFlux={vi.fn()}
        setComputeGpuIndex={vi.fn()}
        setGraphicsGpuPreference={vi.fn()}
        setInpaintingModel={vi.fn()}
        setOcrDevice={vi.fn()}
        setOcrGpuBackend={vi.fn()}
        setOcrPipeline={vi.fn()}
        setOcrQualityMode={vi.fn()}
        supportsFluxZluda={false}
        supportsOcrRocm={false}
        usesAmdHardware
        usesAppleHardware={false}
        usesAmdOcrContext
        usesNvidiaHardware={false}
        usesNvidiaOcrContext={false}
        unifiedMemoryMb={null}
      />,
    );

    const warning = screen.getByRole("alert");
    expect(warning.textContent).toContain("AMD GPU 호환성 확인 필요");
    expect(warning.textContent).toContain("AMD Radeon RX 6700 XT");
    fireEvent.click(
      within(warning).getByRole("button", { name: "CPU로 전환" }),
    );
    expect(clearTestState).toHaveBeenCalledOnce();
    expect(setFluxBackend).toHaveBeenCalledWith("cpu-native");
  });

  it("recommends full OCR when the detected GPU meets the measured memory floor", () => {
    const base = {
      unifiedMemoryMb: null,
      usesAmdHardware: false,
      usesAppleHardware: false,
      usesNvidiaHardware: true,
      usesSm75Hardware: false,
    };

    expect(
      resolveHardwareRecommendation({ ...base, gpuMemoryMb: 24_564 })
        .ocrQualityMode,
    ).toBe("full");
    expect(
      resolveHardwareRecommendation({ ...base, gpuMemoryMb: 16_303 })
        .ocrQualityMode,
    ).toBe("full");
    expect(
      resolveHardwareRecommendation({ ...base, gpuMemoryMb: 8_192 })
        .ocrQualityMode,
    ).toBe("full");
    expect(
      resolveHardwareRecommendation({
        ...base,
        gpuMemoryMb: OCR_FULL_RECOMMENDED_GPU_MEMORY_MB,
      }).ocrQualityMode,
    ).toBe("full");
    expect(
      resolveHardwareRecommendation({
        ...base,
        gpuMemoryMb: OCR_FULL_RECOMMENDED_GPU_MEMORY_MB - 1,
      }).ocrQualityMode,
    ).toBe("economy");
    expect(
      resolveHardwareRecommendation({ ...base, gpuMemoryMb: null })
        .ocrQualityMode,
    ).toBe("economy");
    expect(
      resolveHardwareRecommendation({
        unifiedMemoryMb: 8 * 1024,
        usesAmdHardware: false,
        usesAppleHardware: true,
        usesNvidiaHardware: false,
      }).ocrQualityMode,
    ).toBe("economy");
    expect(
      resolveHardwareRecommendation({
        unifiedMemoryMb: null,
        usesAmdHardware: false,
        usesAppleHardware: false,
        usesNvidiaHardware: false,
      }).ocrQualityMode,
    ).toBe("economy");
  });

  it("disables every Flux backend while settings controls are busy", () => {
    render(
      <HardwareSettingsPanel
        fluxMode="normal"
        setFluxMode={vi.fn()}
        allowUnsafeLowMemoryFlux={false}
        clearTestState={vi.fn()}
        computeGpuIndex={null}
        controlsBusy
        fluxBackend="cuda-native"
        graphicsGpuPreference="auto"
        inpaintingModel="flux-klein"
        isFluxBackendOptionDisabled={() => false}
        ocrDevice="gpu"
        ocrGpuBackend="cuda"
        ocrPipeline="paddle-legacy"
        ocrQualityMode="economy"
        setFluxBackend={vi.fn()}
        setAllowUnsafeLowMemoryFlux={vi.fn()}
        setComputeGpuIndex={vi.fn()}
        setGraphicsGpuPreference={vi.fn()}
        setInpaintingModel={vi.fn()}
        setOcrDevice={vi.fn()}
        setOcrGpuBackend={vi.fn()}
        setOcrPipeline={vi.fn()}
        setOcrQualityMode={vi.fn()}
        usesAmdHardware={false}
        usesAppleHardware={false}
        usesAmdOcrContext={false}
        usesNvidiaHardware
        usesNvidiaOcrContext
        unifiedMemoryMb={null}
      />,
    );

    const group = screen.getByRole("group", {
      name: "Flux 실행 방식",
    });
    const buttons = within(group).getAllByRole("button");
    expect(buttons.length).toBeGreaterThan(0);
    expect(
      buttons.every((button) => (button as HTMLButtonElement).disabled),
    ).toBe(true);
  });

  it("does not silently change GPU OCR to CPU when quality changes", () => {
    const setOcrDevice = vi.fn();
    const setOcrQualityMode = vi.fn();
    render(
      <HardwareSettingsPanel
        fluxMode="normal"
        setFluxMode={vi.fn()}
        allowUnsafeLowMemoryFlux={false}
        clearTestState={vi.fn()}
        computeGpuIndex={null}
        controlsBusy={false}
        fluxBackend="cuda-native"
        graphicsGpuPreference="auto"
        inpaintingModel="flux-klein"
        isFluxBackendOptionDisabled={() => false}
        ocrDevice="gpu"
        ocrGpuBackend="cuda"
        ocrPipeline="paddle-legacy"
        ocrQualityMode="full"
        setFluxBackend={vi.fn()}
        setAllowUnsafeLowMemoryFlux={vi.fn()}
        setComputeGpuIndex={vi.fn()}
        setGraphicsGpuPreference={vi.fn()}
        setInpaintingModel={vi.fn()}
        setOcrDevice={setOcrDevice}
        setOcrGpuBackend={vi.fn()}
        setOcrPipeline={vi.fn()}
        setOcrQualityMode={setOcrQualityMode}
        usesAmdHardware={false}
        usesAppleHardware={false}
        usesAmdOcrContext={false}
        usesNvidiaHardware
        usesNvidiaOcrContext
        unifiedMemoryMb={null}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "절약" }));

    expect(setOcrQualityMode).toHaveBeenCalledWith("economy");
    expect(setOcrDevice).not.toHaveBeenCalled();
  });

  it("shows only the supported OCR quality presets", () => {
    const setOcrDevice = vi.fn();
    const setOcrGpuBackend = vi.fn();
    const setOcrQualityMode = vi.fn();
    render(
      <HardwareSettingsPanel
        fluxMode="normal"
        setFluxMode={vi.fn()}
        allowUnsafeLowMemoryFlux={false}
        clearTestState={vi.fn()}
        computeGpuIndex={null}
        controlsBusy={false}
        fluxBackend="cuda-native"
        graphicsGpuPreference="auto"
        inpaintingModel="flux-klein"
        isFluxBackendOptionDisabled={() => false}
        ocrDevice="gpu"
        ocrGpuBackend="cuda"
        ocrPipeline="paddle-legacy"
        ocrQualityMode="economy"
        setFluxBackend={vi.fn()}
        setAllowUnsafeLowMemoryFlux={vi.fn()}
        setComputeGpuIndex={vi.fn()}
        setGraphicsGpuPreference={vi.fn()}
        setInpaintingModel={vi.fn()}
        setOcrDevice={setOcrDevice}
        setOcrGpuBackend={setOcrGpuBackend}
        setOcrPipeline={vi.fn()}
        setOcrQualityMode={setOcrQualityMode}
        usesAmdHardware={false}
        usesAppleHardware={false}
        usesAmdOcrContext={false}
        usesNvidiaHardware
        usesNvidiaOcrContext
        unifiedMemoryMb={null}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "CUDA 레거시 풀로드" }),
    ).toBeNull();
    const ocrQualityGroup = screen.getByRole("group", {
      name: "Paddle OCR 품질",
    });
    expect(
      within(ocrQualityGroup).queryByRole("button", { name: /최소/ }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "풀로드" }));
    expect(setOcrDevice).toHaveBeenCalledWith("gpu");
    expect(setOcrGpuBackend).toHaveBeenCalledWith("cuda");
    expect(setOcrQualityMode).toHaveBeenCalledWith("full");
  });

  it("switches the new OCR pipeline independently from Paddle legacy controls", () => {
    const clearTestState = vi.fn();
    const setOcrDevice = vi.fn();
    const setOcrGpuBackend = vi.fn();
    const setOcrPipeline = vi.fn();
    const props: React.ComponentProps<typeof HardwareSettingsPanel> = {
      fluxMode: "normal",
      setFluxMode: vi.fn(),
      allowUnsafeLowMemoryFlux: false,
      clearTestState,
      computeGpuIndex: null,
      controlsBusy: false,
      fluxBackend: "cuda-native",
      graphicsGpuPreference: "auto",
      inpaintingModel: "flux-klein",
      isFluxBackendOptionDisabled: () => false,
      ocrDevice: "gpu",
      ocrGpuBackend: "cuda",
      ocrPipeline: "hayai",
      ocrQualityMode: "full",
      setAllowUnsafeLowMemoryFlux: vi.fn(),
      setComputeGpuIndex: vi.fn(),
      setFluxBackend: vi.fn(),
      setGraphicsGpuPreference: vi.fn(),
      setInpaintingModel: vi.fn(),
      setOcrDevice,
      setOcrGpuBackend,
      setOcrPipeline,
      setOcrQualityMode: vi.fn(),
      supportsOcrRocm: false,
      unifiedMemoryMb: null,
      usesAmdHardware: false,
      usesAmdOcrContext: false,
      usesAppleHardware: false,
      usesNvidiaHardware: true,
      usesNvidiaOcrContext: true,
    };
    const { rerender } = render(<HardwareSettingsPanel {...props} />);
    const pipelineGroup = screen.getByRole("group", {
      name: "원문 읽기 방식",
    });

    expect(
      within(pipelineGroup)
        .getByRole("button", { name: "HayaiOCR" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.queryByRole("group", { name: "Paddle OCR 품질" })).toBeNull();
    fireEvent.click(
      within(pipelineGroup).getByRole("button", {
        name: "PaddleOCR(레거시)",
      }),
    );
    expect(clearTestState).toHaveBeenCalledOnce();
    expect(setOcrPipeline).toHaveBeenCalledWith("paddle-legacy");
    expect(setOcrDevice).not.toHaveBeenCalled();

    rerender(<HardwareSettingsPanel {...props} ocrPipeline="paddle-legacy" />);
    expect(screen.getByRole("group", { name: "Paddle OCR 품질" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "HayaiOCR" }));
    expect(setOcrPipeline).toHaveBeenCalledWith("hayai");
    expect(setOcrDevice).not.toHaveBeenCalled();
    expect(setOcrGpuBackend).not.toHaveBeenCalled();

    const setHunyuanOcr = vi.fn();
    rerender(
      <HardwareSettingsPanel
        {...props}
        ocrPipeline="hunyuan"
        setHunyuanOcr={setHunyuanOcr}
        sourceLanguage="ja"
      />,
    );
    fireEvent.click(screen.getByRole("radio", { name: "Q4_K_M" }));
    expect(setHunyuanOcr).toHaveBeenCalledWith({ model: "q4", device: "auto" });
    fireEvent.click(screen.getByRole("button", { name: "추천 적용" }));
    expect(setOcrPipeline).toHaveBeenLastCalledWith("hayai");

    rerender(
      <HardwareSettingsPanel {...props} ocrDevice="cpu" ocrPipeline="hayai" />,
    );
    const deviceGroup = screen.getByRole("group", { name: "OCR 장치" });
    const cpuButton = within(deviceGroup).getByRole("button", { name: "CPU" });
    expect(cpuButton.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(cpuButton);
    expect(setOcrDevice).toHaveBeenCalledWith("cpu");
    expect(setOcrGpuBackend).not.toHaveBeenCalled();

    rerender(
      <HardwareSettingsPanel
        {...props}
        ocrPipeline="paddle-legacy"
        usesAppleHardware
        usesNvidiaHardware={false}
        usesNvidiaOcrContext={false}
      />,
    );
    expect(
      (screen.getByRole("button", { name: "HayaiOCR" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    rerender(
      <HardwareSettingsPanel
        {...props}
        ocrPipeline="hayai"
        usesAppleHardware
        usesNvidiaHardware={false}
        usesNvidiaOcrContext={false}
      />,
    );
    expect(
      screen
        .getByRole("button", { name: "HayaiOCR" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    rerender(
      <HardwareSettingsPanel
        {...props}
        ocrPipeline="paddle-legacy"
        usesNvidiaHardware={false}
        usesNvidiaOcrContext={false}
      />,
    );
    expect(
      (screen.getByRole("button", { name: "HayaiOCR" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("does not expose full quality or selectable ROCm OCR on unsupported AMD hardware", () => {
    const setOcrDevice = vi.fn();
    const setOcrGpuBackend = vi.fn();
    const setOcrQualityMode = vi.fn();
    render(
      <HardwareSettingsPanel
        fluxMode="normal"
        setFluxMode={vi.fn()}
        allowUnsafeLowMemoryFlux={false}
        clearTestState={vi.fn()}
        computeGpuIndex={null}
        controlsBusy={false}
        fluxBackend="rocm-native"
        graphicsGpuPreference="high-performance"
        inpaintingModel="flux-klein"
        isFluxBackendOptionDisabled={() => false}
        ocrDevice="cpu"
        ocrGpuBackend="cuda"
        ocrPipeline="paddle-legacy"
        ocrQualityMode="economy"
        setFluxBackend={vi.fn()}
        setAllowUnsafeLowMemoryFlux={vi.fn()}
        setComputeGpuIndex={vi.fn()}
        setGraphicsGpuPreference={vi.fn()}
        setInpaintingModel={vi.fn()}
        setOcrDevice={setOcrDevice}
        setOcrGpuBackend={setOcrGpuBackend}
        setOcrPipeline={vi.fn()}
        setOcrQualityMode={setOcrQualityMode}
        supportsOcrRocm={false}
        usesAmdHardware
        usesAppleHardware={false}
        usesAmdOcrContext
        usesNvidiaHardware={false}
        usesNvidiaOcrContext={false}
        unifiedMemoryMb={null}
      />,
    );

    expect(screen.queryByRole("button", { name: "풀로드" })).toBeNull();
    expect(
      (screen.getByRole("button", { name: "HayaiOCR" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    const rocmButton = screen
      .getAllByRole("button", {
        name: "AMD ROCm",
      })
      .find(
        (button) => (button as HTMLButtonElement).disabled,
      ) as HTMLButtonElement;
    expect(rocmButton.disabled).toBe(true);
    fireEvent.click(rocmButton);
    expect(setOcrDevice).not.toHaveBeenCalled();
    expect(setOcrGpuBackend).not.toHaveBeenCalled();
    expect(setOcrQualityMode).not.toHaveBeenCalled();
  });

  function inpaintingProps(): React.ComponentProps<
    typeof InpaintingSettingsSection
  > {
    return {
      fluxMode: "normal",
      setFluxMode: vi.fn(),
      allowUnsafeLowMemoryFlux: false,
      clearTestState: vi.fn(),
      computeGpuIndex: null,
      controlsBusy: false,
      fluxBackend: "cuda-native",
      graphicsGpuPreference: "auto",
      inpaintingModel: "flux-klein",
      isFluxBackendOptionDisabled: () => false,
      ocrDevice: "gpu",
      ocrGpuBackend: "cuda",
      ocrPipeline: "paddle-legacy",
      ocrQualityMode: "economy",
      setAllowUnsafeLowMemoryFlux: vi.fn(),
      setComputeGpuIndex: vi.fn(),
      setFluxBackend: vi.fn(),
      setGraphicsGpuPreference: vi.fn(),
      setInpaintingModel: vi.fn(),
      setOcrDevice: vi.fn(),
      setOcrGpuBackend: vi.fn(),
      setOcrPipeline: vi.fn(),
      setOcrQualityMode: vi.fn(),
      unifiedMemoryMb: null,
      usesAmdHardware: false,
      usesAmdOcrContext: false,
      usesAppleHardware: false,
      usesNvidiaHardware: true,
      usesNvidiaOcrContext: true,
    };
  }

  it.each([
    [
      "Apple Metal",
      "metal-native",
      { usesAppleHardware: true, usesNvidiaHardware: false },
    ],
    [
      "Vulkan",
      "vulkan-native",
      { usesAmdHardware: true, usesNvidiaHardware: false },
    ],
    ["NVIDIA CUDA", "cuda-native", { usesNvidiaHardware: true }],
    ["SM75 CUDA", "cuda-sm75-experimental", { usesSm75Hardware: true }],
  ] as const)(
    "offers only %s for Ideogram and waits for explicit selection",
    (name, backend, hardware) => {
      const props = {
        ...inpaintingProps(),
        ...hardware,
        inpaintingModel: "ideogram-4.6-q4" as const,
        fluxBackend: "cpu-native" as const,
      };
      const { rerender } = render(
        <InpaintingSettingsSection {...props} controlsBusy />,
      );
      const group = screen.getByRole("radiogroup", {
        name: "Ideogram 실행 방식",
      });
      const choice = within(group).getByRole("radio", { name });
      expect(within(group).getAllByRole("radio")).toHaveLength(1);
      expect(choice.getAttribute("aria-checked")).toBe("false");
      expect(choice.hasAttribute("disabled")).toBe(true);
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toBe("GPU 사용 방식을 선택하세요.");
      expect(group.getAttribute("aria-describedby")).toBe(alert.id);
      fireEvent.click(choice);
      expect(props.setFluxBackend).not.toHaveBeenCalled();
      expect(props.clearTestState).not.toHaveBeenCalled();

      rerender(<InpaintingSettingsSection {...props} />);
      fireEvent.click(choice);
      expect(props.clearTestState).toHaveBeenCalledOnce();
      expect(props.setFluxBackend).toHaveBeenCalledWith(backend);
      rerender(
        <InpaintingSettingsSection
          {...props}
          fluxBackend={backend}
          inpaintingModel="ideogram-4.6-q8"
        />,
      );
      expect(choice.getAttribute("aria-checked")).toBe("true");
      expect(group.hasAttribute("aria-describedby")).toBe(false);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(props.setFluxBackend).toHaveBeenCalledOnce();
    },
  );

  it("warns without offering a CPU fallback for Ideogram on unsupported hardware", () => {
    const props = inpaintingProps();
    render(
      <InpaintingSettingsSection
        {...props}
        inpaintingModel="ideogram-4.6-q8"
        usesNvidiaHardware={false}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("Radeon Vulkan");
    expect(screen.queryByRole("radio")).toBeNull();
    expect(props.setFluxBackend).not.toHaveBeenCalled();
  });

  it("allows SM75 instead of standard CUDA on RTX 20 and keeps it visible elsewhere", () => {
    const props = inpaintingProps();
    const { setFluxBackend } = props;
    props.isFluxBackendOptionDisabled = (backend) => backend === "cuda-native";
    const { rerender } = render(<HardwareSettingsPanel {...props} />);
    const fluxGroup = screen.getByRole("group", {
      name: "Flux 실행 방식",
    });

    expect(
      (
        within(fluxGroup).getByRole("button", {
          name: "NVIDIA CUDA",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    const sm75Button = within(fluxGroup).getByRole("button", {
      name: "SM75 CUDA",
    }) as HTMLButtonElement;
    expect(sm75Button.disabled).toBe(false);
    fireEvent.click(sm75Button);
    expect(setFluxBackend).toHaveBeenCalledWith("cuda-sm75-experimental");

    rerender(
      <HardwareSettingsPanel {...props} fluxBackend="cuda-sm75-experimental" />,
    );
    expect(screen.getByRole("note").textContent).toContain(
      "RTX 20 시리즈 전용",
    );

    rerender(
      <HardwareSettingsPanel
        {...props}
        isFluxBackendOptionDisabled={(backend) =>
          backend === "cuda-sm75-experimental"
        }
      />,
    );
    expect(
      (
        within(fluxGroup).getByRole("button", {
          name: "NVIDIA CUDA",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(
      (
        within(fluxGroup).getByRole("button", {
          name: "SM75 CUDA",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    rerender(
      <HardwareSettingsPanel
        {...props}
        fluxBackend="metal-native"
        usesAppleHardware
        usesNvidiaHardware={false}
      />,
    );
    expect(screen.queryByRole("button", { name: "SM75 CUDA" })).toBeNull();
  });
});

it.each([
  [true, false, false, "cpu-native", "Metal"],
  [false, true, false, "cuda-native", null],
  [false, true, false, "cpu-native", null],
  [false, true, false, "vulkan-native", "Vulkan"],
  [false, true, true, "rocm-native", "AMD ROCm"],
  [false, false, false, "cpu-native", null],
  [false, false, false, "cuda-native", "CUDA"],
  [false, false, false, "cuda-sm75-experimental", "CUDA"],
] as const)(
  "shows the effective Qwen GPU without changing the saved backend (%s %s %s %s)",
  (apple, amd, rocm, fluxBackend, active) => {
    const clearTestState = vi.fn(),
      setFluxBackend = vi.fn();
    render(
      <QwenBackendSettings
        usesAppleHardware={apple}
        usesAmdHardware={amd}
        supportsQwenRocm={rocm}
        fluxBackend={fluxBackend}
        controlsBusy={false}
        clearTestState={clearTestState}
        setFluxBackend={setFluxBackend}
      />,
    );
    expect(setFluxBackend).not.toHaveBeenCalled();
    if (active === null) {
      expect(screen.queryByRole("radio", { checked: true })).toBeNull();
      const warning = screen.getByRole("alert");
      expect(
        screen.getByRole("radiogroup").getAttribute("aria-describedby"),
      ).toBe(warning.id);
      expect(warning.textContent).toBe(
        fluxBackend === "cpu-native"
          ? "Qwen은 GPU를 자동으로 선택합니다. Ideogram으로 글자를 만들려면 GPU를 선택하세요."
          : "GPU 사용 방식을 선택하세요.",
      );
    } else {
      expect(
        screen.getByRole("radio", {
          name: new RegExp(active, "i"),
          checked: true,
        }),
      ).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    }
    if (amd && !rocm)
      expect(
        (screen.getByRole("radio", { name: /ROCm/i }) as HTMLButtonElement)
          .disabled,
      ).toBe(true);
    if (!apple && active !== "Vulkan") {
      fireEvent.click(screen.getByRole("radio", { name: "Vulkan" }));
      expect(clearTestState).toHaveBeenCalledOnce();
      expect(setFluxBackend).toHaveBeenCalledWith("vulkan-native");
    }
  },
);
