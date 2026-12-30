import type { KoharuTypographySegmentation as Segmentation } from "../bubbleLayout/contracts";
import type { TranslationBlock as Block } from "../../shared/textTypes";
import { sameSoundFrame } from "../ideogramReviewedSound";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { contains } from "./ideogramReviewedTitle";
import {
  matchesSingleSelection,
  singleSoundDetection,
} from "./ideogramSoundTip";
import { nativeKoharuTextInstance } from "./koharuTypographyMask";
import {
  bboxToPixelRect,
  expandRect,
  mergeMaskIntoPage,
  pointInRect,
  rectsTouchOrOverlap,
  type PixelRect as Rect,
} from "./maskGeometry";
import type { PatternMaskContext as Context } from "./patternMaskContext";
import { isolatedScreenedSound } from "./screenedSoundCells";

type Input = Parameters<typeof matchesSingleSelection>[0] & {
  bitmap: Buffer;
  width: number;
  height: number;
  mode?: string;
  conditionOnTypography?: boolean;
  measureIdeogramOutline?: boolean;
  hasProtectedMask?: boolean;
};

function undistortedSound(b: Block) {
  return (
    b.textRole === "sound" &&
    !b.inpaintExcluded &&
    !b.rotationDeg &&
    !b.curveLayout &&
    !b.warpTransform &&
    !b.perspectiveTransform &&
    (!b.renderBbox || sameSoundFrame(b.bbox, b.renderBbox))
  );
}
function neighbor(o: Input, b: Block, box: Rect) {
  const { page, width, height } = o;
  const band = expandRect(box, width, height, 6);
  const peers = page.blocks.filter(
    (t) =>
      t.id !== b.id && rectsTouchOrOverlap(band, bboxToPixelRect(t.bbox, page)),
  );
  // Only original ink participates in the protection. A neighboring
  // translation may have its own larger or shifted display box.
  if (
    peers.length !== 1 ||
    peers[0].textRole !== "sound" ||
    peers[0].inpaintExcluded ||
    !peers[0].sourceText.trim()
  )
    return;
  return expandRect(bboxToPixelRect(peers[0].bbox, page), width, height, 2);
}
function fringe(s: Segmentation, box: Rect, peer: Rect) {
  const d = singleSoundDetection(s, box);
  if (!d) return;
  const [x, y, r, b] = d.box,
    center = { x: (x + r) / 2, y: (y + b) / 2 };
  if (pointInRect(center, peer) && !pointInRect(center, box)) return d;
}
function missingBlock(o: Input, c: Context) {
  if (
    c.inpaintWindows.length !== 1 ||
    c.inpaintSpeechBubbleWindows[0] ||
    c.validationBlockIds.length !== 1
  )
    return;
  const selected = o.page.blocks.find((b) => b.id === c.validationBlockIds[0]);
  if (
    !selected ||
    !matchesSingleSelection(o, selected, true) ||
    !undistortedSound(selected)
  )
    return;
  if (
    !c.inpaintWindowMasks[0].data.some(Boolean) &&
    !c.inpaintCompositeMasks[0].data.some(Boolean)
  )
    return selected;
}

function candidate(o: Input, c: Context, s: Segmentation) {
  const b = missingBlock(o, c);
  if (!b) return;
  const box = bboxToPixelRect(b.bbox, o.page, "center");
  const peer = neighbor(o, b, box);
  if (
    !peer ||
    !contains(peer, c.inpaintCompositeMasks[0].bounds) ||
    !contains(peer, c.inpaintWindowMasks[0].bounds)
  )
    return;
  const d = fringe(s, box, peer);
  const hit = d && nativeKoharuTextInstance(d, o.page, "onomatopoeia");
  if (!hit || box.w * box.h > 400000) return;
  const ink = isolatedScreenedSound(o, box, projectWindowMask(hit, box));
  if (ink)
    return {
      ...ink,
      segmentation: { ...s, detections: s.detections.filter((k) => k !== d) },
    };
}
function supplement(
  c: Context,
  ink: NonNullable<ReturnType<typeof candidate>>,
  width: number,
) {
  const { model, paste } = ink;
  if (
    c.inpaintWindows.length !== 1 ||
    c.inpaintSpeechBubbleWindows[0] ||
    c.validationBlockIds.length !== 1
  )
    return;
  const stencil = c.inpaintWindowMasks[0],
    owner = c.inpaintCompositeMasks[0],
    hard = c.inpaintWindowConstraints[0],
    check = c.validationWindowMasks[0];
  if (!stencil.data.some(Boolean) || !owner.data.some(Boolean)) return;
  for (const m of [stencil, owner, hard, check])
    if (m && !contains(m.bounds, model.bounds)) return;
  projectWindowMask(model, stencil.bounds, stencil.data);
  for (const m of [owner, hard, check])
    if (m) projectWindowMask(paste, m.bounds, m.data);
  mergeMaskIntoPage(c.pageMask, width, model.bounds, model.data);
  return c;
}

/** A neighbor's fringe can be the only detected print in the selected
 * frame. If normal protection clipped it completely, repeat selection
 * without borrowing the neighbor's detection. Keep its full block guard
 * and add only the separately verified printed faces inside the frame.
 * The second pass is mask planning only and never launches another model. */
export function recoverScreenedSound<O extends Input>(
  o: O,
  c: Context,
  plan: (opts: O) => Context,
) {
  if (
    !o.measureIdeogramOutline ||
    !o.conditionOnTypography ||
    o.mode !== "flux-region" ||
    o.hasProtectedMask
  )
    return;
  const { page, typographySegmentation: s } = o;
  if (
    !s ||
    s.imageWidth !== o.width ||
    s.imageHeight !== o.height ||
    page.inpaintedImagePath ||
    page.inpaintMaskPath ||
    page.maskProvenance
  )
    return;
  const retry = candidate(o, c, s);
  if (retry)
    return supplement(
      plan({ ...o, typographySegmentation: retry.segmentation }),
      retry,
      o.width,
    );
}
