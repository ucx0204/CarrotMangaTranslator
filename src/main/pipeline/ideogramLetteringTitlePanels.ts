import {
  tryTitlePoints,
  tryTitleStacks,
} from "../runtimeSupport/nativeInkColumns";
import type { BBox } from "../../shared/textTypes";
import type { PNG } from "pngjs";
import {
  sampleLetteringEdges,
  difference,
  toneAt,
  unpack,
  type InkFrame,
} from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import { percentile, type RGB } from "./ideogramLetteringPixels";
import { visitLetteringCounters } from "./ideogramLetteringStroke";
import { inkBands } from "./ideogramLetteringColors";

export function columnSamples(src: PNG, vertical: boolean, cleared = false) {
  const native = tryTitlePoints(src, vertical, cleared);
  if (native) return native;
  const samples =
    sampleLetteringEdges(src, vertical, false, cleared)?.samples ?? [];
  return samples.map(
    ({ x, y, width, weight, hue, color, flank, opposite }) => ({
      x,
      y,
      width,
      weight,
      hue,
      rgb: unpack(color),
      ...(cleared && { flank: unpack(flank), opposite: unpack(opposite) }),
    }),
  );
}

export type Stack = {
  x: number;
  y: number;
  size: number;
  bottom: number;
  count: number;
};

// A row of dark pixels alone can be a panel border. Look for light ink
// inside a square whose other three sides are also nearly continuous.
function tile(src: PNG, x: number, y: number, s: number) {
  const { width: w, data } = src;
  if (y + s > src.height) return false;
  let sides = 0,
    bottom = 0,
    light = 0;
  for (let i = 1; i < s - 1; i++) {
    const k = (y + i) * w + x;
    // A closing border can also span the whole width. Reject it as a
    // start if both edges immediately break at the inter-tile gap.
    const edges =
      Number(data[4 * (k + 1)] < 92) + Number(data[4 * (k + s - 2)] < 92);
    if (i <= s * 0.28 && edges === 0) return false;
    sides += edges;
    if (data[4 * ((y + s - 2) * w + x + i)] < 92) bottom++;
    for (let j = 2; j < s - 2; j += 3) if (data[4 * (k + j)] > 168) light++;
  }
  return sides > s * 1.55 && bottom > s * 0.76 && light > s * s * 0.009;
}

export function titleStacks(src: PNG) {
  return tryTitleStacks(src) ?? scanStacks(src);
}

function scanStacks(src: PNG) {
  const { width: w, height: h, data } = src;
  const hits: Stack[] = [];
  for (let y = 0; y < h * 0.77; y++)
    for (let x = 0; x < w; x++) {
      if (data[4 * (y * w + x)] >= 92) continue;
      const start = x;
      while (x < w && data[4 * (y * w + x)] < 92) x++;
      const size = x - start;
      if (
        size < Math.max(10, w * 0.055) ||
        size > w * 0.32 ||
        !tile(src, start, y, size)
      )
        continue;
      const cx = start + size / 2;
      const stack = hits.find(
        (t) =>
          Math.abs(t.x - cx) < t.size * 0.18 &&
          Math.abs(t.size - size) < size * 0.2,
      );
      if (!stack) hits.push({ x: cx, y, size, bottom: y + size, count: 1 });
      else if (
        y >= stack.bottom - size * 0.025 &&
        y < stack.bottom + size * 0.55
      ) {
        stack.bottom = y + size;
        stack.count++;
      }
    }
  return hits.filter((s) => s.count >= 2).sort((a, b) => b.x - a.x);
}

type Ink = LetteringPalette["inks"][number];
type Strip = {
  x: number;
  y: number;
  end: number;
  bottom: number;
  seen: number;
  pair: number;
};
type Panel = InkFrame & { spots: number; area: number };

function extend(
  last: Strip,
  x: number,
  top: number,
  bottom: number,
  margin: number,
) {
  if (
    x - last.end > margin ||
    top < last.y - margin ||
    bottom > last.bottom + margin
  )
    return false;
  const a = top - last.y <= margin,
    b = last.bottom - bottom <= margin;
  if (!a && !b) return false;
  last.y = Math.min(top, last.y);
  last.bottom = Math.max(bottom, last.bottom);
  last.end = x;
  last.seen++;
  if (a && b) last.pair++;
  return true;
}

