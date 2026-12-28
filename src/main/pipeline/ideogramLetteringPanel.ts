import type { PNG } from "pngjs";
import type { TranslationBlock } from "../../shared/textTypes";
import type { PenBox } from "./ideogramLetteringPen";
import { crowding, measureSoundRun } from "./ideogramLetteringBrushSpacing";
import {
  difference,
  toneAt,
  type InkFrame,
  type InkSample,
} from "./ideogramLetteringEdges";
import {
  measureLetteringPalette,
  type LetteringPalette,
} from "./ideogramLetteringPalette";
import { measureLetteringEffects } from "./ideogramLetteringEffects";
import { contain, type LetteringLayout } from "./ideogramLetteringPlacement";
import {
  automaticPunctuation,
  pointSequence,
  splitPointTemplate,
} from "./ideogramLetteringPunctuation";

// A horizontal strip of paper between two continuous black rules is
// strong evidence that the lower speech belongs to a different panel.
function bands(source: PNG, f: InkFrame) {
  const rows = new Int8Array(f.h);
  for (let y = 0; y < f.h; y++) {
    let dark = 0,
      light = 0;
    for (let x = 0; x < f.w; x++) {
      const tone = toneAt(source.data, (y + f.y) * source.width + f.x + x);
      if (difference(tone, 0) < 72) dark++;
      if (difference(tone, 0xffffff) < 51) light++;
    }
    if (dark > f.w * 0.7) rows[y] = -1;
    if (light > f.w * 0.75) rows[y] = 1;
  }
  return rows;
}
function gutter(rows: Int8Array) {
  let top = -1,
    ended = 0,
    white = 0;
  for (let i = Math.floor(rows.length * 0.32); i < rows.length * 0.8; i++) {
    if (rows[i] === 1) white++;
    if (rows[i] !== -1 || rows[i + 1] !== -1) continue;
    if (
      top >= 0 &&
      white >= Math.max(3, (i - ended) * 0.6) &&
      i - ended < 0.12 * rows.length
    )
      return { top, from: ended, until: i };
    top = i;
    while (rows[i] === -1) i++;
    ended = i;
    white = Number(rows[i] === 1);
  }
}
// Two unrelated captions may also be separated by a gutter. Require a
// broad ink stroke to pass through its light interior.
function crosses(
  source: PNG,
  p: LetteringPalette,
  from: number,
  until: number,
) {
  const f = p.frame;
  let run = 0;
  for (let x = f.x; x < f.x + f.w; x++) {
    let ink = 0;
    for (let y = from; y < until; y++) {
      const tone = toneAt(source.data, (y + f.y) * source.width + x);
      if (difference(tone, 0) < 72) ink++;
    }
    run = ink >= (until - from) * 0.7 ? run + 1 : 0;
    if (run >= Math.max(4, p.inks[0].width * 0.5)) return true;
  }
  return false;
}
function crossedGutter(source: PNG, p: LetteringPalette) {
  if (p.inks.length !== 1 || p.inks[0].hue !== -2 || p.interior) return;
  const gap = gutter(bands(source, p.frame));
  if (gap && crosses(source, p, gap.from, gap.until)) return gap;
}

type Scene = {
  block: TranslationBlock;
  source: PNG;
  palette?: LetteringPalette | null;
};
export function punctuationPanel(
  { block, source, palette }: Scene,
  guardTop: number,
) {
  if (
    guardTop < source.height * 0.4 ||
    source.width < source.height * 1.3 ||
    !automaticPunctuation(block)
  )
    return;
  const p = palette === undefined ? measureLetteringPalette(source) : palette;
  const gap = p && crossedGutter(source, p);
  if (!p || !gap) return;
  const bottom = Math.floor((gap.top * source.height) / p.frame.h);
  if (bottom <= guardTop) return bottom;
}

