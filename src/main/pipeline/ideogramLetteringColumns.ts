import {
  regularTitleLines,
  reserveTitleBreaks,
  fitTitleStacks,
  titleGroups,
  isVerticalTitle,
  titleLength,
} from "./ideogramLetteringTitleReading";
import {
  titleTracks,
  printReverseLine,
  preservePaperEdge,
} from "./ideogramLetteringTitleTrack";
import { applyTitleGradient } from "./ideogramLetteringTitleGradient";
import {
  matchTitleStyle,
  titleReference,
} from "./ideogramLetteringTitleReference";
import {
  printTitleRules,
  ruledTitleCells,
} from "./ideogramLetteringTitleRules";
import { emphasizedRow } from "./ideogramLetteringTitleEmphasis";
import { soundCaption } from "./ideogramLetteringSoundCaption";
import { badgeTitle } from "./ideogramLetteringTitleBadges";
import type { PNG } from "pngjs";
import { strokeCenter, mapPrintedRows } from "./ideogramLetteringTitleEvidence";
import type { RGB } from "./ideogramLetteringPixels";
import type { BBox } from "../../shared/textTypes";
import type { SoundComposition } from "./ideogramLetteringSoundLayout";
import { columnSamples } from "./ideogramLetteringTitlePanels";
import {
  measureColumnInk,
  printColumnInk,
  type ColumnCell,
} from "./ideogramLetteringColumnInk";

