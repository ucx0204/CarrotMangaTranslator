import { isStandaloneEllipsis } from "./qwenBalloonEllipsis";
import type { RimReading } from "../../shared/pageWorkflowBlockMetadata";
import { rimWindow } from "../bubbleLayout/balloonRim";
import { neutralCrop } from "./neutralBitmap";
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
  printedPause: boolean,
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
  if (printedPause) dropPrintDust(other, gray, strokes, w);
  return { strokes, reserve: dilateBinaryMaskDisk(other, w, h, 1) };
}

// A single faint pixel between two confirmed stems can mask the
// antialiasing around it. A neighbouring mark or a dark pixel stays protected.
function dropPrintDust(
  other: Uint8Array,
  gray: Uint8Array,
  ink: Uint8Array,
  w: number,
) {
  for (let i = w + 4; i < other.length - w - 4; i++) {
    if (!other[i] || gray[i] < 140 || i % w < 4 || i % w >= w - 4) continue;
    if (!ink[i - 3] && !ink[i - 4]) continue;
    if (!ink[i + 3] && !ink[i + 4]) continue;
    const neighbors = [-w - 1, -w, 1 - w, -1, 1, w - 1, w, w + 1];
    if (!neighbors.some((dx) => other[i + dx])) other[i] = 0;
  }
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

// The OCR pair has already identified a terminal pause. Check all three
// dots against the native instance and their pitch along the printed axis.
// A tilted baseline can leave two of the dots only half inside the mask.
export function tiltedPause(parts: Part[]) {
  const [a, , c] = parts;
  const centerX = ({ rect: r }: Part) => r.x + r.w / 2;
  const centerY = ({ rect: r }: Part) => r.y + r.h / 2;
  const dx = centerX(c) - centerX(a),
    dy = centerY(c) - centerY(a),
    len = Math.hypot(dx, dy);
  if (dy < 6 || Math.abs(dx) > 0.42 * dy) return false;
  return isStandaloneEllipsis(
    parts.map((p) => {
      const x = centerX(p) - centerX(a),
        y = centerY(p) - centerY(a);
      return {
        ...p,
        rect: {
          ...p.rect,
          x: (x * dy - y * dx) / len - p.rect.w / 2,
          y: (x * dx + y * dy) / len - p.rect.h / 2,
        },
      };
    }),
  );
}

function withPrintedPause(cell: Cell, prefix: string | undefined) {
  if (!prefix || !/\.\.\.$/u.test(prefix.normalize("NFKC"))) return cell;
  const {
    gray,
    bounds: { w, h },
    instance,
  } = cell;
  const parts = maskComponents(
    gray.map((v) => Number(v < 145)),
    w,
    h,
    4,
  )
    .filter((p) => {
      const r = p.rect;
      return (
        r.y >= h * 0.62 &&
        r.y + r.h <= h - 3 &&
        r.x >= 3 &&
        r.x + r.w <= w - 3 &&
        Math.max(r.w, r.h) <= 0.2 * w &&
        supported(p, instance, w) >= 0.16 * p.area
      );
    })
    .sort((a, b) => a.rect.y - b.rect.y);
  if (
    parts.length !== 3 ||
    !tiltedPause(parts) ||
    !parts.some((p) => supported(p, instance, w) >= 0.6 * p.area)
  )
    return cell;
  const complete = instance.slice();
  for (const p of parts) mergeMaskIntoPage(complete, w, p.rect, p.data);
  return { ...cell, instance: complete };
}

export function measureWorkflowSideInk(cell: Cell, prefix?: string) {
  const paper = field(cell);
  if (paper === undefined) return;
  const measured = paper >= 249 ? withPrintedPause(cell, prefix) : cell;
  const marks = isolatedInk(measured, paper, measured !== cell);
  if (!marks) return;
  const { strokes, reserve } = marks;
  const edit = repairMask(cell, strokes, reserve, paper);
  if (edit) return { strokes, edit, paper };
}
// A weak detector query has no reliable instance mask, in particular on
// sparse runners. Only complete, separate glyph-sized pieces on white paper
// may seed a reading. Reject the arc and anything joining the crop boundary.
function rimInstance(gray: Uint8Array, w: number, h: number) {
  const scale = w - 6;
  const parts = maskComponents(
    gray.map((n) => Number(n < 177)),
    w,
    h,
    1,
  ).filter(
    ({ area, rect: r }) =>
      r.x >= 3 &&
      r.x + r.w <= w - 3 &&
      r.y >= 3 &&
      r.y + r.h <= h - 3 &&
      r.w >= 0.28 * scale &&
      r.w <= 0.96 * scale &&
      r.h >= 0.16 * scale &&
      r.h <= 1.25 * scale &&
      area > 0.023 * scale * scale,
  );
  if (parts.length < 2 || parts.length > 8) return;
  const instance = new Uint8Array(w * h);
  for (const part of parts)
    mergeMaskIntoPage(instance, w, part.rect, part.data);
  return instance;
}

function whiteRim(
  c: Cell,
  marks: NonNullable<ReturnType<typeof measureWorkflowSideInk>>,
) {
  if (marks.paper < 235) return false;
  let count = 0,
    white = 0;
  for (let i = 0; i < c.gray.length; i++) {
    if (!marks.edit[i] || marks.strokes[i]) continue;
    count++;
    if (c.gray[i] >= 249) white++;
  }
  // The background outside a balloon can be black. Only the *inside*
  // of the narrow halo is allowed to establish the replacement colour.
  return count >= 65 && white >= 0.55 * count;
}

function insidePage({ x, y, w, h }: PixelRect, width: number, height: number) {
  return (
    [x, y, w, h].every(Number.isSafeInteger) &&
    x >= 3 &&
    y >= 3 &&
    x + w + 3 <= width &&
    y + h + 3 <= height &&
    w >= 12 &&
    h >= w &&
    w * h <= 32768
  );
}

export function measureRimReading(
  bitmap: Uint8Array,
  width: number,
  height: number,
  rim: RimReading,
) {
  const side = rimWindow(rim.box);
  if (bitmap.length !== width * height * 4 || !insidePage(side, width, height))
    return;
  const { x, y, w, h } = side;
  const bounds = { x: x - 3, y: y - 3, w: w + 6, h: h + 6 };
  const gray = neutralCrop({ bitmap, width }, bounds);
  if (!gray) return;
  const instance = rimInstance(gray, bounds.w, bounds.h);
  if (!instance) return;
  const cell = { instance, bounds, gray };
  const marks = measureWorkflowSideInk(cell);
  if (marks && whiteRim(cell, marks))
    return { gray, side, bounds, ...marks, paper: 255 };
}
