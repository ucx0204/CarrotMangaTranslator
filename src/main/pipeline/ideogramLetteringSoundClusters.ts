import {
  trySoundField,
  tryShadowLetters,
} from "../runtimeSupport/nativeSoundLayout";
import type { PNG } from "pngjs";
import { visitPrintedInk } from "./ideogramLetteringStroke";
import type { SoundCell } from "./ideogramLetteringSoundLayout";
import { printWidths } from "./ideogramLetteringSoundInk";
import { titleIslands } from "./ideogramLetteringNumeralShape";
import { letteringReferenceFrame } from "./ideogramLetteringTitleEvidence";
import type { BBox } from "../../shared/textTypes";

type Size = { width: number; height: number };
export type SoundPoint = { x: number; y: number };
type Axis = keyof SoundPoint;

// A white keyline on dark lettering and white lettering over a shadow
// have opposite print polarity. Look for diffuse shading first, then for
// enclosed, bright strokes with some margin on all sides.
function diffuse({ width: w, height: h, data }: PNG) {
  let soft = 0,
    hard = 0,
    ink = 0;
  const n = w * h;
  for (let i = 2 * w; i < n - 2 * w; i += 3) {
    const k = 4 * i + 1,
      v = data[k];
    if (Math.abs(data[k - 1] - data[k + 1]) > 38) return false;
    if (v < 80) ink++;
    if (v < 75 || v > 195) continue;
    const edge =
      Math.abs(data[k - 8] - data[k + 8]) +
      Math.abs(data[k - 8 * w] - data[k + 8 * w]);
    if (edge > 7 && edge < 65) soft++;
    if (edge > 120) hard++;
  }
  return ink > n * 0.021 && soft > Math.max(n * 0.018, hard * 2);
}
export function shadowLetters(src: PNG) {
  return tryShadowLetters(src) ?? (diffuse(src) && enclosedWhite(src));
}
function enclosedWhite(src: PNG) {
  const { width: w, height: h, data } = src,
    n = w * h;
  const bright = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (data[4 * i + 1] > 217) bright[i] = 255;
  const parts = titleIslands(bright, w, n * 0.008);
  let covered = 0;
  for (const b of parts) {
    if (
      b.x < w * 0.08 ||
      b.y < h * 0.08 ||
      b.x + b.w > w * 0.92 ||
      b.y + b.h > h * 0.92
    )
      continue;
    let core = 0;
    for (const i of b.indices) if (data[i * 4 + 1] > 248) core++;
    if (core > b.indices.length * 0.56) covered += b.indices.length;
  }
  return covered > n * 0.058;
}

// Only strokes that disappeared contribute to the pen weight. A black
// panel or balloon frame can occupy more of the region than the letters.
function penWidth(src: PNG, clean: PNG) {
  const mask = new Uint8Array(src.width * src.height);
  let rim = 0,
    ink = 0,
    dark = 0;
  for (let i = 0; i < mask.length; i++) {
    const k = 4 * i + 1,
      v = src.data[k];
    const delta = clean.data[k] - v;
    if (v < 115 && delta > 38) {
      mask[i] = 255;
      ink++;
    } else if (v < 115) dark++;
    else if (v > 206 && delta < -65) rim++;
  }
  const measure = printWidths(mask, src.width),
    broad = measure(0.93);
  const outlined =
    dark > mask.length * 0.08 && rim > Math.max(mask.length * 0.07, ink * 1.35);
  return {
    width: Math.min(42.5, broad),
    uniformity: measure(0.42) / Math.max(1, broad),
    outlined,
  };
}
// Use the erased background only as evidence. The original page owns the
// contours. Ignore isolated changes in hatching and the fitted paper border.
export function clearedPoints(src: PNG, clean: PNG, target: Size) {
  if (clean.width !== src.width || clean.height !== src.height) return;
  const area = letteringReferenceFrame(src, target);
  const native = trySoundField(src, clean, area);
  if (native !== undefined) return native ?? undefined;
  return samplePoints(src, clean, area);
}
function samplePoints(src: PNG, clean: PNG, area: BBox) {
  const { width: w, height: h, data } = src;
  const points: SoundPoint[] = [];
  const step = Math.max(2, Math.round(Math.min(w, h) / 145));
  const radius = Math.max(1, Math.floor(step / 2)) * 4;
  let colored = 0;
  const endX = Math.min(area.x + area.w, w - step),
    endY = Math.min(area.y + area.h, h - step);
  for (let y = Math.max(step, area.y); y < endY; y += step)
    for (let x = Math.max(step, area.x); x < endX; x += step) {
      const k = 4 * (y * w + x) + 1,
        v = data[k];
      if (v >= 105 || clean.data[k] - v < 53) continue;
      if (Math.abs(data[k - 1] - v) + Math.abs(data[k + 1] - v) > 39) colored++;
      const edge =
        data[k - radius] +
        data[k + radius] +
        data[k - w * radius] +
        data[k + w * radius];
      if (edge > 575) continue;
      points.push({
        x: ((x - area.x) * w) / area.w,
        y: ((y - area.y) * h) / area.h,
      });
    }
  const density = (points.length * step * step) / (area.w * area.h);
  if (colored > points.length * 0.08 || density < 0.009 || density > 0.42)
    return;
  const { width, outlined, uniformity } = penWidth(src, clean);
  return {
    points,
    density,
    outlined,
    uniformity,
    pen: width / Math.sqrt(area.w * area.h),
  };
}

