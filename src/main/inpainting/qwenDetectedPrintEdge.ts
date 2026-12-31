import { tryExtendPrint } from "../runtimeSupport/nativeCaptions";
import { hasOwnedReading } from "../runtimeSupport/nativePaperDetail";
import { sharesDetectedBalloon } from "./qwenContextualTypography";
import {
  isIsolatedBalloonType,
  enclosedTypeFaces,
  onLightPaper,
} from "./qwenPaperBank";
import type { MangaPage } from "../../shared/libraryTypes";
import { fillEnclosedMaskHoles } from "../bubbleLayout/bubbleMaskComponents";
import type { KoharuTypographySegmentation } from "../bubbleLayout/contracts";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import type { BubbleLayoutBlockPatch } from "./bubbleLayoutRunnerPatches";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import {
  buildKoharuTypographyCompositeMask,
  unionWindowMasks,
} from "./koharuTypographyMask";
import {
  resolveBlockSourceBboxInPixels,
  expandRect,
  pointInRect,
  type PixelRect,
  resolveBlockRenderBboxInPixels,
} from "./maskGeometry";
import { distanceToMask } from "./pageMaskComposite";
import { measureQwenPrintGlow } from "./qwenPrintGlow";
import { continueDialogueColumn } from "./qwenDialogueContinuation";
import {
  measureJointBalloonPrint,
  selectedDialoguePair,
  hasAdjacentOwner,
  peerPrintFilter,
} from "./sharedBubbleTextBridge";
import { registerBalloonDash } from "./qwenBalloonDash";
import { terminalKanaInk } from "./qwenTerminalKana";

import type { FluxPlanOptions } from "./qwenSelectedPlan";

export function balloonPrintOutline(
  options: FluxPlanOptions,
  bitmap: Buffer,
  balloon: InpaintingWindowMask,
): Parameters<typeof buildKoharuTypographyCompositeMask>[0]["completeOutline"] {
  return (instance, hits) => {
    if (
      options.block.bubbleLayout?.origin === "manual" ||
      !hits.every((h) => h.label === "text")
    )
      return;
    const ellipsis =
      /[…⋯︙]|\.{3}/u.test(options.block.sourceText) &&
      options.repeatedGlyphs?.balloonEllipsis(
        instance,
        options.sourceRect,
        balloon,
      );
    return (
      ellipsis ||
      registerBalloonDash(
        bitmap,
        options.width,
        instance,
        options.sourceRect,
        balloon,
      )
    );
  };
}

/** If a speech balloon overlaps an independently detected sound, use the
 * reviewed source boxes to keep each instance in its own model crop. */
export function ownedPrintDetections(options: FluxPlanOptions) {
  const segments = options.segmentation;
  if (!segments || !options.conditionOnTypography) return segments;
  const keep = peerPrintFilter(options);
  if (!keep) return segments;
  const detections = segments.detections.filter(keep);
  return detections.length === segments.detections.length
    ? segments
    : { ...segments, detections };
}

/** An automatic balloon may contain a hole in its inferred paper exactly
 * over part of a detected glyph. Only the corroborated face and its measured
 * print shoulder can reclaim that hole. A cut open to the exterior stays open. */
export function registerEnclosedType(
  options: FluxPlanOptions,
  typography: { core: InpaintingWindowMask; instance: InpaintingWindowMask },
  fallback: InpaintingWindowMask,
) {
  const owner = options.selectedBalloonConstraint ?? fallback;
  if (
    !options.bitmap ||
    !options.conditionOnTypography ||
    options.block.bubbleLayout?.origin !== "detected" ||
    hasOwnedReading(options.width, typography.instance, owner)
  )
    return owner;
  const paper = selectedBalloonPaper(
    options,
    options.bitmap,
    typography.instance,
    owner,
  );
  if (paper) return unionWindowMasks(owner, paper);
  return completeTypeHole(
    options.bitmap,
    options.width,
    options.sourceRect,
    typography.instance,
    owner,
    typography.core,
  );
}

/** A partition between two dialogue blocks can bisect an otherwise complete
 * text instance. Reclaim only the ink shoulder on independently measured blank
 * paper inside the selected OCR box. Other text owners retain their pixels. */
