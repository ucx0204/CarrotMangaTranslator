import type { TranslationBlock } from "../../shared/textTypes";
import { tryDetachedReading } from "../runtimeSupport/nativePaperDetail";
import {
  automaticIdeogramDialogue,
  originalQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import { measurePaperInk, detached, printedCells } from "./flatDialoguePaper";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel,
} from "./koharuTypographyMask";
import {
  bboxToPixelRect,
  expandRect,
  mergeMaskIntoPage,
  pointInRect,
  rectsTouchOrOverlap,
  resolveBlockSourceBboxInPixels,
  type PixelRect as Rect,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import {
  isVerticalDisplayCaption,
  measureVerticalCaptions,
} from "./qwenVerticalCaptionStock";

type Part = ReturnType<typeof measurePaperInk>["parts"][number];
type Selection = {
  o: PaperSelection;
  block: TranslationBlock;
  word: Rect;
  bounds: Rect;
  em: number;
};

function touches(r: Rect, [x, y, right, bottom]: readonly number[]) {
  return r.x < right && r.y < bottom && r.x + r.w > x && r.y + r.h > y;
}

function matchingPrint({ o, block, word, bounds, em }: Selection) {
  const sg = o.typographySegmentation;
  if (!sg || sg.imageWidth !== o.width || sg.imageHeight !== o.height) return;
  const near = sg.detections.filter((d) => touches(bounds, d.box));
  // A second strip may reach the outer sampling bank. It must remain
  // separated from this reading and can only validate the shared stock.
  const columns =
    block.sourceDirection === "vertical" && isVerticalDisplayCaption(word);
  const scan = columns ? { ...bounds, x: word.x - 4, w: word.w + 8 } : bounds;
  const texts = near.filter((d) => d.label === "text" && touches(scan, d.box));
  if (texts.length !== 1) return;
  const [x, y, right, bottom] = texts[0].box;
  if (
    Math.max(
      Math.abs(x - word.x),
      Math.abs(y - word.y),
      Math.abs(right - word.x - word.w),
      Math.abs(bottom - word.y - word.h),
    ) >
    0.55 * em
  )
    return;
  const sounds = near.filter((d) => d.label === "onomatopoeia");
  const adjacent = near.some((d) => d.label === "text" && d !== texts[0]);
  return { detection: texts[0], sounds, score: texts[0].score, adjacent };
}

function applicable(
  { o, block, word }: Selection,
  { sounds, score }: NonNullable<ReturnType<typeof matchingPrint>>,
) {
  const owner = o.sourceEraseConstraintsByBlock?.[block.id];
  if (owner)
    return (
      !owner.outlinedReading &&
      !owner.clippedReading &&
      sounds.some((d) => touches(word, d.box)) &&
      block.bubbleLayout?.origin === "detected" &&
      score >= 0.75
    );
  return !block.bubbleLayout && !sounds.length && score >= 0.35;
}

// A neighbouring sound disqualifies ordinary rectangular paper tests.
// Keep the entire sound box reserved, including its white outline.
function registered(s: Selection) {
  const found = matchingPrint(s);
  if (!found || !applicable(s, found)) return;
  const { o, block, word, bounds } = s;
  const { detection, sounds } = found;
  const text = nativeKoharuTextInstance(detection, o.page);
  if (!text) return;
  const owner = o.sourceEraseConstraintsByBlock?.[block.id];
  const reserve = sounds.map(({ box: [x, y, r, b] }) => ({
    x: x - 2,
    y: y - 2,
    w: r - x + 4,
    h: b - y + 4,
  }));
  for (const region of o.page.soundEffectReview?.regions ?? []) {
    const r = bboxToPixelRect(region.bbox, o.page);
    if (rectsTouchOrOverlap(r, bounds))
      reserve.push(expandRect(r, o.width, o.height, 2));
  }
  const permitted = (x: number, y: number, reading = word) =>
    pointInRect({ x, y }, reading) &&
    (!owner || !!readWindowMaskPixel(owner, x, y)) &&
    !reserve.some((box) => pointInRect({ x, y }, box));
  return {
    text,
    owner,
    reserve,
    permitted,
    reverse: !owner,
    adjacent: found.adjacent,
  };
}

type Field = Selection & NonNullable<ReturnType<typeof registered>>;
function support(f: Field, { data, rect }: Part) {
  let count = 0,
    allowed = true;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = f.bounds.x + rect.x + (i % rect.w);
    const y = f.bounds.y + rect.y + Math.floor(i / rect.w);
    count += readWindowMaskPixel(f.text, x, y);
    if (!f.permitted(x, y)) allowed = false;
  }
  return { count, allowed };
}

function hasComma({ reverse, block }: Field) {
  return (
    reverse &&
    block.sourceDirection === "horizontal" &&
    /[、，,]/u.test(block.sourceText)
  );
}

