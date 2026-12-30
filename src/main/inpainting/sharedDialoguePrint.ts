import { completeCrossingColumn } from "./sharedCrossingColumn";
import {
  compactGlyph,
  registeredReading,
  sameColumn,
} from "./crossingDialogueInk";
import { measurePaperInk, paperColor } from "./flatDialoguePaper";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { readWindowMaskPixel as read } from "./koharuTypographyMask";
import {
  bboxToPixelRect,
  expandRect,
  pointInRect,
  rectsTouchOrOverlap,
  resolveBlockSourceBboxInPixels as sourceBox,
  type PixelRect as Rect,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import type { PatternMaskContext as Context } from "./patternMaskContext";
import {
  translatedQwenPage,
  type PaperSelection,
} from "./qwenAutomaticDialogue";
import { freshBalloon } from "./sharedBalloonPaper";
import { sharedOverlap } from "./sharedBalloonTips";

type Block = PaperSelection["page"]["blocks"][number];
type Piece = ReturnType<typeof measurePaperInk>["parts"][number];
type Window = { model: Mask; composite: Mask; constraint: Mask };
function plainOwner(owner?: Mask) {
  if (
    owner &&
    !owner.outlinedReading &&
    !owner.splitReading &&
    !owner.clippedReading &&
    !owner.protectedAccents
  )
    return owner;
}
function reading(o: PaperSelection, c: Context, block: Block, band: Rect) {
  const owner = plainOwner(o.sourceEraseConstraintsByBlock?.[block.id]),
    idx = c.validationBlockIds.indexOf(block.id),
    em = block.sourceFontFacePx ?? 0;
  if (
    !o.selectedDialogue?.has(block.id) ||
    idx < 0 ||
    !owner ||
    em < 14 ||
    em > 60 ||
    !o.typographySegmentation
  )
    return;
  const balloon = freshBalloon(o, block, band);
  if (!balloon) return;
  const word = sourceBox(block, o.page);
  const hit = registeredReading(
    {
      page: o.page,
      word,
      bitmap: o.bitmap,
      owner,
      reading: block.sourceText,
      peers: [],
    },
    o.typographySegmentation,
  );
  if (hit)
    return {
      ...hit,
      em,
      word,
      owner,
      balloon,
      check: c.validationWindowMasks[idx],
    };
}
type Reading = NonNullable<ReturnType<typeof reading>>;
type Field = Window & {
  gray: Uint8Array;
  frame: Rect;
  band: Rect;
  a: Reading;
  b: Reading;
};

// Two verified print columns must flank each clipped half. Don't treat a
// separate exclamation, sweat drop, or a fragment of a contour as a radical.
function supported(f: Field, rect: Rect, left: boolean) {
  const source = left ? f.b : f.a;
  const n = Math.ceil(f.a.em * (left ? 1.45 : 0.7));
  const start = left ? rect.x - 1 : rect.x + rect.w,
    step = left ? -1 : 1;
  let seen = 0;
  for (let y = rect.y; y < rect.y + rect.h; y++) {
    for (let i = 0; i < n; i++) {
      const x = start + step * i;
      if (x < f.frame.x || x >= f.frame.x + f.frame.w) break;
      const gray = f.gray[(y - f.frame.y) * f.frame.w + x - f.frame.x];
      if (gray < 120 && read(f.model, x, y) && read(source.print, x, y)) seen++;
    }
  }
  return seen >= 0.02 * f.a.em ** 2;
}
function within(f: Field, x: number, y: number) {
  return (
    pointInRect({ x, y }, f.model.bounds) &&
    read(f.constraint, x, y) &&
    read(f.composite, x, y) &&
    read(f.a.check, x, y) &&
    read(f.b.check, x, y) &&
    read(f.a.balloon, x, y) &&
    !read(f.b.print, x, y)
  );
}
function evidence(f: Field, p: Piece, r: Rect) {
  const { a, b, frame } = f,
    { x, y, w } = r;
  let own = 0,
    peer = 0,
    dark = 0,
    darkSeed = 0,
    registered = 0;
  const pixels = [];
  for (let j = 0; j < p.data.length; j++) {
    if (!p.data[j]) continue;
    const u = x + (j % w),
      v = y + Math.floor(j / w);
    if (!within(f, u, v)) return;
    const first = read(a.owner, u, v),
      second = read(b.owner, u, v);
    if (!first && !second) return;
    own += first;
    peer += second;
    const detected = read(a.print, u, v);
    if (detected !== read(f.model, u, v)) return;
    registered += detected;
    const tone = f.gray[(v - frame.y) * frame.w + u - frame.x];
    dark += Number(tone < 60);
    darkSeed += detected * Number(tone < 80);
    pixels.push({ x: u, y: v });
  }
  if (
    peer >= 0.25 * p.area &&
    dark >= 0.3 * p.area &&
    darkSeed >= 0.38 * registered &&
    registered >= 0.11 * p.area &&
    registered <= 0.58 * p.area
  )
    return { rect: r, pixels, split: own >= 0.06 * p.area };
}
function half(f: Field, p: Piece) {
  const { a, band, frame } = f,
    { em } = a;
  const { w, h } = p.rect;
  const x = p.rect.x + frame.x,
    y = p.rect.y + frame.y;
  if (
    !pointInRect({ x: x + w / 2, y: y + h / 2 }, band) ||
    !compactGlyph(p, frame, a.word, a.peers) ||
    h < 0.54 * em ||
    h > 1.18 * em ||
    w > 0.94 * em ||
    p.area < 0.07 * em ** 2
  )
    return;
  const hit = evidence(f, p, { x, y, w, h });
  if (hit && supported(f, hit.rect, true) && supported(f, hit.rect, false))
    return hit;
}

function pair(f: Field) {
  const { gray, frame } = f;
  const pieces = measurePaperInk(
    frame,
    gray.map((v) => Number(v < 202)),
    12,
  )
    .parts.map((p) => half(f, p))
    .filter((p) => !!p);
  if (pieces.length !== 2) return;
  const [a, b] = pieces;
  if (!(a.split || b.split) || !sameColumn(a.rect, b.rect)) return;
  const pitch = Math.abs(a.rect.y - b.rect.y);
  if (pitch >= 0.74 * f.a.em && pitch <= 1.45 * f.a.em)
    return [...a.pixels, ...b.pixels];
}
function columns(
  o: PaperSelection,
  c: Context,
  id: string,
  i: number,
  constraint: Mask,
) {
  const members = o.page.blocks.filter((b) =>
    o.sharedInpaintGroupIdsByBlock?.[b.id]?.includes(id),
  );
  const ready = (b: Block) =>
    o.selectedDialogue?.has(b.id) &&
    c.validationBlockIds.includes(b.id) &&
    plainOwner(o.sourceEraseConstraintsByBlock?.[b.id]);
  if (
    members.length >= 2 &&
    members.every(ready) &&
    completeCrossingColumn(o, c, i, members, constraint)
  )
    return;
  return pairedColumns(o, c, members);
}
function pairedColumns(o: PaperSelection, c: Context, members: Block[]) {
  if (members.length !== 2) return;
  const [a, b] = members.sort(
    (m, n) => sourceBox(n, o.page).x - sourceBox(m, o.page).x,
  );
  const band = sharedOverlap(sourceBox(a, o.page), sourceBox(b, o.page));
  if (
    !band ||
    band.h < 2 * band.w ||
    o.page.blocks.some(
      (p) =>
        p !== a && p !== b && rectsTouchOrOverlap(band, sourceBox(p, o.page)),
    )
  )
    return;
  const right = reading(o, c, a, band),
    left = reading(o, c, b, band);
  if (!right || !left || band.w > 1.5 * right.em || band.h < 1.75 * right.em)
    return;
  const frame = expandRect(band, o.width, o.height, Math.ceil(1.5 * right.em));
  if (frame.w * frame.h > 64000) return;
  const gray = neutralCrop(o, frame);
  if (
    !gray ||
    !paperColor({
      original: o.bitmap,
      stride: o.width,
      word: frame,
      bounds: frame,
      maxChroma: 0,
    })
  )
    return;
  return { frame, gray, band, a: right, b: left };
}

// After grouping, two selected neighbouring owners share one original
// window. A pair split at the shared boundary needs new model seeds only.
// A crossing column retains its seeds and can recover a verified clipped rim.
export function completeSharedDialoguePrint(o: PaperSelection, c: Context) {
  if (
    !o.workflowDialogueRunId ||
    !o.conditionOnTypography ||
    !o.sharedInpaintGroupIdsByBlock
  )
    return;
  for (const [i, groups] of c.inpaintWindowGroupIds.entries()) {
    const constraint = c.inpaintWindowConstraints[i];
    if (groups.length !== 1 || !constraint || !c.inpaintSpeechBubbleWindows[i])
      continue;
    const region = columns(o, c, groups[0], i, constraint);
    if (!region) continue;
    const model = c.inpaintWindowMasks[i],
      composite = c.inpaintCompositeMasks[i];
    const pixels = pair({ ...region, model, composite, constraint });
    if (!pixels || !translatedQwenPage(o, bboxToPixelRect)) continue;
    const { bounds } = model,
      data = model.data.slice();
    for (const { x, y } of pixels) {
      data[(y - bounds.y) * bounds.w + x - bounds.x] = 1;
      c.pageMask[y * o.width + x] = 1;
    }
    c.inpaintWindowMasks[i] = { ...model, data };
  }
}
