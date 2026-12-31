import type { KoharuInstanceMask } from "../bubbleLayout/contracts";

// Both OCR ownership and balloon paths use the original detector grid.
// Storage may contain a shorter interval starting at the indicated row.
export function fieldGrid(mask: KoharuInstanceMask) {
  const { width, height: kept, strip } = mask;
  const first = strip?.first ?? 0;
  const height = strip?.rows ?? kept;
  if (
    ![width, kept, first, height].every(Number.isSafeInteger) ||
    Math.min(width, kept) < 1 ||
    first < 0 ||
    first + kept > height ||
    mask.logits.length !== width * kept
  )
    return;
  return { width, kept, first, height };
}
