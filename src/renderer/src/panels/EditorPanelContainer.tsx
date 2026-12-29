import React from "react";
import { GeneratedLetteringControls } from "../components/GeneratedLetteringControls";
import { IconArrowLeft, IconLibrary } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { EditorPanel } from "../components/EditorPanel";
import { SaveBlockLibraryModal } from "../components/SaveBlockLibraryModal";
import { IconButton } from "../components/ui/IconButton";
import { ExpandIcon, FloatIcon } from "../components/ui/icons";
import { useFonts } from "../fonts/useFonts";
import { useBlockFontReadiness } from "../hooks/useBlockFontReadiness";
import { resolveBlockFontSizeAtNaturalPageScale } from "../lib/blockFontSizeAdjustment";
import { resolvePageDialogueFontSizes } from "../lib/dialogueFontSizeMatching";
import { usePanelSession, type PanelSessionValue } from "./panelSession";

export function EditorPanelContainer(): React.JSX.Element {
  const session = usePanelSession();
  const [saveOpen, setSaveOpen] = React.useState(false);
  const resolvedFontSizePx = useResolvedPanelFontSize(session);
  return (
    <>
      <EditorPanel
        generatedLetteringControls={
          <PanelLetteringControls session={session} />
        }
        aiUnavailable={session.aiUnavailable}
        block={session.selectedBlock}
        canCreateStylePreset={session.canCreateStylePreset}
        disabled={session.editorDisabled}
        disableChapterApply={session.disableChapterApply}
        areaTranslateAvailable={session.areaTranslateAvailable}
        areaTranslateSelecting={session.areaTranslateSelecting}
        selectedBlockCount={session.selectedBlockCount}
        selectionKey={session.selectionKey}
        formatSelection={session.formatSelection}
        bubblePaddingRatio={session.bubblePaddingRatio}
        editorTextTabRequestToken={session.editorTextTabRequestToken}
        editorTextResetToken={session.editorTextResetToken}
        pageSize={session.selectedPageSize}
        resolvedFontSizePx={resolvedFontSizePx}
        transformMode={session.transformMode}
        headerActions={
          <EditorPanelHeaderActions
            session={session}
            onOpenLibrary={session.onOpenBlockLibrary}
          />
        }
        stylePresets={session.blockStylePresets}
        onStartAreaTranslate={session.onStartAreaTranslate}
        onApplyFormat={session.onApplyFormat}
        onApplyStylePreset={session.onApplyStylePreset}
        onCreateStylePreset={session.onCreateStylePreset}
        onDeleteStylePreset={session.onDeleteStylePreset}
        onOpenStylePresetManager={session.onOpenStylePresetManager}
        onOpenFontManager={session.onOpenFontManager}
        onOverwriteStylePreset={session.onOverwriteStylePreset}
        onRenameStylePreset={session.onRenameStylePreset}
        onApplyBlockBackgroundOpacity={session.onApplyBlockBackgroundOpacity}
        onAdjustFontSize={session.onAdjustFontSize}
        onUpdate={session.onUpdateBlock}
        onUpdateFormat={session.onUpdateFormat}
        onPreviewTextSelection={session.onPreviewTextSelection}
        onDelete={session.onDeleteBlock}
        onDuplicate={session.onDuplicateBlock}
        onSaveToLibrary={() => setSaveOpen(true)}
        onSuggestConsistentEdit={session.onSuggestConsistentEdit}
        onEraseOriginal={session.onEraseBlockOriginal}
        onFitBubble={session.onFitBlockBubble}
        onApplyBubblePadding={session.onApplyBubblePadding}
        onRemoveBubbleLayout={session.onRemoveBubbleLayout}
        onSelectTransformMode={session.onSelectTransformMode}
      />
      <EditorPanelLibraryModals
        saveOpen={saveOpen}
        session={session}
        onCloseSave={() => setSaveOpen(false)}
      />
    </>
  );
}

function useResolvedPanelFontSize(session: PanelSessionValue): number | null {
  const { catalog, ready = true } = useFonts();
  const { selectedBlock, selectedPageSize, selectedPageBlocks } = session;
  const blocks = React.useMemo(() => {
    if (!selectedBlock) return [];
    return selectedPageBlocks?.length ? selectedPageBlocks : [selectedBlock];
  }, [selectedBlock, selectedPageBlocks]);
  const fontsReady = useBlockFontReadiness(blocks, catalog, ready);
  const dialogueSizes = React.useMemo(
    () =>
      fontsReady && blocks.length && selectedPageSize
        ? resolvePageDialogueFontSizes(blocks, selectedPageSize, catalog)
        : undefined,
    [blocks, catalog, fontsReady, selectedPageSize],
  );
  return React.useMemo(() => {
    if (!selectedBlock || !selectedPageSize || !dialogueSizes) return null;
    return resolveBlockFontSizeAtNaturalPageScale(
      selectedBlock,
      selectedPageSize,
      catalog,
      session.selectedBlockSourceFontFaceFallbackPx ?? undefined,
      dialogueSizes,
    );
  }, [
    catalog,
    dialogueSizes,
    selectedBlock,
    session.selectedBlockSourceFontFaceFallbackPx,
    selectedPageSize,
  ]);
}

function EditorPanelHeaderActions({
  onOpenLibrary,
  session,
}: {
  onOpenLibrary: () => void;
  session: PanelSessionValue;
}): React.JSX.Element {
  const { t } = useTranslation("renderer");
  const { t: tComponents } = useTranslation("components");
  const showDetach = session.showDetachControls && !session.editorFloating;
  return (
    <>
      <IconButton
        size="sm"
        label={tComponents("blockLibrary.open")}
        onClick={onOpenLibrary}
      >
        <IconLibrary size={16} aria-hidden="true" />
      </IconButton>
      {showDetach && !session.editorPoppedOut ? (
        <IconButton
          size="sm"
          label={tComponents("pageBlocks.backToList")}
          onClick={session.onBackToPageBlocks}
        >
          <IconArrowLeft size={16} aria-hidden="true" />
        </IconButton>
      ) : null}
      {showDetach ? (
        <>
          <IconButton
            size="sm"
            label={t("panels.editor.float")}
            title={t("panels.editor.floatTitle")}
            onClick={session.onToggleEditorFloat}
          >
            <ExpandIcon size={15} />
          </IconButton>
          <IconButton
            size="sm"
            label={t("panels.editor.popOut")}
            title={t("panels.editor.popOutTitle")}
            onClick={session.onPopOutEditor}
          >
            <FloatIcon size={15} />
          </IconButton>
        </>
      ) : null}
    </>
  );
}

function EditorPanelLibraryModals({
  onCloseSave,
  saveOpen,
  session,
}: {
  onCloseSave: () => void;
  saveOpen: boolean;
  session: PanelSessionValue;
}): React.JSX.Element {
  return (
    <>
      {saveOpen && session.selectedBlock && session.selectedPageSize ? (
        <SaveBlockLibraryModal
          block={session.selectedBlock}
          pageSize={session.selectedPageSize}
          onClose={onCloseSave}
        />
      ) : null}
    </>
  );
}

function PanelLetteringControls({ session }: { session: PanelSessionValue }) {
  return (
    <GeneratedLetteringControls
      command={session.letteringCommand}
      block={session.selectedBlock}
      disabled={session.editorDisabled}
      tool={session.letteringTool}
      onChange={session.onChangeLetteringTool}
      onUpdate={session.onUpdateBlock}
    />
  );
}
