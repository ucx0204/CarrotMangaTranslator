import type { PNG } from "pngjs";
import type { BBox } from "../../shared/textTypes";
import type { RGB } from "./ideogramLetteringPixels";
import type { columnSamples } from "./ideogramLetteringTitlePanels";
import type { ColumnCell } from "./ideogramLetteringColumnInk";
import {
  ruledTitleWords,
  type titleGroups,
} from "./ideogramLetteringTitleReading";
import { ruledTitleRow } from "./ideogramLetteringTitleEmphasis";
import { printedStroke } from "./ideogramLetteringPenAxis";
import {
  letteringReferenceFrame,
  strokeCenter,
} from "./ideogramLetteringTitleEvidence";

type Size = { width: number; height: number };
type Lane = BBox & { slope?: number; reverse?: boolean };
type Samples = ReturnType<typeof columnSamples>;
type Evidence = {
  src: PNG;
  clean: PNG;
  frame: BBox;
  sx: number;
  sy: number;
};
type Field = Evidence & { layer: PNG };
type Rule = {
  start: number;
  end: number;
  slope: number;
  y: number;
  half: number;
  color: RGB;
};

function light(p: Buffer, i: number) {
  const k = 4 * i;
  return (p[k] + 2 * p[k + 1] + p[k + 2]) / 4;
}
function white(p: Buffer, i: number) {
  const k = 4 * i;
  return Math.min(p[k], p[k + 1], p[k + 2]) >= 166;
}

// Require an isolated light peak which disappeared from the background.
// A panel edge has just one dark side. A thick stroke has no narrow peak.
function thinPeak({ src, clean }: Evidence, i: number) {
  const { width: w, data: p } = src,
    q = clean.data;
  const v = light(p, i);
  if (v < 201 || !white(p, i) || p[4 * i + 3] < 240 || q[4 * i + 3] < 240)
    return false;
  const remaining = Math.max(light(q, i - w), light(q, i), light(q, i + w));
  return (
    v > light(p, i - w) &&
    v >= light(p, i + w) &&
    v - Math.max(light(p, i - 3 * w), light(p, i + 3 * w)) >= 42 &&
    v - remaining >= 48 &&
    remaining - Math.max(light(q, i - 3 * w), light(q, i + 3 * w)) <= 22
  );
}

function between(a: Lane, b: Lane, x: number) {
  const top = strokeCenter(a, false, x) + a.h / 2;
  const bottom = strokeCenter(b, false, x) - b.h / 2;
  return (top + bottom) / 2;
}

function ridge(f: Evidence, x: number, middle: number, radius: number) {
  const top = Math.max(f.frame.y + 3, Math.round(middle) - radius);
  const end = Math.min(f.frame.y + f.frame.h - 4, Math.round(middle) + radius);
  let hit: number | undefined;
  for (let y = top; y <= end; y++) {
    const i = y * f.src.width + x;
    if (!thinPeak(f, i)) continue;
    if (hit !== undefined) return;
    hit = i;
  }
  return hit;
}

// Fit the ridge independently of the letter baseline. A tip of a nearby
// glyph may fall into the search strip, but cannot move either endpoint.
function peaks(f: Evidence, a: Lane, b: Lane) {
  const { frame, src } = f;
  const radius = Math.min(16, Math.round(0.14 * Math.min(a.h, b.h)));
  const ids = new Uint32Array(frame.w);
  let n = 0;
  for (let x = frame.x; x < frame.x + frame.w; x++) {
    const i = ridge(f, x, between(a, b, x), radius);
    if (i !== undefined) ids[n++] = i;
  }
  if (n < frame.w * 0.62) return;
  const line = printedStroke(src, ids, n);
  const slope = Math.tan(line.angle);
  return ids
    .subarray(0, n)
    .filter(
      (i) =>
        Math.abs(
          Math.floor(i / src.width) -
            line.y -
            ((i % src.width) - line.x) * slope,
        ) <= 1.2,
    );
}

function measure(src: PNG, ids: Uint32Array) {
  const { width: w, data: p } = src;
  const color: RGB = [0, 0, 0];
  let width = 0,
    last = ids[0] % w;
  for (const i of ids) {
    if ((i % w) - last > Math.max(3, 0.015 * w)) return;
    last = i % w;
    const side = Math.max(light(p, i - 3 * w), light(p, i + 3 * w));
    const half = (light(p, i) + side) / 2;
    width +=
      1 + Number(light(p, i - w) >= half) + Number(light(p, i + w) >= half);
    for (let k = 0; k < 3; k++) color[k] += p[4 * i + k];
  }
  for (let k = 0; k < 3; k++) color[k] = Math.round(color[k] / ids.length);
  if (Math.min(...color) < 202 || Math.max(...color) - Math.min(...color) > 38)
    return;
  return { color, width: width / ids.length };
}

