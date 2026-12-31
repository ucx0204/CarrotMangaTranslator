import { tryFlatReading } from "../runtimeSupport/nativePaperDetail";
import { tryClipPaper } from "../runtimeSupport/nativePaper";
import { measureDetachedDialogue } from "./detachedDialoguePaper";
import { paperBrushes } from "./dialogueRingingEvidence";
import { measureFlatDialoguePaper } from "./flatDialoguePaper";
import type { PixelRect, bboxToPixelRect } from "./maskGeometry";
import { canMeasurePaper, type PaperSelection } from "./qwenAutomaticDialogue";
import { protectUnselectedFluxPlan } from "./patternBlockEligibility";
import { measureRuledDisplay } from "./ruledDisplayPaper";

// A partial selection can have unselected neighbours inside the write
// envelope. Keep the existing per-peer ink check for every such selection.
function allSelected({
  blockId,
  blockIds,
  excludedBlockIds,
  page,
}: PaperSelection) {
  return (
    !blockId &&
    !excludedBlockIds?.length &&
    (!blockIds || page.blocks.every((b) => blockIds.includes(b.id)))
  );
}

/** A newly probed gradient can be clipped in place when no caller holds
 * its original ink and every block was selected. Keep separate source
 * and destination masks for stored caption patches and peer protection. */
export function dialogueStockMask(
  o: PaperSelection,
  patch: Parameters<typeof tryClipPaper>[0],
  boundary: Parameters<typeof tryClipPaper>[2],
  fresh: boolean,
  clip: (data: Uint8Array) => boolean,
) {
  if (fresh && allSelected(o)) {
    const accepted =
      !boundary || tryClipPaper(patch, patch.data, boundary, o.bitmap, o.width);
    if (accepted !== undefined) return accepted ? patch.data : undefined;
  }
  const plan = {
    modelMask: patch,
    compositeMask: { ...patch, data: patch.data.slice() },
    constraint: patch,
    featherPx: 0,
  };
  protectUnselectedFluxPlan(plan, o, o.bitmap);
  const { data } = plan.compositeMask;
  return clip(data) ? data : undefined;
}

/** Caption and detached-print evidence outrank the single-colour estimate.
 * Only a solid patch skips the dotted-column pass, which requires a full
 * colour plane. Its owner check has already used the measured contrast. */
export function dialogueStock(
  o: PaperSelection,
  b: PaperSelection["page"]["blocks"][number],
  word: PixelRect,
  bounds: PixelRect,
  project?: typeof bboxToPixelRect,
) {
  const display = measureRuledDisplay(o, b, project, paperBrushes);
  if (!display && !canMeasurePaper(o, b)) return;
  const boundary = o.sourceEraseConstraintsByBlock?.[b.id];
  const prior =
    boundary?.captionPaper ?? display ?? measureDetachedDialogue(o, b, word);
  if (prior) return { final: false, patch: prior };
  if (allSelected(o)) {
    const native = tryFlatReading(o.bitmap, o.width, bounds, word, boundary);
    if (native) return native;
  }
  return {
    final: false,
    patch: measureFlatDialoguePaper(o.bitmap, o.width, bounds, word),
  };
}