function footprint(p: LetteringPalette, bottom: number) {
  const {
    frame: f,
    inks: [ink],
  } = p;
  const cut = f.y + bottom;
  const strokes = p.samples.filter((q) => q.width >= 0.5 * ink.width);
  const before = strokes.filter((q) => q.y < cut - ink.width);
  const after = strokes.filter((q) => q.y > cut + ink.width);
  if (before.length < Math.max(32, strokes.length * 0.3) || after.length < 24)
    return;
  const head = measureSoundRun(before, ink.width);
  const tail = measureSoundRun(after, ink.width);
  if (
    head.weight <= tail.weight ||
    head.w < 0.32 * f.w ||
    head.h < 0.4 * bottom ||
    tail.x <= head.x
  )
    return;
  return { head, tail };
}
const clamp = (value: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, value));
export function upperPanelTemplate(
  src: PNG,
  p: LetteringPalette,
  scale: { x: number; y: number },
  layout: LetteringLayout,
  columns: Uint32Array,
  box: InkFrame,
  edge: number,
) {
  const sequence = pointSequence(layout, box, columns, true);
  const f = p.frame;
  if (
    !sequence ||
    Math.round(f.h * scale.y) !== src.height ||
    Math.round(f.w * scale.x) !== src.width
  )
    return;
  const bottom = edge / scale.y;
  const pair = footprint(p, bottom);
  if (!pair) return;
  const { head, tail } = pair;
  const { width, mixed } = sequence;
  const slope = Math.atan2(tail.y - head.y, tail.x - head.x);
  const angle = Math.min(slope, ((mixed ? 12 : 24) * Math.PI) / 180);
  const unit = Math.min(scale.x, scale.y);
  const { rim, blur } = measureLetteringEffects(src, p, unit);
  const pad = Math.max(
    p.inks[0].width * 0.9,
    f.h * 0.04,
    (rim + blur + 2) / unit,
  );
  const height = mixed ? head.h : Math.min(p.inks[0].width * 4, head.h * 0.24);
  const room = {
    x: 0,
    y: 0,
    w: Math.min(f.w - 2 * pad, head.w * 1.1),
    h: bottom - 2 * pad,
  };
  const size = { width: (height * width) / box.h, height };
  const cell = contain(room, 0, 0, angle, size, box, 0.5);
  if (cell.height < Math.max(10, box.h * 0.55)) return;
  cell.x = clamp(head.x - f.x, pad + cell.ex, f.w - pad - cell.ex) - f.w / 2;
  cell.y = clamp(head.y - f.y, pad + cell.ey, bottom - pad - cell.ey) - f.h / 2;
  return splitPointTemplate(cell, sequence);
}

// An isolated, outlined glyph on a black field can sit beside screen
// tone. Require a mostly black field with little halftone texture.
function darkField(source: PNG, box: PenBox) {
  let dark = 0,
    mid = 0,
    n = 0;
  for (let y = Math.ceil(box.y - box.h / 2); y < box.y + box.h / 2; y++)
    for (let x = Math.ceil(box.x - box.w / 2); x < box.x + box.w / 2; x++) {
      const tone = toneAt(source.data, y * source.width + x);
      if (difference(tone, 0) < 72) dark++;
      else if (difference(tone, 0xffffff) >= 51) mid++;
      n++;
    }
  return dark > n * 0.6 && mid < n * 0.2;
}
type Scale = { x: number; y: number };
function whiteContour(s: InkSample, stroke: number) {
  return (
    s.width >= stroke / 2 &&
    difference(s.flank, 0xffffff) < 51 &&
    difference(s.opposite, 0xffffff) < 51
  );
}
export function outlinedTail(
  source: PNG,
  p: LetteringPalette,
  scale: Scale,
  tail: PenBox,
  lower: number,
) {
  const f = p.frame,
    stroke = p.inks[0].width;
  const box = {
    x: f.x + tail.x / scale.x,
    y: f.y + tail.y / scale.y,
    w: tail.w / scale.x,
    h: tail.h / scale.y,
  };
  if (
    box.w < stroke * 3 ||
    box.y - box.h / 2 < lower ||
    !darkField(source, box)
  )
    return;
  const samples = p.samples.filter(
    (s) =>
      Math.abs(s.x - box.x) <= box.w / 2 &&
      s.y > lower &&
      whiteContour(s, stroke),
  );
  if (samples.length < 24) return;
  const group = measureSoundRun(samples, stroke);
  if (group.w < box.w / 2 || group.h < box.h) return;
  const w = box.w - stroke / 2,
    h = Math.min(box.h + stroke, group.h);
  const pad = stroke * 0.75;
  const x = Math.min(f.w - w / 2 - pad, box.x - f.x + pad);
  if (group.y - h / 2 < lower || group.y + h / 2 > f.y + f.h - stroke) return;
  if (x < box.x - f.x || !darkField(source, { x: x + f.x, y: group.y, w, h }))
    return;
  return {
    x: x * scale.x,
    y: (group.y - f.y) * scale.y,
    w: w * scale.x,
    h: h * scale.y,
  };
}

