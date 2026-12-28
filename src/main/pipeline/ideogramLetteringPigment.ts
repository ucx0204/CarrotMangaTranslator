import { titleSpacing } from "./ideogramLetteringSpacing";
import { visitLetteringCounters } from "./ideogramLetteringStroke";
import type { PNG } from "pngjs";
import {
  interpolateInk,
  twoInks,
  followsSource,
  type letteringColors,
} from "./ideogramLetteringColors";
import type { InkFrame } from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import type { LetteringLayout } from "./ideogramLetteringPlacement";

export type LetteringInk = {
  heavy?: boolean;
  spacing?: ReturnType<typeof titleSpacing>;
  pigment?: ReturnType<typeof measurePigment>;
};
export function prepareTitleInk(
  p: LetteringPalette,
  layout: LetteringLayout,
  colors: ReturnType<typeof letteringColors> | undefined,
  paint: LetteringInk,
  area: InkFrame,
) {
  if (!colors || colors.split || colors.rows) return;
  if (layout.balloon) return;
  if (!followsSource(p, layout)) return;
  paint.spacing = titleSpacing(layout, area, paint.heavy);
  paint.pigment = measurePigment(p, colors, layout);
}
function measurePigment(
  p: LetteringPalette,
  colors: ReturnType<typeof letteringColors>,
  layout: LetteringLayout,
) {
  const axis = twoInks(p);
  const primary = p.inks[0];
  if (!axis && (primary.purity >= 0.5 || primary.spread <= 0.12)) return;
  const ratio = axis && printRatio(p, axis, layout);
  return (model: PNG | undefined, frame: InkFrame, adjustedEdges: boolean) => {
    if (!model || adjustedEdges) return;
    const relation = fit(model, frame, colors);
    if (!relation) return;
    const press =
      axis && ratio
        ? printedStrokes(model, frame, colors, axis, ratio)
        : undefined;
    return correct(model, relation, axis, press);
  };
}

// Fit the generated RGB to the local ink field on its own opaque strokes.
// A common slope across channels keeps the residual grain and color shifts.
function fit(
  model: PNG,
  f: InkFrame,
  colors: ReturnType<typeof letteringColors>,
) {
  const { width, data } = model,
    step = width * 4;
  const base = new Float64Array(3),
    drawn = new Float64Array(3),
    rgb = new Float64Array(3);
  let count = 0,
    xx = 0,
    yy = 0,
    xy = 0;
  for (let y = 1; y < f.h - 1; y += 3)
    for (let x = 1; x < f.w - 1; x += 3) {
      const k = ((y + f.y) * width + x + f.x) * 4;
      if (
        Math.min(
          data[k + 3],
          data[k - 1],
          data[k + 7],
          data[k + 3 - step],
          data[k + 3 + step],
        ) < 248
      )
        continue;
      interpolateInk(colors, (x + 0.5) / f.w, (y + 0.5) / f.h, rgb);
      count++;
      for (let j = 0; j < 3; j++) {
        const a = rgb[j],
          b = data[k + j];
        base[j] += a;
        drawn[j] += b;
        xx += a * a;
        yy += b * b;
        xy += a * b;
      }
    }
  if (count < 96) return;
  for (let j = 0; j < 3; j++) {
    xx -= (base[j] * base[j]) / count;
    yy -= (drawn[j] * drawn[j]) / count;
    xy -= (base[j] * drawn[j]) / count;
    base[j] /= count;
    drawn[j] /= count;
  }
  // Require substantial variation and clear loss of it in the reply.
  if (xx < 400 * count || yy > 0.55 * xx || xy > 0.55 * xx) return;
  return { base, drawn, slope: Math.max(0, xy / xx) };
}

// Sharpen the transition about its existing midpoint. Wide strokes provide
// cleaner ink estimates than fine ones, which can include the paper color.
// Retain at least one fifth of local variation even at a solid endpoint.
function separation(
  axis: NonNullable<ReturnType<typeof twoInks>>,
  rgb: Float64Array,
  target: Float64Array,
) {
  const t = axis.mix(rgb),
    side = Number(t > 0.5);
  const part = side ? t : 1 - t,
    other = 1 - part;
  const mix = 0.8 * (1 - (other * other) / (part ** 3 + other ** 3));
  for (let j = 0; j < 3; j++)
    target[j] = rgb[j] + mix * (axis.tones[side][j] - rgb[j]);
}

type Pair = NonNullable<ReturnType<typeof twoInks>>;

function matchesPrint(color: number, tone: number[]) {
  for (let j = 0; j < 3; j++)
    if (Math.abs(((color >>> (16 - 8 * j)) & 255) - tone[j]) > 10) return false;
  return true;
}

// Older sampled presets carry a zero rim and the dominant ink. A different
// requested shade or an authored brush keeps the existing continuous finish.
function printIntent(layout: LetteringLayout, axis: Pair) {
  const { sampledInk, brush } = layout;
  if (layout.title) return sampledInk === undefined;
  return (
    sampledInk !== undefined &&
    brush?.ink === sampledInk &&
    !brush.auto &&
    matchesPrint(sampledInk, axis.tones[0])
  );
}

