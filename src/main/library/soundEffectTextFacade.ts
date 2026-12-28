import type { SaveSoundEffectTextRequest } from "../../shared/ipcSoundEffectReviewSchemas";
import { createSaveSoundEffectTextMutation } from "../libraryStore/librarySoundEffectText";
import {
  soundEffectReviewRuntime,
  type PrepareSoundEffectTranslationRuntime,
} from "../libraryStore/librarySoundEffectMutations";
import { withSoundEffectPageMutation } from "./librarySoundEffectFacade";

export function createSaveSoundEffectText(
  runtime: PrepareSoundEffectTranslationRuntime,
) {
  const saveUnlocked = createSaveSoundEffectTextMutation(runtime);
  return (request: SaveSoundEffectTextRequest) =>
    withSoundEffectPageMutation(request, () => saveUnlocked(request));
}
export const saveSoundEffectText = createSaveSoundEffectText(
  soundEffectReviewRuntime,
);
