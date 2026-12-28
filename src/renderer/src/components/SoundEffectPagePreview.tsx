import { type ResizeDirection } from "../../../shared/regionSelectionGeometry";
import React from "react";
import { useTranslation } from "react-i18next";
import {
  IconArrowsMaximize,
  IconMinus,
  IconPlus,
  IconZoomInArea,
} from "@tabler/icons-react";
import { RegionSelectionOverlay } from "./ui/RegionSelectionOverlay";
import { IconButton } from "./ui/IconButton";
import { MAX_WORKSPACE_ZOOM } from "../lib/workspaceZoom";
import { FontsContext } from "../fonts/fontsContextValue";
import { DEFAULT_BLOCK_FONT_CATALOG } from "../lib/fonts";
import { PageArtwork } from "./PageArtwork";
import { SoundEffectCandidateOverlay } from "./SoundEffectCandidateOverlay";
import { usePageThumbnail, type ObservePageThumbnail } from "./pageThumbnails";
import {
  bboxStyle,
  guideMarkerOffsets,
  type SelectedSoundEffectDraftRegion,
  type SoundEffectDraftPage,
} from "./soundEffectTranslationDraftModel";
import { useSoundEffectZoom, type PreviewInput } from "./useSoundEffectZoom";
import type { useSoundEffectPageEditor } from "./useSoundEffectPageEditor";
import styles from "./SoundEffectTranslationModal.module.css";

type PagePreviewProps = PreviewInput & {
  showTranslations: boolean;
  onSelectedRegionChange: (selection: SelectedSoundEffectDraftRegion) => void;
  onToggleRegion: (regionId: string) => void;
};

export function SoundEffectPagePreview(
  props: PagePreviewProps,
): React.JSX.Element {
  const fontContext = React.useContext(FontsContext);
  const { frameRef, state } = usePageThumbnail<HTMLDivElement>(
    props.item.page,
    observeImmediately,
    { original: true },
  );
  const { viewport, stage, visualSize, tools, editor } =
    useSoundEffectZoom(props);
  return (
    <div className={styles.preview}>
      <SoundEffectPreviewHeader
        pageName={props.item.page.name}
        tools={tools}
        loaded={!!state.url}
      />
      <div
        className={styles.previewViewport}
        ref={viewport}
        tabIndex={tools.fitted ? -1 : 0}
        data-zoomed={!tools.fitted || undefined}
        role="region"
        aria-label={props.item.page.name}
      >
        <div className={styles.thumbnailLoader} ref={frameRef} />
        {state.url ? (
          <SoundEffectPageStage
            {...props}
            catalog={fontContext?.catalog ?? DEFAULT_BLOCK_FONT_CATALOG}
            imageSrc={state.url}
            editor={editor}
            stageRef={stage}
            visualSize={visualSize}
          />
        ) : (
          <SoundEffectPreviewPlaceholder
            failed={state.status === "error"}
            pageName={props.item.page.name}
          />
        )}
      </div>
    </div>
  );
}

function SoundEffectPageStage({
  item,
  selectedRegion,
  showTranslations,
  onCreateRegion,
  catalog,
  imageSrc,
  visualSize,
  stageRef,
  editor,
  onSelectedRegionChange,
  onToggleRegion,
}: PagePreviewProps & {
  editor: ReturnType<typeof useSoundEffectPageEditor>;
  stageRef: React.RefObject<HTMLDivElement | null>;
  catalog: React.ComponentProps<typeof PageArtwork>["fontCatalog"];
  imageSrc: string;
  visualSize: { width: number; height: number };
}): React.JSX.Element {
  return (
    <div
      ref={stageRef}
      className={styles.pageCanvas}
      style={{ width: visualSize.width, height: visualSize.height }}
      data-preview-page-id={item.page.id}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        editor.beginCreate(event);
        onSelectedRegionChange(null);
      }}
    >
      <div className={styles.artworkHost}>
        <PageArtwork
          fontCatalog={catalog}
          imageSrc={imageSrc}
          page={showTranslations ? item.page : { ...item.page, blocks: [] }}
          showBlockChrome={showTranslations}
          visualSize={visualSize}
        />
      </div>
      <DrawingGuides
        item={item}
        selectedId={
          selectedRegion?.pageId === item.page.id
            ? selectedRegion.regionId
            : undefined
        }
        visualSize={visualSize}
        onCreateRegion={onCreateRegion}
        stageRef={stageRef}
      />
      <SoundEffectCandidateList
        editor={editor}
        item={item}
        selectedRegion={selectedRegion}
        onSelectedRegionChange={onSelectedRegionChange}
        onToggleRegion={onToggleRegion}
      />
      {editor.creationBbox ? (
        <div
          className={styles.creationBox}
          style={bboxStyle(editor.creationBbox)}
          aria-hidden="true"
        />
      ) : null}
    </div>
  );
}

