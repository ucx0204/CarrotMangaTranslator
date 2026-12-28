import { useEditorTextTabRequest } from "./useEditorTextTabRequest";
import { DEFAULT_LETTERING_TOOL } from "../../../../shared/generatedLetteringMask";
import { useCallback, useMemo, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { InpaintingMaskStroke } from "../../../../shared/inpaintingTypes";
import type { InpaintingTool } from "../../inpainting/inpaintingTypes";
import { isRetouchTool, type StageTool } from "../../lib/stageTool";
import type { AutoInpaintingEntryScope } from "../../lib/autoInpaintingSelection";
import type { TranslationOptionsInitialScope } from "../../lib/translationSelection";
import { clampOriginalImageOpacity } from "../../lib/originalImageOpacity";
import { useSoundEffectReviewUiState } from "./useSoundEffectReviewUiState";
import { useWorkspaceZoomControls } from "./useWorkspaceZoomControls";
import { useWorkspacePreference } from "../../hooks/useWorkspacePreference";

import type { RedactionPreparationRequest } from "../../lib/redactionPreparation";

export type RightRailMode = "page-blocks" | "block-editor";

const PREFERENCE_SETTLE = { commitDelayMs: 250 } as const;

// eslint-disable-next-line max-lines-per-function -- this top-level hook only aggregates independently scoped UI state and reset handles
export function useAppSessionUiState() {
  const [redactionPreparationRequest, setRedactionPreparationRequest] =
    useState<RedactionPreparationRequest | null>(null);
  const [letteringTool, setLetteringTool] = useState(DEFAULT_LETTERING_TOOL);
  const inpaintingUi = useInpaintingUiState();
  const { resetInpaintingUi } = inpaintingUi;
  const [showBlockChrome, setShowBlockChrome] = useState(true);
  const [showTextBlocks, setShowTextBlocks] = useState(true);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const openChat = useCallback(() => setChatOpen(true), []);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const [textViewOpen, setTextViewOpen] = useState(false);
  const [blockLibraryOpen, setBlockLibraryOpen] = useState(false);
  const [letteringSelection, setLetteringSelection] = useState<{
    chapterId: string;
    pageId: string;
    blockIds: string[];
  } | null>(null);
  const [fontManagerOpen, setFontManagerOpen] = useState(false);
  const [conditionalBatchOpen, setConditionalBatchOpen] = useState(false);
  const [batchInitialFind, setBatchInitialFind] = useState("");
  const [batchInitialReplace, setBatchInitialReplace] = useState("");
  const [styleGuideWorkId, setStyleGuideWorkId] = useState<string | null>(null);
  const [styleGuideOpen, setStyleGuideOpen] = useState(false);
  const openWorkContext = useCallback((workId: string) => {
    setStyleGuideWorkId(workId);
    setStyleGuideOpen(true);
  }, []);
  const [styleGuideBackgrounded, setStyleGuideBackgrounded] = useState(false);
  const translateModals = useTranslateModalUiState();
  const jobFlow = useJobFlowState();
  const [editorFloating, setEditorFloating] =
    useWorkspacePreference("editorFloating");
  const editorTextTab = useEditorTextTabRequest();
  const [rightRailMode, setRightRailMode] =
    useState<RightRailMode>("page-blocks");
  const [stageToolbarHidden, setStageToolbarHidden] =
    useWorkspacePreference("stageToolbarHidden");
  const soundEffectReview = useSoundEffectReviewUiState();
  const zoom = useWorkspaceZoomControls();
  const originalImageOpacity = useOriginalImageOpacityState();

  const toggleEditorFloat = useCallback(
    () => setEditorFloating((floating) => !floating),
    [setEditorFloating],
  );
  const openTextView = useCallback(() => setTextViewOpen(true), []);

  const resetChapterScopedUi = useCallback(() => {
    resetInpaintingUi();
    setBlockLibraryOpen(false);
    setLetteringSelection(null);
    setFontManagerOpen(false);
    setConditionalBatchOpen(false);
    setBatchInitialFind("");
    setBatchInitialReplace("");
    setStyleGuideOpen(false);
    setStyleGuideWorkId(null);
    setStyleGuideBackgrounded(false);
    setTextViewOpen(false);
    setRightRailMode("page-blocks");
    soundEffectReview.resetSoundEffectReviewUi();
    translateModals.resetTranslateModals();
    zoom.resetWorkspaceZoom();
  }, [resetInpaintingUi, soundEffectReview, translateModals, zoom]);

  return {
    redactionPreparationRequest,
    setRedactionPreparationRequest,
    letteringTool,
    setLetteringTool,
    ...zoom,
    ...originalImageOpacity,
    ...translateModals,
    ...inpaintingUi,
    ...jobFlow,
    ...soundEffectReview,
    blockLibraryOpen,
    letteringSelection,
    setLetteringSelection,
    fontManagerOpen,
    conditionalBatchOpen,
    conditionalBatchInitialFind: batchInitialFind,
    conditionalBatchInitialReplace: batchInitialReplace,
    commandPaletteOpen,
    chatOpen,
    setChatOpen,
    openChat,
    editorFloating,
    ...editorTextTab,
    rightRailMode,
    openTextView,
    resetChapterScopedUi,
    setCommandPaletteOpen,
    setBlockLibraryOpen,
    setFontManagerOpen,
    setConditionalBatchOpen,
    setConditionalBatchInitialFind: setBatchInitialFind,
    setConditionalBatchInitialReplace: setBatchInitialReplace,
    setEditorFloating,
    setRightRailMode,
    toggleEditorFloat,
    setShortcutHelpOpen,
    setShowBlockChrome,
    setShowTextBlocks,
    setStageToolbarHidden,
    setStyleGuideOpen,
    setStyleGuideBackgrounded,
    setTextViewOpen,
    shortcutHelpOpen,
    showBlockChrome,
    showTextBlocks,
    stageToolbarHidden,
    styleGuideOpen,
    styleGuideWorkId,
    openWorkContext,
    setStyleGuideWorkId,
    styleGuideBackgrounded,
    textViewOpen,
  };
}

/**
 * Multi-pass flows share one cancellation flag, so they stay one at a time.
 * Page workflows are single jobs cancelled by id; several may run together
 * (the main process refuses any that would need the same model or pages).
 */
function useJobFlowState() {
  const [jobFlowActive, setJobFlowActiveState] = useState(false);
  const [exclusiveFlowActive, setExclusiveFlowActive] = useState(false);
  const jobFlowActiveRef = useRef(false);
  const exclusiveFlowActiveRef = useRef(false);
  const sharedFlowCountRef = useRef(0);
  const jobFlowCancellationRef = useRef(false);
  const setJobFlowActive = useCallback(
    (active: boolean, mode: "exclusive" | "shared" = "exclusive") => {
      if (mode === "shared") {
        sharedFlowCountRef.current = Math.max(
          0,
          sharedFlowCountRef.current + (active ? 1 : -1),
        );
      } else {
        if (active) jobFlowCancellationRef.current = false;
        exclusiveFlowActiveRef.current = active;
        setExclusiveFlowActive(active);
      }
      const next =
        exclusiveFlowActiveRef.current || sharedFlowCountRef.current > 0;
      jobFlowActiveRef.current = next;
      setJobFlowActiveState(next);
    },
    [],
  );
  const requestJobFlowCancellation = useCallback(() => {
    if (exclusiveFlowActiveRef.current) jobFlowCancellationRef.current = true;
  }, []);
  return {
    exclusiveFlowActive,
    exclusiveFlowActiveRef,
    jobFlowActive,
    jobFlowActiveRef,
    jobFlowCancellationRef,
    requestJobFlowCancellation,
    setJobFlowActive,
    setTranslationFlowActive: setJobFlowActive,
    translationFlowActive: jobFlowActive,
  };
}

function useOriginalImageOpacityState() {
  const [originalImageOpacityByPage, setOriginalImageOpacityByPage] = useState<
    Record<string, number>
  >({});
  const setOriginalImageOpacityForPage = useCallback(
    (pageId: string, opacity: number): void => {
      const normalized =
        Math.round(clampOriginalImageOpacity(opacity) * 100) / 100;
      setOriginalImageOpacityByPage((current) => {
        if ((current[pageId] ?? 0) === normalized) return current;
        if (normalized === 0) {
          const next = { ...current };
          delete next[pageId];
          return next;
        }
        return { ...current, [pageId]: normalized };
      });
    },
    [],
  );
  return {
    originalImageOpacityByPage,
    setOriginalImageOpacityForPage,
  };
}

function useInpaintingUiState() {
  const [inpaintingGuideOpen, setInpaintingGuideOpen] = useState(false);
  const [autoInpaintingOptionsOpen, setAutoInpaintingOptionsOpen] =
    useState(false);
  const [autoInpaintingEntryScope, setAutoInpaintingEntryScope] =
    useState<AutoInpaintingEntryScope>("select");
  const [exportOptionsOpen, setExportOptionsOpen] = useState(false);
  const [exportOptionsKind, setExportOptionsKind] = useState<"raster" | "psd">(
    "raster",
  );
  const openExportOptions = useCallback((kind: "raster" | "psd") => {
    setExportOptionsKind(kind);
    setExportOptionsOpen(true);
  }, []);
  // Slider drags, canvas radius drags and picker moves settle before writing.
  const [inpaintingBrushRadius, setInpaintingBrushRadius] =
    useWorkspacePreference("inpaintingBrushRadius", PREFERENCE_SETTLE);
  const [inpaintingPaintColor, setInpaintingPaintColor] =
    useWorkspacePreference("inpaintingPaintColor", PREFERENCE_SETTLE);
  const [peekOriginal, setPeekOriginal] = useState(false);
  const [patternMaskStrokesByPage, setPatternMaskStrokesByPage] = useState<
    Record<string, InpaintingMaskStroke[]>
  >({});
  const {
    beginTemporaryHandTool,
    endTemporaryHandTool,
    inpaintingTool,
    lastRetouchTool,
    setInpaintingTool,
    setStageTool,
    stageTool,
  } = useWorkspaceToolState();
  const selectWorkspaceTool = useCallback(
    (tool: StageTool) => {
      setStageTool(tool);
      if (isRetouchTool(tool)) {
        setPeekOriginal(false);
      }
    },
    [setStageTool],
  );
  const resetInpaintingUi = useCallback(() => {
    setAutoInpaintingOptionsOpen(false);
    setExportOptionsOpen(false);
    setInpaintingGuideOpen(false);
    setPatternMaskStrokesByPage({});
    setPeekOriginal(false);
  }, []);
  return {
    autoInpaintingOptionsOpen,
    autoInpaintingEntryScope,
    beginTemporaryHandTool,
    endTemporaryHandTool,
    exportOptionsOpen,
    exportOptionsKind,
    openExportOptions,
    inpaintingBrushRadius,
    inpaintingGuideOpen,
    inpaintingPaintColor,
    inpaintingTool,
    lastRetouchTool,
    patternMaskStrokesByPage,
    peekOriginal,
    resetInpaintingUi,
    selectWorkspaceTool,
    setAutoInpaintingOptionsOpen,
    setAutoInpaintingEntryScope,
    setExportOptionsOpen,
    setInpaintingBrushRadius,
    setInpaintingGuideOpen,
    setInpaintingPaintColor,
    setInpaintingTool,
    setPatternMaskStrokesByPage,
    setPeekOriginal,
    setStageTool,
    stageTool,
  };
}

function useWorkspaceToolState() {
  const [
    { stageTool: latchedStageTool, lastRetouchTool },
    setWorkspaceToolState,
  ] = useState<{
    stageTool: StageTool;
    lastRetouchTool: Exclude<InpaintingTool, "none">;
  }>({
    stageTool: "select",
    lastRetouchTool: "brush",
  });
  const [temporaryHandActive, setTemporaryHandActive] = useState(false);
  const setStageTool = useMemo<Dispatch<SetStateAction<StageTool>>>(
    () => (nextTool) => {
      setWorkspaceToolState((current) => {
        const stageTool =
          typeof nextTool === "function"
            ? nextTool(current.stageTool)
            : nextTool;
        const lastRetouchTool = isRetouchTool(stageTool)
          ? stageTool
          : current.lastRetouchTool;
        if (
          stageTool === current.stageTool &&
          lastRetouchTool === current.lastRetouchTool
        ) {
          return current;
        }
        return { stageTool, lastRetouchTool };
      });
    },
    [],
  );
  const stageTool: StageTool = temporaryHandActive ? "hand" : latchedStageTool;
  const inpaintingTool = resolveInpaintingTool(stageTool);
  const setInpaintingTool = useInpaintingToolSetter(setStageTool);
  const beginTemporaryHandTool = useCallback(
    () => setTemporaryHandActive(true),
    [],
  );
  const endTemporaryHandTool = useCallback(
    () => setTemporaryHandActive(false),
    [],
  );
  return {
    beginTemporaryHandTool,
    endTemporaryHandTool,
    inpaintingTool,
    lastRetouchTool,
    setInpaintingTool,
    setStageTool,
    stageTool,
  };
}

function useInpaintingToolSetter(
  setStageTool: Dispatch<SetStateAction<StageTool>>,
): Dispatch<SetStateAction<InpaintingTool>> {
  return useMemo(
    () => (nextTool) => {
      setStageTool((currentTool) => {
        const current = resolveInpaintingTool(currentTool);
        const resolved =
          typeof nextTool === "function" ? nextTool(current) : nextTool;
        return resolved === "none" ? "select" : resolved;
      });
    },
    [setStageTool],
  );
}

// One canonical list: a retouch tool missing here would resolve to "none" and
// silently ignore every click on the canvas.
function resolveInpaintingTool(tool: StageTool): InpaintingTool {
  return isRetouchTool(tool) ? tool : "none";
}

function useTranslateModalUiState() {
  const [translateOptionsOpen, setTranslateOptionsOpen] = useState(false);
  const [translateOptionsInitialScope, setTranslateOptionsInitialScope] =
    useState<TranslationOptionsInitialScope>("current-pending");
  const [retranslatePageId, setRetranslatePageId] = useState<string | null>(
    null,
  );
  const openTranslateOptions = useCallback(
    (
      initialScope: TranslationOptionsInitialScope = "current-pending",
    ): void => {
      setTranslateOptionsInitialScope(initialScope);
      setTranslateOptionsOpen(true);
    },
    [],
  );
  const closeTranslateOptions = useCallback(() => {
    setTranslateOptionsOpen(false);
    setTranslateOptionsInitialScope("current-pending");
  }, []);
  const resetTranslateModals = useCallback(() => {
    closeTranslateOptions();
    setRetranslatePageId(null);
  }, [closeTranslateOptions]);
  return useMemo(
    () => ({
      closeTranslateOptions,
      openTranslateOptions,
      resetTranslateModals,
      retranslatePageId,
      setRetranslatePageId,
      translateOptionsInitialScope,
      translateOptionsOpen,
    }),
    [
      closeTranslateOptions,
      openTranslateOptions,
      resetTranslateModals,
      retranslatePageId,
      translateOptionsInitialScope,
      translateOptionsOpen,
    ],
  );
}
