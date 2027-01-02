import React from "react";
import { isIdeogramModel } from "../../../../shared/ideogramModels";
import type {
  AppSettings,
  RuntimeGpuVendor,
  FluxBackend,
  LlamaRuntimeProfile,
  OcrDevice,
  OcrGpuBackend,
  OcrQualityMode,
} from "../../../../shared/settingsTypes";
import {
  supportsIntelHayaiXpu,
  resolveIntelLlamaRuntime,
  resolveIntelFluxBackend,
  canUseIntelOcrGpu,
  type IntelGpuSupport,
} from "../../../../shared/intelHardware";
import { isFluxRtx20Sm75Hardware } from "../../../../shared/fluxSm75";
import {
  isAmdLlamaRuntimeProfile,
  isAppleLlamaRuntimeProfile,
  isNvidiaLlamaRuntimeProfile,
  resolveHardwareRuntimeLock,
} from "../settingsModalHelpers";
import { supportsIdeogramQ4LowMemory } from "../../../../shared/imageTranslationOptions";
import type {
  SettingsFormRefs,
  SettingsFormSetters,
} from "./useSettingsFormState";
import type { SettingsFormValues } from "./settingsModalFormValues";
import { isRtx50Hardware } from "./llamaRuntimeCompatibility";

export type SettingsRuntimeGuards = {
  gpuName: string | null;
  gpuMemoryMb: number | null;
  computeCapability?: number | null;
  rtxGeneration?: number | null;
  intel?: IntelGpuSupport;
  usesAmdHardware: boolean;
  usesNvidiaHardware: boolean;
  supportsIdeogramQ4LowMemory: boolean;
  usesRtx50Hardware: boolean;
  usesSm75Hardware: boolean;
  supportsOcrRocm: boolean | undefined;
  supportsFluxZluda: boolean | undefined;
  supportsQwenRocm?: boolean;
  usesAppleHardware: boolean;
  unifiedMemoryMb: number | null;
  supportsQwenMetal?: boolean;
  usesAmdOcrContext: boolean;
  usesNvidiaOcrContext: boolean;
  isLlamaRuntimeOptionDisabled: (profile: LlamaRuntimeProfile) => boolean;
  isFluxBackendOptionDisabled: (backend: FluxBackend) => boolean;
};

export function useSettingsRuntimeGuards({
  controlsBusy,
  initialSettings,
  refs,
  setters,
  values,
}: {
  controlsBusy: boolean;
  initialSettings: AppSettings;
  refs: SettingsFormRefs;
  setters: SettingsFormSetters;
  values: SettingsFormValues;
}): SettingsRuntimeGuards {
  const hardwareRuntimeLock = React.useMemo(
    () => resolveHardwareRuntimeLock(initialSettings),
    [initialSettings],
  );
  const runtime = resolveRuntimeContext(
    values,
    hardwareRuntimeLock,
    initialSettings.runtimeHardware,
  );

  useSettingsFocusEffect(values, refs);
  useOcrRuntimeGuard(values, setters, runtime);
  useLlamaRuntimeGuard(values, setters, initialSettings, runtime);
  useFluxBackendGuard(values, setters, initialSettings, runtime);

  return {
    supportsIdeogramQ4LowMemory: supportsIdeogramQ4LowMemory(
      initialSettings,
      values.fluxBackend,
    ),
    gpuName: initialSettings.runtimeHardware?.gpuName ?? null,
    gpuMemoryMb: initialSettings.runtimeHardware?.gpuMemoryMb ?? null,
    computeCapability:
      initialSettings.runtimeHardware?.computeCapability ?? null,
    rtxGeneration: initialSettings.runtimeHardware?.rtxGeneration ?? null,
    ...runtime,
    isLlamaRuntimeOptionDisabled: (profile) =>
      controlsBusy ||
      profile !==
        resolveCompatibleLlamaRuntime(profile, initialSettings, runtime),
    isFluxBackendOptionDisabled: React.useCallback(
      (backend: FluxBackend) =>
        controlsBusy || isFluxBackendIncompatible(backend, runtime),
      [controlsBusy, runtime],
    ),
  };
}

