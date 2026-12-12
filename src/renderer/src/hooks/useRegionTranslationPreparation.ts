import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { ModelProvider } from "../../../shared/settingsTypes";
import { inpaintingGateway as mangaGateway } from "../api/inpaintingGateway";

type UseRegionTranslationPreparationOptions = {
  modelProvider: ModelProvider | undefined;
  pushStatus: (line: string) => void;
};

export function useRegionTranslationPreparation({
  modelProvider = "gemma",
  pushStatus,
}: UseRegionTranslationPreparationOptions): () => Promise<void> {
  const { t } = useTranslation("renderer");
  return useCallback(async () => {
    // Disposing engines takes a write lease. Remote jobs share the runtime,
    // and the main process already releases engines at workload boundaries.
    if (modelProvider !== "gemma") return;
    pushStatus(t("regionTranslation.disposeInpainting"));
    await mangaGateway.disposeInpaintingEngine();
  }, [modelProvider, pushStatus, t]);
}
