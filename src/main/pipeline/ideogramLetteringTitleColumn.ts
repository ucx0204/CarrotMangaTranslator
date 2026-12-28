import { colorBoundary } from "./ideogramLetteringColors";
import { contain, type LetteringLayout } from "./ideogramLetteringPlacement";
import type { PNG } from "pngjs";
import {
  difference,
  toneAt,
  unpack,
  type InkFrame,
} from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import { measureSoundRun, uprightSound } from "./ideogramLetteringBrushSpacing";

// A horizontal template can represent an upright pair of colored glyphs.
// Follow two balanced, vertically separated inks with a common centerline.
export function titleColumn(
  p: LetteringPalette,
  layout: LetteringLayout,
  boxes: InkFrame[],
) {
  if (boxes.length !== 2 || !automaticColumn(p, layout)) return;
  const f = p.frame;
  const line = uprightSound(p, 2, 0, { x: 1, y: 1 }, f.w, f.h);
  if (!line) return;

  return line.map(({ x, y, w, h }, i) =>
    contain(
      f,
      x - f.w * 0.5,
      y - f.h * 0.5,
      0,
      { width: w, height: h },
      boxes[i],
      0.41, // Leave breathing room for the rim, the offset shadow and the artwork at each end.
    ),
  );
}

function automaticColumn(p: LetteringPalette, layout: LetteringLayout) {
  return (
    layout.title &&
    !layout.balloon &&
    !layout.vertical &&
    !p.interior &&
    !p.narrow &&
    stackedInks(p)
  );
}
function stackedInks(p: LetteringPalette) {
  const { frame: f, inks } = p;
  if (
    inks.length !== 2 ||
    f.h < f.w * 1.22 ||
    f.h > f.w * 2.75 ||
    f.w < 96 ||
    inks.some((i) => i.hue < 0 || i.rim < 0.75 || i.samples.length < 24) ||
    difference(inks[0].color, inks[1].color) < 74
  )
    return;

  return distinctRows(p);
}
function distinctRows(p: LetteringPalette) {
  const { frame: f, inks } = p;
  const split = colorBoundary(p, "y");
  if (
    !split ||
    split.score < 0.82 ||
    split.boundary < 0.36 ||
    split.boundary > 0.64
  )
    return;
  const [a, b] = inks
    .map((i) => measureSoundRun(i.samples, i.width))
    .sort((a, b) => a.y - b.y);
  if (
    Math.abs(a.x - b.x) > 0.12 * f.w ||
    b.y - a.y < 0.4 * f.h ||
    [a, b].some(
      (g) =>
        g.w < 0.4 * f.w ||
        g.h < 0.28 * f.h ||
        g.h > 0.56 * f.h ||
        Math.abs(g.w / g.h - 1) > 0.42,
    )
  )
    return;
  return true;
}
type Trace = { x: number; y: number; wide: number };
// The highlighted outer border alone is insufficient evidence for a curl.
// Require a narrow arc of the lower ink, thinning towards the upper tip.
function curved(trace: Trace[], f: InkFrame, unit: number) {
  if (trace.length < Math.max(24, unit * 2.5)) return;
  const a = trace[0],
    b = trace[trace.length - 1];
  const left = trace.reduce((n, t) => Math.min(n, t.x), Infinity);
  const middle = trace.filter((t) => t.x === left);
  const y = middle.reduce((n, t) => n + t.y, 0) / middle.length;
  const span = b.y - a.y;
  if (
    Math.min(y - a.y, b.y - y) < span * 0.32 ||
    Math.min(a.x, b.x) - left < span * 0.13
  )
    return;
  const q = Math.ceil(trace.length * 0.2);
  const start = trace.slice(0, q).reduce((n, t) => n + t.wide, 0);
  const end = trace.slice(-q).reduce((n, t) => n + t.wide, 0);
  if (end < 2 * start) return;
  const tolerance = span * 0.075;
  for (const t of trace) {
    const r = t.y < y ? a : b;
    const expected = left + ((t.y - y) / (r.y - y)) ** 2 * (r.x - left);
    if (Math.abs(t.x - expected) > tolerance) return;
  }
  return {
    x: (left - f.x) / f.w,
    y: (y - f.y) / f.h,
    size: Math.min(0.12, (0.62 * span) / f.w),
  };
}
export function measuredTitleCurl(img: PNG, p: LetteringPalette) {
  const f = p.frame,
    unit = p.inks[0].width;
  const color = colorBoundary(p, "y")?.second;
  if (!color || unit < 12) return;
  const right = f.x + Math.floor(f.w * 0.22);
  const run: Trace[] = [];
  for (let y = f.y + Math.floor(0.6 * f.h); y < f.y + f.h; y++) {
    const row = arcStroke(img, color, { x: f.x, y, right, unit }, run.at(-1));
    if (!row) continue;
    const { x: start } = row,
      last = run.at(-1);
    if (last && (y - last.y > 2 || Math.abs(start - last.x) > 3)) {
      const arc = curved(run, f, unit);
      if (arc) return arc;
      run.length = 0;
    }
    run.push(row);
  }
  return curved(run, f, unit);
}