function aligned(a: Lane, b: Lane, slope: number) {
  return (
    Math.abs(slope - (a.slope ?? 0)) <= 0.03 &&
    Math.abs(slope - (b.slope ?? 0)) <= 0.03
  );
}

function detect(f: Evidence, a: Lane, b: Lane) {
  const { src, frame } = f;
  const hits = peaks(f, a, b);
  if (!hits || hits.length < frame.w * 0.62) return;
  const start = hits[0] % src.width,
    end = hits[hits.length - 1] % src.width;
  // Do not transfer rules running into the edge of a panel, broken
  // decorations, or a row of disconnected horizontal glyph strokes.
  if (
    Math.min(start - frame.x, frame.x + frame.w - 1 - end) < frame.w * 0.01 ||
    hits.length < (end - start + 1) * 0.94
  )
    return;
  const line = printedStroke(src, hits, hits.length);
  const slope = Math.tan(line.angle);
  const size = Math.min(a.h, b.h);
  if (
    line.thickness > 1.45 ||
    !aligned(a, b, slope) ||
    Math.abs(line.y - between(a, b, line.x)) > size * 0.11
  )
    return;
  const ink = measure(src, hits);
  if (!ink || ink.width > 2.6) return;
  const y = line.y + (frame.x - line.x) * slope;
  return {
    start: Math.round((start - frame.x) * f.sx),
    end: Math.round((end - frame.x) * f.sx),
    slope: (slope * f.sy) / f.sx,
    y: (y - frame.y) * f.sy,
    half: Math.max(0.6, 0.45 * ink.width * f.sy),
    color: ink.color,
  };
}

function parallel(a: Rule, b: Rule, width: number) {
  return (
    b.y > a.y + 12 &&
    Math.abs(a.slope - b.slope) < 0.009 &&
    Math.abs(a.start - b.start) < width * 0.15 &&
    Math.abs(a.end - b.end) < width * 0.15 &&
    Math.abs(a.half - b.half) < 0.4 &&
    a.color.every((v, i) => Math.abs(v - b.color[i]) < 22)
  );
}

// Project erased white strokes onto the baseline. Ignore the outer rim,
// which may carry a ring or a small decoration unrelated to the reading.
function smallTerminal(line: Lane, samples: Samples) {
  const body: number[] = [],
    end: number[] = [];
  for (const { x, y, rgb } of samples) {
    const across = (y - strokeCenter(line, false, x)) / line.h;
    if (Math.abs(across) >= 0.47 || Math.min(...rgb) < 166) continue;
    const along = (x - line.x) / line.w;
    if (along >= 0.1 && along < 0.8) body.push(across);
    if (along >= 0.87 && along < 0.95) end.push(across);
  }
  return terminalShape(body, end);
}

function terminalShape(body: number[], end: number[]) {
  if (body.length < 60 || end.length < 15) return false;
  const range = (points: number[]) => {
    points.sort((a, b) => a - b);
    return [
      points[Math.floor(points.length * 0.08)],
      points[Math.floor(points.length * 0.92)],
    ];
  };
  const [high, low] = range(body);
  const [top, bottom] = range(end);
  return (
    high < -0.3 && low > 0.3 && top > 0 && bottom > 0.27 && bottom - top > 0.14
  );
}

function emphasized(lanes: readonly Lane[]) {
  return (
    lanes.length === 3 &&
    lanes.every(
      (l) => l.reverse && l.h >= 18 && Math.abs(l.slope ?? 0) <= 0.35,
    ) &&
    lanes[1].h >= 1.45 * Math.max(lanes[0].h, lanes[2].h)
  );
}

function sourceFrame(src: PNG, clean: PNG, target: Size) {
  if (
    target.width < target.height ||
    clean.width !== src.width ||
    clean.height !== src.height
  )
    return;
  const frame = letteringReferenceFrame(src, target);
  if (frame.w >= 220 && frame.h >= 144) return frame;
}

// Commit all three rows together. With weak visual or reading evidence,
// leave the ordinary measured layout (including all word breaks) intact.
export function ruledTitleCells(
  src: PNG,
  clean: PNG | undefined,
  target: Size,
  rows: { lanes: readonly Lane[]; samples: Samples },
  original: string,
  text: string,
  groups: NonNullable<ReturnType<typeof titleGroups>>,
): ColumnCell[] | undefined {
  const { lanes } = rows;
  if (!clean || !emphasized(lanes)) return;
  const frame = sourceFrame(src, clean, target);
  if (!frame) return;
  const f = {
    src,
    clean,
    frame,
    sx: src.width / frame.w,
    sy: src.height / frame.h,
  };
  const [a, b, c] = lanes;
  const capacity = (1.7 * b.w * f.sx) / (b.h * f.sy);
  const layout = ruledTitleWords(original, text, groups, capacity);
  const { samples } = rows;
  if (!layout || !smallTerminal(b, samples)) return;
  const first = detect(f, a, b),
    second = detect(f, b, c);
  if (!first || !second || !parallel(first, second, src.width)) return;
  const cells: ColumnCell[] = [];
  for (const [i, line] of lanes.entries()) {
    const row = ruledTitleRow(
      line,
      samples,
      layout.words[i],
      i === 1 ? layout.tail : 0,
      f,
    );
    if (!row) return;
    cells.push(...row);
  }
  return cells;
}

