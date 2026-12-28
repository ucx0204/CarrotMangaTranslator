import type { MangaPage } from "../../shared/libraryTypes";
import type { PatternPageInpaintingOptions } from "./inpaintingTypes";
import type { PatternMaskContext } from "./patternMaskContext";
import type { PixelRect as Rect } from "./maskGeometry";
import { freshTitleSelection, manualTitle } from "./ideogramReviewedTitle";
import { framedTitleContext } from "./ideogramTitleFrame";
import {
  matchesReviewedSoundCorners,
  reviewedSoundPixels,
  sameSoundFrame,
} from "../ideogramReviewedSound";
import { originalRule, restoreRule } from "./ideogramCaptionRule";
import {
  croppedPatternWindow,
  reviewedCaptionWindow,
} from "./patternWindowPolicy";

type Edit = PatternPageInpaintingOptions & {
  inputImagePath?: string;
  toneReference?: { source: Buffer; page: MangaPage };
  bitmap: Buffer;
  width: number;
  height: number;
  maskContext: PatternMaskContext;
};
type Field = {
  width: number;
  height: number;
  box: Rect;
  source: Buffer;
  result: Buffer;
  mask: Uint8Array;
};
type Diamond = { x: number; y: number; r: number };

function selectedRectangle(o: Edit) {
  const page = o.toneReference?.page,
    c = o.maskContext;
  if (
    !page ||
    page.imagePath !== o.inputImagePath ||
    page.width !== o.width ||
    page.height !== o.height ||
    c.inpaintWindows.length !== 1 ||
    c.validationBlockIds.length !== 1 ||
    c.penGaps ||
    c.reviewedTitle !== undefined ||
    c.usesKoharuTypographyComposite
  )
    return;
  return selectedSoundBox(o, page);
}
function selectedSoundBox(o: Edit, page: MangaPage) {
  const c = o.maskContext;
  const b = page.blocks.find((v) => v.id === c.validationBlockIds[0]);
  if (
    !b ||
    b.textRole !== "sound" ||
    b.bubbleLayout ||
    b.workflowOrigin ||
    b.generatedLettering ||
    b.inpaintExcluded ||
    b.rotationDeg !== 0 ||
    !b.sourceText.trim()
  )
    return;
  const box = manualBox(o, page, b);
  if (box) return { box, block: b };
}
function manualBox(o: Edit, page: MangaPage, b: MangaPage["blocks"][number]) {
  // A single hand-placed title can be erased before page analysis.
  const direct = !page.soundEffectReview && page.blocks.length === 1;
  const blockId = o.blockId ?? (direct ? b.id : undefined);
  const { width, height, bitmap } = o;
  if (
    b.bboxSpace !== "normalized_1000" ||
    (!freshTitleSelection({ ...o, page, blockId }, b, direct) &&
      !reviewedCaptionWindow(
        { page, options: o, working: { width, height, bitmap } },
        b,
        o.maskContext.inpaintCompositeMasks[0]?.bounds,
      ))
  )
    return;
  // A separate rendering frame positions the translation, never the erasure.
  const region = direct ? b.bbox : manualTitle(page, b);
  if (!region || (!b.renderBbox && !sameSoundFrame(b.bbox, region))) return;
  return selectionBounds(o.maskContext, page, b, region);
}
function selectionBounds(
  c: PatternMaskContext,
  page: MangaPage,
  block: MangaPage["blocks"][number],
  region: Rect,
) {
  const owner = c.inpaintCompositeMasks[0];
  if (
    !owner ||
    owner !== c.inpaintWindowMasks[0] ||
    owner !== c.inpaintWindowConstraints[0] ||
    owner !== c.validationWindowMasks[0] ||
    c.inpaintWindowGroupIds[0].length ||
    c.inpaintSpeechBubbleWindows[0] ||
    c.inpaintCompositeFeatherPx[0]
  )
    return;
  if (
    owner.data.length !== owner.bounds.w * owner.bounds.h ||
    !owner.data.every(Boolean)
  )
    return;
  return validBounds(owner.bounds, page, block, region);
}
function validBounds(
  box: Rect,
  page: MangaPage,
  block: MangaPage["blocks"][number],
  region: Rect,
) {
  if (
    box.w < 120 ||
    box.h < box.w ||
    box.h > 2.3 * box.w ||
    box.w * box.h > 420000
  )
    return;
  if (
    sameSoundFrame(reviewedSoundPixels(page, region), box) &&
    sameSoundFrame(reviewedSoundPixels(page, block.bbox), box)
  )
    return box;
  // The hard pixel rectangle remains authoritative. Accept an exact
  // two-corner drag only for an unedited and resolved review selection.
  if (
    page.soundEffectReview &&
    !block.renderBbox &&
    matchesReviewedSoundCorners(page, region, box)
  )
    return box;
}
function gold(s: Buffer, p: number) {
  const b = s[p],
    g = s[p + 1],
    r = s[p + 2];
  return (
    r >= 200 && g >= 150 && b < 135 && r - g > 6 && r - g < 82 && g - b > 79
  );
}
function darkInk(s: Buffer, p: number) {
  const b = s[p],
    g = s[p + 1],
    r = s[p + 2];
  return r > 60 && r < 202 && r - g >= 46 && g < 122 && b < 115 && r - b > 14;
}
function span(f: Field, y: number, left: number, right: number) {
  let a = right,
    b = left - 1;
  for (let x = left; x < right; x++) {
    if (!gold(f.source, 4 * (y * f.width + x))) continue;
    a = Math.min(x, a);
    b = x;
  }
  return { x: Math.round((a + b) / 2), w: b - a + 1 };
}
// Measure the first widening lobe, stopping before the next printed row.
function plate(f: Field, y: number, sign: number) {
  const { box: b } = f;
  const reach = Math.min(76, Math.ceil(0.22 * b.w));
  const edge = span(f, y, b.x, b.x + b.w),
    x = edge.x;
  if (
    edge.w < 12 ||
    edge.w >= 2 * reach ||
    x - reach < b.x ||
    x + reach >= b.x + b.w
  )
    return;
  const center = locate(f, x, y, sign, reach);
  if (center && printed(f, center) && diagonals(f, center)) return center;
}
function locate(f: Field, x: number, y: number, sign: number, reach: number) {
  let first = 0,
    last = 0,
    w = 0;
  for (let d = -Math.ceil(reach * 0.24); d <= reach; d++) {
    const row = y + d * sign;
    if (row < 0 || row >= f.height) return;
    const a = span(f, row, x - reach, x + reach + 1);
    if (d >= 0 && a.w < w - 5) break;
    if (a.w < w || Math.abs(a.x - x) > 2) continue;
    if (a.w > w) {
      first = d;
      w = a.w;
    }
    last = d;
  }
  const r = Math.round(w / 2 + 1.5),
    cy = Math.round(y + (sign * (first + last)) / 2);
  return fit(f, { x, y: cy, r }, (cy - y) * sign, reach);
}
function fit(f: Field, c: Diamond, distance: number, reach: number) {
  const { r, y: cy } = c;
  if (
    r < 16 ||
    1.3 * r > reach ||
    distance < -0.25 * r ||
    distance > 0.8 * r ||
    cy - r < 0 ||
    cy + r >= f.height
  )
    return;
  return c;
}
function printed(f: Field, c: Diamond) {
  let paper = 0,
    text = 0,
    n = 0;
  for (let y = -c.r; y <= c.r; y++)
    for (let x = -c.r; x <= c.r; x++) {
      if (Math.abs(x) + Math.abs(y) > 0.83 * c.r) continue;
      const p = 4 * ((c.y + y) * f.width + c.x + x);
      if (f.source[p + 3] !== 255) return false;
      paper += Number(gold(f.source, p));
      text += Number(darkInk(f.source, p));
      n++;
    }
  return paper > 0.48 * n && text > 0.08 * n && paper + text > 0.82 * n;
}
function diagonals(f: Field, c: Diamond) {
  for (const sy of [-1, 1])
    for (const sx of [-1, 1]) {
      let matches = 0,
        n = 0;
      for (let j = Math.ceil(0.17 * c.r); j < 0.85 * c.r; j++) {
        const p = 4 * ((c.y + j * sy) * f.width + c.x + (c.r - j) * sx);
        matches += Number(
          gold(f.source, p - 16 * sx) && !gold(f.source, p + 16 * sx),
        );
        n++;
      }
      if (matches < 0.74 * n) return false;
    }
  return true;
}
// The coloured print is retained exactly. Fade only the surrounding paper,
// tapering it at the tip to keep adjacent green or cyan strokes out.
function restoreDiamond(f: Field, c: Diamond) {
  const { source: s, result, box: b } = f,
    rim = Math.round(c.r * 0.25);
  const bottom = Math.min(b.y + b.h - 1, c.y + c.r + rim);
  for (let y = Math.max(c.y - c.r - rim, b.y); y <= bottom; y++) {
    const half = c.r - Math.abs(y - c.y);
    const feather = Math.min(rim, Math.max(2, half * 0.38 + 2));
    for (let x = c.x - half - rim; x <= c.x + half + rim; x++) {
      const k = y * f.width + x,
        d = Math.abs(x - c.x) - half;
      if (!f.mask[k] || d > feather) continue;
      const p = k * 4;
      const ink = d <= -2 || gold(s, p) || darkInk(s, p);
      if (!ink && !paper(s, p)) continue;
      const amount = ink ? 1 : Math.min(1, (feather - d) / 2.5);
      for (let i = p; i < p + 3; i++)
        result[i] = Math.round(s[i] * amount + result[i] * (1 - amount));
    }
  }
}
function paper(s: Buffer, p: number) {
  const b = s[p],
    g = s[p + 1],
    r = s[p + 2];
  return r >= 192 && r + 18 >= b && (g - r <= 5 || g - b <= 22);
}
// Restrict the repair to an opaque, already-written title with a substantial
// green face and its cyan offset shadow. A failed generation remains untouched.
function title(f: Field, written: boolean) {
  const { box: b, source: s, result: r } = f;
  let green = 0,
    blue = 0,
    changes = 0;
  for (let y = b.y; y < b.y + b.h; y++)
    for (let x = b.x; x < b.x + b.w; x++) {
      const k = y * f.width + x,
        p = 4 * k;
      if (s[p + 3] !== 255 || r[p + 3] !== 255) return false;
      const a = s[p],
        g = s[p + 1],
        red = s[p + 2];
      if (shadow(a, g, red)) blue++;
      if (!face(a, g, red)) continue;
      green++;
      if (f.mask[k] && Math.abs(s[p] - r[p]) + Math.abs(red - r[p + 2]) > 64)
        changes++;
    }
  const size = b.w * b.h;
  return (
    green >= 0.1 * size &&
    blue >= 0.008 * size &&
    (!written || changes > 0.84 * green)
  );
}
function shadow(a: number, g: number, r: number) {
  return a > 144 && a > g && a > r + 36;
}
function face(a: number, g: number, r: number) {
  return g > 100 && g > Math.max(a, r) + 4 && g - Math.min(a, r) > 44;
}
function updateMask(f: Field) {
  const { box: b } = f;
  for (let y = b.y; y < b.y + b.h; y++)
    for (let x = b.x; x < b.x + b.w; x++) {
      const k = y * f.width + x,
        p = 4 * k;
      if (f.mask[k] && f.source.readUInt32LE(p) === f.result.readUInt32LE(p))
        f.mask[k] = 0;
    }
}

