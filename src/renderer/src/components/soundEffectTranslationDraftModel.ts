import type { MangaPage } from "../../../shared/libraryTypes";
import type { SoundEffectReviewRegion } from "../../../shared/soundEffectReview";
import type { BBox } from "../../../shared/textTypes";

export type SoundEffectDraftRegion = SoundEffectReviewRegion & {
  originalBbox?: BBox;
  manual: boolean;
  newlyAdded: boolean;
  included: boolean;
  deleted: boolean;
};

export type SoundEffectDraftPage = {
  page: MangaPage;
  index: number;
  regions: SoundEffectDraftRegion[];
  guides?: BBox[];
  drawingHints?: BBox[];
};

export type SelectedSoundEffectDraftRegion = {
  pageId: string;
  regionId: string;
} | null;

export function updateAllDraftRegions(
  pages: SoundEffectDraftPage[],
  included: boolean,
): SoundEffectDraftPage[] {
  return pages.map((item) => ({
    ...item,
    regions: item.regions.map((region) =>
      region.deleted ? region : { ...region, included },
    ),
  }));
}

export function updateDraftPage(
  pages: SoundEffectDraftPage[],
  pageId: string,
  update: (regions: SoundEffectDraftRegion[]) => SoundEffectDraftRegion[],
): SoundEffectDraftPage[] {
  return pages.map((item) =>
    item.page.id === pageId ? { ...item, regions: update(item.regions) } : item,
  );
}

export function updateDraftRegion(
  pages: SoundEffectDraftPage[],
  pageId: string,
  regionId: string,
  update: (region: SoundEffectDraftRegion) => SoundEffectDraftRegion,
): SoundEffectDraftPage[] {
  return updateDraftPage(pages, pageId, (regions) =>
    regions.map((region) => (region.id === regionId ? update(region) : region)),
  );
}

export function resolvePagePoint(
  stage: HTMLElement | null,
  event: Pick<PointerEvent, "clientX" | "clientY">,
  visualSize: { width: number; height: number },
): { x: number; y: number } {
  const rect = stage?.getBoundingClientRect();
  const width = rect?.width || visualSize.width;
  const height = rect?.height || visualSize.height;
  return {
    x: clamp(((event.clientX - (rect?.left ?? 0)) / Math.max(1, width)) * 1000),
    y: clamp(((event.clientY - (rect?.top ?? 0)) / Math.max(1, height)) * 1000),
  };
}

export function normalizeDrawnBbox(
  start: { x: number; y: number },
  end: { x: number; y: number },
): BBox {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    w: Math.abs(end.x - start.x),
    h: Math.abs(end.y - start.y),
  };
}

export function bboxStyle(bbox: BBox): React.CSSProperties {
  return {
    left: `${bbox.x / 10}%`,
    top: `${bbox.y / 10}%`,
    width: `${bbox.w / 10}%`,
    height: `${bbox.h / 10}%`,
  };
}

function clamp(value: number, min = 0, max = 1000): number {
  return Math.min(max, Math.max(min, value));
}

// The preview uses a 3px region border, 16px marker and 12px canvas padding.
// Project only the display geometry. Never mutate the proposed page bounds.
export function guideMarkerOffsets(
  {
    drawingHints,
    regions,
  }: Pick<SoundEffectDraftPage, "drawingHints" | "regions">,
  { width, height }: { width: number; height: number },
  selectedId?: string,
) {
  if (!drawingHints?.length) return [];
  const border = 3,
    side = 16,
    // Keep side slots clear even when subpixel coordinates round inward.
    reach = side / 2 + 1,
    pad = 10;
  function project(box: BBox, inset = 0) {
    return {
      x: (box.x * width) / 1000 - inset,
      y: (box.y * height) / 1000 - inset,
      w: Math.max(2 * border, (box.w * width) / 1000) + 2 * inset,
      h: Math.max(2 * border, (box.h * height) / 1000) + 2 * inset,
    };
  }
  const hints = drawingHints.map((box) => project(box));
  const occupied = hints.concat(
    // Selected overlays have 24px resize handles.
    regions
      .filter((r) => !r.deleted)
      .map((r) => project(r.bbox, selectedId === r.id ? 12 : 0)),
  );
  return hints.map((box) => {
    const { x, y, w, h } = box;
    const slots = [
      [0, 0],
      [w, 0],
      [0, h],
      [w, h],
      [0, -reach],
      [w, -reach],
      [0, h + reach],
      [w, h + reach],
      [-reach, 0],
      [w + reach, 0],
      [-reach, h],
      [w + reach, h],
    ];
    for (const [cx, cy] of slots) {
      const left = x + cx - side / 2,
        top = y + cy - side / 2;
      if (
        left < -pad ||
        top < -pad ||
        left + side > width + pad ||
        top + side > height + pad
      )
        continue;
      if (
        occupied.some(
          (b) =>
            b !== box &&
            b.x < left + side &&
            b.y < top + side &&
            b.x + b.w > left &&
            b.y + b.h > top,
        )
      )
        continue;
      occupied.push({ x: left, y: top, w: side, h: side });
      return { left: left - x - border, top: top - y - border };
    }
    // A tiny cluster may have no free corner at this zoom. Keep the labelled button.
    return undefined;
  });
}
