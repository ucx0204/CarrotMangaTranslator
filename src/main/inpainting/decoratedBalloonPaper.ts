import type { TranslationBlock } from "../../shared/textTypes";
import { tryDecoratedReading } from "../runtimeSupport/nativePaperDetail";
import { projectWindowMask } from "./bubbleLayoutConstraintMask";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { registeredPrint } from "./crossingDialogueInk";
import {
  detached,
  measurePaperInk,
  paperColor,
  paperSupport,
  repeatedPaperMarks,
} from "./flatDialoguePaper";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { readWindowMaskPixel as read } from "./koharuTypographyMask";
import {
  expandRect,
  pointInRect,
  rectsTouchOrOverlap,
  resolveBlockSourceBboxInPixels as sourceBox,
  unionRects,
  type PixelRect as Rect,
} from "./maskGeometry";
import type { PaperSelection } from "./qwenAutomaticDialogue";
import { freshBalloon } from "./sharedBalloonPaper";

type Part = ReturnType<typeof measurePaperInk>["parts"][number];
type Field = {
  o: PaperSelection;
  word: Rect;
  owner: Mask;
  balloon: Mask;
  print: Mask;
  covered: Uint8Array;
  em: number;
  reading: string;
};
const cx = (r: Rect) => r.x + r.w / 2;
const bottom = (r: Rect) => r.y + r.h;

function registered(f: Field, p: Part) {
  const { word, owner, print, balloon } = f,
    r = p.rect;
  if (!detached(r, word, word) || Math.max(r.w, r.h) > 1.2 * f.em) return false;
  let printed = 0;
  for (let i = 0; i < p.data.length; i++) {
    if (!p.data[i]) continue;
    const x = word.x + r.x + (i % r.w),
      y = word.y + r.y + Math.floor(i / r.w);
    if (
      !read(owner, x, y) ||
      !read(balloon, x, y) ||
      !f.covered[(y - word.y) * word.w + x - word.x]
    )
      return false;
    printed += read(print, x, y);
  }
  return printed >= 0.68 * p.area;
}

function isPoint(p: Part, em: number) {
  const { w, h } = p.rect;
  return (
    Math.min(w, h) >= Math.max(2, 0.08 * em) &&
    Math.max(w, h) <= 0.33 * em &&
    Math.max(w, h) <= 1.55 * Math.min(w, h) &&
    p.area >= 0.54 * w * h
  );
}

function isStem(p: Part, d: Rect, question: boolean) {
  const s = p.rect,
    gap = d.y - bottom(s);
  return (
    gap >= 0 &&
    gap <= 1.4 * d.h &&
    s.h >= 2.1 * d.h &&
    s.h <= 7 * d.h &&
    Math.abs(cx(s) - cx(d)) <= 1.1 * d.w &&
    s.w >= 0.65 * d.w &&
    s.w <= 5 * d.w &&
    (question ? s.w > 0.54 * s.h : s.w < 0.62 * s.h)
  );
}

function terminal(f: Field, parts: Part[]) {
  let stop;
  for (const point of parts) {
    if (!isPoint(point, f.em)) continue;
    for (const mark of parts) {
      if (!isStem(mark, point.rect, f.reading.endsWith("?"))) continue;
      const r = unionRects(mark.rect, point.rect);
      if (
        r.h < 0.6 * f.em ||
        r.h > 1.22 * f.em ||
        Math.abs(cx(r) + f.word.x - cx(f.balloon.bounds)) > 0.38 * f.em
      )
        continue;
      if (stop) return;
      stop = { point, mark, r };
    }
  }
  return stop;
}
type Stop = NonNullable<ReturnType<typeof terminal>>;

// Trace the printed column upward from its punctuation. Its glyphs must
// have a common centre line, pitch and size. A separate decorative mark
// at the edge of the balloon cannot supply a missing character.
function body(parts: Part[], stop: Stop, edge: number) {
  const em = stop.r.h;
  const group = parts.filter(
    ({ rect: r }) =>
      bottom(r) < edge &&
      edge - r.y <= 1.7 * em &&
      edge - bottom(r) <= 0.89 * em &&
      Math.abs(cx(r) - cx(stop.r)) <= 0.58 * em,
  );
  if (!group.length) return;
  const rect = group.map((p) => p.rect).reduce(unionRects);
  const width = rect.w,
    height = rect.h,
    area = group.reduce((n, p) => n + p.area, 0);
  if (
    Math.min(width, height) < 0.52 * em ||
    Math.max(width, height) > 1.3 * em ||
    area < 0.14 * width * height ||
    area > 0.79 * width * height ||
    Math.abs(cx(rect) - cx(stop.r)) > 0.28 * em ||
    edge - bottom(rect) > 0.45 * em
  )
    return;
  return { group, rect };
}

