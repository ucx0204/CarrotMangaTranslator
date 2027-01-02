import type { AppSettings } from "../../../shared/settingsTypes";
import type { RegionAnalysisRequest } from "../../../shared/analysisTypes";
import { resolveCodexTypesettingOptions } from "../../../shared/codexTypesettingDefaults";
import type { MangaPage } from "../../../shared/libraryTypes";
import type { BBox } from "../../../shared/textTypes";
import {
  letteringOptions,
  type ImageTranslationChoices,
} from "../../../shared/imageTranslationOptions";

export type RegionTranslationDialog = {
  busy?: boolean;
  unavailable?: boolean;
  modelResourceBusy?: boolean;
  error?: string;
  review?: import("../../../shared/regionTextReview").RegionTextReview;
  onConfirm?: (
    translations: import("../../../shared/regionTextReview").ConfirmRegionTranslationRequest["translations"],
    protection?: import("../../../shared/regionEditProtectionTypes").RegionEditProtection,
  ) => void;
  page: MangaPage;
  bbox: BBox;
  codexImageAvailable?: boolean;
  initial: ImageTranslationChoices;
  onMore?: () => void;
  onClose: () => void;
  onRun: (choices: ImageTranslationChoices) => void;
};

function regionImageEngine(choices: ImageTranslationChoices) {
  if (choices.output === "image") return choices.generator ?? "codex";
  if (choices.eraseOriginal) return choices.eraseEngine ?? "default";
}

export function regionEngineUnavailable(
  choices: ImageTranslationChoices,
  codexAvailable: boolean,
  modelResourceBusy = false,
) {
  const engine = regionImageEngine(choices);
  return engine === "codex" ? !codexAvailable : !!engine && modelResourceBusy;
}

export function buildRegionTranslationRequest(
  settings: AppSettings | null | undefined,
  choices: ImageTranslationChoices,
): Partial<RegionAnalysisRequest> {
  const engine = regionImageEngine(choices);
  if (engine === "ideogram")
    return {
      eraseOriginal: choices.eraseOriginal,
      ideogramLettering: letteringOptions(settings),
    };
  if (engine !== "codex") return { eraseOriginal: choices.eraseOriginal };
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