function sorted(points: SoundPoint[], axis: Axis) {
  return points.map((p) => p[axis]).sort((a, b) => a - b);
}
export function soundExtent(points: SoundPoint[], trim = 0.025): BBox {
  const xs = sorted(points, "x"),
    ys = sorted(points, "y");
  const l = Math.floor(points.length * trim),
    r = points.length - 1 - l;
  return { x: xs[l], y: ys[l], w: xs[r] - xs[l], h: ys[r] - ys[l] };
}

// Find the gap closest to an expected word boundary, allowing for
// punctuation and different stroke counts. A single stray pixel is not a
// new beat. Evaluate the lower/upper quantiles rather than adjacent pixels.
function divide(
  points: SoundPoint[],
  axis: Axis,
  extent: number,
  share: number,
) {
  const list = [...points].sort((a, b) => a[axis] - b[axis]);
  const n = points.length;
  const pad = Math.max(1, Math.floor(n * 0.019));
  const trim = Math.max(pad, Math.floor(n * 0.145));
  let best = 0,
    split = 0,
    gap = 0;
  for (let i = trim; i < n - trim; i++) {
    const width = (list[i + pad][axis] - list[i - pad][axis]) / extent;
    const error = i / n - share;
    const merit = (width + 0.075) / (1 + 31 * error * error);
    if (merit > best) {
      best = merit;
      split = i;
      gap = width;
    }
  }
  return { before: list.slice(0, split), after: list.slice(split), gap };
}
export function splitRun(
  points: SoundPoint[],
  axis: Axis,
  count: number,
  grid: Size,
): SoundPoint[][] {
  if (count === 1) return [points];
  const extent = axis === "x" ? grid.width : grid.height;
  const left = Math.floor(count / 2);
  const { before, after } = divide(points, axis, extent, left / count);
  return [
    ...splitRun(before, axis, left, grid),
    ...splitRun(after, axis, count - left, grid),
  ];
}
function weight(points: SoundPoint[]) {
  const { w, h } = soundExtent(points, 0.056);
  return w * h;
}
// A common empty band separates parallel tracks. Divide each occupied
// track independently, so that a missing corner stays empty.
function scatter(
  points: SoundPoint[],
  count: number,
  vertical: boolean,
  grid: Size,
) {
  const across = vertical ? "x" : "y";
  const { before, after, gap } = divide(
    points,
    across,
    vertical ? grid.width : grid.height,
    0.5,
  );
  if (gap < 0.12) return splitRun(points, vertical ? "y" : "x", count, grid);
  const first = weight(before),
    total = first + weight(after);
  if (!total) return;
  const n = Math.min(
    count - 1,
    Math.max(1, Math.round((count * first) / total)),
  );
  const groups = [
    ...splitRun(before, "x", n, grid),
    ...splitRun(after, "x", count - n, grid),
  ];
  return vertical ? groups.reverse() : groups;
}
export function soundClusters(
  points: SoundPoint[],
  count: number,
  vertical: boolean,
  grid: Size,
) {
  if (points.length < count * 22) return;
  const groups = scatter(points, count, vertical, grid);
  if (!groups || groups.some((p) => p.length < (points.length * 0.22) / count))
    return;
  return groups.map((p) => soundExtent(p, 0.08));
}

// Keep the width of a trailing syllable close to the actual lettering.
// A wide first impact can share the selection with a much smaller tail.
export function localPress(
  points: SoundPoint[],
  y: number,
  pitch: number,
  span: number,
  center: number,
) {
  const ink = points.filter((p) => Math.abs(p.y - y) < pitch * 0.48);
  if (ink.length < 8) return { x: center, width: span };
  const xs = sorted(ink, "x"),
    end = Math.floor(ink.length * 0.035);
  const left = xs[end],
    right = xs[xs.length - 1 - end];
  const x = (left + right + xs[Math.floor(xs.length / 2)] * 2) / 4;
  const width = Math.min(span, Math.max(span * 0.64, (right - left) * 1.22));
  return { x, width };
}

