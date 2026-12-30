import { recoverSoundCorner } from "./soundPanelCorner";
import { measurePeerTips } from "./sharedBubbleTextBridge";
import { nativeKoharuTextInstance } from "./koharuTypographyMask";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import type { TranslationBlock } from "../../shared/textTypes";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { expandRect, type PixelRect } from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import type { PaperSelection } from "./qwenAutomaticDialogue";
import { maskComponents } from "./rasterMasks";
import { measureWorkflowSideInk } from "./workflowSideInk";

type Instance = (
  o: PaperSelection,
  r: PixelRect,
  bounds: PixelRect,
) => Uint8Array | undefined;

function untouched(o: PaperSelection) {
  return (
    !o.page.inpaintedImagePath &&
    !o.page.inpaintMaskPath &&
    !o.page.maskProvenance
  );
}

function actualSelection(o: PaperSelection, b: TranslationBlock) {
  return (
    !b.inpaintExcluded &&
    !b.rotationDeg &&
    !o.workflowDialogueRunId &&
    !o.excludedBlockIds?.includes(b.id) &&
    (untouched(o) ||
      (o.page.maskProvenance === "actual-mask" &&
        !!o.page.inpaintedImagePath &&
        !!o.page.inpaintMaskPath &&
        o.page.inpaintedImagePath !== o.page.imagePath))
  );
}
function selectedSound(o: PaperSelection, b: TranslationBlock) {
  const id = b.id;
  return (
    b.textRole === "sound" &&
    !!b.sourceText?.trim() &&
    b.bubbleLayout?.origin === "detected" &&
    !b.imageGenerationBlocked &&
    o.bubbleLayoutConstraintBlockIds?.includes(id) &&
    !o.sharedInpaintGroupIdsByBlock?.[id]?.length &&
    actualSelection(o, b)
  );
}

function supported(
  ink: Uint8Array,
  owner: Uint8Array,
  instance: Uint8Array,
  w: number,
  h: number,
  fresh: boolean,
) {
  let marked = 0,
    touched = 0,
    matching = 0;
  for (let i = 0; i < ink.length; i++)
    if (ink[i]) {
      touched += owner[i];
      marked++;
      matching += instance[i];
    }
  if (fresh ? Math.min(touched, marked - touched) < 0.18 * marked : touched > 0)
    return false;
  return (
    marked >= 100 &&
    marked <= 0.27 * ink.length &&
    matching >= (fresh ? 0.86 : 0.76) * marked &&
    maskComponents(ink, w, h, 18).length >= 2
  );
}

function uniform(
  gray: Uint8Array,
  strokes: Uint8Array,
  edit: Uint8Array,
  fresh: boolean,
) {
  let count = 0,
    white = 0,
    clear = 0;
  for (let i = 0; i < edit.length; i++) {
    if (!edit[i] || strokes[i]) continue;
    count++;
    if (gray[i] >= (fresh ? 242 : 249)) white++;
    if (gray[i] >= (fresh ? 202 : 216)) clear++;
  }
  return white >= 0.75 * count && clear >= 0.92 * count && count >= 95;
}

// The detector can assign half of an overlapping sound to the balloon.
// Restore a fresh crossing only when we can verify the frame and pen.
// In a previous edit the remaining strokes must lie outside that edit's
// balloon. Never enlarge or override a manual assignment.
export function missedSoundPaper(
  o: PaperSelection,
  b: TranslationBlock,
  r: PixelRect,
  detect: Instance,
) {
  const guard = o.sourceEraseConstraintsByBlock?.[b.id];
  if (!guard || !selectedSound(o, b) || r.w * r.h > 32768) return;
  const bounds = expandRect(r, o.width, o.height, 3);
  const { w, h } = bounds;
  if (w !== r.w + 6 || h !== r.h + 6) return;
  const instance = detect(o, r, bounds);
  const gray = instance && neutralCrop(o, bounds);
  if (!instance || !gray) return;
  return verifiedPatch(
    o,
    r,
    bounds,
    gray,
    instance,
    projectWindowMask(guard, bounds),
  );
}

function verifiedPatch(
  o: PaperSelection,
  r: PixelRect,
  bounds: PixelRect,
  gray: Uint8Array,
  instance: Uint8Array,
  owner: Uint8Array,
) {
  const { w, h } = bounds;
  const marks = measureWorkflowSideInk({ bounds, instance, gray });
  if (!marks || marks.paper < 250) return;
  const { strokes, edit } = marks;
  const fresh = untouched(o);
  if (
    !supported(strokes, owner, instance, w, h, fresh) ||
    !uniform(gray, strokes, edit, fresh)
  )
    return;
  const pixels = recoverSoundCorner({ o, r, data: edit, gray, bounds });
  if (fresh && !pixels) return;
  return {
    patch: {
      bounds,
      data: edit,
      pixels: pixels ?? Uint8Array.of(255, 255, 255),
    },
    reserve: fresh ? reserveDialogue(o, bounds, gray, instance) : undefined,
  };
}

// The staged editor page has a temporary image path. Re-check the
// neighbour against its current native text mask instead of trusting a
// stale association or shrinking every overlapping box.
function nearbyText(o: PaperSelection, id: string, r: PixelRect) {
  const b = o.page.blocks.find((block) => block.id === id);
  if (
    !b ||
    b.textRole !== "ordinary" ||
    b.bubbleLayout?.origin !== "detected" ||
    !b.workflowOrigin?.geometryKey ||
    b.rotationDeg ||
    r.w * r.h > 80000
  )
    return;
  const text = o.typographySegmentation?.detections.filter(
    ({ box: [x, y, right, bottom], score, label }) =>
      label === "text" &&
      score >= 0.65 &&
      Math.abs(b.confidence - score) <= 0.035 &&
      Math.abs(x - r.x) + Math.abs(right - r.x - r.w) < 0.19 * r.w &&
      Math.abs(y - r.y) + Math.abs(bottom - r.y - r.h) < 0.19 * r.h,
  );
  if (text?.length === 1) return nativeKoharuTextInstance(text[0], o.page);
}

// A small, connected end may just graze the padded box. The entire
// proposed exception, including its halo, must be separate from the
// neighbouring reading by several scan pixels.
function reserveDialogue(
  o: PaperSelection,
  bounds: PixelRect,
  gray: Uint8Array,
  instance: Uint8Array,
) {
  const { w, h } = bounds;
  let lastId: string | undefined;
  let ink: { bounds: PixelRect; data: Uint8Array } | undefined;
  return (id: string, r: PixelRect) => {
    if (id === lastId) return ink;
    lastId = id;
    ink = undefined;
    const peer = nearbyText(o, id, r);
    if (!peer) return;
    const observed = projectWindowMask(peer, bounds);
    if (!observed.some(Boolean)) return;
    const tips = measurePeerTips(gray, bounds, r, instance);
    if (!tips.some(Boolean)) return;
    const keep = dilateBinaryMaskDisk(observed, w, h, 5);
    const permit = dilateBinaryMaskDisk(tips, w, h, 3);
    if (permit.some((v, i) => v && keep[i])) return;
    const data = projectWindowMask({ bounds, data: permit }, r).map(
      (v) => 1 - v,
    );
    ink = { bounds: r, data };
    return ink;
  };
}
