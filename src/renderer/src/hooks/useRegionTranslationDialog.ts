import { handoffActiveModalToWorkCenter } from "../lib/modalWorkCenterHandoff";
import { canUseCodexImages } from "../../../shared/codexCapabilities";
import { useCodexConnection } from "./useCodexConnection";
import { useRegionTextReview } from "./useRegionTextReview";
import { useEffect, useRef, useState } from "react";
import { isUsableRegionBbox } from "../../../shared/region";
import {
  buildRegionTranslationRequest,
  regionEngineUnavailable,
} from "../lib/regionTranslationOptions";
import type { BBox } from "../../../shared/textTypes";
import type { RegionTranslationDialog } from "../lib/regionTranslationOptions";
import type { ImageTranslationChoices } from "../../../shared/imageTranslationOptions";
import type {
  RegionAnalysisRequest,
  RegionBatchResult,
  RegionSelectionItem,
} from "../../../shared/analysisTypes";
import type { UseTranslationActionsOptions } from "./translationActionTypes";

export function useRegionTranslationDialog(
  options: UseTranslationActionsOptions,
  execute: (
    bbox: BBox,
    request?: Partial<RegionAnalysisRequest>,
  ) => Promise<boolean>,
  batch?: (
    regions: RegionSelectionItem[],
    sessionId: string,
  ) => Promise<RegionBatchResult | undefined>,
) {
  const textReview = useRegionTextReview();
  const { selection, setSelection, imageAvailable, open } = useRegionSelection(
    options,
    textReview.cancel,
  );
  const bbox = selection?.bbox ?? null;
  const setBbox = () =>
    setSelection((current) => (current?.bbox === bbox ? null : current));
  const [remembered, setRemembered] = useState<ImageTranslationChoices>({
    output: "text",
    eraseOriginal: false,
  });
  const run = useRegionTranslationRun({
    bbox,
    options,
    execute,
    textReview,
    close: setBbox,
    imageAvailable,
    submitted: (choices) =>
      setSelection((current) =>
        current?.bbox === bbox ? { ...current, submitted: choices } : current,
      ),
    completed: setRemembered,
  });
  const dialog: RegionTranslationDialog | null =
    bbox && selection && (!selection.submitted || textReview.review)
      ? {
          bbox: textReview.review ? { x: 0, y: 0, w: 1000, h: 1000 } : bbox,
          page: selection.page,
          codexImageAvailable: imageAvailable,
          initial: selection.submitted ?? remembered,
          modelResourceBusy: options.modelResourceBusy,
          onRun: run,
          busy: textReview.busy,
          error: textReview.error,
          review: textReview.review,
          onConfirm: (translations, protection) => {
            if (
              !selection.submitted ||
              regionEngineUnavailable(selection.submitted, imageAvailable)
            )
              return;
            void textReview.confirm(
              translations,
              () => {
                handoffActiveModalToWorkCenter();
                setBbox();
              },
              protection,
            );
          },
          onClose: () => {
            textReview.cancel();
            setBbox();
          },
        }
      : null;
  const runBatch = regionBatchReview(
    options,
    batch,
    textReview,
    selection,
    setSelection,
  );
  return { open, dialog, runBatch };
}

function regionBatchReview(
  options: UseTranslationActionsOptions,
  batch: Parameters<typeof useRegionTranslationDialog>[2],
  textReview: ReturnType<typeof useRegionTextReview>,
  selection: ReturnType<typeof useRegionSelection>["selection"],
  setSelection: ReturnType<typeof useRegionSelection>["setSelection"],
) {
  return async (regions: RegionSelectionItem[]) => {
    if (
      !batch ||
      !options.selectedPage ||
      selection ||
      options.jobActive ||
      !regions.length
    )
      return;
    const sessionId = textReview.begin();
    const fullPage = { x: 0, y: 0, w: 1000, h: 1000 };
    setSelection({
      bbox: fullPage,
      page: options.selectedPage,
      submitted: { output: "text", eraseOriginal: false },
    });
    try {
      return await batch(regions, sessionId);
    } finally {
      textReview.finish(sessionId, true);
      setSelection((current) => (current?.bbox === fullPage ? null : current));
    }
  };
}

function useRegionSelection(
  options: UseTranslationActionsOptions,
  cancelReview: () => void,
) {
  const [selection, setSelection] = useState<{
    bbox: BBox;
    page: NonNullable<UseTranslationActionsOptions["selectedPage"]>;
    submitted?: ImageTranslationChoices;
  } | null>(null);
  const { account } = useCodexConnection(Boolean(selection));
  const imageAvailable = canUseCodexImages(options.settings ?? null, account);
  const started = Boolean(selection?.submitted);
  useEffect(() => {
    if (started) return;
    cancelReview();
    setSelection(null);
  }, [
    options.selectedPage?.id,
    options.currentChapter?.id,
    cancelReview,
    started,
  ]);
  const open = async (next: BBox): Promise<void> => {
    if (
      !options.selectedPage ||
      selection?.submitted ||
      options.jobActive ||
      !isUsableRegionBbox(next, 10)
    )
      return;
    cancelReview();
    setSelection({
      bbox: next,
      page: options.selectedPage,
    });
  };
  return { selection, setSelection, imageAvailable, open };
}

function useRegionTranslationRun({
  bbox,
  options,
  execute,
  textReview,
  close,
  imageAvailable,
  submitted,
  completed: onCompleted,
}: {
  bbox: BBox | null;
  options: UseTranslationActionsOptions;
  execute: Parameters<typeof useRegionTranslationDialog>[1];
  textReview: ReturnType<typeof useRegionTextReview>;
  close: () => void;
  imageAvailable: boolean;
  submitted: (choices: ImageTranslationChoices) => void;
  completed: (choices: ImageTranslationChoices) => void;
}) {
  const inFlight = useRef(false);
  const run = (choices: ImageTranslationChoices) => {
    if (
      !bbox ||
      inFlight.current ||
      options.jobActive ||
      regionEngineUnavailable(
        choices,
        imageAvailable,
        options.modelResourceBusy,
      )
    )
      return;
    const selected = bbox;
    const textReviewSessionId = textReview.begin();
    handoffActiveModalToWorkCenter();
    submitted(choices);
    inFlight.current = true;
    void execute(selected, {
      ...buildRegionTranslationRequest(options.settings, choices),
      textReviewSessionId,
    })
      .then((completed) => {
        textReview.finish(textReviewSessionId, completed);
        close();
        if (completed) onCompleted(choices);
      })
      .finally(() => {
        inFlight.current = false;
      });
  };
  return run;
}
