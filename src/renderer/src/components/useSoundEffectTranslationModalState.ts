import React from "react";
import type {
  PrepareSoundEffectTranslationRequest,
  RestoreSoundEffectReviewRequest,
  SoundEffectIdeogramOptions,
} from "../../../shared/analysisTypes";
import { canUseCodexImages } from "../../../shared/codexCapabilities";
import {
  DEFAULT_IDEOGRAM_MODEL,
  type IdeogramModel,
} from "../../../shared/ideogramModels";
import type { AppSettings } from "../../../shared/settingsTypes";
import { useCodexConnection } from "../hooks/useCodexConnection";
import { DEFAULT_IDEOGRAM_SEED } from "./ideogramVersions";
import type { ImageTranslationChoices } from "./ImageTranslationOptions";
import type { ChapterSnapshot } from "../../../shared/libraryTypes";
import { handoffActiveModalToWorkCenter } from "../lib/modalWorkCenterHandoff";
import {
  updateDraftRegion,
  type SelectedSoundEffectDraftRegion,
  type SoundEffectDraftPage,
} from "./soundEffectTranslationDraftModel";
import {
  buildPrepareRequest,
  createSoundEffectDraftPages,
} from "./soundEffectTranslationDraft";
import { useSoundEffectReviewReset } from "./useSoundEffectReviewReset";

type Generator = "codex" | "ideogram";

function letteringOptions(
  model: IdeogramModel,
  lowMemory: boolean,
): SoundEffectIdeogramOptions {
  return {
    variant: model,
    ...(model === DEFAULT_IDEOGRAM_MODEL ? { q4LowMemory: lowMemory } : {}),
    seed: DEFAULT_IDEOGRAM_SEED,
    guideStyle: "current",
  };
}

export function useSoundEffectExecution({
  settings = null,
  q4LowMemory = "unavailable",
  jobActive,
  modelResourceBusy = jobActive,
}: {
  settings?: AppSettings | null;
  q4LowMemory?: "on" | "off" | "unavailable";
  jobActive: boolean;
  modelResourceBusy?: boolean;
}) {
  const [output, setOutput] =
    React.useState<ImageTranslationChoices["output"]>("text");
  const [eraseEngine, setEraseEngine] =
    React.useState<ImageTranslationChoices["eraseEngine"]>("default");
  const [generator, setGenerator] = React.useState<Generator>();
  const { account } = useCodexConnection(Boolean(settings));
  const codexAvailable = canUseCodexImages(settings, account);
  const ideogramLettering =
    output === "image" && generator === "ideogram"
      ? letteringOptions(
          settings?.ideogramLettering?.model ?? DEFAULT_IDEOGRAM_MODEL,
          q4LowMemory === "on",
        )
      : undefined;
  return {
    output,
    eraseEngine,
    generator,
    setGenerator,
    codexAvailable,
    ideogramLettering,
    modelResourceBusy,
    change(value: ImageTranslationChoices) {
      // Decide once on entering image mode. Login events must never reroute a request.
      if (value.output === "image" && !generator)
        setGenerator(codexAvailable ? "codex" : "ideogram");
      setOutput(value.output);
      setEraseEngine(value.eraseEngine);
    },
  };
}

type SoundEffectTranslationModalStateInput = {
  chapter: ChapterSnapshot;
  currentPageId?: string;
  jobActive: boolean;
  autoFontMatchingDefault: boolean;
  inpaintAfterTranslationDefault: boolean;
  onClose: () => void;
  onRestore?: (
    request: RestoreSoundEffectReviewRequest,
  ) => Promise<ChapterSnapshot>;
  onPersistDefaults?: (patch: {
    sfxAutoFontMatchingDefault: boolean;
    sfxInpaintAfterTranslationDefault: boolean;
  }) => void;
  onStart: (
    request: PrepareSoundEffectTranslationRequest,
    inpaintAfterTranslation: boolean,
    autoFontMatching: boolean,
  ) => void | Promise<void>;
};

