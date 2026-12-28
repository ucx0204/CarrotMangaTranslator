import type { IntelGpuSupport } from "../../../../shared/intelHardware";
import type React from "react";
import type { GraphicsGpuPreference } from "../../../../shared/gpuSettings";
import type {
  FluxBackend,
  FluxMode,
  InpaintingModel,
  OcrDevice,
  OcrGpuBackend,
  OcrPipeline,
  OcrQualityMode,
} from "../../../../shared/settingsTypes";

export type HardwareSettingsPanelProps = {
  sourceLanguage?: string;
  hunyuanOcr?: import("../../../../shared/settingsTypes").HunyuanSettings;
  setHunyuanOcr?: React.Dispatch<
    React.SetStateAction<
      import("../../../../shared/settingsTypes").HunyuanSettings
    >
  >;
  onApplyGemmaDefaults?: () => Promise<void>;
  allowUnsafeLowMemoryFlux: boolean;
  ideogramQ4LowMemory?: {
    checked: boolean;
    supported: boolean;
    onChange: (checked: boolean) => void;
  };
  clearTestState: () => void;
  computeGpuIndex: number | null;
  controlsBusy: boolean;
  detectedGpuName?: string | null;
  gpuMemoryMb?: number | null;
  computeCapability?: number | null;
  rtxGeneration?: number | null;
  fluxBackend: FluxBackend;
  fluxMode: FluxMode;
  graphicsGpuPreference: GraphicsGpuPreference;
  inpaintingModel: InpaintingModel;
  isFluxBackendOptionDisabled: (backend: FluxBackend) => boolean;
  ocrGpuBackend: OcrGpuBackend;
  ocrDevice: OcrDevice;
  ocrPipeline: OcrPipeline;
  ocrQualityMode: OcrQualityMode;
  setFluxBackend: React.Dispatch<React.SetStateAction<FluxBackend>>;
  setFluxMode: React.Dispatch<React.SetStateAction<FluxMode>>;
  setGraphicsGpuPreference: React.Dispatch<
    React.SetStateAction<GraphicsGpuPreference>
  >;
  setComputeGpuIndex: React.Dispatch<React.SetStateAction<number | null>>;
  setAllowUnsafeLowMemoryFlux: React.Dispatch<React.SetStateAction<boolean>>;
  setInpaintingModel: React.Dispatch<React.SetStateAction<InpaintingModel>>;
  setOcrDevice: React.Dispatch<React.SetStateAction<OcrDevice>>;
  setOcrPipeline: React.Dispatch<React.SetStateAction<OcrPipeline>>;
  setOcrGpuBackend: React.Dispatch<React.SetStateAction<OcrGpuBackend>>;
  setOcrQualityMode: React.Dispatch<React.SetStateAction<OcrQualityMode>>;
  /** Whether the detected adapter can run the packaged Windows ROCm OCR runtime. */
  supportsOcrRocm?: boolean;
  /** Whether AMD officially supports the adapter in the current Windows HIP SDK. */
  supportsFluxZluda?: boolean;
  supportsQwenRocm?: boolean;
  intel?: IntelGpuSupport;
  usesAmdHardware: boolean;
  usesAppleHardware: boolean;
  supportsQwenMetal?: boolean;
  usesAmdOcrContext: boolean;
  usesNvidiaHardware: boolean;
  usesNvidiaOcrContext: boolean;
  usesSm75Hardware?: boolean;
  unifiedMemoryMb: number | null;
};
