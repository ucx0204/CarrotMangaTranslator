import type { PNG } from "pngjs";
import {
  titleIslands,
  type TitleIsland,
} from "./ideogramLetteringNumeralShape";
import { letteringReferenceFrame } from "./ideogramLetteringTitleEvidence";
import {
  soundExtent,
  soundClusters,
  splitRun,
  type SoundPoint,
} from "./ideogramLetteringSoundClusters";
import type { SoundCell } from "./ideogramLetteringSoundLayout";
import type { BBox } from "../../shared/textTypes";

type Size = { width: number; height: number };
type Dot = SoundPoint & { size: number };
type Trail = { a: Dot; b: Dot; c: Dot; span: number };

function lineOfTravel(boxes: BBox[], vertical: boolean, pace: number) {
  let last = -Infinity;
  for (const b of boxes) {
    const center = vertical ? b.y + b.h / 2 : b.x + b.w / 2;
    if (center < last + pace * 0.28) return false;
    last = center;
  }
  return true;
}
export function soundFrames(
  src: Size,
  points: SoundPoint[],
  count: number,
  vertical: boolean,
) {
  const extent = soundExtent(points, 0.012);
  if (extent.w < src.width * 0.28 || extent.h < src.height * 0.215) return;
  if (count === 1) return [extent];
  const cuts = soundClusters(points, count, vertical, src);
  const pace = (vertical ? extent.h : extent.w) / count;
  if (cuts && lineOfTravel(cuts, vertical, pace)) return cuts;
  // A gap down the middle of two long stems can look like separate
  // columns. Try cuts along the run before discarding the measured pen.
  if (points.length < 22 * count) return;
  const groups = splitRun(points, vertical ? "y" : "x", count, src);
  if (groups.some((g) => g.length < (0.22 * points.length) / count)) return;
  const along = groups.map((g) => soundExtent(g, 0.08));
  if (lineOfTravel(along, vertical, pace)) return along;
}

export function motionBeats(
  src: Size,
  points: SoundPoint[],
  text: string,
  vertical: boolean,
) {
  const boxes = soundFrames(src, points, text.length, vertical);
  if (!boxes || vertical) return boxes;
  return sustainedSound(src, points, text, boxes);
}

function cleared(part: TitleIsland, image: PNG, clean: PNG) {
  let n = 0;
  for (const i of part.indices) {
    const k = i * 4 + 1;
    if (clean.data[k] - image.data[k] > 34) n++;
  }
  return n > part.indices.length * 0.19;
}
function dot(part: TitleIsland, frame: BBox, src: PNG, clean: PNG) {
  const r = Math.max(part.w, part.h),
    d = Math.min(part.w, part.h);
  const unit = Math.min(frame.w, frame.h);
  if (d < 3 || d < r * 0.43 || r < unit * 0.017 || r > unit * 0.214) return;
  if (part.indices.length < part.w * part.h * 0.41) return;
  const x = (part.x + part.w / 2 - frame.x) / frame.w;
  const y = (part.y + part.h / 2 - frame.y) / frame.h;
  if (x < 0 || y < 0 || x > 1 || y > 1 || Math.max(x, y) < 0.5) return;
  if (cleared(part, src, clean))
    return { x: x * src.width, y: y * src.height, size: Math.sqrt(r * d) };
}
function candidates(src: PNG, clean: PNG, frame: BBox) {
  const { width, height, data } = src;
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++)
    if (data[i * 4 + 1] < 132) mask[i] = 255;
  const dots: Dot[] = [];
  const min = Math.min(frame.w, frame.h) ** 2 * 0.00027;
  for (const part of titleIslands(mask, width, min)) {
    const d = dot(part, frame, src, clean);
    if (d) dots.push(d);
    if (dots.length > 24) return [];
  }
  return dots;
}
function regularlySpaced({ a, b, c, span }: Trail) {
  const delta = Math.hypot(b.x - (a.x + c.x) / 2, b.y - (a.y + c.y) / 2);
  const min = Math.min(a.size, b.size, c.size),
    max = Math.max(a.size, b.size, c.size);
  return (
    delta <= span * 0.165 &&
    min >= max * 0.52 &&
    max <= span * 0.46 &&
    min >= span * 0.088
  );
}
function rightOrDown(a: Dot, c: Dot, src: Size, unit: number) {
  const dx = c.x - a.x,
    dy = c.y - a.y,
    span = Math.hypot(dx, dy);
  if ((Math.abs(dy) > Math.abs(dx) ? dy : dx) <= 0) return;
  if (span < unit * 0.09 || span > unit * 0.76) return;
  if (c.x >= src.width * 0.72 || c.y >= src.height * 0.72) return span;
}

// A screen tone can also contain evenly spaced dots. Require one unambiguous
// terminal triplet, with evidence of erasure in every island.
function triplet(dots: Dot[], src: Size, unit: number) {
  let match: Trail | undefined;
  for (const a of dots)
    for (const c of dots) {
      const span = rightOrDown(a, c, src, unit);
      if (!span) continue;
      const mid = dots.filter((b) => regularlySpaced({ a, b, c, span }));
      if (!mid.length) continue;
      if (match || mid.length !== 1) return;
      match = { a, b: mid[0], c, span };
    }
  return match;
}