function DrawingGuides({
  item,
  selectedId,
  visualSize,
  onCreateRegion,
  stageRef,
}: Pick<PagePreviewProps, "item" | "onCreateRegion"> & {
  selectedId?: string;
  visualSize: { width: number; height: number };
  stageRef: React.RefObject<HTMLDivElement | null>;
}) {
  const offsets = guideMarkerOffsets(item, visualSize, selectedId);
  const { t } = useTranslation("components");
  const focusAdded = React.useRef(false);
  React.useLayoutEffect(() => {
    if (!focusAdded.current) return;
    focusAdded.current = false;
    stageRef.current
      ?.querySelector<HTMLButtonElement>(
        "[data-region-overlay][data-selected] button",
      )
      ?.focus({ preventScroll: true });
  }, [stageRef, item.regions]);
  return (
    <>
      {item.drawingHints?.map((box, index) => {
        const offset = offsets[index];
        const label = t("soundEffectReview.addDrawingHint", {
          number: index + 1,
        });
        return (
          <RegionSelectionOverlay
            key={[box.x, box.y].join(",")}
            bbox={box}
            selected={false}
            included={false}
            label={label}
            targetProps={{
              title: label,
              style: { cursor: "copy", opacity: 1, color: "var(--info-bd)" },
              onPointerDown: (event) => event.stopPropagation(),
              onClick: (event) => {
                event.stopPropagation();
                focusAdded.current = event.detail === 0;
                onCreateRegion(box);
              },
            }}
            resizeProps={() => ({})}
          >
            {offset && (
              <IconPlus
                className={styles.guideMark}
                style={offset}
                size={16}
                stroke={3}
                aria-hidden="true"
              />
            )}
          </RegionSelectionOverlay>
        );
      })}
    </>
  );
}
function SoundEffectCandidateList({
  editor,
  item,
  selectedRegion,
  onSelectedRegionChange,
  onToggleRegion,
}: {
  editor: ReturnType<typeof useSoundEffectPageEditor>;
  item: SoundEffectDraftPage;
  selectedRegion: SelectedSoundEffectDraftRegion;
  onSelectedRegionChange: (selection: SelectedSoundEffectDraftRegion) => void;
  onToggleRegion: (regionId: string) => void;
}): React.JSX.Element {
  const selectedId =
    selectedRegion?.pageId === item.page.id ? selectedRegion.regionId : null;
  const selectedAtPointerDownRef = React.useRef<string | null>(null);
  return (
    <>
      {item.regions
        .filter((region) => !region.deleted)
        .map((region, index) => (
          <SoundEffectCandidateOverlay
            key={region.id}
            index={index}
            region={region}
            selected={selectedId === region.id}
            onStep={(event, direction) =>
              editor.step(event, item.page, region, direction)
            }
            onClick={(event) => {
              if (editor.suppressClickRef.current) {
                editor.suppressClickRef.current = false;
                selectedAtPointerDownRef.current = null;
                return;
              }
              const wasSelected =
                event.detail === 0
                  ? selectedId === region.id
                  : selectedAtPointerDownRef.current === region.id;
              selectedAtPointerDownRef.current = null;
              onSelectedRegionChange({
                pageId: item.page.id,
                regionId: region.id,
              });
              if (wasSelected) onToggleRegion(region.id);
            }}
            onPointerDown={(event) => {
              event.stopPropagation();
              if (event.button !== 0) return;
              selectedAtPointerDownRef.current =
                selectedId === region.id ? region.id : null;
              onSelectedRegionChange({
                pageId: item.page.id,
                regionId: region.id,
              });
              editor.beginMove(event, region.id, region.bbox);
            }}
            onResizePointerDown={(event, direction: ResizeDirection) => {
              event.stopPropagation();
              selectedAtPointerDownRef.current = null;
              onSelectedRegionChange({
                pageId: item.page.id,
                regionId: region.id,
              });
              editor.beginResize(event, region.id, region.bbox, direction);
            }}
          />
        ))}
    </>
  );
}

function SoundEffectPreviewHeader({
  pageName,
  tools,
  loaded,
}: {
  pageName: string;
  tools: ReturnType<typeof useSoundEffectZoom>["tools"];
  loaded: boolean;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  return (
    <header className={styles.previewHeader}>
      <strong className={styles.pageName} title={pageName}>
        {pageName}
      </strong>
      <div
        className={styles.zoom}
        role="group"
        aria-label={t("imageRedaction.zoom")}
      >
        <IconButton
          size="sm"
          label={t("codexFonts.zoomOut")}
          disabled={!loaded || tools.atMinimum}
          onClick={tools.decrease}
        >
          <IconMinus size={18} />
        </IconButton>
        <span className={styles.percent}>
          {Math.round(tools.scale * 100) || "<1"}%
        </span>
        <IconButton
          size="sm"
          label={t("codexFonts.zoomIn")}
          disabled={!loaded || tools.scale >= MAX_WORKSPACE_ZOOM}
          onClick={tools.increase}
        >
          <IconPlus size={18} />
        </IconButton>
        <IconButton
          size="sm"
          label={t(
            tools.selected
              ? "soundEffectReview.zoomSelection"
              : "codexPreview.actualSize",
          )}
          disabled={!loaded || (!tools.selected && tools.scale === 1)}
          onClick={tools.focus}
        >
          <IconZoomInArea size={18} />
        </IconButton>
        <IconButton
          size="sm"
          label={t("codexFonts.fit")}
          disabled={!loaded || tools.fitted}
          onClick={tools.reset}
        >
          <IconArrowsMaximize size={18} />
        </IconButton>
      </div>
      <span className={styles.legend}>
        <span>
          <i className={styles.legendIncluded} />
          {t("soundEffectReview.included")}
        </span>
        <span>
          <i className={styles.legendExcluded} />
          {t("soundEffectReview.excluded")}
        </span>
      </span>
    </header>
  );
}

function SoundEffectPreviewPlaceholder({
  failed,
  pageName,
}: {
  failed: boolean;
  pageName: string;
}): React.JSX.Element {
  const { t } = useTranslation("components");
  return (
    <span className={styles.previewPlaceholder} role="status">
      {failed ? t("chapterPicker.thumbnailLoadFailed") : pageName}
    </span>
  );
}

const observeImmediately: ObservePageThumbnail = (_element, onVisible) => {
  onVisible();
  return () => undefined;
};