// Check the terminal Japanese comma against its preceding typeset row
// when the segmentation only captures its leading edge.
function finalComma(f: Field, p: Part, body: Part[]) {
  if (!hasComma(f)) return false;
  const r = p.rect;
  const end = r.x + r.w + f.bounds.x;
  if (
    end < f.word.x + f.word.w - 0.4 * f.em ||
    Math.max(r.w, r.h) > 0.46 * f.em ||
    p.area < 0.022 * f.em * f.em
  )
    return false;
  return body.some(({ rect: a }) => {
    const dx = r.x - a.x - a.w;
    return (
      a.h >= 0.6 * f.em &&
      dx >= 0 &&
      dx < 0.3 * f.em &&
      Math.abs(r.y + r.h - a.y - a.h) < 0.23 * f.em
    );
  });
}

function printedLetters(f: Field, parts: Part[]) {
  let covered = 0,
    area = 0;
  const body: Part[] = [],
    weak: Part[] = [];
  for (const p of parts) {
    const { count, allowed } = support(f, p);
    if (!allowed || !detached(p.rect, f.bounds, f.word)) {
      if (count > 0.025 * p.area) return;
      continue;
    }
    if (Math.max(p.rect.w, p.rect.h) > 1.9 * f.em) return;
    if (count >= 0.45 * p.area) body.push(p);
    else if (count) weak.push(p);
    else if (p.area >= 5) return;
    covered += count;
    area += p.area;
  }
  if (weak.some((p) => !finalComma(f, p, body)) || weak.length > 1) return;
  if (!supportedRun(f, body, covered, area)) return;
  return { body, weak };
}

function supportedRun(f: Field, body: Part[], covered: number, area: number) {
  const { word, em, text } = f;
  const glyphs = body.filter((p) => Math.max(p.rect.w, p.rect.h) >= 0.55 * em);
  const n = word.w * word.h;
  return (
    glyphs.length >= 6 &&
    area >= 0.065 * n &&
    area <= 0.29 * n &&
    covered >= 0.75 * area &&
    covered >= 0.58 * text.data.reduce((a, b) => a + b, 0)
  );
}

function removeRinging(
  f: Field,
  gray: Uint8Array,
  data: Uint8Array,
  ink: Uint8Array,
) {
  const { bounds } = f;
  const letters = printedCells(bounds, ink);
  const mixed = printedCells(
    bounds,
    gray.map((v, i) => Number(v < 225 && !data[i])),
  );
  for (let i = 0; i < gray.length; i++) {
    if (gray[i] === 255 || data[i]) continue;
    const x = bounds.x + (i % bounds.w),
      y = bounds.y + Math.floor(i / bounds.w);
    if (letters(x, y) && !mixed(x, y) && f.permitted(x, y)) data[i] = 1;
  }
}

function measuredFill(
  f: Field,
  gray: Uint8Array,
  distance: Float32Array,
  ink: Uint8Array,
) {
  const { bounds } = f;
  const data = new Uint8Array(gray.length);
  let paper = 0,
    white = 0,
    almost = 0;
  for (let i = 0; i < gray.length; i++) {
    if (distance[i] > 5) continue;
    const tone = gray[i];
    if (distance[i] > 1.5) {
      if (tone < 215) return;
      paper++;
      white += Number(tone >= 252);
      almost += Number(tone >= 241);
    }
    if (tone === 255 || distance[i] > 4) continue;
    const x = bounds.x + (i % bounds.w),
      y = bounds.y + Math.floor(i / bounds.w);
    if (f.permitted(x, y)) data[i] = 1;
  }
  if (paper < 100 || white < 0.49 * paper || almost < 0.93 * paper) return;
  removeRinging(f, gray, data, ink);
  return { bounds, data, pixels: new Uint8Array(3).fill(f.reverse ? 0 : 255) };
}

// Keep ordinary white dialogue and light artwork off this second detector
// pass. A sparse probe only rejects a patch, never authorises the fill.
function relevant(o: PaperSelection, b: TranslationBlock, word: Rect) {
  if (o.blockId || (o.blockIds && !o.workflowDialogueRunId)) return false;
  if (o.sourceEraseConstraintsByBlock?.[b.id])
    return o.typographySegmentation?.detections.some(
      (d) => d.label === "onomatopoeia" && touches(word, d.box),
    );
  const step = Math.max(3, Math.ceil(Math.max(word.w, word.h) / 18));
  let dark = 0,
    n = 0;
  for (let y = word.y; y < word.y + word.h; y += step)
    for (let x = word.x; x < word.x + word.w; x += step) {
      dark += Number(o.bitmap[4 * (y * o.width + x) + 1] < 24);
      n++;
    }
  return dark >= 0.28 * n;
}