// An interrupted rim can be crossed by the original ink on one side.
// Require the opposite edge to continue at the same height.
function strips(img: PNG, frame: InkFrame, tone: number, margin: number) {
  const runs: Strip[] = [];
  let last: Strip | undefined;
  for (let x = 0; x < frame.w; x++) {
    let top = frame.h,
      bottom = -1;
    for (let y = 0; y < frame.h; y++) {
      const i = (y + frame.y) * img.width + x + frame.x;
      if (difference(toneAt(img.data, i), tone) > 48) continue;
      top = Math.min(top, y);
      bottom = y;
    }
    if (bottom < 0) continue;
    if (last && extend(last, x, top, bottom, margin)) continue;
    if (bottom - top < frame.h * 0.25) continue;
    last = { x, y: top, end: x, bottom, seen: 1, pair: 1 };
    runs.push(last);
  }
  return runs;
}

// Store only a count and area of loose ink. Neither source glyphs nor
// coordinates of their specks survive into the output.
function measurePanel(
  img: PNG,
  frame: InkFrame,
  ink: Ink,
  r: Strip,
  scratch: Uint8Array,
  queue: Uint32Array,
) {
  const { x, y } = r,
    w = r.end + 1 - x,
    h = r.bottom + 1 - y;
  if (w < h * 0.76 || w > h * 1.26 || r.pair < w * 0.53 || r.seen < w * 0.9)
    return;
  const n = w * h,
    marked = scratch.subarray(0, n).fill(0);
  let dark = 0,
    flat = 0;
  for (let j = 0; j < n; j++) {
    const i =
      (frame.y + y + Math.floor(j / w)) * img.width + frame.x + x + (j % w);
    const c = toneAt(img.data, i);
    if (difference(c, ink.color) <= 48) flat++;
    else if (difference(c, ink.surround) < 56) {
      dark++;
      continue;
    }
    marked[j] = 1;
  }
  if (
    dark < n * 0.07 ||
    dark > n * 0.4 ||
    flat < n * 0.52 ||
    dark + flat < n * 0.85
  )
    return;
  let spots = 0,
    area = 0;
  visitLetteringCounters(
    marked,
    w,
    (_, size) => {
      if (size < 2 || size > n * 0.0012) return;
      spots++;
      area += size;
    },
    queue,
  );
  return { x, y, w, h, spots, area };
}

function panels(img: PNG, p: LetteringPalette, ink: Ink) {
  const { frame: f } = p,
    margin = Math.ceil(f.h * 0.018);
  const runs = strips(img, f, ink.color, margin).filter(
    (r) => r.end - r.x + 1 >= f.h * 0.2,
  );
  if (runs.length < 2 || runs.length > 5 || runs[0].x > f.w * 0.1) return;
  const largest = Math.max(
    ...runs.map((r) => (r.end - r.x + 1) * (r.bottom - r.y + 1)),
  );
  const scratch = new Uint8Array(largest),
    queue = new Uint32Array(largest);
  const boxes: Panel[] = [];
  for (const r of runs) {
    const g = measurePanel(img, f, ink, r, scratch, queue);
    if (!g) return;
    const prior = boxes.at(-1);
    if (prior) {
      if (g.x - prior.x - prior.w > margin) return;
      prior.w = g.x - prior.x;
    }
    boxes.push(g);
  }
  return boxes;
}

function tinted(tone: number) {
  const r = tone >>> 16,
    g = (tone >> 8) & 255,
    b = tone & 255;
  return Math.max(r, g, b) - Math.min(r, g, b) > 60;
}

// A tall colored halo on the white run can emphasize a syllable. A solid
// outline, scattered highlights or an unbroken gradient are insufficient.
function halo(white: Ink, f: InkFrame, start: number) {
  const rows = new Uint32Array(f.h);
  let x = 0,
    weight = 0,
    neutral = 0,
    count = 0;
  for (const r of white.samples) {
    if (r.x < f.x + start) continue;
    if (!tinted(r.flank) && !tinted(r.opposite)) {
      neutral += r.weight;
      continue;
    }
    weight += r.weight;
    x += (r.x - f.x) * r.weight;
    rows[r.y - f.y]++;
    count++;
  }
  if (count < 30 || weight < neutral * 0.1 || neutral < weight * 0.1) return;
  const lo = percentile(rows, 0.05),
    hi = percentile(rows, 0.95);
  if (hi - lo < f.h * 0.58) return;
  return { x: x / weight, y: (lo + hi) * 0.5, height: hi - lo };
}

function wordStart(words: string[], head: number, ratio: number) {
  const n = words.join("").length - head;
  if (n < 3) return;
  let best = Infinity,
    at = -1,
    i = -head;
  for (const word of words) {
    const d = Math.abs(i + 0.5 - n * ratio);
    if (i > 0 && i < n - 1 && d < best) {
      best = d;
      at = i;
    }
    i += word.length;
  }
  if (best <= 1.15) return { n, at };
}