function resolveRuntimeContext(
  values: SettingsFormValues,
  hardwareRuntimeLock: RuntimeGpuVendor,
  hardware: AppSettings["runtimeHardware"],
) {
  const detected = resolveDetectedRuntimeContext(hardwareRuntimeLock, hardware);
  const { usesAmdHardware, usesNvidiaHardware } = detected;
  const usesAmdGemmaRuntime =
    values.modelProvider === "gemma" &&
    isAmdLlamaRuntimeProfile(values.llamaRuntimeProfile);
  const usesNvidiaGemmaRuntime =
    values.modelProvider === "gemma" &&
    isNvidiaLlamaRuntimeProfile(values.llamaRuntimeProfile);
  const usesAmdOcrContext =
    usesAmdHardware || (!detected.intel && usesAmdGemmaRuntime);
  return {
    ...detected,
    supportsOcrRocm:
      values.ocrPipeline === "hayai"
        ? (hardware?.supportsHayaiOcrRocm ?? hardware?.supportsOcrRocm)
        : hardware?.supportsOcrRocm,
    usesAmdOcrContext,
    usesNvidiaOcrContext:
      usesNvidiaHardware || (!usesAmdOcrContext && usesNvidiaGemmaRuntime),
  };
}

function resolveDetectedRuntimeContext(
  hardwareRuntimeLock: RuntimeGpuVendor,
  hardware: AppSettings["runtimeHardware"],
) {
  const usesNvidiaHardware = hardwareRuntimeLock === "nvidia";
  const nvidiaFeatures = resolveNvidiaFeatureFlags(
    usesNvidiaHardware,
    hardware,
  );
  return {
    usesNvidiaHardware,
    usesAmdHardware: hardwareRuntimeLock === "amd",
    usesAppleHardware: hardwareRuntimeLock === "apple",
    ...(hardwareRuntimeLock === "intel"
      ? {
          intel: {
            vulkan: hardware?.supportsVulkan === true,
            hayaiXpu: supportsIntelHayaiXpu(hardware?.gpuName),
          },
        }
      : {}),
    ...nvidiaFeatures,
    supportsFluxZluda: hardware?.supportsFluxZluda,
    ...(hardware?.supportsQwenRocm === undefined
      ? {}
      : { supportsQwenRocm: hardware.supportsQwenRocm }),
    unifiedMemoryMb: hardware?.unifiedMemoryMb ?? null,
    ...(hardware?.supportsQwenMetal === undefined
      ? {}
      : { supportsQwenMetal: hardware.supportsQwenMetal }),
  };
}

export function resolveNvidiaFeatureFlags(
  usesNvidiaHardware: boolean,
  hardware: AppSettings["runtimeHardware"],
) {
  if (!usesNvidiaHardware) {
    return { usesRtx50Hardware: false, usesSm75Hardware: false };
  }
  const computeCapability = hardware?.computeCapability ?? null;
  const rtxGeneration = hardware?.rtxGeneration ?? null;
  return {
    usesRtx50Hardware: isRtx50Hardware(computeCapability, rtxGeneration),
    usesSm75Hardware: isFluxRtx20Sm75Hardware({
      computeCapability,
      rtxGeneration,
    }),
  };
}

function useSettingsFocusEffect(
  values: SettingsFormValues,
  refs: SettingsFormRefs,
): void {
  React.useEffect(() => {
    if (values.modelProvider !== "gemma") {
      return;
    }
    if (values.modelSource === "local") {
      refs.localModelInputRef.current?.focus();
      refs.localModelInputRef.current?.select();
      return;
    }
    if (values.selectedPreset === "custom") {
      refs.modelRepoInputRef.current?.focus();
      refs.modelRepoInputRef.current?.select();
    }
  }, [
    refs.localModelInputRef,
    refs.modelRepoInputRef,
    values.modelProvider,
    values.modelSource,
    values.selectedPreset,
  ]);
}