function selectedBalloonPaper(
  options: FluxPlanOptions,
  bitmap: Buffer,
  instance: InpaintingWindowMask,
  owner: InpaintingWindowMask,
): InpaintingWindowMask | undefined {
  const rect = options.sourceRect,
    hit = instance.bounds;
  if (
    options.block.textRole === "sound" ||
    !options.block.sourceText.trim() ||
    rect.w * rect.h > 150000 ||
    !containsRect(rect, hit)
  )
    return;
  const detected = projectWindowMask(instance, rect),
    owned = projectWindowMask(owner, rect);
  if (!detected.some((on, i) => on && !owned[i])) return;
  if (!sharesDetectedBalloon(options, rect)) return;
  const reach = distanceToMask(detected, rect.w, rect.h);
  if (
    !isIsolatedBalloonType(bitmap, options.width, rect, detected, owned, reach)
  )
    return;
  return {
    bounds: rect,
    data: Uint8Array.from(reach, (d) => Number(d <= 3.5)),
  };
}

function completeTypeHole(
  bitmap: Buffer,
  width: number,
  selected: InpaintingWindowMask["bounds"],
  instance: InpaintingWindowMask,
  owner: InpaintingWindowMask,
  core: InpaintingWindowMask,
) {
  const { bounds } = core;
  if (bounds.w * bounds.h > 150000) return owner;
  const owned = projectWindowMask(owner, bounds),
    detected = projectWindowMask(instance, bounds);
  const native = tryExtendPrint(
    bitmap,
    width,
    bounds,
    selected,
    detected,
    owned,
    "holes",
  );
  if (native !== undefined)
    return native ? unionWindowMasks(owner, native) : owner;
  if (!detected.some((on, i) => !!on && !owned[i])) return owner;
  const filled = fillEnclosedMaskHoles(owned, bounds.w, bounds.h);
  const holes = filled.map((on, i) => Number(!!on && !owned[i]));
  if (!detected.some((on, i) => !!on && !!holes[i])) return owner;
  const tone = new Uint8Array(owned.length),
    dark = new Uint8Array(owned.length);
  for (let i = 0; i < tone.length; i++) {
    const x = bounds.x + (i % bounds.w),
      y = bounds.y + Math.floor(i / bounds.w);
    const pos = 4 * (y * width + x);
    tone[i] = bitmap[pos + 1];
    dark[i] = Number(tone[i] < 166 && bitmap[pos + 3] === 255);
  }
  const ink = enclosedTypeFaces(
    bounds,
    selected,
    dark,
    detected,
    owned,
    holes,
    filled,
  );
  if (!ink.some(Boolean)) return owner;
  const reach = distanceToMask(ink, bounds.w, bounds.h);
  if (!onLightPaper(reach, detected, tone)) return owner;
  return unionWindowMasks(owner, {
    bounds,
    data: holes.map((v, i) => Number(!!v && reach[i] <= 3.5)),
  });
}

function isFreshSelectedPrint(
  patch: BubbleLayoutBlockPatch,
  targets?: readonly string[],
) {
  return (
    patch.bubbleLayout?.origin === "detected" &&
    !patch.sharedInpaintGroupIds?.length &&
    (!targets || targets.includes(patch.blockId))
  );
}

/** Complete a freshly detected print outline before it becomes a write
 * constraint. Enclosed holes and the original artwork between glyphs survive. */
function completeExterior(
  bitmap: Buffer,
  width: number,
  selected: InpaintingWindowMask["bounds"],
  detected: InpaintingWindowMask,
  keyline: InpaintingWindowMask,
): InpaintingWindowMask | undefined {
  const { bounds } = keyline;
  const region = projectWindowMask(detected, bounds);
  const native = tryExtendPrint(
    bitmap,
    width,
    bounds,
    selected,
    region,
    keyline.data,
    "exterior",
  );
  if (native !== undefined)
    return native ? unionWindowMasks(detected, native) : undefined;
  const interior = fillEnclosedMaskHoles(region, bounds.w, bounds.h);
  const distance = distanceToMask(region, bounds.w, bounds.h);
  const added = new Uint8Array(region.length);
  for (let i = 0; i < region.length; i++) {
    if (interior[i] || !keyline.data[i] || distance[i] > 2) continue;
    const x = bounds.x + (i % bounds.w);
    const y = bounds.y + Math.floor(i / bounds.w);
    if (!pointInRect({ x, y }, selected)) continue;
    const p = (y * width + x) * 4;
    const luma =
      (29 * bitmap[p] + 150 * bitmap[p + 1] + 77 * bitmap[p + 2]) / 256;
    if (bitmap[p + 3] === 255 && luma > 136) added[i] = 1;
  }
  if (added.some(Boolean))
    return unionWindowMasks(detected, { bounds, data: added });
}