type Samples = ReturnType<typeof columnSamples>;
type Lane = BBox & {
  capacity: number;
  slope?: number;
  ink?: RGB;
  light?: boolean;
  panels?: boolean;
  extra?: number;
  flank?: boolean;
  reverse?: boolean;
};
type Stack = {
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

function stacks(src: PNG) {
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

function continues(src: PNG, t: Stack) {
  const { width: w, data } = src;
  let ink = 0;
  for (
    let y = t.bottom;
    y < Math.min(src.height, t.bottom + t.size * 1.25);
    y++
  )
    for (let x = Math.floor(t.x - t.size * 0.48); x < t.x + t.size * 0.48; x++)
      if (data[4 * (y * w + x)] < 110) ink++;
  return ink > t.size * t.size * 0.095;
}

function printedEnd(rays: Samples, h: number) {
  const density = new Float32Array(24);
  for (const ray of rays)
    density[Math.floor((ray.y / h) * density.length)] += ray.weight;
  const cut = Math.max(...density) * 0.115;
  let end = density.length;
  while (end > 0 && density[end - 1] <= cut) end--;
  return Math.min(h * 0.942, ((end + 0.25) * h) / density.length);
}

// Use the measured columns of reverse type as anchors. Text may continue
// below a strip, or the next column may broaden into the free space.
function anchored(src: PNG, n: number, samples: Samples) {
  const columns = stacks(src);
  if (!columns.length) return;
  const { width: w, height: h } = src,
    lanes: Lane[] = [];
  let right = w * 0.95,
    extra = 0;
  function body(left: number, end: number) {
    const width = end - left;
    const rays = samples.filter(
      (s) => s.x >= left && s.x < end && s.width < width * 0.5,
    );
    const weight = rays.reduce((sum, s) => sum + s.weight, 0);
    const center =
      weight > 10
        ? rays.reduce((sum, s) => sum + s.x * s.weight, 0) / weight
        : (left + end) / 2;
    const start = Math.max(left, center - width * 0.5);
    const bottom = weight > 10 ? printedEnd(rays, h) : h * 0.93;
    const height = Math.max(h * 0.48, bottom - h * 0.077);
    lanes.push({
      x: start,
      y: h * 0.077,
      w: end - start,
      h: height,
      extra,
      capacity: (h * 0.86) / (width * 0.86),
      flank: true,
    });
    extra = 0;
  }
  for (const t of columns) {
    const span = t.size * 1.46;
    const end = t.x + span / 2;
    if (end - right > t.size * 0.18) return;
    if (right - end > span * 0.84) body(end, right);
    lanes.push({
      x: t.x - t.size / 2,
      y: t.y,
      w: t.size,
      h: t.bottom - t.y,
      panels: true,
      capacity: t.count,
    });
    const start = t.bottom + h * 0.012,
      height = h * 0.88 - start;
    if (height > span && continues(src, t)) {
      lanes.push({
        x: t.x - span / 2,
        y: start,
        w: span,
        h: height,
        capacity: height / span,
      });
    } else extra += span;
    right = t.x - span / 2;
  }
  if (right > w * 0.21) body(w * 0.05, right);
  const total = lanes.reduce((a, b) => a + b.capacity, 0);
  if (lanes.length <= n / 2 && total < 1.65 * n)
    return fitTitleStacks(lanes, n, total);
}

type Group = NonNullable<ReturnType<typeof titleGroups>>[number];
function panelCells(lane: Lane, group: Group): ColumnCell[] {
  const pitch = lane.h / group.length;
  const side = Math.min(lane.w * 1.18, pitch * 0.9);
  return group.map((_, i) => {
    const cx = lane.x + lane.w / 2,
      cy = lane.y + pitch * (i + 0.5);
    const panel = { x: cx - side / 2, y: cy - side / 2, w: side, h: side };
    const d = side * 0.78;
    return {
      x: cx - d / 2,
      y: cy - d / 2,
      w: d,
      h: d,
      panel,
      ink: [255, 255, 255],
      glow: 0,
    };
  });
}

type Item = {
  scale: number;
  before: number;
  punctuation: boolean;
  style: ReturnType<typeof measureColumnInk>;
};

// An emphasis run rarely starts on the final syllable of the preceding word.
function balanceWords(items: Item[]) {
  let first = 0;
  for (let end = 1; end <= items.length; end++) {
    if (end < items.length && !items[end].before) continue;
    const word = items.slice(first, end).filter((i) => !i.punctuation);
    const accents = word.filter((i) => i.scale > 1.25);
    if (accents.length && accents.length !== word.length) {
      const style =
        accents.length > word.length / 2 ? accents[0].style : word[0].style;
      for (const i of word) {
        i.scale = style.scale;
        i.style = style;
      }
    }
    first = end;
  }
}

function bodyCells(
  samples: Samples,
  lane: Lane,
  group: Group,
  vertical: boolean,
  aspect: number,
) {
  const { x, y, w, h } = lane;
  const across = vertical ? w : h,
    along = vertical ? h : w;
  const gap = vertical ? 0.15 : 0.32;
  const items = group.map(({ c, space }, i) => {
    const u = (along * (i + 0.5)) / group.length;
    const center = vertical ? y + u : x + u;
    const laneCenter = strokeCenter(lane, vertical, center);
    const style = measureColumnInk(
      samples,
      vertical ? laneCenter : center,
      vertical ? center : laneCenter,
      vertical ? across : along / group.length,
      vertical ? along / group.length : across,
      !!lane.flank,
    );
    if (!lane.extra) style.scale = Math.min(1.12, style.scale);
    const punctuation = /^[.。,，、]$/u.test(c);
    const scale = punctuation ? 0.44 : style.scale;
    const angle = vertical && /[―—…⋯]/u.test(c) ? Math.PI / 2 : undefined;
    return { style, scale, before: space ? gap : 0, punctuation, angle };
  });
  if (lane.extra) balanceWords(items);
  const total = items.reduce((sum, item) => sum + item.scale + item.before, 0);
  const unit = vertical
    ? along / total
    : Math.min(along / total, (across * 1.59) / aspect);
  const px = unit * aspect;
  let cursor = vertical ? y : x + (along - unit * total) * 0.5;
  return items.map(
    ({ style, scale, before, punctuation, angle }): ColumnCell => {
      cursor += before * unit;
      const center = cursor + (scale * unit) / 2;
      cursor += scale * unit;
      const extra = style.scale > 1 && vertical ? (lane.extra ?? 0) : 0;
      const space = across + extra;
      const width = Math.min(
        space * (punctuation ? 0.36 : 0.91),
        px * scale * 1.12,
      );
      const length = Math.min(unit * scale * 0.88, (width * 1.34) / aspect);
      const laneCenter = strokeCenter(lane, vertical, center);
      const offset = punctuation ? across * 0.23 : 0;
      const cx = vertical ? laneCenter + offset + extra * 0.25 : center;
      const cy = vertical ? center : laneCenter + offset;
      const cw = vertical ? width : length,
        ch = vertical ? length : width;
      return {
        x: cx - cw / 2,
        y: cy - ch / 2,
        w: cw,
        h: ch,
        angle,
        ink: lane.ink ?? style.ink,
        glow: lane.light ? 0 : style.glow,
      };
    },
  );
}

function linePlan(
  src: PNG,
  clean: PNG | undefined,
  vertical: boolean,
  n: number,
  target: { width: number; height: number },
): { samples: Samples; lanes: Lane[]; aspect: number; measured?: boolean } {
  const ratio = vertical
    ? target.width / target.height
    : target.height / target.width;
  const samples = columnSamples(src, vertical, !!clean);
  const stacks = vertical && anchored(src, n, samples);
  const aspect =
    (vertical ? src.width / src.height : src.height / src.width) / ratio;
  if (stacks) return { lanes: stacks, samples, aspect };
  const rows = titleTracks(src, clean, samples, vertical, n);
  if (rows)
    return {
      lanes: rows.lines,
      measured: true,
      aspect: 1,
      samples: rows.changed,
    };
  return { lanes: regularTitleLines(src, n, vertical, ratio), samples, aspect };
}
export function titleColumns(
  src: PNG,
  text: string,
  original: string,
  target: { width: number; height: number },
  style = src,
  clean?: PNG,
  automatic = true,
  styleClean?: PNG,
  compareRows = false,
): SoundComposition | undefined {
  const input = {
    ...titleReference(src, style, clean, styleClean, automatic),
    compareRows,
  };
  const auto = input.local;
  const n = titleLength(text, input.active);
  if (!n) return;
  if (n < 6 || n * target.height < 2.6 * target.width)
    return auto ? soundCaption(src, auto, text, target) : undefined;
  const vertical = isVerticalTitle(target, original);
  if (auto && !vertical) {
    const title = badgeTitle(src, auto, text, target);
    if (title) return title;
  }
  return composeColumns(src, input, text, target, n, vertical, original);
}
function composeColumns(
  src: PNG,
  input: ReturnType<typeof titleReference> & { compareRows: boolean },
  text: string,
  target: { width: number; height: number },
  n: number,
  vertical: boolean,
  original: string,
): SoundComposition | undefined {
  const { reference, clean } = input;
  const plan = linePlan(src, clean, vertical, n, target);
  const { lanes, samples, measured, aspect } = plan;
  if (reserveTitleBreaks(text, lanes, !!measured, input)) return;
  const groups = titleGroups(text, original, lanes, !!measured);
  if (!groups) return;
  const plate = measured ? input.local : undefined;
  const flat = vertical ? undefined : plate;
  const cells =
    ruledTitleCells(src, flat, target, plan, original, text, groups) ??
    lanes.flatMap((lane, i) => {
      if (lane.panels) return panelCells(lane, groups[i]);
      if (measured && !vertical && !lane.reverse) {
        const parts = emphasizedRow(
          { ...lane, slope: lane.slope ?? 0 },
          samples,
          groups[i],
        );
        if (parts) return parts;
      }
      const row = bodyCells(samples, lane, groups[i], vertical, aspect);
      if (lane.reverse) printReverseLine(row, lane, samples, vertical);
      else if (flat) applyTitleGradient(src, flat, lane, samples, row);
      return row;
    });
  if (reference) matchTitleStyle(cells, reference);
  if (plate) preservePaperEdge(cells, samples, plate);
  if (measured) mapPrintedRows(cells, src, target);
  const arrangement = vertical
    ? "columns, top to bottom, right to left"
    : "rows, left to right, top to bottom";
  return {
    cells,
    arrangement,
    fontFamily: "nanum-myeongjo",
    keepText: true,
    title: true,
    display: (layer, model) => {
      const ink = printColumnInk(layer, cells, model);
      return flat ? printTitleRules(ink, src, flat, target, lanes) : ink;
    },
  };
}
