import {
  trySoundShift,
  trySoundDivider,
  trySoundLanes,
} from "../runtimeSupport/nativeSoundLayout";
import type { PNG } from "pngjs";
import {
  titleIslands,
  type TitleIsland,
} from "./ideogramLetteringNumeralShape";
import { letteringReferenceFrame } from "./ideogramLetteringTitleEvidence";
import {
  clearedPoints,
  type SoundPoint,
} from "./ideogramLetteringSoundClusters";

type Size = { width: number; height: number };
type Lane = { left: number; right: number };
type Feature = Lane & { begin: number; end: number };
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

// A hole in a printed letter disappears along with its outline. Only
// protect enclosed shapes that also have an ink edge on the clean page.
function edgeRemains(data: PNG["data"], i: number, d: number) {
  for (let j = 1; j <= 4; j++) if (data[4 * (i + d * j) + 1] < 130) return true;
  return false;
}
function retained(src: PNG, mask: Uint8Array, island: TitleIsland) {
  const { width: w, data } = src;
  let same = 0,
    border = 0,
    dark = 0;
  for (const i of island.indices) {
    if (data[i * 4 + 1] > 182) same++;
    for (const d of [-1, 1, w, -w]) {
      if (mask[i + d]) continue;
      border++;
      if (edgeRemains(data, i, d)) dark++;
    }
  }
  return same > island.indices.length * 0.68 && dark > border * 0.52;
}
function shapes(src: PNG, clean: PNG, area: number, span: number) {
  const mask = new Uint8Array(src.width * src.height);
  for (let i = 0; i < mask.length; i++)
    if (clean.data[i * 4 + 1] > 200) mask[i] = 255;
  const parts = titleIslands(mask, src.width, area * 0.004);
  return parts.filter(
    (b) =>
      b.indices.length < area * 0.14 &&
      b.indices.length > b.w * b.h * 0.32 &&
      Math.min(b.w, b.h) > 0.1 * span &&
      Math.max(b.w, b.h) < Math.min(b.w, b.h) * 3.3 &&
      retained(src, mask, b),
  );
}
function sideOfInk(points: SoundPoint[], vertical: boolean, box: Feature) {
  let left = 0,
    right = 0,
    total = 0;
  for (const { x, y } of points) {
    const along = vertical ? y : x,
      across = vertical ? x : y;
    if (along < box.begin || along > box.end) continue;
    total++;
    if (across < box.left) left++;
    if (across > box.right) right++;
  }
  if (total < Math.max(24, points.length * 0.04)) return;
  if (left > total * 0.64) return -1;
  if (right > total * 0.64) return 1;
}

// Smoothly restore the full carriage of the stroke as it clears the
// artwork. A narrow stem beside a face can still have a long foot.
function bend(lanes: Lane[], box: Feature, side: number, span: number) {
  const pad = span * 0.033,
    reach = span * 0.76;
  const bound = side < 0 ? box.left - pad : box.right + pad;
  if (bound < span * 0.29 || bound > span * 0.71) return;
  for (let i = 0; i < lanes.length; i++) {
    const distance = Math.max(0, box.begin - i - pad, i - box.end - pad);
    const f = clamp(distance / reach, 0, 1);
    const k = f * f * (3 - 2 * f);
    const lane = lanes[i];
    if (side < 0) lane.right = Math.min(lane.right, bound + (span - bound) * k);
    else lane.left = Math.max(lane.left, bound * (1 - k));
  }
}
// A new stroke after a pen lift may start further out. Within an
// uninterrupted bar, keep both sides of the stroke moving together.
function carriage(layer: PNG, lanes: Lane[], vertical: boolean, span: number) {
  const { width: w, height: h, data } = layer;
  const length = vertical ? h : w,
    n = vertical ? w : h;
  const track = Array.from({ length }, (_, i) => ({
    ...lanes[Math.floor((i * lanes.length) / length)],
  }));
  const limit = (0.38 * span) / n;
  let pen = false;
  const follow = (i: number, previous: number) => {
    let ink = false;
    for (let j = 0; j < n; j++)
      if (data[(vertical ? i * w + j : j * w + i) * 4 + 3] > 72) {
        ink = true;
        break;
      }
    if (ink && pen) {
      const before = track[previous],
        next = track[i];
      next.right = Math.min(next.right, before.right + limit);
      next.left = Math.max(next.left, before.left - limit);
    }
    pen = ink;
  };
  for (let i = 0; i < length; i++) follow(i, i - 1);
  pen = false;
  for (let i = length - 1; i >= 0; i--) follow(i, i + 1);
  return track;
}
function keepLane({ left, right }: Lane, span: number) {
  return right - left < span * 0.29 || (left === 0 && right === span);
}
function move(layer: PNG, lanes: Lane[], vertical: boolean, span: number) {
  if (trySoundShift(layer, lanes, vertical, span)) return layer;
  const { data, width: w, height: h } = layer;
  const n = vertical ? w : h,
    step = vertical ? 1 : w;
  const row = new Uint8Array(n);
  const count = vertical ? h : w;
  const track = carriage(layer, lanes, vertical, span);
  for (let i = 0; i < count; i++) {
    if (keepLane(track[i], span)) continue;
    const { left, right } = track[i];
    const offset = vertical ? i * w : i;
    for (let x = 0; x < n; x++) row[x] = data[(offset + x * step) * 4 + 3];
    const factor = span / (right - left);
    for (let x = 0; x < n; x++) {
      const at = (x + 0.5 - (left * n) / span) * factor - 0.5;
      const a = Math.floor(at);
      const value = (row[a] ?? 0) * (1 - at + a) + (row[a + 1] ?? 0) * (at - a);
      data[(offset + x * step) * 4 + 3] = Math.round(value);
    }
  }
  return layer;
}