// Measure the body *without* the punctuation. A horizontal ellipsis at
// the foot of an oblique vertical word can otherwise tip it onto its side.
function downwards(points: SoundPoint[], src: Size) {
  if (src.height > src.width * 1.14) return true;
  const box = soundExtent(points, 0.04);
  if (box.h < box.w * 0.84) return false;
  let x = 0,
    y = 0,
    xx = 0,
    yy = 0,
    xy = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
    xx += p.x * p.x;
    yy += p.y * p.y;
    xy += p.x * p.y;
  }
  const n = points.length;
  const angle =
    Math.atan2(2 * (xy - (x * y) / n), xx - yy + (y * y - x * x) / n) / 2;
  return Math.abs(angle) > 0.7;
}
export function anchoredBeats(
  points: SoundPoint[],
  src: Size,
  vertical: boolean,
  cells: SoundCell[],
) {
  // A crop through a panel border can leave a long line in the difference
  // mask. Keep the established syllable positions if that edge would pull
  // the run sideways, but let the terminal dots keep their own bearing.
  const { x, y, w, h } = soundExtent(points);
  const cross = vertical
    ? Math.min(x, src.width - x - w) / src.width
    : Math.min(y, src.height - y - h) / src.height;
  if (cross > 0.018) return;
  return cells.slice(0, -1).map(({ x, y, w, h, angle = 0 }) => ({
    x: x + w / 2,
    y: y + h / 2,
    w,
    h,
    angle,
  }));
}
export function measureSoundTrail(
  src: PNG,
  clean: PNG,
  target: Size,
  text: string,
  original: string,
  ink: SoundPoint[],
) {
  if (
    !/^[가-힣]{1,5}[…⋯]$/u.test(text) ||
    !/(?:\.{3}|[·・]{3}|⋯)$/u.test(original.normalize("NFKC").trim())
  )
    return;
  const frame = letteringReferenceFrame(src, target);
  const dots = candidates(src, clean, frame);
  const tail = triplet(dots, src, Math.min(frame.w, frame.h));
  if (!tail) return;
  const { a, b, c, span } = tail;
  const points = ink.filter(
    (p) =>
      ![a, b, c].some((d) => Math.hypot(p.x - d.x, p.y - d.y) < d.size * 1.2),
  );
  if (points.length < 22 * (text.length - 1)) return;
  const vertical = downwards(points, src);
  const h = (a.size + b.size + c.size) / 3;
  const mark = {
    x: (a.x + c.x) / 2,
    y: (a.y + c.y) / 2,
    w: span + h,
    h,
    angle: Math.atan2(c.y - a.y, c.x - a.x),
  };
  return { points, vertical, mark };
}

function longDash(src: Size, bar: BBox, count: number) {
  return (
    count >= 2 &&
    src.width >= src.height * 1.8 &&
    bar.w >= (src.width / count) * 0.82 &&
    bar.h <= Math.min(src.height * 0.15, bar.w * 0.17) &&
    bar.x >= src.width * 0.42
  );
}

// A detached closing kana, or a few speed lines uncovered with the dash,
// can make its bounding box tall. Require an actual thin stroke across
// the full run before borrowing any extra room for final punctuation.
function continuousDash(
  src: Size,
  bar: BBox,
  count: number,
  points: SoundPoint[],
) {
  if (bar.h > src.height * 0.36 || !longDash(src, { ...bar, h: 0 }, count))
    return;
  const clipped = points.filter(
    ({ x, y }) =>
      x >= bar.x && x <= bar.x + bar.w && y >= bar.y && y <= bar.y + bar.h,
  );
  if (clipped.length < 48) return;
  const core = soundExtent(clipped, 0.115);
  const line = { ...bar, y: core.y, h: core.h };
  if (!longDash(src, line, count) || core.w < 0.55 * bar.w) return;
  const bins = new Uint16Array(12);
  const margin = Math.max(1, core.h * 0.35);
  for (const { x, y } of clipped) {
    if (y < core.y - margin || y > core.y + core.h + margin) continue;
    bins[Math.min(11, Math.floor(((x - bar.x) * 12) / bar.w))]++;
  }
  if (bins.filter((n) => n >= 2).length >= 11) return line;
}

function terminalStroke(
  src: Size,
  boxes: BBox[],
  points: SoundPoint[],
  punctuation: boolean,
) {
  const last = boxes.at(-1);
  if (!last) return;
  if (longDash(src, last, boxes.length)) return last;
  if (punctuation) return continuousDash(src, last, boxes.length, points);
}

// A long horizontal stroke at the end of the original often stands for
// a sustained vowel. Fitting the last Hangul syllable to its thickness
// flattens the strokes and can put a final ! in the middle of that line.
// Recount the preceding beats and reserve the end of the mark for punctuation.
export function sustainedSound(
  src: Size,
  points: SoundPoint[],
  text: string,
  boxes: BBox[],
) {
  const count = boxes.length;
  const punctuation = /[!?]$/u.test(text);
  const bar = terminalStroke(src, boxes, points, punctuation);
  if (!bar) return boxes;
  const n = count - (punctuation ? 2 : 1);
  if (!n) return boxes;
  const body = points.filter((p) => p.x < bar.x - bar.w * 0.09);
  if (body.length < 22 * n) return boxes;
  const beats = soundFrames(src, body, n, false);
  if (!beats) return boxes;
  const band = soundExtent(body, 0.035);
  const cy = bar.y + bar.h / 2;
  if (cy < band.y || cy > band.y + band.h || band.h < bar.h * 3) return boxes;
  const height = band.h * 0.8;
  const center = (band.y + band.h / 2 + cy) / 2;
  const w = bar.w * (punctuation ? 0.66 : 1);
  const end = { x: bar.x, y: center - height / 2, w, h: height };
  if (!punctuation) return [...beats, end];
  const last = {
    x: bar.x + bar.w * 0.83,
    y: center - height * 0.42,
    w: bar.w * 0.17,
    h: height * 0.78,
  };
  return [...beats, end, last];
}
