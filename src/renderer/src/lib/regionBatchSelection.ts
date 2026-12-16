import type {
  RegionBatchResult,
  RegionSelectionItem,
} from "../../../shared/analysisTypes";
import type { BBox } from "../../../shared/textTypes";

export type RegionBatchSelection = {
  pageId: string;
  items: Array<RegionSelectionItem & { number: number }>;
  selectedId: string | null;
  pending?: boolean;
  summary?: { done: number; failed: number; empty: number };
};

export type RegionBatchControls = {
  selection: RegionBatchSelection;
  disabled: boolean;
  change: (next: RegionBatchSelection | null) => void;
  run: () => Promise<void>;
};

export function regionBatchState(batch: RegionBatchSelection) {
  return {
    active: true,
    dragging: false,
    start: { x: 0, y: 0 },
    current: { x: 0, y: 0 },
    batch,
  };
}

export function addRegion(
  batch: RegionBatchSelection,
  bbox: BBox,
): RegionBatchSelection {
  const id = crypto.randomUUID();
  return {
    ...batch,
    summary: undefined,
    selectedId: id,
    items: [...batch.items, { id, bbox, number: batch.items.length + 1 }],
  };
}

export function removeRegion(
  batch: RegionBatchSelection,
  id?: string | null,
): RegionBatchSelection {
  const items = batch.items
    .filter((item) => item.id !== id)
    .map((item, index) => ({ ...item, number: index + 1 }));
  const selectedId =
    batch.selectedId === id ? (items.at(-1)?.id ?? null) : batch.selectedId;
  return { ...batch, items, selectedId, summary: undefined };
}

export function finishRegionBatch(
  batch: RegionBatchSelection,
  result: RegionBatchResult | undefined,
): RegionBatchSelection | null {
  if (!result?.outcomes || result.status === "cancelled")
    return { ...batch, pending: false };
  const outcomes = new Map(
    result.outcomes.map((outcome) => [outcome.id, outcome.status]),
  );
  const items = batch.items.filter(
    (item) => outcomes.get(item.id) === "failed",
  );
  const empty = result.outcomes.filter(
    (item) => item.status === "empty",
  ).length;
  if (!items.length && !empty) return null;
  return {
    ...batch,
    pending: false,
    items,
    selectedId: items[0]?.id ?? null,
    summary: {
      done: batch.items.length - items.length - empty,
      failed: items.length,
      empty,
    },
  };
}
