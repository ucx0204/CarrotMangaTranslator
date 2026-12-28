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
function move(layer: PNG, lanes: Lane[], vertical: boolean, span: number) {
  const { data, width: w, height: h } = layer;
  const n = vertical ? w : h,
    step = vertical ? 1 : w;
  const row = new Uint8Array(n);
  const count = vertical ? h : w;
  const track = carriage(layer, lanes, vertical, span);
  for (let i = 0; i < count; i++) {
    const { left, right } = track[i];
    if (right - left < span * 0.29 || right - left === span) continue;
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

export function soundClearance(src: PNG, clean: PNG, target: Size) {
  if (src.width !== clean.width || src.height !== clean.height) return;
  const { width: w, height: h } = src;
  const vertical = target.height > target.width;
  if (Math.max(w, h) < Math.min(w, h) * 1.24) return;
  const frame = letteringReferenceFrame(src, target);
  const span = vertical ? w : h;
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
