import { hashStableValue } from "../../shared/blockFingerprint";
import { workflowSoundEffectRequestOptions } from "./pageWorkflowEffectOptions";
import type { AppSettings } from "../../shared/settingsTypes";
import type { PageWorkflowPlan } from "../../shared/pageWorkflowTypes";
import type { PageWorkflowStage } from "../../shared/pageWorkflowStages";

/** Persist only fingerprints, never credentials or a copy of application settings. */
export function workflowConfigurationKeys(
  settings: AppSettings,
  plan?: PageWorkflowPlan,
): Partial<Record<PageWorkflowStage, string>> {
  const model =
    settings.modelProvider === "gemma"
      ? settings.gemma
      : settings.modelProvider === "openai-codex"
        ? settings.codex
        : settings.modelProvider === "claude-code"
          ? settings.claude
          : {
              provider: settings.api.provider,
              baseUrl: settings.api.baseUrl,
              model: settings.api.model,
              temperature: settings.api.temperature,
              topP: settings.api.topP,
              topK: settings.api.topK,
              reasoningEffort: settings.api.reasoningEffort,
              extraBodyJson: settings.api.extraBodyJson,
            };
  const translation = hashStableValue([
    settings.modelProvider,
    model,
    settings.translation,
    settings.maxTokens,
    settings.ctx,
  ]);
  const effects = workflowSoundEffectRequestOptions(
    settings.ui,
    plan,
    settings,
  );
  return {
    ...(plan?.stages.length === 1 && plan.stages[0] === "review"
      ? { review: "standalone-review-with-empty-translations-v2" }
      : {}),
    detect: hashStableValue([
      settings.ocr.pipeline,
      settings.blockFormatDefaults,
    ]),
    ocr: hashStableValue([settings.ocr, settings.translation?.sourceLanguage]),
    translate: translation,
    sfx: hashStableValue([
      translation,
      effects,
      effects.inpaintAfterTranslation && settings.inpainting,
      ...(effects.codexTypesetting
        ? [
            settings.codex.imageModel,
            settings.codex.imageGenerationModel,
            settings.codex.imageReasoningEffort,
          ]
        : []),
    ]),
    typography: hashStableValue([settings.translation, settings.ocr]),
    erase: hashStableValue([
      settings.inpainting,
      settings.codex.imageModel,
      settings.codex.imageGenerationModel,
      settings.codex.imageReasoningEffort,
    ]),
    layout: hashStableValue([settings.translation?.targetLanguage]),
  };
}