function targets(
  boxes: Panel[],
  f: InkFrame,
  light: NonNullable<ReturnType<typeof halo>>,
  start: number,
  word: { at: number; n: number },
) {
  const { n, at } = word;
  const gap = f.h * 0.025;
  const unit = (f.w - start - gap * 3) / (at * 0.8 + 1.9 + (n - at - 1));
  let x = start + gap,
    center = 0;
  const cells: InkFrame[] = boxes.map((b) => {
    const pad = b.h < f.h * 0.54 ? 0.145 : 0.085;
    return {
      x: b.x + b.w * pad,
      y: b.y + b.h * pad,
      w: b.w * (1 - 2 * pad),
      h: b.h * (1 - 2 * pad),
    };
  });
  for (let j = 0; j < n; j++) {
    const hot = j === at,
      span = (j < at ? 0.8 : hot ? 1.9 : 1) * unit;
    const w = span * 0.84,
      h = hot ? Math.min(light.height, w * 1.36) : w * 1.3;
    const y = hot ? light.y : f.h * 0.5;
    if (y - h / 2 < gap || y + h / 2 > f.h - gap || w < f.h * 0.13) return;
    if (hot) center = x + span / 2;
    cells.push({ x: x + (span - w) / 2, y: y - h / 2, w, h });
    x += span;
  }
  return { cells, center, reach: 1.9 * unit };
}

export function measureLetteringPanels(
  img: PNG,
  p: LetteringPalette,
  text: string,
  split: number,
) {
  const { frame: f, inks } = p;
  if (f.w < 2.2 * f.h || !/^[가-힣 ]{5,22}$/u.test(text)) return;
  const color = inks.find((i) => i.hue >= 0 && i.light && i.purity >= 0.8);
  const white = inks.find((i) => i.hue === -1);
  if (!color || !white) return;
  const boxes = panels(img, p, color);
  if (!boxes) return;
  const end = boxes[boxes.length - 1],
    start = end.x + end.w;
  if (Math.abs(split - start / f.w) > 0.11) return;
  const light = halo(white, f, start);
  if (!light) return;
  const word = wordStart(
    text.trim().split(/ +/),
    boxes.length,
    (light.x - start) / (f.w - start),
  );
  if (!word) return;
  const plan = targets(boxes, f, light, start, word);
  if (!plan) return;
  return {
    ...plan,
    frame: f,
    boxes,
    start,
    light: light.x,
    body: unpack(color.surround),
    paper: unpack(color.color),
    white: unpack(white.color),
  };
}
export type LetteringPanels = NonNullable<
  ReturnType<typeof measureLetteringPanels>
>;

function bandBox(mask: Uint8Array, w: number, start: number, end: number) {
  const h = mask.length / w;
  let y = h,
    bottom = 0;
  for (let x = start; x < end; x++)
    for (let j = 0; j < h; j++)
      if (mask[j * w + x] >= 24) {
        y = Math.min(y, j);
        bottom = Math.max(bottom, j);
      }

  return { x: start, y, w: end - start, h: 1 + bottom - y };
}
// Inspect each alpha independently. Never use the template to fill, cut or
// replace a model stroke. If syllables touch, keep the ordinary rendering.
export function letteringPanelBoxes(
  mask: Uint8Array,
  w: number,
  count: number,
) {
  const cols = new Uint32Array(w);
  for (let i = 0; i < mask.length; i++) if (mask[i] >= 128) cols[i % w]++;
  const bands = inkBands(cols, count);
  if (!bands) return;
  const boxes: InkFrame[] = [];
  for (const { start, end } of bands) {
    if (end - start < (w / count) * 0.53 || end - start > (w / count) * 1.12)
      return;
    boxes.push(bandBox(mask, w, start, end));
  }
  return boxes;
}

export function panelCells(lane: BBox, count: number) {
  const pitch = lane.h / count;
  const side = Math.min(lane.w * 1.18, pitch * 0.9);
  return Array.from({ length: count }, (_, i) => {
    const cx = lane.x + lane.w / 2,
      cy = lane.y + pitch * (i + 0.5);
    const square = (d: number) => ({
      x: cx - d / 2,
      y: cy - d / 2,
      w: d,
      h: d,
    });
    return {
      ...square(side * 0.78),
      panel: square(side),
      ink: [255, 255, 255] satisfies RGB,
      glow: 0,
    };
  });
}