export function completeDetectedQwenPrintEdges(
  page: MangaPage,
  patches: BubbleLayoutBlockPatch[],
  segmentation: KoharuTypographySegmentation,
  bitmap: Buffer,
  signal: AbortSignal,
  targets?: readonly string[],
): BubbleLayoutBlockPatch[] {
  const { imageWidth: width, imageHeight: height } = segmentation;
  if (
    page.width !== width ||
    page.height !== height ||
    bitmap.length !== width * height * 4
  )
    return patches;
  const owners = page.blocks.map((block) => ({
    block,
    source: resolveBlockSourceBboxInPixels(block, page),
    render: resolveBlockRenderBboxInPixels(block, page, width, height),
  }));
  return patches.map((patch) => {
    signal.throwIfAborted();
    const detected = patch.sourceEraseConstraint;
    const owner = owners.find(({ block }) => block.id === patch.blockId);
    if (
      !detected ||
      !owner ||
      owner.block.bubbleLayout?.origin === "manual" ||
      !isFreshSelectedPrint(patch, targets)
    )
      return patch;
    const options = {
      page,
      block: owner.block,
      sourceRect: owner.source,
      width,
      height,
      segmentation,
      ownedRegionMask: detected,
      coreDilationPx: 0,
      featherPx: 0,
    };
    const tail = terminalKanaInk(options, bitmap, detected, patches);
    if (tail)
      return {
        ...patch,
        sourceEraseConstraint: unionWindowMasks(detected, tail),
      };
    if (hasAdjacentOwner(owner, owners, patch, patches)) return patch;
    const typography = buildKoharuTypographyCompositeMask(options);
    if (!typography) return patch;
    const continuation = continueDialogueColumn(options, bitmap, typography);
    if (continuation) return { ...patch, sourceEraseConstraint: continuation };
    const keyline = measureQwenPrintGlow(
      bitmap,
      { width, height },
      typography.instance,
      detected,
    );
    if (!keyline) return patch;
    const completed = completeExterior(
      bitmap,
      width,
      owner.source,
      detected,
      keyline,
    );
    return completed ? { ...patch, sourceEraseConstraint: completed } : patch;
  });
}

function containsRect(outer: PixelRect, inner: PixelRect) {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    inner.x + inner.w <= outer.x + outer.w &&
    inner.y + inner.h <= outer.y + outer.h
  );
}
/** Coalesce two overlapping OCR selections only when the same detected balloon
 * contains them and the original pixels independently confirm their ink. */
export function jointlySelectedBalloonPrint(
  options: FluxPlanOptions,
  instance: InpaintingWindowMask,
) {
  const { selectedDialogue: selected, bitmap, block, page } = options;
  if (
    !bitmap ||
    !selected?.has(block.id) ||
    block.bubbleLayout?.origin !== "detected"
  )
    return;
  const pair = selectedDialoguePair(options, selected);
  if (!pair || !containsRect(pair.joint, instance.bounds)) return;
  const inside = options.segmentation?.detections.some(
    ({ label, box: [x, y, r, b] }) =>
      label === "bubble" &&
      containsRect({ x, y, w: r - x, h: b - y }, pair.joint),
  );
  if (!inside) return;
  const frame = expandRect(pair.joint, page.width, page.height, 8);
  if (frame.w * frame.h > 180000) return;
  const ink = measureJointBalloonPrint(
    bitmap,
    page.width,
    pair.boxes,
    pair.joint,
    frame,
    projectWindowMask(instance, frame),
  );
  if (ink) return { ink, ids: pair.ids };
}
