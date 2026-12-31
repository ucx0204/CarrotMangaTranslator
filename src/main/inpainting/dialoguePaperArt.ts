import type { TranslationBlock } from "../../shared/textTypes";
import { registeredPrint } from "./crossingDialogueInk";
import { measurePaperInk } from "./flatDialoguePaper";
import type {
  InpaintingWindowMask as Mask,
  MeasuredPaperPatch,
} from "./inpaintingEngine";
import { readWindowMaskPixel as read } from "./koharuTypographyMask";
import type { PixelRect as Rect } from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import {
  automaticIdeogramDialogue,
  type PaperSelection,
} from "./qwenAutomaticDialogue";

import { freshBalloon } from "./sharedBalloonPaper";

type Part = ReturnType<typeof measurePaperInk>["parts"][number];

function shared(o: PaperSelection, b: TranslationBlock) {
  const groups = o.sharedInpaintGroupIdsByBlock;
  const ids = groups?.[b.id];
  return (
    ids?.length &&
    o.page.blocks.some(
      (peer) =>
        peer.id !== b.id && groups?.[peer.id]?.some((id) => ids.includes(id)),
    )
  );
}

function lightGradient({
  pixels,
  data,
  repeat,
  protectedAccents,
}: MeasuredPaperPatch) {
  if (repeat || protectedAccents || pixels.length !== 3 * data.length)
    return false;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const j = i * 3,
      v = pixels[j];
    if (v < 235 || v !== pixels[j + 1] || v !== pixels[j + 2]) return false;
  }
  return true;
}

// Classify complete strokes on the original scan, before considering the
// detector or write mask. A cut across a letter must never create a line.
function drawn(
  { rect: r, data, area }: Part,
  gray: Uint8Array,
  patch: Mask,
  em: number,
) {
  const span = Math.max(r.w, r.h);
  if (span < 0.54 * em || area > 5 * span || Math.min(r.w, r.h) < 3)
    return false;
  let darkest = 255;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const j = (r.y + Math.floor(i / r.w)) * patch.bounds.w + r.x + (i % r.w);
    if (!patch.data[j] || gray[j] < 96) return false;
    darkest = Math.min(darkest, gray[j]);
  }
  return darkest < 202;
}

function unprinted(
  { rect: r, data }: Part,
  frame: Rect,
  owner: Mask,
  balloon: Mask,
  print: Mask,
) {
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = frame.x + r.x + (i % r.w),
      y = frame.y + r.y + Math.floor(i / r.w);
    if (read(print, x, y) || !read(owner, x, y) || !read(balloon, x, y))
      return false;
  }
  return true;
}

function largeDrawing(parts: Part[], em: number) {
  return (
    parts.length >= 3 &&
    parts.some(
      ({ rect: r }) =>
        Math.max(r.w, r.h) >= 1.8 * em && Math.min(r.w, r.h) >= 0.6 * em,
    )
  );
}

function crossesDrawing(
  o: PaperSelection,
  b: TranslationBlock,
  word: Rect,
  patch: MeasuredPaperPatch,
  em: number,
) {
  const owner = o.sourceEraseConstraintsByBlock?.[b.id],
    seg = o.typographySegmentation;
  if (!owner || owner.outlinedReading || !seg || !lightGradient(patch))
    return false;
  const gray = neutralCrop(o, patch.bounds);
  if (!gray) return false;
  const { parts } = measurePaperInk(
    patch.bounds,
    gray.map((v) => Number(v < 235)),
    Math.ceil(0.54 * em),
  );
  const lines = parts.filter((p) => drawn(p, gray, patch, em));
  if (!largeDrawing(lines, em)) return false;
  const balloon = freshBalloon(o, b, word);
  if (!balloon) return false;
  const match = registeredPrint(
    {
      page: o.page,
      bitmap: o.bitmap,
      word,
      owner,
      reading: b.sourceText,
      peers: [],
    },
    seg,
  );
  if (!match || match.peers.length) return false;
  const art = lines.filter((p) =>
    unprinted(p, patch.bounds, owner, balloon, match.print),
  );
  return largeDrawing(art, em);
}

// A ribbon behind translucent dialogue can be just as disconnected as
// the lettering. Leave its reconstruction to the existing shared window.
export function guardDialogueArt(
  o: PaperSelection,
  b: TranslationBlock,
  word: Rect,
  patch: MeasuredPaperPatch,
) {
  const em = b.sourceFontFacePx ?? 0;
  if (
    patch.data.length > 90000 ||
    b.sourceDirection !== "vertical" ||
    em < 12 ||
    word.w < 2 * em ||
    word.h < 3 * em ||
    !o.workflowPrintBlockIds?.includes(b.id) ||
    !shared(o, b) ||
    !automaticIdeogramDialogue(o, b)
  )
    return patch;
  if (!crossesDrawing(o, b, word, patch, em)) return patch;
}
