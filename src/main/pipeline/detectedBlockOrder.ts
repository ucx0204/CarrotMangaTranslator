import { sortBlocksForReading } from "../../shared/blockReadingOrder";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";

/**
 * Workflow detection starts in detector order. Ordinary page reading starts
 * in visual rows, which can already resolve a pair the detector did not.
 * Only transfer swaps supported by the panel pass. Do not cross a third
 * block whose ordering the pass left undecided.
 */
export function detectedBlockOrder(
  page: Pick<MangaPage, "blocks" | "blockOrder">,
  items: readonly { id: number }[],
  blocks: readonly Pick<TranslationBlock, "id" | "bbox">[],
  order: number[] | undefined,
  baseline: "detector" | "rows" = "detector",
) {
  if (!order || page.blocks.length || page.blockOrder?.length) return;
  const rank = new Map(order.map((id, index) => [id, index]));
  if (rank.size !== order.length || items.length !== blocks.length) return;
  const slots = blocks.map(({ id, bbox }, index) => ({
    id,
    bbox,
    detector: items[index].id,
    rank: rank.get(items[index].id) ?? -1,
  }));
  if (slots.some((slot) => slot.rank === -1)) return;
  if (new Set(slots.map((slot) => slot.rank)).size !== slots.length) return;
  return transferPanelSwaps(
    baseline === "rows" ? sortBlocksForReading(slots, "rtl") : slots,
  );
}

function transferPanelSwaps(
  result: { id: string; detector: number; rank: number }[],
) {
  let changed = false;
  for (let i = 1; i < result.length; i++) {
    for (let j = i; j > 0; j--) {
      const a = result[j - 1],
        b = result[j];
      if (a.detector >= b.detector || a.rank <= b.rank) break;
      [result[j - 1], result[j]] = [b, a];
      changed = true;
    }
  }
  if (changed) return result.map((slot) => slot.id);
}
