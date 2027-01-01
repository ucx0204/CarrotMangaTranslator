import type { MeasuredPaperPatch } from "./inpaintingEngine";
import type { TranslationBlock } from "../../shared/textTypes";
import { dilateBinaryMaskDisk as grow } from "./patternMaskMorphology";
import { distanceToMask } from "./pageMaskComposite";
import { verifiedIdeogramPrint } from "./qwenAutomaticDialogue";
import type { PrintField } from "./workflowPrintDetail";

function reserved(f: PrintField, b: TranslationBlock) {
  const { o } = f;
  return (
    b.bubbleLayout ||
    o.sourceEraseConstraintsByBlock?.[b.id] ||
    o.sharedInpaintGroupIdsByBlock?.[b.id]?.length ||
    o.typographySegmentation?.contextualText?.has(b.id) ||
    insideBalloon(f)
  );
}

function insideBalloon({ o, word }: PrintField) {
  const cx = word.x + word.w / 2,
    cy = word.y + word.h / 2;
  return o.typographySegmentation?.detections.some(
    ({ label, box: [x, y, r, b] }) =>
      label === "bubble" && x <= cx && cx < r && y <= cy && cy < b,
  );
}

export function solidWhite(patch: MeasuredPaperPatch) {
  return (
    !patch.repeat &&
    !patch.protectedAccents &&
    patch.pixels.length === 3 &&
    patch.pixels.every((v) => v === 255)
  );
}

// A white outline can cover the whole sampling rim, including the space
// between adjoining strokes. Compare concentric bands measured from the real
// ink, independently of how far the paper repair happened to expand it.
function printOnWhite(gray: Uint8Array, patch: MeasuredPaperPatch) {
  const { data, pixels } = patch;
  return (
    !patch.repeat &&
    !patch.protectedAccents &&
    data.length === gray.length &&
    (pixels.length === data.length * 3 || solidWhite(patch))
  );
}

function printedFace(gray: Uint8Array, patch: MeasuredPaperPatch) {
  if (!printOnWhite(gray, patch)) return;
  const { data, pixels } = patch;
  const solid = pixels.length === 3;
  let area = 0;
  const ink = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    if (!data[i] || gray[i] >= 150) continue;
    if (!solid && pixels[3 * i + 1] < 244) return;
    ink[i] = 1;
    area++;
  }
  if (area >= 64) return ink;
}

function printedBands(f: PrintField, gray: Uint8Array, ink: Uint8Array) {
  const { w, h } = f.bounds;
  const distances = distanceToMask(ink, w, h);
  let near = 0,
    bright = 0,
    far = 0,
    shade = 0,
    mid = 0;
  let inner = 0,
    printed = 0;
  for (let i = 0; i < distances.length; i++) {
    const d = distances[i];
    if (d >= 2.5 && d < 5.5) {
      near++;
      bright += Number(gray[i] >= 244);
    } else if (d >= 10.5 && d < 14.5) {
      far++;
      shade += 255 - gray[i];
      mid += Number(gray[i] >= 80 && gray[i] < 243);
      if (!f.inWord(i) || !f.allowed(i)) continue;
      inner++;
      printed += Number(gray[i] < 243);
    }
  }
  return { near, bright, far, shade, mid, inner, printed };
}

function originalPrint({ o }: PrintField, b: TranslationBlock) {
  return (
    !o.page.inpaintedImagePath &&
    !o.page.inpaintMaskPath &&
    !o.page.erasedWorkflowRegions &&
    !o.typographySegmentation?.contextualText?.has(b.id) &&
    !o.sharedInpaintGroupIdsByBlock?.[b.id]?.length &&
    verifiedIdeogramPrint(o, b)
  );
}

function visibleArtwork(bands: ReturnType<typeof printedBands>, row: boolean) {
  const { near, bright, far, shade, mid, inner, printed } = bands;
  return (
    near >= 64 &&
    bright >= near * 0.94 &&
    inner >= 96 &&
    printed >= Math.max(48, 0.13 * inner) &&
    shade >= 5 * far &&
    (mid > 0.1 * far || (!row && shade >= 64 * far))
  );
}

/** A gradient estimate and a constant white fill can both erase just the
 * black face. Require artwork in the letter gaps as well as on the outside.
 * The model still uses its own text mask and all existing edit boundaries. */
export function hasPrintHalo(
  f: PrintField,
  b: TranslationBlock,
  patch: MeasuredPaperPatch | undefined,
) {
  const { gray, word } = f;
  const row = b.sourceDirection === "horizontal";
  if (
    !patch ||
    !gray ||
    (row ? word.w < 2 * word.h : word.h < word.w) ||
    !originalPrint(f, b)
  )
    return false;
  const ink = printedFace(gray, patch);
  if (!ink) return false;
  return visibleArtwork(printedBands(f, gray, ink), row);
}

function band(
  f: PrintField,
  gray: Uint8Array,
  ink: Uint8Array,
  radius: number,
) {
  const { w, h, x } = f.bounds;
  const inner = grow(ink, w, h, radius);
  const outer = grow(inner, w, h, 2);
  let total = 0,
    white = 0,
    dark = 0,
    inside = 0,
    insideDark = 0;
  const left = { total: 0, dark: 0 },
    right = { total: 0, dark: 0 };
  for (let i = 0; i < outer.length; i++) {
    if (!outer[i] || inner[i]) continue;
    total++;
    const low = Number(gray[i] < 185);
    white += Number(gray[i] >= 247);
    dark += low;
    if (f.inWord(i)) {
      inside++;
      insideDark += low;
    }
    const u = x + (i % w) - f.word.x;
    if (u < 0 || u >= f.word.w) {
      const side = u < 0 ? left : right;
      side.total++;
      side.dark += low;
    }
  }
  return { total, white, dark, inside, insideDark, left, right };
}

// A thick white outline can fill the entire sampling rim of a paper patch.
// Require a return to the drawing both between letters and beyond both ends.
// A tight white box or balloon may also have a dark outer rim.
function returnsToArtwork(far: ReturnType<typeof band>) {
  const { total, white, dark, inside, insideDark, left, right } = far;
  return (
    total >= 64 &&
    white <= 0.45 * total &&
    dark >= 0.4 * total &&
    inside >= 64 &&
    insideDark >= 0.3 * inside &&
    insideDark >= 0.15 * total &&
    [left, right].every((s) => s.total >= 20 && s.dark >= 0.35 * s.total)
  );
}

/** Only after an initial automatic print measurement approves a flat fill. */
export function hasWidePrintKeyline(
  f: PrintField,
  b: TranslationBlock,
  patch: MeasuredPaperPatch,
) {
  const { gray, word } = f;
  if (
    !gray ||
    b.sourceDirection !== "horizontal" ||
    word.w < 2 * word.h ||
    word.h < 48 ||
    f.em < 36 ||
    !solidWhite(patch) ||
    reserved(f, b)
  )
    return false;
  // Measure from the original ink, independent of the paint retry radius.
  const ink = patch.data.map((v, i) => Number(!!v && gray[i] < 150));
  const near = band(f, gray, ink, 8);
  if (near.total < 64 || near.white < 0.95 * near.total) return false;
  return returnsToArtwork(band(f, gray, ink, 18));
}
