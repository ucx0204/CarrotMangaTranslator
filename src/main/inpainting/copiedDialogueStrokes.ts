import { tryCopiedStrokes } from "../runtimeSupport/nativeWorkflowPrint";
import { registeredDialoguePrint } from "./dialoguePause";
import { readWindowMaskPixel as read } from "./koharuTypographyMask";
import {
  bboxToPixelRect,
  pointInRect,
  unionRects,
  type PixelRect as Rect,
} from "./maskGeometry";
import { maskComponents } from "./rasterMasks";
import { distanceToMask } from "./pageMaskComposite";
import { translatedQwenPage } from "./qwenAutomaticDialogue";
import {
  contourEnds,
  sampleContour,
  rasterContour,
  type Endpoint,
} from "./dialogueContourTrace";

type Input = Parameters<typeof registeredDialoguePrint>[0];
type Part = ReturnType<typeof maskComponents>[number];
type Field = NonNullable<ReturnType<typeof registeredDialoguePrint>> & {
  em: number;
  pageMask: Uint8Array;
};
function offset(f: Field, i: number) {
  const { bounds: r } = f;
  return (
    (r.y + Math.floor(i / r.w)) * f.input.edit.page.width + r.x + (i % r.w)
  );
}
function measure(f: Field, p: Part) {
  const {
    bounds: r,
    gray,
    print,
    owner,
    input: { result },
  } = f;
  let native = 0,
    kept = 0,
    gone = 0;
  const indices: number[] = [];
  for (let j = 0; j < p.data.length; j++) {
    if (!p.data[j]) continue;
    const x = p.rect.x + (j % p.rect.w),
      y = p.rect.y + Math.floor(j / p.rect.w),
      i = y * r.w + x;
    const at = offset(f, i);
    if (!read(owner, r.x + x, r.y + y) || !f.pageMask[at]) return;
    native += read(print, r.x + x, r.y + y);
    const g = result[4 * at + 1];
    kept += Number(g < 205 && Math.abs(gray[i] - g) < 110);
    gone += Number(g > 238);
    indices.push(i);
  }
  if (native < 0.79 * p.area) return;
  return {
    rect: p.rect,
    keep: kept >= 0.62 * p.area,
    erased: gone >= 0.84 * p.area,
    indices,
  };
}
type Stroke = NonNullable<ReturnType<typeof measure>>;
const cx = (r: Rect) => r.x + r.w * 0.5,
  cy = (r: Rect) => r.y + r.h * 0.5;
