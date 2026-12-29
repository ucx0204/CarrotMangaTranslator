import { maskBoundsInRect } from "./imageRaster";
import { mergeMaskIntoPage, type PixelRect } from "./maskGeometry";
import { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import { maskComponents } from "./rasterMasks";

type Part = ReturnType<typeof maskComponents>[number];
type Cell = { instance: Uint8Array; gray: Uint8Array; bounds: PixelRect };

function field({ gray, instance }: Cell) {
  const samples = gray.filter((_, i) => !instance[i]).sort();
  if (samples.length < 0.42 * gray.length) return;
  const paper = samples[samples.length >> 1];
  if (paper < 224 && paper > 48) return;
  const near = samples.filter((v) => Math.abs(v - paper) <= 12);
  if (near.length < 0.55 * samples.length) return;
  return paper;
}

function supported(part: Part, mask: Uint8Array, w: number) {
  const r = part.rect;
  let count = 0;
  for (let j = 0; j < part.data.length; j++) {
    const i = (r.y + Math.floor(j / r.w)) * w + r.x + (j % r.w);
    if (part.data[j] && mask[i]) count++;
  }
  return count;
}

function open(r: PixelRect, w: number, h: number) {
  return r.x === 0 || r.y === 0 || r.x + r.w === w || r.y + r.h === h;
}

function isolatedInk(
  { instance, gray, bounds: { w, h } }: Cell,
  paper: number,
) {
  const polarity = paper < 128 ? -1 : 1;
  const marks = gray.map((v) => Number((paper - v) * polarity > 78));
  const strokes = new Uint8Array(marks.length);
  let lost = 0,
    hits = 0;
  for (const part of maskComponents(marks, w, h, 1)) {
    const count = supported(part, instance, w);
    if (!count) continue;
    if (open(part.rect, w, h) || count < 0.61 * part.area) {
      lost += count;
      continue;
    }
    mergeMaskIntoPage(strokes, w, part.rect, part.data);
    hits += count;
  }
  const n = instance.reduce((a, v) => a + v, 0);
  if (hits < Math.max(40, n * 0.25) || lost > hits * 0.025) return;
  const span = maskBoundsInRect(strokes, w, { x: 0, y: 0, w, h });
  if (!span || span.h < 0.53 * h || span.w < 0.39 * w) return;
  const other = marks.map((v, i) => Number(v && !strokes[i]));
  return { strokes, reserve: dilateBinaryMaskDisk(other, w, h, 1) };
}

// A light outline on black paper often encloses black letters. Only include
// their interior when it cannot reach the outer edge of the crop.
function enclosed(strokes: Uint8Array, w: number, h: number) {
  const inverse = strokes.map((v) => 1 - v);
  for (const { rect, data } of maskComponents(inverse, w, h, 1)) {
    if (!open(rect, w, h)) mergeMaskIntoPage(strokes, w, rect, data);
  }
}

function insideSide(i: number, w: number, h: number) {
  const x = i % w,
    y = Math.floor(i / w);
  return x >= 3 && y >= 3 && x < w - 3 && y < h - 3;
}

function repairMask(
  cell: Cell,
  strokes: Uint8Array,
  reserve: Uint8Array,
  paper: number,
) {
  const {
    gray,
    bounds: { w, h },
  } = cell;
  const fill = strokes.slice();
  if (paper < 128) enclosed(fill, w, h);
  const edit = dilateBinaryMaskDisk(fill, w, h, 3);
  let ring = 0,
    near = 0;
  for (let i = 0; i < edit.length; i++) {
    if (!edit[i]) continue;
    if (reserve[i] || !insideSide(i, w, h)) {
      if (fill[i]) return;
      edit[i] = 0;
      continue;
    }
    if (fill[i]) continue;
    ring++;
    if (Math.abs(gray[i] - paper) <= 18) near++;
  }
  if (ring >= 65 && near >= 0.6 * ring) return edit;
}

export function measureWorkflowSideInk(cell: Cell) {
  const paper = field(cell);
  if (paper === undefined) return;
  const marks = isolatedInk(cell, paper);
  if (!marks) return;
  const { strokes, reserve } = marks;
  const edit = repairMask(cell, strokes, reserve, paper);
  if (edit) return { strokes, edit, paper };
}