function occupied(f: Field, lane: Lane) {
  if (!lane.reverse || Math.abs(lane.slope ?? 0) > 0.35 || lane.h < 18)
    return false;
  const { layer, sx, sy, frame } = f;
  let columns = 0;
  for (let x = 0; x < layer.width; x += 4) {
    const y = (strokeCenter(lane, false, x / sx + frame.x) - frame.y) * sy;
    const pad = 0.3 * lane.h * sy;
    for (
      let j = Math.max(0, Math.floor(y - pad));
      j < Math.min(layer.height, y + pad);
      j += 2
    ) {
      const i = j * layer.width + x;
      if (layer.data[4 * i + 3] >= 184 && white(layer.data, i)) {
        columns++;
        break;
      }
    }
  }
  return columns >= layer.width * 0.05;
}

function corridor(layer: PNG, r: Rule, dy: number) {
  const { width, data } = layer,
    pad = Math.ceil(r.half + 1);
  if (r.start < pad || r.end + pad >= width) return Infinity;
  let opacity = 0;
  for (let x = r.start - pad; x <= r.end + pad; x++) {
    const y = Math.round(r.y + r.slope * x) + dy;
    if (y < pad || y + pad >= layer.height) return Infinity;
    for (let j = y - pad; j <= y + pad; j++) {
      const i = j * width + x,
        a = data[4 * i + 3];
      // A very faint coloured halo is safe behind a separator. Keep all
      // white ink, including partially covered letter edges, unobstructed.
      if (a > 38 || (a && white(data, i))) return Infinity;
      opacity = Math.max(opacity, a);
    }
  }
  return opacity;
}

function alreadyPrinted(layer: PNG, rule: Rule, dy: number) {
  let ink = 0;
  for (let x = rule.start; x <= rule.end; x += 3) {
    const y = Math.round(rule.y + rule.slope * x) + dy;
    const i = y * layer.width + x;
    if (layer.data[4 * i + 3] >= 128 && white(layer.data, i)) ink++;
  }
  return ink * 3 > 0.7 * (rule.end - rule.start + 1);
}

function place(f: Field, rule: Rule, a: Lane, b: Lane) {
  const limit = Math.round(Math.min(a.h, b.h) * f.sy * 0.22);
  let score = Infinity,
    offset: number | undefined;
  for (let d = -limit; d <= limit; d++) {
    if (alreadyPrinted(f.layer, rule, d)) return;
    const cost = corridor(f.layer, rule, d) + 2 * Math.abs(d);
    if (cost < score) {
      score = cost;
      offset = d;
    }
  }
  if (offset !== undefined) return { ...rule, y: rule.y + offset };
}

function paint({ data, width }: PNG, r: Rule) {
  for (let x = r.start; x <= r.end; x++) {
    const y = r.y + r.slope * x;
    for (
      let row = Math.floor(y - r.half - 0.5) + 1;
      row < y + r.half + 0.5;
      row++
    ) {
      const i = 4 * (row * width + x),
        old = data[i + 3] / 255;
      const fill = Math.min(1, r.half + 0.5 - Math.abs(y - row)) * (1 - old);
      for (let k = 0; k < 3; k++)
        data[i + k] = Math.round(
          (old * data[i + k] + fill * r.color[k]) / (old + fill),
        );
      data[i + 3] = Math.round(255 * (old + fill));
    }
  }
}

function separators(f: Field, lanes: readonly Lane[]) {
  const rules: Rule[] = [];
  for (let i = 1; i < lanes.length; i++) {
    const a = lanes[i - 1],
      b = lanes[i];
    const line = detect(f, a, b);
    if (!line || (rules.length && !parallel(rules[i - 2], line, f.layer.width)))
      return;
    const row = place(f, line, a, b);
    if (!row) return;
    rules.push(row);
  }
  return rules;
}

// A single lost stroke is ambiguous. Restore the separators together,
// only when every adjacent pair of measured light rows has one.
export function printTitleRules(
  layer: PNG,
  src: PNG,
  clean: PNG | undefined,
  target: Size,
  lanes: readonly Lane[],
): PNG {
  if (!clean || lanes.length < 3 || lanes.length > 5) return layer;
  const frame = sourceFrame(src, clean, target);
  if (!frame) return layer;
  const f = {
    layer,
    src,
    clean,
    frame,
    sx: layer.width / frame.w,
    sy: layer.height / frame.h,
  };
  if (!lanes.every((l) => occupied(f, l))) return layer;
  const rules = separators(f, lanes);
  if (rules) for (const row of rules) paint(layer, row);
  return layer;
}