export function useSoundEffectTranslationModalState(
  input: SoundEffectTranslationModalStateInput,
) {
  const draft = useSoundEffectDraft(input.chapter, input.currentPageId);
  const {
    draftPages,
    setDraftPages,
    selectedRegion,
    setSelectedRegion,
    prepareRequest,
  } = draft;
  const [inpaintAfterTranslation, setInpaintAfterTranslation] = React.useState(
    input.inpaintAfterTranslationDefault,
  );
  const [autoFontMatching, setAutoFontMatching] = React.useState(
    input.autoFontMatchingDefault,
  );
  const [saveDefaults, setSaveDefaults] = React.useState(false);
  const resetReview = useSoundEffectReviewReset({
    chapter: input.chapter,
    draftPages,
    setDraftPages,
    jobActive: input.jobActive,
    onRestore: input.onRestore,
  });
  const onKeyDown = useDeleteSelectedRegionOnKeyboard({
    jobActive: input.jobActive || resetReview.busy,
    selectedRegion,
    setDraftPages,
    setSelectedRegion,
  });
  const start = React.useCallback(() => {
    if (
      input.jobActive ||
      resetReview.busy ||
      prepareRequest.pages.length === 0
    )
      return;
    if (saveDefaults) {
      input.onPersistDefaults?.({
        sfxAutoFontMatchingDefault: autoFontMatching,
        sfxInpaintAfterTranslationDefault: inpaintAfterTranslation,
      });
    }
    handoffActiveModalToWorkCenter();
    input.onClose();
    void input.onStart(
      prepareRequest,
      inpaintAfterTranslation,
      autoFontMatching,
    );
  }, [
    autoFontMatching,
    inpaintAfterTranslation,
    input,
    prepareRequest,
    saveDefaults,
    resetReview.busy,
  ]);
  const includedCount = prepareRequest.pages.reduce(
    (count, page) => count + page.includedRegionIds.length,
    0,
  );
  return {
    ...draft,
    autoFontMatching,
    includedCount,
    inpaintAfterTranslation,
    onKeyDown,
    resetReview,
    saveDefaults,
    setAutoFontMatching,
    setInpaintAfterTranslation,
    setSaveDefaults,
    start,
  };
}

function useSoundEffectDraft(chapter: ChapterSnapshot, currentPageId?: string) {
  const [draftPages, setDraftPages] = React.useState<SoundEffectDraftPage[]>(
    () => createSoundEffectDraftPages(chapter),
  );
  const [selectedRegion, setSelectedRegion] =
    React.useState<SelectedSoundEffectDraftRegion>(null);
  const [showAllPages, setShowAllPages] = React.useState(() =>
    draftPages.some(
      (item) => item.page.id === currentPageId && !item.regions.length,
    ),
  );
  const [showTranslations, setShowTranslations] = React.useState(false);
  const prepareRequest = React.useMemo(
    () => buildPrepareRequest(chapter.id, draftPages),
    [draftPages, chapter.id],
  );
  React.useEffect(() => {
    if (
      !draftPages.some((item) => item.regions.some((region) => !region.deleted))
    )
      setShowAllPages(true);
  }, [draftPages]);
  return {
    draftPages,
    setDraftPages,
    selectedRegion,
    setSelectedRegion,
    showAllPages,
    setShowAllPages,
    showTranslations,
    setShowTranslations,
    prepareRequest,
  };
}

function useDeleteSelectedRegionOnKeyboard({
  jobActive,
  selectedRegion,
  setDraftPages,
  setSelectedRegion,
}: {
  jobActive: boolean;
  selectedRegion: SelectedSoundEffectDraftRegion;
  setDraftPages: React.Dispatch<React.SetStateAction<SoundEffectDraftPage[]>>;
  setSelectedRegion: (selection: SelectedSoundEffectDraftRegion) => void;
}): React.KeyboardEventHandler<HTMLDivElement> {
  return React.useCallback(
    (event) => {
      if (jobActive || event.defaultPrevented || event.nativeEvent.isComposing)
        return;
      const deletesSelection =
        event.key === "Escape" ||
        event.key === "Delete" ||
        event.key === "Backspace";
      if (!deletesSelection) return;
      if (event.key !== "Escape" && isEditableKeyboardTarget(event.target)) {
        return;
      }
      if (!selectedRegion) return;
      event.preventDefault();
      event.stopPropagation();
      setDraftPages((current) =>
        updateDraftRegion(
          current,
          selectedRegion.pageId,
          selectedRegion.regionId,
          (region) => ({ ...region, deleted: true }),
        ),
      );
      setSelectedRegion(null);
    },
    [jobActive, selectedRegion, setDraftPages, setSelectedRegion],
  );
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}