// Project across the clean drawing. A long dark run alone could be a
// coat, a stem or hatching. Require two light banks and part of the
// rule to have been hidden under the source lettering.
type PanelSide = {
  vertical: boolean;
  side: number;
  edge: number;
  restored: number;
};
type Frame = ReturnType<typeof letteringReferenceFrame>;
function divider(
  src: PNG,
  clean: PNG,
  frame: Frame,
  vertical: boolean,
  side: number,
) {
  const across = vertical ? frame.w : frame.h,
    along = vertical ? frame.h : frame.w;
  const step = vertical ? 1 : src.width,
    row = vertical ? src.width : 1;
  const start =
    frame.y * src.width + frame.x + (side < 0 ? 0 : (across - 1) * step);
  const count = Math.min(64, along),
    dark = (x: number) => {
      let hits = 0;
      for (let t = 0; t < count; t++) {
        const y = Math.floor(((t + 0.5) * along) / count);
        if (clean.data[4 * (start + row * y - x * side * step) + 1] < 75)
          hits++;
        else if (t + 1 - hits > count * 0.08) return false;
      }
      return true;
    };
  const band = darkBand(dark, across);
  if (!band) return;
  const { first, edge } = band;
  const restored = hiddenDivider(src, clean, {
    across,
    along,
    row,
    start,
    step: side * step,
    first,
    edge,
  });
  if (restored) return { vertical, side, edge: edge / across, restored };
}
function darkBand(dark: (x: number) => boolean, across: number) {
  for (let x = Math.round(across * 0.045); x < across * 0.38; x++) {
    if (!dark(x)) continue;
    const first = x;
    do {
      x++;
    } while (x < across * 0.38 && dark(x));
    if (x - first < Math.max(2, across * 0.012)) continue;
    if (x < across * 0.36 && x - first <= across * 0.085)
      return { first, edge: x };
    return;
  }
}
function hiddenDivider(
  src: PNG,
  clean: PNG,
  {
    across,
    along,
    row,
    start,
    step,
    first,
    edge,
  }: {
    across: number;
    along: number;
    row: number;
    start: number;
    step: number;
    first: number;
    edge: number;
  },
) {
  const gap = Math.max(2, Math.round(across * 0.019));
  let restored = 0,
    inner = 0,
    outer = 0;
  for (let y = 0; y < along; y++) {
    const i = start + y * row;
    if (clean.data[(i - (edge + gap) * step) * 4 + 1] > 184) inner++;
    if (clean.data[(i - (first - gap) * step) * 4 + 1] > 158) outer++;
    for (let x = first; x < edge; x++) {
      const k = (i - x * step) * 4 + 1;
      if (src.data[k] > 193 && clean.data[k] < 95) restored++;
    }
  }
  if (
    inner < 0.68 * along ||
    outer < 0.36 * along ||
    restored < 0.24 * (edge - first) * along
  )
    return;
  return restored;
}
function repairedPanelEdge(src: PNG, clean: PNG, target: Size) {
  if (src.width !== clean.width || src.height !== clean.height) return;
  const frame = letteringReferenceFrame(src, target);
  if (Math.min(frame.w, frame.h) < 64) return;
  const native = trySoundDivider(src, clean, frame);
  if (native !== undefined) return native ?? undefined;
  return detectDivider(src, clean, frame, target);
}
function detectDivider(src: PNG, clean: PNG, frame: Frame, target: Size) {
  let rule: PanelSide | undefined;
  for (const vertical of [true, false])
    for (const side of [-1, 1]) {
      const d = divider(src, clean, frame, vertical, side);
      if (!d) continue;
      if (rule) return;
      rule = d;
    }
  if (!rule) return;
  const points = clearedPoints(src, clean, target)?.points;
  if (!points) return;
  if (onInnerSide(src, rule, points)) return rule;
}
function onInnerSide(src: PNG, rule: PanelSide, points: SoundPoint[]) {
  const span = rule.vertical ? src.width : src.height;
  let outside = 0,
    near = 0;
  for (const p of points) {
    const x = (rule.vertical ? p.x : p.y) / span;
    const d = (rule.side < 0 ? x : 1 - x) - rule.edge;
    if (d < 0) outside++;
    else if (d < 0.18) near++;
  }
  return outside <= points.length * 0.14 && near >= points.length * 0.08;
}