function isolated({ o, block, bounds, em, word }: Selection) {
  return (
    word.w * word.h <= 160_000 &&
    em >= 12 &&
    em <= 72 &&
    (block.sourceFontSizeConfidence ?? 0) >= 0.65 &&
    !!o.measureIdeogramOutline &&
    !!block.workflowOrigin &&
    !o.sharedInpaintGroupIdsByBlock?.[block.id]?.length &&
    relevant(o, block, word) &&
    o.page.blocks.every(
      (b) =>
        b.id === block.id ||
        !rectsTouchOrOverlap(resolveBlockSourceBboxInPixels(b, o.page), bounds),
    )
  );
}

function inkForRun(f: Field, gray: Uint8Array) {
  const { bounds } = f;
  const { parts, distance } = measurePaperInk(
    bounds,
    gray.map((v) => Number(v < 213)),
    2,
  );
  const run = printedLetters(f, parts);
  if (!run) return;
  const ink = new Uint8Array(gray.length);
  for (const p of run.body) mergeMaskIntoPage(ink, bounds.w, p.rect, p.data);
  // A thin pen may touch the edge of a perfectly detected glyph. Reject
  // connected outliers even when most of the two shapes belongs to the type.
  const near = distance(projectWindowMask(f.text, bounds));
  const extra = ink.map((v, i) => Number(v && near[i] > 1 && gray[i] < 180));
  if (measurePaperInk(bounds, extra, 5).parts.length) return;
  for (const p of run.weak) mergeMaskIntoPage(ink, bounds.w, p.rect, p.data);
  return { ink, dist: distance(ink) };
}

// An OCR crop can end at the stem of a final exclamation point. A verified
// native text box sometimes also includes its dot a few pixels below.
function columnReading({ word, block, text, bounds, em }: Field) {
  if (!/[!！?？、。，,]$/u.test(block.sourceText.trim())) return word;
  const end = Math.min(
    bounds.y + bounds.h,
    text.bounds.y + text.bounds.h + 1,
    word.y + word.h + Math.ceil(0.55 * em),
  );
  return { ...word, h: Math.max(word.h, end - word.y) };
}

// Measure the stock with its neighbouring strips in view. Apply it only
// to the selected label. The shared rails and any intervening page art
// remain byte-for-byte original, even for closely typeset cover columns.
function reversedColumn(f: Field) {
  const { o, block, word, bounds } = f;
  if (
    !f.reverse ||
    block.sourceDirection !== "vertical" ||
    !isVerticalDisplayCaption(word)
  )
    return;
  const frame = expandRect(word, o.width, o.height, 85);
  const plate = measureVerticalCaptions(o.bitmap, o, word, f.text, frame);
  if (!plate || !originalQwenPage(o.page)) return;
  const reading = columnReading(f);
  const data = new Uint8Array(bounds.w * bounds.h);
  const pixels = new Uint8Array(3 * data.length);
  let ink = 0;
  for (let k = 0; k < plate.data.length; k++) {
    if (!plate.data[k]) continue;
    const x = frame.x + (k % frame.w),
      y = frame.y + Math.floor(k / frame.w);
    const visible = o.bitmap[4 * (o.width * y + x) + 1] > 64;
    if (!f.permitted(x, y, reading)) {
      if (visible) return;
      continue;
    }
    const i = (y - bounds.y) * bounds.w + x - bounds.x;
    data[i] = 1;
    pixels.fill(plate.levels[k], 3 * i, 3 * i + 3);
    if (visible) ink++;
  }
  if (ink >= 100) return { bounds, data, pixels };
}

/** Re-measure the paper around isolated, natively registered glyphs if the
 * outer banks include artwork or an opposite-colour margin. No model result
 * is trusted to alter a missing, crossed, or unselected printed component. */
export function measureDetachedDialogue(
  o: PaperSelection,
  block: TranslationBlock,
  word: Rect,
) {
  const em = block.sourceFontFacePx ?? 0;
  const bounds = expandRect(word, o.width, o.height, 10);
  const info = { o, block, word, bounds, em };
  if (!isolated(info)) return;
  const native = registered(info);
  if (!native || !automaticIdeogramDialogue(o, block)) return;
  const f = { ...info, ...native };
  const column = reversedColumn(f);
  if (column || native.adjacent) return column;
  return measureIsolated(f);
}

function measureIsolated(f: Field) {
  const { o, bounds } = f;
  const measured = tryDetachedReading(o.bitmap, o.width, f, hasComma(f));
  if (measured)
    return measured.patch && originalQwenPage(o.page)
      ? measured.patch
      : undefined;
  const gray = neutralCrop(o, bounds);
  if (!gray) return;
  if (f.reverse) for (let i = 0; i < gray.length; i++) gray[i] = 255 - gray[i];
  const run = inkForRun(f, gray);
  if (!run || !originalQwenPage(o.page)) return;
  return measuredFill(f, gray, run.dist, run.ink);
}
