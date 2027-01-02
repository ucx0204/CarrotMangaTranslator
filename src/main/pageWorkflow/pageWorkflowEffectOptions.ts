import type { AppSettings, UiSettings } from "../../shared/settingsTypes";
import type { PageWorkflowPlan } from "../../shared/pageWorkflowTypes";
import { workflowSoundEffectOptions } from "../../shared/pageWorkflowSettings";
import { resolveCodexTypesettingOptions } from "../../shared/codexTypesettingDefaults";
import { letteringOptions } from "../../shared/imageTranslationOptions";

/** Only the active mode reaches the runner and its checkpoint fingerprint. */
export function workflowSoundEffectRequestOptions(
  ui?: UiSettings,
  plan?: PageWorkflowPlan,
  settings?: AppSettings,
) {
  const options = workflowSoundEffectOptions(ui, plan);
  return {
    autoFontMatching: options.lettering === "off" && options.autoFontMatching,
    inpaintAfterTranslation: options.inpaintAfterTranslation,
    ...(options.lettering === "ideogram"
      ? { ideogramLettering: letteringOptions(settings) }
      : {}),
    ...(options.lettering === "codex"
      ? {
          codexTypesetting: {
            ...resolveCodexTypesettingOptions(
              ui?.codexTypesettingPreferences,
              settings?.translation?.targetLanguage ?? "ko",
            ),
            sfxRendering: "image" as const,
          },
        }
      : {}),
  };
}