// Translate the whole impression first. Keep the stroke height and the
// distances between components intact unless the ink actually needs space.
function besidePanel(layer: PNG, { vertical, side, edge }: PanelSide) {
  const n = vertical ? layer.width : layer.height,
    step = vertical ? 1 : layer.width;
  let first = n,
    last = -1;
  for (let i = 0, k = 3; k < layer.data.length; i++, k += 4) {
    if (layer.data[k] <= 2) continue;
    const x = vertical ? i % n : Math.floor(i / step);
    const j = side < 0 ? x : n - 1 - x;
    first = Math.min(first, j);
    last = Math.max(last, j);
  }
  const start = Math.ceil((edge + 0.034) * n),
    end = Math.floor(0.974 * n);
  if (first >= start) return layer;
  const scale = Math.min(1, (end - start) / (last - first + 1));
  if (scale < 0.74) return layer;
  const delta = start - scale * first;
  const left = side < 0 ? delta : n - (delta + n * scale);
  const lane = { left, right: left + n * scale };
  return move(layer, [lane], vertical, n);
}

type ClearSound = (layer: PNG, pass?: "retouch") => PNG;
export function soundClearance(
  src: PNG,
  clean: PNG,
  target: Size,
): ClearSound | undefined {
  if (src.width !== clean.width || src.height !== clean.height) return;
  const panel = repairedPanelEdge(src, clean, target);
  if (panel) return (layer: PNG) => besidePanel(layer, panel);
  // A freehand pass can lengthen a stem across a straight border again.
  // A contour bend, in contrast, is relative to the unadjusted template.
  const bend = objectClearance(src, clean, target);
  if (bend) return (layer, pass) => (pass === "retouch" ? layer : bend(layer));
}
function objectClearance(src: PNG, clean: PNG, target: Size) {
  const { width: w, height: h } = src;
  const vertical = target.height > target.width;
  if (Math.max(w, h) < Math.min(w, h) * 1.24) return;
  const frame = letteringReferenceFrame(src, target);
  const span = vertical ? w : h;
  const native = trySoundLanes(src, clean, frame, vertical);
  if (native === null) return;
  if (native) return (layer: PNG) => move(layer, native, vertical, span);
  const parts = shapes(
    src,
    clean,
    frame.w * frame.h,
    Math.min(frame.w, frame.h),
  );
  if (!parts.length) return;
  const field = clearedPoints(src, clean, target);
  if (!field) return;
  const lanes = Array.from({ length: vertical ? h : w }, () => ({
    left: 0,
    right: span,
  }));
  for (const b of parts) {
    const x = ((b.x - frame.x) * w) / frame.w,
      y = ((b.y - frame.y) * h) / frame.h;
    const endX = x + (b.w * w) / frame.w,
      endY = y + (b.h * h) / frame.h;
    const box = vertical
      ? { begin: y, end: endY, left: x, right: endX }
      : { begin: x, end: endX, left: y, right: endY };
    const side = sideOfInk(field.points, vertical, box);
    if (side) bend(lanes, box, side, span);
  }
  if (!lanes.some((b) => b.right - b.left < span)) return;
  return (layer: PNG) => move(layer, lanes, vertical, span);
}

// Restoring a black panel rule under white edging adds darkness.
// Discount only the verified interruption of that rule.
export function clearedSoundDominates(
  src: PNG,
  clean: PNG,
  changed: number,
  reverse: number,
  target: Size = src,
) {
  if (changed < src.width * src.height * 0.018) return false;
  if (changed >= reverse * 1.5) return true;
  const panel = repairedPanelEdge(src, clean, target);
  return !!panel && changed >= (reverse - panel.restored) * 1.5;
}
