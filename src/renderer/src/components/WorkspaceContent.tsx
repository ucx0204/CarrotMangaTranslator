import React from "react";
import { useTranslation } from "react-i18next";
import { isBlockEditingTool, isRetouchTool } from "../lib/stageTool";
import { formatCombo } from "../lib/shortcuts/comboFromEvent";
import { effectiveCombo } from "../lib/shortcuts/shortcutBindingResolution";
import { ShortcutBindingsContext } from "../lib/shortcuts/shortcutBindingsContext";
import styles from "./WorkspaceContent.module.css";
import type { AppWorkspaceProps } from "./appWorkspaceTypes";
import { ImageStage, type ImageStageProps } from "./ImageStage";
import { Button } from "./ui/Button";
import { Section } from "./ui/Section";
import { resolveAppCommandLabel } from "../lib/appCommandTypes";

export const WorkspaceContent = React.memo(function WorkspaceContent(
  props: AppWorkspaceProps,
): React.JSX.Element {
  const retouchToolActive = isRetouchTool(props.stageTool);
  const selectedPageWidth = props.selectedPage?.width ?? null;
  const selectedPageHeight = props.selectedPage?.height ?? null;
  const textLayoutStageSize = React.useMemo<ImageStageProps["stageSize"]>(
    () =>
      selectedPageWidth !== null && selectedPageHeight !== null
        ? { width: selectedPageWidth, height: selectedPageHeight }
        : props.stageSize,
    [props.stageSize, selectedPageHeight, selectedPageWidth],
  );
  if (!props.selectedPage) {
    return (
      <EmptyWorkspace
        commandLabels={props.commandLabels}
        hasLibraryWorks={props.hasLibraryWorks}
        onOpenBatchImport={props.onOpenBatchImport}
        onOpenSettings={props.onOpenSettings}
        onOpenShareImport={props.onOpenShareImport}
        onOpenTranslationSource={props.onOpenTranslationSource}
      />
    );
  }
  return (
    <WorkspacePane
      letteringRetouch={props.letteringRetouch}
      blockPointerDisabled={!isBlockEditingTool(props.stageTool)}
      blockEditingDisabled={props.jobActive}
      hideEditingOverlays={
        props.showingOriginalPeek ||
        props.selectedPageImagePageId !== props.selectedPage.id
      }
      imageDataUrl={props.selectedPageImageDataUrl}
      imageLoading={props.selectedPageImageLoading}
      imageRef={props.imageRef}
      interactionPreviewStore={props.interactionPreviewStore}
      maskStrokes={props.maskStrokes}
      onBlockPointerDown={props.onBlockPointerDown}
      onEditBlockText={props.onEditBlockText}
      onWarpTransformCommit={props.onWarpTransformCommit}
      onDismissSoundEffectReviewRegion={props.onDismissSoundEffectReviewRegion}
      onExitSoundEffectReview={props.onExitSoundEffectReview}
      onOpenSoundEffectTranslation={props.onOpenSoundEffectTranslation}
      onSelectSoundEffectReviewRegion={props.onSelectSoundEffectReviewRegion}
      onTranslateSoundEffectReviewRegion={
        props.onTranslateSoundEffectReviewRegion
      }
      onStagePointerDown={props.onStagePointerDown}
      onStagePointerLeave={props.onStagePointerLeave}
      onStagePointerMove={props.onStagePointerMove}
      onStagePointerUp={props.onStagePointerUp}
      originalImageDataUrl={props.retouchOriginalImageDataUrl}
      originalImageOpacity={
        props.originalImageOpacityAvailable && !props.showingOriginalPeek
          ? props.originalImageOpacity
          : 0
      }
      page={props.selectedPage}
      regionBatch={props.regionBatch}
      regionSelectionActive={props.regionSelectionActive}
      regionSelectionRect={props.regionSelectionRect}
      retouchCursor={props.retouchCursor}
      retouchOriginalImageDataUrl={props.retouchOriginalImageDataUrl}
      selectedBlockId={props.selectedBlockId}
      selectedBlockIds={props.selectedBlockIds}
      selectedSoundEffectReviewRegionId={
        props.selectedSoundEffectReviewRegionId
      }
      showBlockChrome={props.showBlockChrome && !retouchToolActive}
      showSoundEffectReview={props.showSoundEffectReview}
      showTextBlocks={props.showTextBlocks}
      stageRef={props.stageRef}
      stageSize={props.stageSize}
      stageTool={props.stageTool}
      textLayoutStageSize={textLayoutStageSize}
    />
  );
}, areWorkspaceContentPropsEqual);

