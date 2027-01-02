import type { TranslationBlock } from "../../shared/textTypes";
import { registeredPaperKey } from "./whiteDialoguePaper";
import { automaticPrintRegion } from "./workflowPrintPaper";
import { crossedBalloonPaper } from "./crossedBalloonPaper";
import type { PaperSelection } from "./qwenAutomaticDialogue";
import { isolatedColumnPaper } from "./workflowWhitePrint";
import type { MeasuredPaperPatch } from "./inpaintingEngine";
import type { PixelRect } from "./maskGeometry";

type ExtraPaper = {
  supplementalPaper?: Array<
    MeasuredPaperPatch & { clipped?: true; stem?: number[] }
  >;
};

// Look just beyond the OCR crop for a closed rule. The crop may contain
// one of its sides, or miss it by a fraction of a letter.
function framedInterior(o: PaperSelection, word: PixelRect) {
  const { x, y, w, h } = word;
  const p = Math.ceil(w * 0.42);
  if (
    w < 14 ||
    h < w * 9 ||
    w * h > 262144 ||
    Math.min(x, o.width - x - w) > o.width * 0.14 ||
    x < p ||
    y < p ||
    x + w + p > o.width ||
    y + h + p > o.height
  )
    return;
  return locateRules(o, word, p);
}

function locateRules(o: PaperSelection, { x, y, w, h }: PixelRect, p: number) {
  const stride = w + 2 * p;
  // Coloured illustrations often abut a monochrome sidebar. Test the
  // rules themselves and then the inset paper, never the outer artwork.
  function rulePixel(u: number, v: number) {
    const k = 4 * ((y - p + v) * o.width + x - p + u);
    return (
      o.bitmap[k + 3] === 255 &&
      Math.max(o.bitmap[k], o.bitmap[k + 1], o.bitmap[k + 2]) < 185
    );
  }
  function rule(from: number, to: number, test: (a: number) => boolean) {
    const step = from > to ? -1 : 1;
    for (let a = from; a !== to; a += step) if (test(a)) return a;
  }
  const inset = Math.ceil(h * 0.06);
  const side = (u: number) => {
    let dark = 0;
    for (let v = p + inset; v < p + h - inset; v++) if (rulePixel(u, v)) dark++;
    return dark >= 0.96 * (h - 2 * inset);
  };
  const left = rule(p + Math.floor(w * 0.22), -1, side);
  const right = rule(p + Math.ceil(w * 0.78), stride, side);
  if (
    left === undefined ||
    right === undefined ||
    right - left > 1.45 * w ||
    right - left < 0.75 * w
  )
    return;
  const cap = (v: number) => {
    let dark = 0;
    for (let u = left + 1; u < right; u++) if (rulePixel(u, v)) dark++;
    return dark >= 0.92 * (right - left - 1);
  };
  const top = rule(2 * p, -1, cap),
    bottom = rule(h - 1, h + 2 * p, cap);
  if (top === undefined || bottom === undefined) return;
  const gap = Math.max(2, Math.min(4, Math.floor((right - left) * 0.1)));
  return {
    x: x - p + left + gap,
    y: y - p + top + 2,
    w: right - left - 2 * gap + 1,
    h: bottom - top - 3,
  };
}

function inside(word: PixelRect, ink: number[]) {
  const [x, y, r, b] = ink;
  const w = r - x,
    h = b - y;
  if (
    !ink.every(Number.isSafeInteger) ||
    w < 5 ||
    h < 5 ||
    w * h > 24000 ||
    w > 0.52 * word.w ||
    x - 2 < word.x ||
    y - 2 < word.y ||
    r + 2 > word.x + word.w ||
    b + 2 > word.y + word.h
  )
    return;
  return { x: x - 2, y: y - 2, w: w + 4, h: h + 4 };
}

function registered(o: PaperSelection, b: TranslationBlock) {
  return (
    !o.hasProtectedMask &&
    o.mode === "flux-region" &&
    (o.measureIdeogramOutline || o.measureQwenBrush) &&
    automaticPrintRegion(o, b) &&
    b.translatedText.trim() &&
    registeredPaperKey(o.page, b)
  );
}
export function measureInitialPaper(
  o: PaperSelection,
  b: TranslationBlock,
  word: PixelRect,
  extra: ExtraPaper,
) {
  return (
    measureColumnPaper(o, b, word, extra) ??
    crossedBalloonPaper(
      o,
      b,
      o.sourceEraseConstraintsByBlock?.[b.id]?.outlinedReading,
    )
  );
}

export function measureColumnPaper(
  o: PaperSelection,
  b: TranslationBlock,
  word: PixelRect,
  extra: ExtraPaper,
): MeasuredPaperPatch | undefined {
  const evidence = b.workflowOrigin?.printEvidence;
  if (!evidence || evidence === "pending" || !registered(o, b)) return;
  if (evidence === "margin") {
    if (b.sourceDirection !== "vertical") return;
    const bounds = framedInterior(o, word);
    return bounds && isolatedColumnPaper(o, b, bounds, true);
  }
  const bounds = inside(word, evidence.clippedInk);
  const patch = bounds && isolatedColumnPaper(o, b, bounds, false);
  // This is only the part the old mask missed. Still run normal erasure
  // and validation for the entire reading, including the other columns.
  if (patch) (extra.supplementalPaper ??= []).push({ ...patch, clipped: true });
}
