import type { MeasuredPaperPatch } from "./inpaintingEngine";
import type { TranslationBlock } from "../../shared/textTypes";
import { dilateBinaryMaskDisk as grow } from "./patternMaskMorphology";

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

function solidWhite(patch: MeasuredPaperPatch) {
  return (
    !patch.repeat &&
    !patch.protectedAccents &&
    patch.pixels.length === 3 &&
    patch.pixels.every((v) => v === 255)
  );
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
