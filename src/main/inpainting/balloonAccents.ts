import type { TranslationBlock } from "../../shared/textTypes";
import { registeredPrint } from "./crossingDialogueInk";
import { measurePaperInk } from "./flatDialoguePaper";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import {
  readWindowMaskPixel as read,
  trimWindowMask,
} from "./koharuTypographyMask";
import {
  expandRect,
  rectsTouchOrOverlap,
  unionRects,
  type PixelRect as Rect,
} from "./maskGeometry";
import { neutralCrop } from "./neutralBitmap";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import type { PaperSelection } from "./qwenAutomaticDialogue";
import { freshBalloon } from "./sharedBalloonPaper";

type Part = ReturnType<typeof measurePaperInk>["parts"][number];
type Stroke = Part & { registered: number };
type Field = {
  em: number;
  count: number;
  owner: Mask;
  balloon: Mask;
  print: Mask;
  patch: Mask;
};
const right = (r: Rect) => r.x + r.w;
const end = (r: Rect) => r.y + r.h;
const cx = (r: Rect) => r.x + r.w * 0.5;
function onPaper(p: Part, f: Field) {
  const { rect: r, data } = p,
    { bounds } = f.patch;
  let registered = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = bounds.x + r.x + (i % r.w),
      y = bounds.y + r.y + Math.floor(i / r.w);
    if (!read(f.owner, x, y) || !read(f.balloon, x, y)) return;
    registered += read(f.print, x, y);
  }
  return { ...p, registered };
}
// Require ink in both arms around an opening, then a joined base.
function drop({ rect: { w, h }, data }: Stroke) {
  let open = 0,
    joined = 0;
  for (let y = 0; y < h; y++) {
    const row = data.subarray(y * w, y * w + w);
    const span = row.lastIndexOf(1) - row.indexOf(1) + 1;
    const ink = row.reduce((n, v) => n + v, 0);
    if (y < 0.68 * h && span - ink >= 0.22 * w) open++;
    if (y >= 0.55 * h && span === ink && ink >= 0.58 * w) joined++;
  }
  return open >= 0.29 * h && joined >= 0.15 * h;
}
function ray({ rect: { w, h }, data }: Stroke) {
  let start = 0,
    finish = 0,
    peak = 0;
  for (let y = 0; y < h; y++) {
    const row = data.subarray(y * w, y * w + w);
    const a = row.indexOf(1),
      b = row.lastIndexOf(1);
    peak = Math.max(peak, b - a + 1);
    if (!y) start = (a + b) * 0.5;
    if (y === h - 1) finish = (a + b) * 0.5;
  }
  return peak <= 0.44 * h ? (start - finish) / h : -1;
}
function fan(group: Stroke[], em: number) {
  const [a, b, c] = group;
  if (b.registered > 0.5 * b.area) return false;
  const [u, v, w] = group.map(ray);
  return (
    u >= 0.42 &&
    v > 0 &&
    w >= -0.18 &&
    u - v >= 0.11 &&
    v - w >= 0.11 &&
    right(c.rect) - a.rect.x > em
  );
}
function shape(group: Stroke[], em: number) {
  const [a, b, c] = group;
  if (group.length < 2 || group.length > 3 || a.registered) return false;
  if (group.some((s, i) => i && s.rect.y <= group[i - 1].rect.y)) return false;
  if (!c) return !b.registered && group.every(drop) && b.rect.y >= end(a.rect);
  return fan(group, em);
}