// Use the same guard as the final guide. Reserve a stroke for outline
// and rounding before accepting either half of the proposed pair.
export function clearPanelBoxes(
  source: PNG,
  boxes: PenBox[],
  avoid: InkFrame[],
  pad: number,
) {
  return boxes.every((box) =>
    avoid.every(
      (b) =>
        box.x + box.w / 2 + pad < b.x * source.width ||
        box.x - box.w / 2 - pad > (b.x + b.w) * source.width ||
        box.y + box.h / 2 + pad < b.y * source.height ||
        box.y - box.h / 2 - pad > (b.y + b.h) * source.height,
    ),
  );
}

// Keep the lifted first syllable. Only restore the descending pair across
// a confirmed gutter when both patches are clearer than the folded pair.
export function preservePanelTail(
  source: PNG,
  p: LetteringPalette,
  scale: Scale,
  original: PenBox[],
  folded: PenBox[],
  avoid: InkFrame[] = [],
) {
  const gap = crossedGutter(source, p);
  if (!gap) return;
  const [, middle, tail] = original;
  const next = { ...middle, y: middle.y - p.inks[0].width * scale.y };
  if (
    next.y >= gap.top * scale.y ||
    next.y + next.h / 2 < gap.until * scale.y ||
    next.y <= next.h / 2
  )
    return;
  const last = outlinedTail(source, p, scale, tail, gap.until + p.frame.y);
  if (!last) return;
  const pad = p.inks[0].width * Math.max(scale.x, scale.y);
  if (!clearPanelBoxes(source, [next, last], avoid, pad)) return;
  const cost = (box: PenBox) => crowding(source, p, scale, box);
  if (cost(next) > cost(folded[1]) || cost(last) > cost(folded[2])) return;
  folded[1] = next;
  folded[2] = last;
}

// A short sound spread across two panels can have fewer or more syllables
// in translation. Confirm three separate masses of ink in reading order.
function inkGroups(p: LetteringPalette) {
  const stroke = p.inks[0].width;
  const samples = p.samples
    .filter((s) => whiteContour(s, stroke))
    .sort((a, b) => a.x - b.x);
  const groups: InkSample[][] = [];
  let last = -Infinity;
  for (const sample of samples) {
    if (sample.x - last > stroke * 2.5) groups.push([]);
    groups[groups.length - 1].push(sample);
    last = sample.x;
  }
  return groups.filter((g) => g.length >= 24);
}
export function descendingPanelInk(source: PNG, p: LetteringPalette) {
  const gap = crossedGutter(source, p);
  if (!gap) return;
  const groups = inkGroups(p);
  if (groups.length !== 3) return;
  const [first, middle, last] = groups;
  const stroke = p.inks[0].width,
    top = p.frame.y + gap.top,
    lower = p.frame.y + gap.until;
  const above = first.filter((s) => s.y < top);
  const below = last.filter((s) => s.y > lower);
  if (above.length < first.length * 0.75 || below.length < last.length * 0.75)
    return;
  const crossing = middle.filter(
    (s) => s.y >= p.frame.y + gap.from && s.y < lower,
  );
  if (crossing.length < stroke) return;
  const lead = measureSoundRun(above, 2 * stroke);
  const center = measureSoundRun(middle, 2 * stroke);
  const end = measureSoundRun(below, stroke);
  if (
    lead.weight <= center.weight ||
    center.weight <= end.weight ||
    lead.y >= center.y ||
    center.y >= end.y
  )
    return;
  return { lead, center, end, top: gap.top, lower };
}