type Stroke = SoundPoint & { length: number; thickness: number; angle: number };
// A lengthener is a stroke, not another syllable. Its closed printed
// interior gives us its direction, length and thickness independently
// of the number of characters in the two translated fragments.
export function printedStroke(src: PNG, q: Uint32Array, n: number) {
  const { data, width: w } = src;
  let x = 0,
    y = 0,
    xx = 0,
    xy = 0,
    yy = 0,
    detail = 0;
  for (let j = 0; j < n; j++) {
    const i = q[j],
      a = i % w,
      b = (i - a) / w,
      k = 4 * i + 1;
    x += a;
    y += b;
    xx += a * a;
    xy += a * b;
    yy += b * b;
    if (a < 2 || a >= w - 2 || b < 2 || b >= src.height - 2) continue;
    const average =
      (data[k - 8] + data[k + 8] + data[k - 8 * w] + data[k + 8 * w]) / 4;
    if (Math.abs(data[k] - average) > 50) detail++;
  }

  x /= n;
  y /= n;
  xx = xx / n - x * x;
  xy = xy / n - x * y;
  yy = yy / n - y * y;
  const total = xx + yy,
    d = Math.hypot(xx - yy, 2 * xy);
  return {
    x,
    y,
    detail: detail / n,
    length: Math.sqrt(6 * (total + d)),
    thickness: Math.sqrt(6 * Math.max(0, total - d)),
    angle: Math.atan2(2 * xy, xx - yy) / 2,
  };
}

function printedStrokes(src: PNG) {
  const out: Stroke[] = [];
  visitPrintedInk(src, (q, n) => {
    const item = printedStroke(src, q, n);
    if (item.detail >= 0.26 && item.length > item.thickness * 1.72)
      out.push(item);
  });
  return out.sort((a, b) => b.length - a.length);
}

function measuredMarks(src: Size, marks: Stroke[]) {
  const { width: w, height: h } = src;
  return marks
    .sort((a, b) => a.x - b.x)
    .map((m) => {
      const angle = m.angle + Math.PI / 2;
      const size = Math.min(h * 0.25, m.length * 1.5);
      const mx = Math.max(
        size / 2,
        Math.min(w - size / 2, m.x - Math.sin(angle) * size * 0.12),
      );
      const my = Math.min(h - size * 0.57, m.y + Math.cos(angle) * size * 0.15);
      const width = Math.min(size * 0.4, m.thickness * 1.19);
      return {
        x: mx - width / 2,
        y: my - size / 2,
        w: width,
        h: size,
        angle,
        stretch: true,
      };
    });
}

function flankingCells(
  start: number,
  end: number,
  parts: Stroke[],
  n: number,
  top: number,
  bottom: number,
): SoundCell[] {
  const pitch = (end - start) / n;
  const center =
    parts.reduce((v, p) => v + p.y * p.length, 0) /
    parts.reduce((v, p) => v + p.length, 0);
  const lead = parts[0].angle;
  const tilt =
    Math.abs(lead) > Math.PI / 4
      ? lead - (Math.sign(lead) * Math.PI) / 2
      : lead;
  const angle = Math.max(-0.24, Math.min(0.24, tilt * 0.68));
  const w = pitch * 0.81,
    h = Math.min(pitch * 1.21, (bottom - top) * 0.83);
  const y = Math.max(
    top + ((bottom - top - h) / 2) * 0.42,
    Math.min(bottom - h - (bottom - top - h) * 0.21, center - h / 2),
  );
  return Array.from({ length: n }, (_, i) => ({
    x: start + (i + 0.5) * pitch - w / 2,
    y,
    w,
    h,
    angle,
  }));
}
export function measuredLeader(src: PNG, text: string) {
  const m = /^([가-힣]+)[ー—―–]([가-힣]+)([!?]*)$/u.exec(text);
  if (!m) return;
  const { width: w, height: h } = src;
  const items = printedStrokes(src);
  const bar = items.find(
    (p) =>
      Math.abs(p.angle) < 0.5 &&
      p.length > w * 0.19 &&
      p.thickness < p.length * 0.32 &&
      Math.abs(p.x / w - 0.5) < 0.18,
  );
  if (!bar) return;
  const left = items.filter((p) => p.x < bar.x - bar.length * 0.3);
  const right = items.filter((p) => p.x > bar.x + bar.length * 0.3);
  const tail = right.filter(
    (p) => p.y > h * 0.61 && p.angle < 0 && p.length < h * 0.36,
  );
  if (
    !left.length ||
    tail.length !== m[3].length ||
    right.length === tail.length
  )
    return;
  const marks = measuredMarks(src, tail);
  const width = Math.min(bar.length, w * 0.36);
  const height = Math.min(h * 0.14, Math.max(h * 0.055, bar.thickness * 1.12));
  const half = (Math.abs(Math.sin(bar.angle)) * width + height) / 2;
  if (bar.y - half < h * 0.035 || bar.y + half > h * 0.965) return;
  const yMax = Math.min(h * 0.94, ...marks.map((c) => c.y));
  return [
    ...flankingCells(
      w * 0.035,
      bar.x - width / 2,
      left,
      m[1].length,
      h * 0.055,
      h * 0.93,
    ),
    {
      x: bar.x - width / 2,
      y: bar.y - height / 2,
      w: width,
      h: height,
      angle: bar.angle,
      stretch: true,
    },
    ...flankingCells(
      bar.x + width / 2,
      w * 0.97,
      right.filter((p) => !tail.includes(p)),
      m[2].length,
      h * 0.1,
      yMax,
    ),
    ...marks,
  ];
}
