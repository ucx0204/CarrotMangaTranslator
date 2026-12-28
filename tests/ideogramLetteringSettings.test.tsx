/** @vitest-environment jsdom */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AppSettings } from "../src/shared/settingsTypes";
import {
  initialSettings,
  renderSettings,
  setupSettingsModal,
} from "./testUtils/settingsModal";

setupSettingsModal();

describe("Ideogram Q4 low-memory setting", () => {
  const openImage = () =>
    fireEvent.click(screen.getByRole("tab", { name: "이미지 · 원문 제거" }));
  const family = () => screen.getByRole("button", { name: "Ideogram 4.6" });
  const erasure = () =>
    within(screen.getByRole("region", { name: "기본 원문 제거" }));
  const lettering = () =>
    within(screen.getByRole("region", { name: "Ideogram 글자 생성" }));
  const group = () => screen.queryByRole("radiogroup", { name: "버전 (VRAM)" });
  const version = (name: string) =>
    erasure().getByRole<HTMLButtonElement>("radio", { name });
  const active = (name: string) =>
    expect(version(name).getAttribute("aria-checked")).toBe("true");
  const save = () =>
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
  const warning = /RAM을 더 사용해/;

  it("saves lettering independently of erasure and Codex", async () => {
    const settings: AppSettings = {
      ...initialSettings,
      runtimeHardware: { gpuVendor: "nvidia" },
      codex: { ...initialSettings.codex, imageGenerationModel: "auto" },
      inpainting: {
        model: "ideogram-4.6-q4",
        ideogramQ4LowMemory: true,
        fluxBackend: "cuda-native",
      },
    };
    delete settings.ideogramLettering;
    const onSubmit = vi.fn();
    const view = renderSettings({ settings, onSubmit });
    openImage();
    const choice = (name: string) =>
      lettering().getByRole<HTMLButtonElement>("radio", { name });
    expect(
      lettering().getByRole("radiogroup", {
        name: "Ideogram 글자 생성 버전 (VRAM)",
      }),
    ).toBeTruthy();
    expect(choice("Q4(12GB)").getAttribute("aria-checked")).toBe("true");
    active("Q4(8GB)");
    fireEvent.click(choice("Q8(16GB)"));
    expect(choice("Q8(16GB)").getAttribute("aria-checked")).toBe("true");
    expect(
      screen.queryByText(/첫 실행|Qwen과 공용|원문 제거 버전은/),
    ).toBeNull();
    active("Q4(8GB)");
    expect(screen.queryByRole("button", { name: /동의|약관/ })).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
    save();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    const saved = onSubmit.mock.calls[0][0] as AppSettings;
    expect(saved.ideogramLettering).toEqual({
      model: "ideogram-4.6-q8",
      q4LowMemory: false,
    });
    expect(saved.inpainting).toMatchObject({ ...settings.inpainting });
    expect(saved.codex.imageGenerationModel).toBe("auto");
    view.unmount();
    renderSettings({
      settings: { ...saved, runtimeHardware: settings.runtimeHardware },
      onSubmit,
    });
    openImage();
    expect(choice("Q8(16GB)").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(choice("Q4(8GB)"));
    expect(lettering().getByText(warning)).toBeTruthy();
    fireEvent.click(version("Q4(12GB)"));
    active("Q4(12GB)");
    expect(choice("Q4(8GB)").getAttribute("aria-checked")).toBe("true");
    save();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1][0]).toMatchObject({
      ideogramLettering: { model: "ideogram-4.6-q4", q4LowMemory: true },
      inpainting: { model: "ideogram-4.6-q4", ideogramQ4LowMemory: false },
    });
  });

  it.each([
    ["ideogram-4.6-q4", false, "Q4(12GB)"],
    ["ideogram-4.6-q4", true, "Q4(8GB)"],
    ["ideogram-4.6-q8", true, "Q8(16GB)"],
  ] as const)(
    "shows the same VRAM label in the picker and hardware summary for %s with low memory %s",
    (model, ideogramQ4LowMemory, label) => {
      renderSettings({
        settings: {
          ...initialSettings,
          runtimeHardware: { gpuVendor: "nvidia" },
          inpainting: { model, ideogramQ4LowMemory },
        },
      });
      openImage();
      active(label);
      expect(!!screen.queryByText(warning)).toBe(label === "Q4(8GB)");
      fireEvent.click(screen.getByRole("tab", { name: "하드웨어" }));
      expect(screen.getByText(`Ideogram 4.6 ${label}`)).toBeTruthy();
    },
  );

  it("keeps lettering available with a different eraser and restores the eraser's Q4 selection", async () => {
    const settings: AppSettings = {
      ...initialSettings,
      runtimeHardware: { gpuVendor: "nvidia" },
      inpainting: { model: "qwen-image-2.1" },
    };
    const onSubmit = vi.fn();
    const view = renderSettings({ settings, onSubmit });
    openImage();
    expect(group()).toBeNull();
    expect(
      lettering().getByRole("radio", { name: "Q4(12GB)", checked: true }),
    ).toBeTruthy();
    expect(screen.queryByText(warning)).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /저메모리/ })).toBeNull();
    fireEvent.click(family());
    await waitFor(() => active("Q4(12GB)"));
    expect(screen.queryByText(warning)).toBeNull();
    fireEvent.click(version("Q4(8GB)"));
    active("Q4(8GB)");
    expect(screen.getByText(warning).textContent).toBe(
      "RAM을 더 사용해 처리 속도가 느려질 수 있습니다.",
    );
    fireEvent.click(screen.getByRole("button", { name: "AOT" }));
    expect(group()).toBeNull();
    expect(screen.queryByText(warning)).toBeNull();
    fireEvent.click(family());
    await waitFor(() => active("Q4(8GB)"));
    expect(onSubmit).not.toHaveBeenCalled();
    save();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    const saved = onSubmit.mock.calls[0][0] as AppSettings;
    expect(saved.inpainting).toMatchObject({
      model: "ideogram-4.6-q4",
      fluxBackend: "cuda-native",
      ideogramQ4LowMemory: true,
    });
    view.unmount();
    renderSettings({
      settings: { ...saved, runtimeHardware: settings.runtimeHardware },
      onSubmit,
    });
    openImage();
    active("Q4(8GB)");
    fireEvent.click(version("Q8(16GB)"));
    await waitFor(() => active("Q8(16GB)"));
    expect(screen.queryByText(warning)).toBeNull();
    expect(erasure().queryByText(/첫 실행|실행기는 별도/)).toBeNull();
    fireEvent.click(family());
    active("Q8(16GB)");
    fireEvent.click(version("Q4(12GB)"));
    active("Q4(12GB)");
    expect(screen.queryByText(warning)).toBeNull();
    save();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1][0].inpainting).toMatchObject({
      model: "ideogram-4.6-q4",
      ideogramQ4LowMemory: false,
    });
  });

  it("switches to Q8 directly and preserves the Q4 preference", async () => {
    const onSubmit = vi.fn();
    renderSettings({
      settings: {
        ...initialSettings,
        runtimeHardware: { gpuVendor: "nvidia" },
        inpainting: { model: "ideogram-4.6-q4", ideogramQ4LowMemory: true },
      },
      onSubmit,
    });
    openImage();
    active("Q4(8GB)");
    fireEvent.click(version("Q8(16GB)"));
    active("Q8(16GB)");
    expect(screen.queryByRole("button", { name: /동의|약관/ })).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
    save();
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0].inpainting).toMatchObject({
      model: "ideogram-4.6-q8",
      ideogramQ4LowMemory: true,
    });
  });

  it("keeps a saved FLUX CPU backend until the user explicitly selects CUDA under Qwen", async () => {
    const settings: AppSettings = {
      ...initialSettings,
      runtimeHardware: { gpuVendor: "nvidia" },
      inpainting: {
        model: "flux-klein",
        fluxBackend: "cuda-native",
        ideogramQ4LowMemory: true,
      },
    };
    const onSubmit = vi.fn();
    const view = renderSettings({ settings, onSubmit });
    openImage();
    fireEvent.click(screen.getByRole("button", { name: "CPU" }));
    fireEvent.click(screen.getByRole("button", { name: "Qwen Image 2.1" }));
    const group = () =>
      screen.getByRole("radiogroup", { name: "Qwen 실행 방식" });
    expect(within(group()).queryByRole("radio", { checked: true })).toBeNull();
    expect(
      document.getElementById(group().getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe(
      "Qwen은 GPU를 자동으로 선택합니다. Ideogram으로 글자를 만들려면 GPU를 선택하세요.",
    );
    expect(
      screen.queryByRole("radiogroup", { name: "버전 (VRAM)" }),
    ).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    const saved = onSubmit.mock.calls[0][0] as AppSettings;
    expect(saved.inpainting).toMatchObject({
      model: "qwen-image-2.1",
      fluxBackend: "cpu-native",
      ideogramQ4LowMemory: true,
    });
    view.unmount();
    renderSettings({
      settings: { ...saved, runtimeHardware: settings.runtimeHardware },
      onSubmit,
    });
    openImage();
    expect(within(group()).queryByRole("radio", { checked: true })).toBeNull();
    fireEvent.click(
      within(group()).getByRole("radio", { name: "NVIDIA CUDA" }),
    );
    expect(group().hasAttribute("aria-describedby")).toBe(false);
    expect(
      screen.queryByRole("radiogroup", { name: "버전 (VRAM)" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    expect(onSubmit.mock.calls[1][0].inpainting).toMatchObject({
      model: "qwen-image-2.1",
      fluxBackend: "cuda-native",
      ideogramQ4LowMemory: true,
    });
  });

  it.each([
    ["amd", "vulkan-native"],
    ["apple", "metal-native"],
  ] as const)(
    "retains but disables the CUDA preference on %s",
    async (gpuVendor, fluxBackend) => {
      const onSubmit = vi.fn();
      renderSettings({
        onSubmit,
        settings: {
          ...initialSettings,
          runtimeHardware: { gpuVendor },
          ideogramLettering: { model: "ideogram-4.6-q4", q4LowMemory: true },
          inpainting: {
            model: "ideogram-4.6-q8",
            fluxBackend,
            ideogramQ4LowMemory: true,
          },
        },
      });
      openImage();
      active("Q8(16GB)");
      expect(version("Q4(8GB)").disabled).toBe(true);
      expect(
        erasure().getByText("이 기기에서는 Q4(8GB)를 사용할 수 없습니다."),
      ).toBeTruthy();
      expect(
        lettering().getByRole("radio", { name: "Q4(8GB)" }),
      ).toHaveProperty("disabled", true);
      expect(
        lettering().getByRole("radio", { name: "Q4(12GB)", checked: true }),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "AOT" }));
      fireEvent.click(screen.getByRole("button", { name: "저장" }));
      await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
      expect(onSubmit.mock.calls[0][0].ideogramLettering).toEqual({
        model: "ideogram-4.6-q4",
        q4LowMemory: true,
      });
      expect(onSubmit.mock.calls[0][0].inpainting).toMatchObject({
        model: "aot-inpainting",
        fluxBackend,
        ideogramQ4LowMemory: true,
      });
    },
  );
});