function useOcrRuntimeGuard(
  values: SettingsFormValues,
  setters: SettingsFormSetters,
  runtime: ReturnType<typeof resolveRuntimeContext>,
): void {
  const previousPipeline = React.useRef(values.ocrPipeline);
  React.useEffect(() => {
    const changedPipeline = previousPipeline.current !== values.ocrPipeline;
    previousPipeline.current = values.ocrPipeline;
    const invalidIntelDevice =
      runtime.intel &&
      !canUseIntelOcrGpu(
        values.ocrPipeline,
        values.ocrGpuBackend,
        runtime.intel.hayaiXpu,
      );
    const switchToCpu =
      changedPipeline &&
      values.ocrPipeline === "paddle-legacy" &&
      runtime.usesAmdHardware &&
      runtime.supportsOcrRocm === false &&
      values.ocrGpuBackend === "rocm-transformers";
    const corrected = resolveCompatibleOcrSettings({
      ocrDevice: invalidIntelDevice || switchToCpu ? "cpu" : values.ocrDevice,
      ocrGpuBackend: values.ocrGpuBackend,
      ocrQualityMode: values.ocrQualityMode,
    });
    if (corrected.ocrDevice !== values.ocrDevice) {
      setters.setOcrDevice(corrected.ocrDevice);
    }
    if (corrected.ocrGpuBackend !== values.ocrGpuBackend) {
      setters.setOcrGpuBackend(corrected.ocrGpuBackend);
    }
    if (corrected.ocrQualityMode !== values.ocrQualityMode) {
      setters.setOcrQualityMode(corrected.ocrQualityMode);
    }
  }, [
    runtime.intel,
    runtime.usesAmdOcrContext,
    runtime.usesNvidiaOcrContext,
    runtime.supportsOcrRocm,
    runtime.usesAmdHardware,
    values.ocrPipeline,
    setters,
    values.ocrDevice,
    values.ocrGpuBackend,
    values.ocrQualityMode,
  ]);
}

type OcrRuntimeSettings = {
  ocrDevice: OcrDevice;
  ocrGpuBackend: OcrGpuBackend;
  ocrQualityMode: OcrQualityMode;
};

export function resolveCompatibleOcrSettings(
  values: OcrRuntimeSettings,
  _runtime?: Pick<
    ReturnType<typeof resolveRuntimeContext>,
    "supportsOcrRocm" | "usesAmdOcrContext" | "usesNvidiaOcrContext"
  >,
): OcrRuntimeSettings {
  return {
    ...values,
    // GPU-only full quality must never remain paired with the CPU device.
    ocrQualityMode:
      values.ocrDevice === "cpu" && values.ocrQualityMode === "full"
        ? "economy"
        : values.ocrQualityMode,
  };
}

function useLlamaRuntimeGuard(
  values: SettingsFormValues,
  setters: SettingsFormSetters,
  initialSettings: AppSettings,
  runtime: ReturnType<typeof resolveRuntimeContext>,
): void {
  const requested = values.llamaRuntimeProfile;
  const profile = resolveCompatibleLlamaRuntime(
    requested,
    initialSettings,
    runtime,
  );
  React.useEffect(() => {
    if (profile !== requested) setters.setLlamaRuntimeProfile(profile);
  }, [profile, requested, setters]);
}

function resolveCompatibleLlamaRuntime(
  profile: LlamaRuntimeProfile,
  initialSettings: AppSettings,
  runtime: ReturnType<typeof resolveRuntimeContext>,
): LlamaRuntimeProfile {
  if (runtime.intel)
    return resolveIntelLlamaRuntime(profile, runtime.intel.vulkan);
  if (runtime.usesAppleHardware) return "metal";
  if (
    runtime.usesAmdHardware &&
    (isNvidiaLlamaRuntimeProfile(profile) ||
      isAppleLlamaRuntimeProfile(profile))
  )
    return resolvePreferredAmdLlamaRuntime(initialSettings);
  if (
    runtime.usesNvidiaHardware &&
    (isAmdLlamaRuntimeProfile(profile) || isAppleLlamaRuntimeProfile(profile))
  )
    return resolvePreferredNvidiaLlamaRuntime(initialSettings);
  return profile;
}

