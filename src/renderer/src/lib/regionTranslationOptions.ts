import type { AppSettings } from "../../../shared/settingsTypes";
import type { RegionAnalysisRequest } from "../../../shared/analysisTypes";
import { resolveCodexTypesettingOptions } from "../../../shared/codexTypesettingDefaults";
import type { MangaPage } from "../../../shared/libraryTypes";
import type { BBox } from "../../../shared/textTypes";

export type RegionTranslationChoices = {
  output: "text" | "image";
  eraseOriginal: boolean;
  invertColors?: boolean;
  eraseEngine?: "default" | "codex";
};
export type RegionTranslationDialog = {
  busy?: boolean;
  unavailable?: boolean;
  error?: string;
  review?: import("../../../shared/regionTextReview").RegionTextReview;
  onConfirm?: (
    translations: import("../../../shared/regionTextReview").ConfirmRegionTranslationRequest["translations"],
    protection?: import("../../../shared/regionEditProtectionTypes").RegionEditProtection,
  ) => void;
  page: MangaPage;
  bbox: BBox;
  codexImageAvailable?: boolean;
  initial: RegionTranslationChoices;
  onMore?: () => void;
  onClose: () => void;
  onRun: (choices: RegionTranslationChoices) => void;
};

export function buildRegionTranslationRequest(
  settings: AppSettings | null | undefined,
  choices: RegionTranslationChoices,
): Partial<RegionAnalysisRequest> {
  if (
    choices.output !== "image" &&
    (!choices.eraseOriginal || choices.eraseEngine !== "codex")
  )
    return { eraseOriginal: choices.eraseOriginal };
  const defaults = resolveCodexTypesettingOptions(
    settings?.ui?.codexTypesettingPreferences,
    settings?.translation?.targetLanguage ?? "ko",
  );
  return {
    eraseOriginal: choices.eraseOriginal,
    codexTypesetting: {
      ...defaults,
      eraseOriginal: choices.eraseOriginal,
      ...(choices.output === "image" && choices.invertColors
        ? { invertColors: true }
        : {}),
      regionOutput: choices.output,
      sfxRendering: choices.output === "image" ? "image" : "font",
    },
  };
}