function arcStroke(
  img: PNG,
  color: number,
  r: { x: number; y: number; right: number; unit: number },
  last?: Trace,
) {
  const { y, unit, right } = r;
  const match = (x: number) =>
    difference(toneAt(img.data, y * img.width + x), color) < 78;
  for (let x = r.x; x < right; x++) {
    if (!match(x)) continue;
    const start = x;
    while (x < right && match(x)) x++;
    const wide = x - start;
    if (wide < Math.max(2, 0.09 * unit) || wide > 0.54 * unit) continue;
    if (last && y === last.y + 1 && Math.abs(start - last.x) > 3) continue;
    return { x: start, y, wide };
  }
}

type EdgeAt = (x: number, y: number) => number;

// Only the two inward tips of the adjoining artwork survive in this crop.
// Find a common saturated edge color distinct from either lettering ink.
function edgeColor(p: LetteringPalette, at: EdgeAt) {
  const f = p.frame;
  const samples: number[] = [];
  let tone = 0,
    strongest = 0;
  for (let x = 0; x < f.w; x++) {
    const a = at(x, 0),
      b = at(x, f.h - 1);
    if (
      difference(a, b) > 50 ||
      p.inks.some((i) => difference(i.color, a) < 82)
    )
      continue;
    const rgb = unpack(a);
    const saturation = Math.max(...rgb) - Math.min(...rgb);
    if (saturation < 108) continue;
    if (saturation > strongest) {
      strongest = saturation;
      tone = a;
    }
    samples.push(a);
  }
  if (samples.length < 6 || samples.length > f.w * 0.2) return;
  if (
    samples.filter((v) => difference(v, tone) <= 58).length >
    Math.max(5, samples.length / 2)
  )
    return tone;
}

function edgeTip(f: InkFrame, at: EdgeAt, tone: number) {
  function span(y: number) {
    let l = f.w,
      r = -1,
      count = 0;
    for (let x = 0; x < f.w; x++) {
      if (difference(at(x, y), tone) > 76) continue;
      l = Math.min(l, x);
      r = x;
      count++;
    }
    return { center: (l + r + 1) / 2, depth: (r - l + 1) / 2, count };
  }
  const { center, depth: edge, count } = span(0);
  if (
    edge < 9 ||
    edge > f.w * 0.15 ||
    count < edge ||
    Math.min(center, f.w - center) < 2 * edge
  )
    return;
  // A crop may end just beyond the widest part. Check the taper inside it.
  const inset = Math.ceil(edge * 0.32);
  const depth = inset + span(inset).depth;
  if (depth < edge - 2 || depth > edge * 1.45 || depth > f.w * 0.16) return;
  let fitted = 0;
  for (let y = 1; y < depth; y++) {
    const row = span(y);
    if (
      Math.abs(row.center - center) <= 2.5 &&
      Math.abs(y + row.depth - depth) <= 2.5
    )
      fitted++;
  }
  if (fitted >= depth * 0.68) return { center, depth };
}
type Tip = { center: number; depth: number };
type Tips = { top: Tip; bottom: Tip; aspect: number };

export function titleTips(
  img: PNG,
  p: LetteringPalette,
  layout: LetteringLayout,
) {
  if (!automaticColumn(p, layout)) return;
  const f = p.frame;
  const at = (x: number, y: number) =>
    toneAt(img.data, (f.y + y) * img.width + f.x + x);
  const tone = edgeColor(p, at);
  if (!tone) return;
  const top = edgeTip(f, at, tone),
    bottom = edgeTip(f, (x, y) => at(x, f.h - 1 - y), tone);
  if (!top || !bottom || Math.abs(top.center - bottom.center) > 2.5) return;
  const normalized = (tip: Tip) => ({
    center: tip.center / f.w,
    depth: tip.depth / f.h,
  });
  return {
    top: normalized(top),
    bottom: normalized(bottom),
    aspect: f.w / f.h,
  };
}

// Measure only the painted layer, including any rim and shadow. Translate
// the complete image by whole rows only if both ends and all alpha fit.
export function clearTitleTips(layer: PNG, tips?: Tips) {
  if (!tips) return;
  const { width: w, height: h, data } = layer;
  let start = h,
    end = 0,
    upper = h,
    lower = h;
  const slope = (tips.aspect * h) / w;
  const top = tips.top.center * w - 0.5,
    bottom = tips.bottom.center * w - 0.5;
  for (let i = 0; i < w * h; i++) {
    if (!data[i * 4 + 3]) continue;
    const x = i % w,
      y = Math.floor(i / w);
    start = Math.min(start, y);
    end = Math.max(end, y);
    upper = Math.min(upper, y + Math.abs(x - top) * slope);
    lower = Math.min(lower, h - 1 - y + Math.abs(x - bottom) * slope);
  }
  const free = upper + lower - (tips.top.depth + tips.bottom.depth) * h;
  const limit = Math.floor(h * 0.05);
  const gap = Math.min(
    0.01 * h,
    (free - 1) / 2,
    upper - tips.top.depth * h + limit,
    lower - tips.bottom.depth * h + limit,
  );
  if (gap < 1) return;
  const lo = Math.ceil(Math.max(2 - start, tips.top.depth * h + gap - upper));
  const hi = Math.floor(
    Math.min(h - 3 - end, lower - tips.bottom.depth * h - gap),
  );
  const dy = Math.max(lo, Math.min(0, hi));
  if (!dy || lo > hi || !start || end === h - 1) return;
  const bytes = 4 * w * Math.abs(dy);
  if (dy > 0) {
    data.copyWithin(bytes, 0);
    data.fill(0, 0, bytes);
  } else {
    data.copyWithin(0, bytes);
    data.fill(0, data.length - bytes);
  }
}