function useFluxBackendGuard(
  values: SettingsFormValues,
  setters: SettingsFormSetters,
  initialSettings: AppSettings,
  runtime: ReturnType<typeof resolveRuntimeContext>,
): void {
  React.useEffect(() => {
    if (isIdeogramModel(values.inpaintingModel)) return;
    const corrected = resolveCompatibleFluxBackend(
      values.fluxBackend,
      initialSettings.inpainting?.fluxBackend,
      runtime.usesAmdHardware,
      runtime.usesAppleHardware,
      runtime.usesNvidiaHardware,
      runtime.usesSm75Hardware,
      runtime.intel,
    );
    if (corrected !== values.fluxBackend) {
      setters.setFluxBackend(corrected);
    }
  }, [
    initialSettings.inpainting?.fluxBackend,
    runtime.intel,
    runtime.usesAmdHardware,
    runtime.usesAppleHardware,
    runtime.usesNvidiaHardware,
    runtime.usesSm75Hardware,
    setters,
    values.fluxBackend,
    values.inpaintingModel,
  ]);
}

export function resolveCompatibleFluxBackend(
  backend: FluxBackend,
  initialBackend: FluxBackend | undefined,
  usesAmdHardware: boolean,
  usesAppleHardware: boolean,
  usesNvidiaHardware: boolean,
  usesSm75Hardware: boolean,
  intel?: IntelGpuSupport,
): FluxBackend {
  if (intel) return resolveIntelFluxBackend(backend, intel.vulkan);
  if (usesAppleHardware) return "metal-native";
  if (usesNvidiaHardware) {
    if (backend === "cpu-native" || backend === "vulkan-native") return backend;
    return usesSm75Hardware ? "cuda-sm75-experimental" : "cuda-native";
  }
  if (!usesAmdHardware) return backend;
  if (
    backend === "cpu-native" ||
    backend === "rocm-native" ||
    backend === "vulkan-native"
  )
    return backend;
  return initialBackend === "cpu-native" ? "cpu-native" : "rocm-native";
}

function isNvidiaCudaFluxBackend(backend: FluxBackend): boolean {
  return backend === "cuda-native" || backend === "cuda-sm75-experimental";
}

export function isFluxBackendIncompatible(
  backend: FluxBackend,
  runtime: ReturnType<typeof resolveRuntimeContext>,
): boolean {
  if (runtime.intel)
    return backend !== resolveIntelFluxBackend(backend, runtime.intel.vulkan);
  if (runtime.usesAppleHardware) return backend !== "metal-native";
  if (backend === "metal-native") {
    return runtime.usesAmdHardware || runtime.usesNvidiaHardware;
  }
  if (runtime.usesAmdHardware) return isNvidiaCudaFluxBackend(backend);
  if (runtime.usesNvidiaHardware) {
    if (backend === "rocm-native") return true;
    if (backend === "cuda-native") return runtime.usesSm75Hardware;
    if (backend === "cuda-sm75-experimental") {
      return !runtime.usesSm75Hardware;
    }
    return false;
  }
  return backend === "cuda-sm75-experimental";
}

function resolvePreferredAmdLlamaRuntime(
  initialSettings: AppSettings,
): LlamaRuntimeProfile {
  const fallback = initialSettings.gemma.llamaRuntimeProfile ?? "rocm";
  return isAmdLlamaRuntimeProfile(fallback) ? fallback : "rocm";
}

function resolvePreferredNvidiaLlamaRuntime(
  initialSettings: AppSettings,
): LlamaRuntimeProfile {
  const fallback = initialSettings.gemma.llamaRuntimeProfile ?? "cuda12";
  return isNvidiaLlamaRuntimeProfile(fallback) ? fallback : "cuda12";
}
