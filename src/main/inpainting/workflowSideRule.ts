import type { MangaPage } from "../../shared/libraryTypes";
import type { PixelRect } from "./maskGeometry";
import { maskComponents } from "./rasterMasks";
import {
  contourArc,
  contourEnds,
  sampleContour,
  type Endpoint,
} from "./dialogueContourTrace";
import { measureWorkflowSideInk } from "./workflowSideInk";

type Crop = { bounds: PixelRect; gray: Uint8Array; edit: Uint8Array };
type Rail = { x: number; shade: number }[];

// A white keyline can thin one side of a straight panel rule. Require the
// same pen, including its anti-aliased shoulders, on both sides of the text.
function profile({ bounds: { w, h }, gray }: Crop, x: number) {
  const values = [];
  for (let y = 3; y < 10; y++)
    values.push(gray[y * w + x], gray[(h - y - 1) * w + x]);
  values.sort((a, b) => a - b);
  if (values[13] < 205 && values[13] - values[0] < 42) return values[7];
}

function rails(c: Crop) {
  const runs: Rail[] = [];
  let run: Rail = [];
  for (let x = 3; x < c.bounds.w - 3; x++) {
    const shade = profile(c, x);
    if (shade === undefined) run = [];
    else {
      if (!run.length) runs.push(run);
      run.push({ x, shade });
    }
  }
  return runs.filter(
    (r) =>
      r.length >= 3 &&
      r.length <= 7 &&
      r.filter((v) => v.shade < 30).length >= 2,
  );
}

function touchesInk(c: Crop, run: Rail, y: number) {
  const offset = y * c.bounds.w;
  for (let x = run[0].x - 2; x <= run[run.length - 1].x + 2; x++)
    if (c.edit[offset + x] && c.gray[offset + x] < 150) return true;
  return false;
}

function clippedRows(c: Crop, run: Rail) {
  const { w, h } = c.bounds;
  let first = -1,
    last = -1,
    overlap = 0,
    ink = false;
  for (let y = 3; y < h - 3; y++) {
    const i = y * w;
    if (run.some((p) => c.gray[i + p.x] < p.shade - 55)) return;
    if (!run.some((p) => c.gray[i + p.x] > p.shade + 68)) continue;
    if (last >= 0 && last + 1 !== y) return;
    if (first < 0) first = y;
    last = y;
    overlap += Number(run.some((p) => c.edit[i + p.x]));
    if (touchesInk(c, run, y)) ink = true;
  }
  const n = last - first + 1;
  if (n >= 2 && n <= Math.min(16, h * 0.22) && ink && overlap >= 0.55 * n)
    return { first, last };
}

function continuous(c: Crop, p: Rail[number]) {
  if (p.shade >= 30) return false;
  const { w, h } = c.bounds;
  for (let y = 3; y < h - 3; y++) if (c.gray[y * w + p.x] > 65) return false;
  return true;
}

/** Never extrapolate from a corner or through an empty gap. One dark
 * original column must continue through the entire narrowed section. */
export function interruptedSideRule(c: Crop) {
  if (c.bounds.h < 38) return;
  const matches = rails(c);
  if (matches.length !== 1) return;
  const run = matches[0];
  if (!run.some((p) => continuous(c, p))) return;
  const gap = clippedRows(c, run);
  if (!gap) return;
  return { run, ...gap };
}

type Cell = Parameters<typeof measureWorkflowSideInk>[0];
type Part = ReturnType<typeof maskComponents>[number];

function support(cell: Cell, p: Part) {
  const { x, y, w } = p.rect;
  let hits = 0;
  const clean = cell.instance.slice();
  for (let i = 0; i < p.data.length; i++) {
    if (!p.data[i]) continue;
    const j = (y + Math.floor(i / w)) * cell.bounds.w + x + (i % w);
    hits += clean[j];
    clean[j] = 0;
  }
  if (hits > 0.43 * p.area && hits < 0.61 * p.area) return clean;
}

function uncertain(cell: Cell, p: Part) {
  const { x, y, w, h } = p.rect,
    b = cell.bounds;
  return (
    x > 3 &&
    x + w < b.w - 3 &&
    y >= 8 &&
    y + h < b.h - 10 &&
    h >= 11 &&
    h < 0.43 * b.h &&
    h >= 1.7 * w &&
    p.area >= h &&
    p.area <= 3.2 * h
  );
}

function narrow(p: Endpoint) {
  return (
    p.length >= 10 &&
    p.noise < 0.06 &&
    p.width > 1.06 &&
    p.width < 3 &&
    Math.abs(p.dy) > 0.84
  );
}

function central(tips: Endpoint[], p: Part, b: PixelRect) {
  const { x, y, w, h } = p.rect;
  const selected = tips.filter(
    (t) =>
      t.x >= b.x + x - 1 &&
      t.x <= b.x + x + w &&
      t.y >= b.y + y &&
      t.y < b.y + y + h,
  );
  if (selected.length !== 2) return;
  const head = selected.find((t) => t.dy < 0),
    foot = selected.find((t) => t.dy > 0);
  if (
    !head ||
    !foot ||
    foot.y - head.y < h - 4 ||
    Math.abs(head.dx + foot.dx) > 0.08
  )
    return;
  return { head, foot };
}