function areWorkspaceContentPropsEqual(
  previous: AppWorkspaceProps,
  next: AppWorkspaceProps,
): boolean {
  return WORKSPACE_CONTENT_RENDER_KEYS.every((key) =>
    Object.is(previous[key], next[key]),
  );
}

const WORKSPACE_CONTENT_RENDER_KEYS = [
  "letteringRetouch",
  "imageRef",
  "commandLabels",
  "hasLibraryWorks",
  "interactionPreviewStore",
  "jobActive",
  "maskStrokes",
  "onBlockPointerDown",
  "onEditBlockText",
  "onWarpTransformCommit",
  "onDismissSoundEffectReviewRegion",
  "onExitSoundEffectReview",
  "onOpenSoundEffectTranslation",
  "onSelectSoundEffectReviewRegion",
  "onTranslateSoundEffectReviewRegion",
  "onOpenBatchImport",
  "onOpenSettings",
  "onOpenShareImport",
  "onOpenTranslationSource",
  "onStagePointerDown",
  "onStagePointerLeave",
  "onStagePointerMove",
  "onStagePointerUp",
  "originalImageOpacity",
  "originalImageOpacityAvailable",
  "regionBatch",
  "regionSelectionActive",
  "regionSelectionRect",
  "retouchCursor",
  "retouchOriginalImageDataUrl",
  "selectedBlockId",
  "selectedBlockIds",
  "selectedSoundEffectReviewRegionId",
  "selectedPage",
  "selectedPageImageDataUrl",
  "selectedPageImageLoading",
  "selectedPageImagePageId",
  "showBlockChrome",
  "showSoundEffectReview",
  "showTextBlocks",
  "showingOriginalPeek",
  "stageRef",
  "stageSize",
  "stageTool",
] as const satisfies readonly (keyof AppWorkspaceProps)[];

function WorkspacePane(stageProps: ImageStageProps): React.JSX.Element {
  return (
    <div className="workspace-pane">
      <ImageStage {...stageProps} />
    </div>
  );
}

function EmptyWorkspace({
  commandLabels,
  hasLibraryWorks,
  onOpenBatchImport,
  onOpenSettings,
  onOpenShareImport,
  onOpenTranslationSource,
}: Pick<
  AppWorkspaceProps,
  | "commandLabels"
  | "hasLibraryWorks"
  | "onOpenBatchImport"
  | "onOpenSettings"
  | "onOpenShareImport"
  | "onOpenTranslationSource"
>): React.JSX.Element {
  const { t } = useTranslation("components");
  return (
    <Section
      bodyClassName="empty-content"
      className="empty-state"
      headingLevel={2}
      title={t(
        hasLibraryWorks ? "runPanel.openChapterHint" : "workspace.empty.title",
      )}
      titleClassName="empty-title"
    >
      <div className="empty-actions">
        <Button variant="primary" onClick={onOpenTranslationSource}>
          {resolveAppCommandLabel(
            commandLabels,
            "open-translate-source",
            t("workspace.empty.startTranslation"),
          )}
        </Button>
        <Button onClick={onOpenBatchImport}>
          {resolveAppCommandLabel(
            commandLabels,
            "open-batch",
            t("sidebar.batchTranslate"),
          )}
        </Button>
        <Button onClick={onOpenShareImport}>
          {resolveAppCommandLabel(
            commandLabels,
            "open-share-import",
            t("workspace.empty.importSharedCopy"),
          )}
        </Button>
        <Button
          className="empty-settings-action"
          variant="ghost"
          onClick={onOpenSettings}
        >
          {resolveAppCommandLabel(
            commandLabels,
            "open-settings",
            t("workspace.empty.openSettings"),
          )}
        </Button>
      </div>
      <EmptyWorkspaceHints />
    </Section>
  );
}

function EmptyWorkspaceHints(): React.JSX.Element | null {
  const { t } = useTranslation("components");
  const overrides = React.useContext(ShortcutBindingsContext);
  const hints = [
    {
      label: t("workspace.empty.hints.commandPalette"),
      keys: formatCombo(effectiveCombo("toggle-command-palette", overrides)),
    },
    {
      label: t("workspace.empty.hints.shortcuts"),
      keys: formatCombo(effectiveCombo("toggle-shortcut-help", overrides)),
    },
  ].filter(({ keys }) => keys.length > 0);
  if (!hints.length) return null;
  return (
    <p className="empty-hints">
      {hints.map(({ label, keys }) => (
        <span className={styles.hint} key={label}>
          {keys.map((key, index) => (
            <kbd key={`${key}-${index}`}>{key}</kbd>
          ))}
          <span>{label}</span>
        </span>
      ))}
    </p>
  );
}