function layout(o: Edit, f: Field) {
  const { box } = f,
    top = plate(f, box.y, -1);
  if (!top) return;
  const base = plate(f, box.y + box.h - 1, 1);
  if (
    !base ||
    Math.abs(base.r - top.r) > 0.15 * top.r ||
    Math.abs(base.x - top.x) > 0.12 * top.r ||
    !title(f, false)
  )
    return;
  const line = originalRule(f, base);
  const finish = () => {
    if (!title(f, true)) return;
    o.signal?.throwIfAborted();
    restoreDiamond(f, top);
    restoreDiamond(f, base);
    if (line) restoreRule(f, line);
    updateMask(f);
  };
  return { line, finish };
}
export function prepareDiamondCaptions(o: Edit) {
  const picked = selectedRectangle(o);
  if (!picked || !o.toneReference) return;
  const { box, block } = picked;
  const { source, page } = o.toneReference,
    context = o.maskContext;
  if (!source.equals(o.bitmap) || source === o.bitmap) return;
  const f = {
    box,
    source,
    result: o.bitmap,
    width: o.width,
    height: o.height,
    mask: context.pageMask,
  };
  const pair = layout(o, f);
  if (!pair) return;
  const { line, finish } = pair;
  if (!line?.profile) return { context, finish };
  const bounds = { ...box, h: line.y - box.y };
  const data = context.inpaintWindowMasks[0].data.slice(0, bounds.h * bounds.w);
  const mask = { bounds, data };
  const window = croppedPatternWindow(page, block, bounds);
  // Keep the original approval and validation inventories. The model owns
  // only the area above the rule, with its regular context margin.
  // Explicit core and composite masks isolate this crop. Retain the page
  // mask as the original write authority and final change inventory.
  return {
    context: {
      ...context,
      inpaintWindowMasks: [mask],
      inpaintCompositeMasks: [mask],
      inpaintWindowConstraints: [mask],
      inpaintWindows: [window],
    },
    finish,
  };
}

export function captionPass(o: Edit, ideogram: boolean) {
  const plan = ideogram ? prepareDiamondCaptions(o) : undefined;
  return (
    plan ?? {
      context: ideogram ? framedTitleContext(o) : o.maskContext,
      finish: () => {},
    }
  );
}