function strokeMatch(head: Endpoint, p: Endpoint) {
  return (
    Math.abs(head.width - p.width) < 0.2 * head.width &&
    Math.abs(head.shade - p.shade) < 32
  );
}

function joinBelow(foot: Endpoint, tips: Endpoint[], side: PixelRect) {
  const links = [];
  for (const p of tips) {
    if (
      p.dy >= 0 ||
      p.y < foot.y + 6 ||
      p.y > side.y + side.h ||
      !strokeMatch(foot, p)
    )
      continue;
    const distance = Math.hypot(p.x - foot.x, p.y - foot.y);
    if (distance > 0.65 * side.h) continue;
    const arc = contourArc(foot, p, distance);
    if (arc) links.push(arc);
  }
  return links.length === 1 ? links[0] : undefined;
}

function contactRow(c: Cell, head: Endpoint, y: number) {
  const { bounds: b, gray } = c;
  const estimate = head.x + ((b.y + y - head.y) * head.dx) / head.dy;
  let n = 0;
  let sum = 0;
  for (let x = 0; x < b.w; x++) {
    const g = gray[y * b.w + x];
    if (g >= 175) continue;
    if (Math.abs(x + b.x - estimate) > 2.7) return;
    n++;
    sum += x + b.x;
  }
  if (n && n <= 4) return sum / n;
}

function joinAbove(c: Cell, head: Endpoint) {
  const { gray, bounds: b } = c;
  let y = 0;
  while (y < 9 && gray.subarray(y * b.w, (y + 1) * b.w).every((v) => v < 145))
    y++;
  if (y < 2 || y >= 9) return;
  const top = y;
  let x = 0;
  for (; y < top + 7; y++) {
    const cx = contactRow(c, head, y);
    if (cx === undefined) break;
    x = cx;
  }
  if (y - top < 2 || y - top >= 7) return;
  const dist = head.y - b.y - y + 1;
  if (dist < 4 || dist > Math.min(19, b.h * 0.28)) return;
  const length = Math.hypot(dist, head.x - x),
    dx = (head.x - x) / length,
    dy = dist / length;
  if (Math.abs(dx + head.dx) > 0.14) return;
  const start = { ...head, x, y: b.y + y - 1, dx, dy };
  return sampleContour(start, head, length, length / 3);
}

// At a panel edge a small tag may straddle the balloon, hiding its outline
// twice. A weakly claimed upright stroke is left out of the text only when
// both tips, the lower contour and the stub on a full rule match one pen.
export function interruptedSidePanel(
  c: Cell,
  page: MangaPage,
  source: Buffer,
  side: PixelRect,
) {
  const { gray, bounds: b } = c;
  if (!gray.subarray(0, 2 * b.w).every((v) => v < 145)) return;
  if (gray.filter((x) => x >= 239).length < 0.6 * gray.length) return;
  const parts = maskComponents(
    gray.map((v) => Number(v < 177)),
    b.w,
    b.h,
    10,
  );
  const candidates = parts.flatMap((p) => {
    const instance = uncertain(c, p) && support(c, p);
    return instance ? [{ p, instance }] : [];
  });
  if (candidates.length !== 1) return;
  const { p, instance } = candidates[0];
  const marks = measureWorkflowSideInk({ ...c, instance });
  if (!marks || marks.paper < 249) return;
  const tips = contourEnds(source, page, side, 26).filter(narrow);
  const middle = central(tips, p, b);
  if (!middle || !strokeMatch(middle.head, middle.foot)) return;
  const lower = joinBelow(middle.foot, tips, side),
    upper = joinAbove(c, middle.head);
  if (!upper || !lower) return;
  return admittedLinks(c, marks, upper, lower);
}

type Link = ReturnType<typeof sampleContour>;

// The detected reading must cross each gap. Pending artwork or unrelated
// ink in its path vetoes both bridges. The continuation may darken only
// white paper or a pixel that already belongs to the measured reading.
function clearPath(cell: Cell, edit: Uint8Array, arc: Link, scope: Uint8Array) {
  const {
    bounds: { x, y, w, h },
    gray,
  } = cell;
  let covered = 0;
  for (const [position, point] of arc.points.entries()) {
    const ix = Math.round(point.x) - x,
      iy = Math.round(point.y) - y;
    if (ix < 3 || iy < 3 || ix >= w - 3 || iy >= h - 3) return false;
    const k = iy * w + ix;
    if (
      Math.min(position, arc.points.length - 1 - position) >= 4 &&
      !edit[k] &&
      gray[k] < 205
    )
      return false;
    covered += edit[k];
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++) {
        const j = k + dy * w + dx;
        scope[j] |= Number(edit[j] || gray[j] >= 224);
      }
  }
  return covered >= 0.32 * arc.points.length;
}

function admittedLinks(
  c: Cell,
  marks: NonNullable<ReturnType<typeof measureWorkflowSideInk>>,
  upper: Link,
  lower: Link,
) {
  const scope = new Uint8Array(c.gray.length);
  if (
    !clearPath(c, marks.edit, upper, scope) ||
    !clearPath(c, marks.edit, lower, scope)
  )
    return;
  return { ...marks, scope, links: [upper, lower] };
}