// Two printed inks recur across both stroke directions. Count only samples
// near a measured endpoint in all three channels, including shades of one hue.
function printRatio(p: LetteringPalette, axis: Pair, layout: LetteringLayout) {
  if (!printIntent(layout, axis)) return;
  const votes = [0, 0, 0, 0],
    [first, second] = axis.tones;
  for (const s of p.samples) {
    const direction = Number(s.step === 1);
    if (matchesPrint(s.color, first)) votes[direction]++;
    else if (matchesPrint(s.color, second)) votes[2 + direction]++;
  }
  const main = votes[0] + votes[1],
    accent = votes[2] + votes[3],
    total = main + accent;
  if (total < 0.95 * p.samples.length || Math.min(...votes) < total * 0.05)
    return;
  if (Math.min(main, accent) < 0.18 * total) return;
  return accent / total;
}

type Stroke = {
  x: number;
  y: number;
  size: number;
  vote: number;
  side: number;
};

// Prefer strokes supported by the original color field. Nearby strokes
// with similar support can otherwise merge into a single patch of accent.
function distribute(strokes: Stroke[], ratio: number) {
  if (strokes.length < 6 || strokes.length > 64) return false;
  const mass = strokes.reduce((n, s) => n + s.size, 0),
    scale = (4 * mass) / strokes.length;
  let remaining = mass * ratio,
    count = 0;
  while (remaining > 0) {
    const best = strokes.reduce((a, b) => (a.vote > b.vote ? a : b));
    if (best.vote < 0.2 || remaining < best.size * 0.5) break;
    remaining -= best.size;
    count++;
    best.side = 1;
    best.vote = -1;
    for (const s of strokes) {
      const d = (s.x - best.x) ** 2 + (s.y - best.y) ** 2;
      s.vote -= 0.5 * Math.exp(-d / scale);
    }
  }
  return count >= 2 && Math.abs(remaining) < 0.08 * mass;
}

// Keep a blank row on either side of the ink for the border test.
// This preserves visit order and excludes empty page margins from the queue.
function strokeRows({ width: w, height: h, data }: PNG) {
  const n = w * h;
  let first = 0,
    last = n - 1;
  while (first < n && data[first * 4 + 3] <= 128) first++;
  while (last >= first && data[last * 4 + 3] <= 128) last--;
  const start = w * Math.max(0, Math.floor(first / w) - 1);
  const end = w * Math.min(h, Math.floor(last / w) + 2);
  return { start, end };
}

// Only the model supplies components. Use the source for an ink ratio
// and interpolated votes without transferring any source letter shapes.
function printedStrokes(
  model: PNG,
  f: InkFrame,
  colors: ReturnType<typeof letteringColors>,
  axis: Pair,
  ratio: number,
) {
  const { width: w, data } = model;
  const { start, end } = strokeRows(model);
  // One byte per label and a temporary four-byte queue per pixel. Both
  // belong to a single finish pass and never enter the stored paint plan.
  const ids = new Uint8Array(end - start);
  for (let i = 0; i < ids.length; i++)
    ids[i] = Number(data[4 * (i + start) + 3] <= 128);
  const strokes: Stroke[] = [],
    rgb = new Float64Array(3);
  visitLetteringCounters(ids, w, (queue, size) => {
    if (size < 64 || strokes.length > 64) return;
    let x = 0,
      y = 0,
      vote = 0,
      n = 0;
    for (let k = 0; k < size; k++) {
      const i = queue[k] + start;
      ids[i - start] = strokes.length + 2;
      if (k % 5) continue;
      const u = (i % w) - f.x + 0.5,
        v = Math.floor(i / w) - f.y + 0.5;
      interpolateInk(colors, u / f.w, v / f.h, rgb);
      vote += axis.mix(rgb);
      x += u;
      y += v;
      n++;
    }
    strokes.push({ x: x / n, y: y / n, size, vote: vote / n, side: 0 });
  });
  if (!distribute(strokes, ratio)) return;
  return (k: number) => {
    const id = ids[k / 4 - start];
    if (id >= 2) return axis.tones[strokes[id - 2].side];
  };
}

// Round before saturating each channel. Native clamping alone rounds ties to even.
// Respect both the model stroke and the final mask, including cleared gaps.
// Non-ink, outlines and the partial outer half of a boundary remain untouched.
function correct(
  model: PNG,
  relation: NonNullable<ReturnType<typeof fit>>,
  axis: ReturnType<typeof twoInks>,
  press: ReturnType<typeof printedStrokes>,
) {
  const { base, drawn, slope } = relation;
  const targetInk = new Float64Array(3);
  const corrected = new Uint8ClampedArray(3);
  return (
    rgb: Float64Array,
    k: number,
    output: Uint8Array,
    offset: number,
    alpha: number,
  ) => {
    const coverage = Math.min(alpha, model.data[k + 3]);
    if (coverage <= 128) return;
    const amount = Math.min(1, (coverage - 128) / 96);
    const flat = press?.(k);
    if (axis && !flat) separation(axis, rgb, targetInk);
    const tone = flat ?? (axis ? targetInk : rgb);
    const grain = flat ? 0.2 : 0.76;
    for (let j = 0; j < 3; j++) {
      const residual =
        model.data[k + j] - drawn[j] - slope * (rgb[j] - base[j]);
      const target = tone[j] + grain * Math.max(-28, Math.min(28, residual));
      const previous = output[offset + j];
      corrected[j] = Math.round(previous + amount * (target - previous));
    }
    output.set(corrected, offset);
  };
}