function sameLine(above: boolean, cell: Rect, em: number, strokes: Stroke[]) {
  return strokes.some(({ erased, rect: r, indices }) => {
    const delta = (cy(cell) - cy(r)) * (above ? 1 : -1);
    return (
      erased &&
      indices.length >= 0.042 * em * em &&
      Math.abs(cx(cell) - cx(r)) < 0.45 * em &&
      delta > 0.58 * em &&
      delta < 1.42 * em
    );
  });
}
const printThreshold = 196;
// A detached glyph requires several separate pieces of original print,
// and the adjacent characters on its writing axis must both be gone.
function group(f: Field) {
  const { bounds: r, em } = f;
  const paper = f.gray.map((v) => Number(v < printThreshold));
  const strokes = maskComponents(paper, r.w, r.h, 6)
    .filter((p) => Math.max(p.rect.w, p.rect.h) < 1.06 * em)
    .map((p) => measure(f, p))
    .filter((p) => p !== undefined);
  const copied = strokes.filter((s) => s.keep);
  if (copied.length < 2 || copied.length > 5) return;
  const local = copied.map((s) => s.rect).reduce(unionRects);
  if (
    Math.min(local.w, local.h) < 0.4 * em ||
    Math.max(local.w, local.h) > 0.92 * em
  )
    return;
  if (
    !sameLine(true, local, em, strokes) ||
    !sameLine(false, local, em, strokes)
  )
    return;
  const cell = { ...local, x: r.x + local.x, y: r.y + local.y };
  const print = new Uint8Array(paper.length);
  for (const part of copied) for (const i of part.indices) print[i] = 1;
  return { cell, print };
}
function stable(p: Endpoint, after: Endpoint[]) {
  return after.some(
    (q) =>
      Math.hypot(q.x - p.x, q.y - p.y) < 2.5 &&
      q.dx * p.dx + q.dy * p.dy > 0.91,
  );
}
// A tiny unprinted fragment of the drawing between both tips must
// independently agree with the proposed curve on the original and result.
function witnessed(f: Field, arc: ReturnType<typeof sampleContour>) {
  const hits = new Set<number>();
  let retained = false;
  const {
    input: { result },
    bounds: r,
  } = f;
  for (const point of arc.points.slice(3, -3)) {
    const x = Math.round(point.x),
      y = Math.round(point.y);
    if (!pointInRect({ x, y }, f.word)) return false;
    const i = (y - r.y) * r.w + x - r.x;
    if (!read(f.print, x, y) && f.gray[i] < 205) {
      hits.add(i);
      if (result[4 * offset(f, i) + 1] < 221) retained = true;
    }
  }
  return hits.size >= 2 && retained;
}
function bridge(f: Field, p: Endpoint, q: Endpoint, cell: Rect) {
  const dx = q.x - p.x,
    dy = q.y - p.y,
    d = Math.hypot(dx, dy);
  if (d < 0.52 * f.em || d > 1.25 * f.em || Math.abs(p.width - q.width) > 0.65)
    return;
  if (
    Math.hypot(cx(cell) - (p.x + q.x) / 2, cy(cell) - (p.y + q.y) / 2) >
    0.55 * f.em
  )
    return;
  const first = (dx * p.dx + dy * p.dy) / d,
    last = -(dx * q.dx + dy * q.dy) / d;
  if (Math.min(first, last) < 0.57 || first + last < 1.57) return;
  const arc = sampleContour(p, q, d, d * 0.23);
  if (witnessed(f, arc)) return arc;
}
function crossing(f: Field, cell: Rect) {
  const { page, working } = f.input.edit;
  const ends = (image: Buffer) => contourEnds(image, page, cell, f.em, "local");
  const later = ends(f.input.result);
  const anchors = ends(working.bitmap).filter(
    (p) => p.width < 2.8 && stable(p, later),
  );
  if (anchors.length > 12) return;
  let pair;
  for (let i = 0; i < anchors.length; i++)
    for (let j = i + 1; j < anchors.length; j++) {
      const arc = bridge(f, anchors[i], anchors[j], cell);
      if (!arc) continue;
      if (pair) return;
      pair = arc;
    }
  return pair;
}
function permitted(f: Field, index: number) {
  const {
    page: { width },
  } = f.input.edit;
  const x = index % width,
    y = Math.floor(index / width),
    p = index * 4,
    result = f.input.result;
  return (
    f.pageMask[index] &&
    read(f.owner, x, y) &&
    pointInRect({ x, y }, f.word) &&
    result[p + 3] === 255 &&
    Math.abs(result[p + 1] - result[p]) <= 8 &&
    Math.abs(result[p + 1] - result[p + 2]) <= 8
  );
}
function trace(f: Field, print: Uint8Array) {
  const { w, h } = f.bounds,
    near = distanceToMask(print, w, h),
    edge = distanceToMask(
      f.gray.map((v, i) => Number(!print[i] && v < printThreshold)),
      w,
      h,
    );
  const writes = new Map<number, number>();
  let n = 0,
    white = 0,
    original = 0;
  for (let i = 0; i < print.length; i++) {
    if (near[i] > 3 || edge[i] - near[i] < 1) continue;
    const at = offset(f, i);
    if (!permitted(f, at)) return;
    const tone = f.input.result[4 * at + 1];
    if (near[i] > 1.5) {
      n++;
      white += Number(tone >= 232);
      original += Number(f.gray[i] >= 232);
    }
    if (near[i] <= 2.25 && tone < 250) writes.set(at, 255);
  }
  if (n >= 12 && white > 0.68 * n && original > 0.8 * n) return writes;
}
function finish(f: Field) {
  const native = tryCopiedStrokes(f);
  const glyph = native === undefined ? group(f) : native;
  if (!glyph) return;
  const arc = crossing(f, glyph.cell);
  if (!arc) return;
  const writes = trace(f, glyph.print);
  if (!writes) return;
  const { page, options, working } = f.input.edit,
    result = f.input.result;
  if (
    !translatedQwenPage(
      {
        ...options,
        page,
        width: page.width,
        height: page.height,
        bitmap: working.bitmap,
      },
      bboxToPixelRect,
    )
  )
    return;
  let valid = true;
  rasterContour(page, arc, (i, v) => {
    if (!permitted(f, i)) valid = false;
    const level = Math.round(Math.min(writes.get(i) ?? result[i * 4 + 1], v));
    writes.set(i, level);
  });
  if (valid)
    for (const [index, tone] of writes)
      result.fill(tone, 4 * index, 4 * index + 3);
}
export function finishCopiedDialogueStrokes(
  input: Input,
  pageMask: Uint8Array,
) {
  const { block } = input,
    em = block.sourceFontFacePx ?? 0;
  if (
    em < 12 ||
    em > 42 ||
    block.sourceDirection !== "vertical" ||
    block.sourceText.length < 5 ||
    !/[ぁ-ゖァ-ヺ]/u.test(block.sourceText)
  )
    return;
  const registered = registeredDialoguePrint(input);
  if (registered) finish({ ...registered, em, pageMask });
}