// Confirm two type columns, their common type size and a supported cell
// for every translated character. A clipped line must not supply the fan.
function columns(parts: Stroke[], em: number) {
  const ranges: Rect[] = [];
  for (const { rect: r, registered, area } of parts) {
    if (registered < 0.52 * area) continue;
    const last = ranges.at(-1);
    if (last && r.x < right(last))
      ranges[ranges.length - 1] = unionRects(last, r);
    else ranges.push(r);
  }
  return ranges.filter((r) => r.w >= 0.5 * em);
}
function body(parts: Stroke[], em: number, count: number) {
  const cols = columns(parts, em);
  if (cols.length !== 2) return;
  const [a, b] = cols;
  if (Math.abs(a.y - b.y) > 0.32 * em || Math.max(a.w, b.w) > 1.47 * em) return;
  const pitch = (a.h + b.h) / (count - 0.48);
  if (pitch < 0.94 * em || pitch > 1.52 * em) return;
  const fits = (r: Rect) => {
    const n = Math.round(r.h / pitch + 0.24);
    if (n < 2 || Math.abs(r.h - (n - 0.24) * pitch) > 0.21 * em) return 0;
    const bins = new Float32Array(n);
    for (const { rect: s, data } of parts) {
      if (s.x < r.x || right(s) > right(r) || s.y < r.y || end(s) > end(r))
        continue;
      data.forEach((v, i) => {
        if (v)
          bins[
            Math.min(
              n - 1,
              Math.floor((s.y + Math.floor(i / s.w) - r.y) / pitch),
            )
          ]++;
      });
    }
    return bins.every((m) => m > 0.075 * em * em) ? n : 0;
  };
  const lead = fits(a),
    next = fits(b);
  if (lead && next && lead + next === count) return a;
}
function protect(parts: Stroke[], f: Field) {
  const { em, patch, print } = f;
  const box = print.bounds;
  parts.sort((a, b) => a.rect.x - b.rect.x);
  const marks = parts.filter(
    ({ rect: r, area, registered }) =>
      r.x + patch.bounds.x < box.x + 0.67 * em &&
      r.y + patch.bounds.y > end(box) - 1.72 * em &&
      r.h > 0.35 * em &&
      r.h < 0.88 * em &&
      r.w <= r.h &&
      area < 0.29 * em * em &&
      registered < 0.84 * area,
  );
  if (!shape(marks, em)) return;
  const range = marks.map((m) => m.rect).reduce(unionRects);
  if (
    range.w < 0.74 * em ||
    range.w > 1.79 * em ||
    range.h < 0.9 * em ||
    range.h > 1.86 * em
  )
    return;
  const rest = parts.filter((p) => !marks.includes(p));
  const left = body(rest, em, f.count);
  if (
    !left ||
    cx(left) - cx(range) < 0.62 * em ||
    range.y - end(left) < 0.28 * em
  )
    return;
  const { w, h } = patch.bounds;
  const empty = expandRect(range, w, h, Math.max(3, Math.round(0.2 * em)));
  if (rest.some((p) => rectsTouchOrOverlap(empty, p.rect))) return;
  const mask = new Uint8Array(w * h);
  for (const { rect: r, data } of marks)
    data.forEach((v, i) => {
      if (v) mask[(r.y + Math.floor(i / r.w)) * w + r.x + (i % r.w)] = 1;
    });
  return dilateBinaryMaskDisk(mask, w, h, 2);
}

function clearOfOtherOwners(f: Field, o: PaperSelection, keep: Uint8Array) {
  const { bounds: r } = f.patch;
  const nearby = Object.values(o.sourceEraseConstraintsByBlock ?? {}).filter(
    (v) => v !== f.owner && rectsTouchOrOverlap(v.bounds, r),
  );
  return !nearby.some((other) =>
    keep.some(
      (v, i) => v && read(other, r.x + (i % r.w), r.y + Math.floor(i / r.w)),
    ),
  );
}
function selected(f: Field, o: PaperSelection) {
  const gray = neutralCrop(o, f.patch.bounds);
  if (!gray) return;
  const { parts } = measurePaperInk(
    f.patch.bounds,
    gray.map((v) => Number(v < 180)),
    4,
  );
  const pieces = parts.map((p) => onPaper(p, f)).filter((p) => p !== undefined);
  const keep = protect(pieces, f);
  if (keep && clearOfOtherOwners(f, o, keep)) return keep;
}

function outsidePrint(
  o: PaperSelection,
  word: Rect,
  owner: Mask,
  reading: string,
  em: number,
  seg: NonNullable<PaperSelection["typographySegmentation"]>,
) {
  const match = registeredPrint(
    { page: o.page, bitmap: o.bitmap, word, owner, reading, peers: [] },
    seg,
  );
  if (
    match &&
    !match.peers.length &&
    match.print.bounds.x - word.x >= 0.32 * em
  )
    return match;
}
function possible(b: TranslationBlock, word: Rect, em: number) {
  return (
    b.sourceDirection === "vertical" &&
    word.h > word.w &&
    em >= 11 &&
    em <= 54 &&
    word.w >= 2.2 * em &&
    word.w <= 5 * em
  );
}

/** When an automatic reading extends left of the type, a pair of sweat
 * drops or three radiating pen strokes can share its paper mask. Keep the
 * original pixels only if two independent columns account for the reading. */
export function preserveBalloonAccents(
  o: Parameters<typeof freshBalloon>[0],
  b: TranslationBlock,
  word: Rect,
  patch: Mask,
) {
  const seg = o.typographySegmentation,
    owner = o.sourceEraseConstraintsByBlock?.[b.id];
  const em = b.sourceFontFacePx ?? 0;
  if (!owner || !seg || !possible(b, word, em) || patch.data.length > 72000)
    return;
  const reading = b.sourceText.trim().normalize("NFKC");
  if (
    !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{5,20}[?!]{0,2}$/u.test(
      reading,
    )
  )
    return;
  const match = outsidePrint(o, word, owner, reading, em, seg);
  if (!match) return;
  const balloon = freshBalloon(o, b, word);
  if (!balloon) return;
  const count = reading.replace(/[?!]{2}$/u, "!").length;
  const keep = selected(
    { em, count, owner, balloon, print: match.print, patch },
    o,
  );
  if (!keep) return;
  patch.protectedAccents = trimWindowMask({ bounds: patch.bounds, data: keep });
  keep.forEach((v, i) => {
    if (v) patch.data[i] = 0;
  });
}