// A droplet or a tiny face has its own scale and axis. A leading kana
// omitted by OCR can be just as dark but still lines up with the column.
function separateArt(p: Part, column: Rect, size: number) {
  const { rect: r, area } = p;
  return (
    bottom(r) <= column.y - 0.36 * size &&
    area > 0.32 * size * size &&
    Math.min(r.w, r.h) > 0.8 * size &&
    Math.max(r.w, r.h) > 1.25 * size &&
    Math.abs(cx(r) - cx(column)) > 0.24 * size
  );
}

function isolatedColumn(f: Field, parts: Part[]) {
  if (parts.length > 54 || repeatedPaperMarks(parts)) return;
  const marks = parts.filter((p) => registered(f, p));
  const stop = terminal(f, marks);
  if (!stop) return;
  const used = [stop.mark, stop.point];
  let column = stop.r;
  for (let i = 1; i < f.reading.length; i++) {
    const cell = body(marks, stop, column.y);
    if (!cell) return;
    used.push(...cell.group);
    column = unionRects(column, cell.rect);
  }
  const { word, balloon } = f;
  const centre = column.y + word.y + 0.5 * column.h;
  const local = expandRect(
    column,
    word.w,
    word.h,
    Math.max(4, Math.round(0.19 * stop.r.h)),
  );
  if (
    Math.abs(centre - balloon.bounds.y - 0.5 * balloon.bounds.h) >
      0.62 * f.em ||
    !parts.some((p) => separateArt(p, column, stop.r.h)) ||
    parts.some((p) => !used.includes(p) && rectsTouchOrOverlap(p.rect, local))
  )
    return;
  return { used, local };
}

function measuredColumn(f: Omit<Field, "covered">) {
  const {
    word,
    o: { bitmap: original, width: stride, height },
  } = f;
  const measured = tryDecoratedReading(original, stride, f);
  if (measured) return measured.patch;
  const seed = Uint8Array.from({ length: word.w * word.h }, (_, i) => {
    const x = word.x + (i % word.w),
      y = word.y + Math.floor(i / word.w);
    return Number(original[4 * (y * stride + x) + 1] < 207);
  });
  const { parts } = measurePaperInk(word, seed, 2);
  const covered = dilateBinaryMaskDisk(
    projectWindowMask(f.print, word),
    word.w,
    word.h,
    2,
  );
  const selected = isolatedColumn({ ...f, covered }, parts);
  if (!selected) return;
  const { local, used } = selected;
  const type = { ...local, x: word.x + local.x, y: word.y + local.y };
  const bounds = expandRect(type, stride, height, 12);
  const field = { original, stride, bounds, word: type, maxChroma: 0 };
  const color = paperColor(field);
  if (!color || color.some((g) => g !== 255)) return;
  const ink = new Uint8Array(bounds.w * bounds.h);
  for (const { rect: r, data } of used) {
    const x = r.x + word.x - bounds.x,
      y = r.y + word.y - bounds.y;
    data.forEach((on, i) => {
      if (on) ink[(y + Math.floor(i / r.w)) * bounds.w + x + (i % r.w)] = 1;
    });
  }
  const patch = paperSupport(field, ink, color);
  if (!patch) return;
  for (let i = 0; i < patch.data.length; i++) {
    if (!patch.data[i]) continue;
    const x = bounds.x + (i % bounds.w),
      y = bounds.y + Math.floor(i / bounds.w);
    if (
      !pointInRect({ x, y }, word) ||
      !read(f.owner, x, y) ||
      !read(f.balloon, x, y)
    )
      patch.data[i] = 0;
  }
  return patch;
}

function candidate(word: Rect, reading: string, em: number) {
  return (
    em >= 11 &&
    em <= 48 &&
    word.h >= 1.3 * word.w &&
    word.h >= 0.85 * em * (reading.length + 1) &&
    word.w >= 1.35 * em &&
    word.w * word.h <= 38000 &&
    /^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]{1,5}[?!]$/u.test(
      reading,
    )
  );
}

/** On small decorated balloons the text instance can include an entire
 * drawing above the line. Require a unique column on clean white paper
 * that matches both the reading and the registered source strokes. */
export function decoratedBalloonPaper(o: PaperSelection, b: TranslationBlock) {
  const owner = o.sourceEraseConstraintsByBlock?.[b.id],
    seg = o.typographySegmentation;
  if (!owner || !seg) return;
  const { page, bitmap } = o,
    word = sourceBox(b, page),
    em = b.sourceFontFacePx ?? 0;
  const reading = b.sourceText.trim().normalize("NFKC");
  if (!candidate(word, reading, em)) return;
  const balloon = freshBalloon(o, b, word);
  if (!balloon || balloon.bounds.w > 5 * em || balloon.bounds.h > 1.8 * word.h)
    return;
  if (
    page.blocks.some(
      (k) => k.id !== b.id && rectsTouchOrOverlap(sourceBox(k, page), word),
    )
  )
    return;
  const match = registeredPrint(
    { page, bitmap, word, owner, reading, peers: [] },
    seg,
  );
  if (!match || match.peers.length) return;
  return measuredColumn({
    o,
    word,
    owner,
    balloon,
    print: match.print,
    em,
    reading,
  });
}
