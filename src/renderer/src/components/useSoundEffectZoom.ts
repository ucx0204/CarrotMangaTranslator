import React from "react";
import type { AppSettings } from "../../../shared/settingsTypes";
import type { BBox } from "../../../shared/textTypes";
import type { MangaPage } from "../../../shared/libraryTypes";
import { useWorkspaceWheelZoom } from "../hooks/useWorkspaceWheelZoom";
import { resolveWheelZoomRatio } from "../hooks/useWorkspaceZoomController";
import {
  MAX_WORKSPACE_ZOOM,
  type ImageDisplaySize,
} from "../lib/workspaceZoom";
import {
  captureWorkspaceZoomAnchor,
  restoreWorkspaceZoomAnchor,
  type WorkspaceZoomAnchorSpec,
  type PendingWorkspaceZoomAnchor,
} from "../lib/workspaceZoomAnchors";
import type {
  SelectedSoundEffectDraftRegion,
  SoundEffectDraftPage,
} from "./soundEffectTranslationDraftModel";
import { useContainedPageSize } from "./useContainedPageSize";
import { useSoundEffectPageEditor } from "./useSoundEffectPageEditor";

export type PreviewInput = {
  item: SoundEffectDraftPage;
  selectedRegion: SelectedSoundEffectDraftRegion;
  onCreateRegion: (bbox: BBox) => void;
  onUpdateRegion: (regionId: string, bbox: BBox) => void;
  settings?: Pick<AppSettings, "keybindings" | "ui"> | null;
};
type Zoom = { scale: number; anchor: PendingWorkspaceZoomAnchor } | null;
type Box = React.RefObject<HTMLDivElement | null>;

export function selectedScale(
  page: Pick<MangaPage, "width" | "height">,
  bbox: BBox,
  panel: ImageDisplaySize,
) {
  // Reserve the same context as the reference detail view. Coordinates are
  // fractions of the original page, independent of the current magnification.
  return Math.min(
    (panel.width * 1000) / (page.width * bbox.w * 1.5),
    (panel.height * 1000) / (page.height * bbox.h * 1.5),
  );
}

export function useSoundEffectZoom(input: PreviewInput) {
  const { item, selectedRegion, settings } = input;
  const { page } = item;
  const viewport = React.useRef<HTMLDivElement>(null);
  const stage = React.useRef<HTMLDivElement>(null);
  const fit = useContainedPageSize(viewport, page);
  const [view, setView] = React.useState<Zoom>(null);
  const fittedScale =
    Math.max(fit.width, fit.height) / Math.max(1, page.width, page.height);
  const minimum = Math.min(1, fittedScale);
  const scale = view ? Math.max(minimum, view.scale) : fittedScale;
  const fitted = scale === fittedScale;
  const visualSize = fitted
    ? fit
    : {
        width: Math.max(1, Math.round(page.width * scale)),
        height: Math.max(1, Math.round(page.height * scale)),
      };
  const editor = useSoundEffectPageEditor({
    ...input,
    stageRef: stage,
    visualSize,
  });
  const selected =
    selectedRegion?.pageId === page.id
      ? item.regions.find((r) => r.id === selectedRegion.regionId && !r.deleted)
          ?.bbox
      : undefined;
  const change = (
    value: number,
    spec: WorkspaceZoomAnchorSpec,
    center = false,
  ) => {
    if (editor.operationRef.current || viewport.current?.closest("[inert]"))
      return;
    const next = Math.max(
      minimum,
      Math.min(Math.max(MAX_WORKSPACE_ZOOM, fittedScale), value),
    );
    if (value <= 0 || next === fittedScale) {
      setView(null);
      return;
    }
    const anchor = captureWorkspaceZoomAnchor({
      image: stage.current,
      panel: viewport.current,
      pageId: page.id,
      spec,
    });
    if (anchor)
      setView({
        scale: next,
        anchor: center ? { ...anchor, target: "viewport-center" } : anchor,
      });
  };
  useAnchor(view, stage, viewport, editor.operationRef);
  const tools = usePreviewTools({
    page,
    selectionBox: selected,
    settings,
    viewport,
    change,
    scale,
    fitted,
  });
  return {
    viewport,
    stage,
    editor,
    visualSize,
    tools: { ...tools, atMinimum: scale === minimum },
  };
}
function usePreviewTools({
  page,
  selectionBox: selected,
  settings,
  viewport,
  change,
  scale,
  fitted,
}: {
  page: MangaPage;
  selectionBox?: BBox;
  settings: PreviewInput["settings"];
  viewport: Box;
  change: (
    value: number,
    spec: WorkspaceZoomAnchorSpec,
    center?: boolean,
  ) => void;
  scale: number;
  fitted: boolean;
}) {
  const reset = () => change(0, { kind: "viewport" });
  const selection: WorkspaceZoomAnchorSpec = selected
    ? {
        kind: "selection",
        pageX: selected.x + selected.w / 2,
        pageY: selected.y + selected.h / 2,
      }
    : { kind: "viewport" };
  const focus = () => {
    const current = viewport.current;
    if (!current) return;
    const preview = {
      width: current.clientWidth,
      height: current.clientHeight,
    };
    change(
      selected ? selectedScale(page, selected, preview) : 1,
      selection,
      true,
    );
  };
  useWorkspaceWheelZoom({
    workspacePanelRef: viewport,
    fitHeight: reset,
    overrides: settings?.keybindings,
    zoom: (gesture) => {
      const ratio = resolveWheelZoomRatio(
        gesture.deltaPixels,
        settings?.ui?.wheelZoomSensitivityPercent,
      );
      change(gesture.direction === "in" ? scale * ratio : scale / ratio, {
        kind: "client",
        point: { x: gesture.clientX, y: gesture.clientY },
      });
    },
  });
  return {
    scale,
    fitted,
    selected: !!selected,
    focus,
    reset,
    increase: () => change(scale * 1.25, selection, !!selected),
    decrease: () => change(scale / 1.25, { kind: "viewport" }),
  };
}

function useAnchor(
  view: Zoom,
  image: Box,
  panel: Box,
  operation: React.RefObject<unknown>,
) {
  React.useLayoutEffect(() => {
    if (view)
      restoreWorkspaceZoomAnchor({
        image: image.current,
        panel: panel.current,
        anchor: view.anchor,
      });
  }, [view, image, panel]);
  React.useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const lock = (event: WheelEvent) => {
      if (operation.current) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    element.addEventListener("wheel", lock, { capture: true, passive: false });
    return () => element.removeEventListener("wheel", lock, true);
  }, [operation, panel]);
}
