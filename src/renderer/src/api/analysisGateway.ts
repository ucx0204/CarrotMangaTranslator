import { createMangaDomainGateway } from "./mangaGateway";

export const analysisGateway = createMangaDomainGateway("Analysis", [
  "cancelJob",
  "cancelWorkContextResearch",
  "finishPageTimingSession",
  "onJobEvent",
  "onPageTimingUpdated",
  "researchWorkContext",
  "startAnalysis",
  "startSoundEffectTranslation",
  "getSoundEffectImageRecovery",
  "translateRegion",
  "translateRegions",
  "confirmRegionTranslation",
  "confirmSoundEffectTextReview",
  "confirmImageRedaction",
  "getImageRedactionEnabled",
  "setImageRedactionEnabled",
  "openRedactionWorkspace",
  "saveRedactionWorkspace",
  "closeRedactionWorkspace",
  "getRedactionWorkspacePreview",
] as const);
