import type { PNG } from "pngjs";
import type { BBox } from "../../shared/textTypes";
import {
  titleIslands,
  type TitleIsland,
} from "./ideogramLetteringNumeralShape";
import { letteringReferenceFrame } from "./ideogramLetteringTitleEvidence";
import { clearedPoints } from "./ideogramLetteringSoundClusters";
import { motionBeats } from "./ideogramLetteringSoundTrail";
import { tryMotionBeats } from "../runtimeSupport/nativeSoundLayout";

type Size = { width: number; height: number };
type Mark = BBox & { hiddenInk: number; visible: boolean };
type Paper = {
  src: PNG;
  clean: PNG;
  mask: Uint8Array;
  frame: BBox;
  unit: number;
};

function enclosed(
  { frame, unit }: Paper,
  { x, y, w, h }: BBox,
  radius: number,
) {
  return (
    w >= unit * 0.13 &&
    h >= unit * 0.06 &&
    x >= frame.x + radius &&
    x + w <= frame.x + frame.w - radius &&
    y >= frame.y + radius &&
    y + h <= frame.y + frame.h - radius
  );
}

// Black strokes on black stock can be unchanged after erasing. Their
// surrounding white paint must be present in the scan and gone on the page.
function outlinedMark(paper: Paper, part: TitleIsland): Mark | undefined {
  const { src, clean, mask, unit } = paper;
  const { x, y, w, h, indices } = part;
  const radius = Math.max(2, Math.round(unit * 0.021));
  if (!enclosed(paper, part, radius)) return;
  const steps = [1, -1, src.width, -src.width];
  let dark = 0,
    erased = 0,
    visibleInk = 0,
    edges = 0,
    bright = 0,
    lost = 0;
  for (const i of indices) {
    const k = i * 4 + 1,
      v = src.data[k];
    dark += Number(v < 65);
    const cleared = clean.data[k] - v > 50;
    erased += Number(cleared);
    visibleInk += Number(v < 65 && cleared);
    for (const step of steps) {
      if (mask[i + step]) continue;
      edges++;
      const n = (i + radius * step) * 4 + 1,
        rim = src.data[n];
      if (rim < 175) continue;
      bright++;
      lost += Number(rim - clean.data[n] > 50);
    }
  }
  if (
    dark < indices.length * 0.56 ||
    bright < edges * 0.76 ||
    lost < edges * 0.41
  )
    return;
  const hidden = erased < indices.length * 0.1 && lost >= edges * 0.7;
  return {
    x,
    y,
    w,
    h,
    hiddenInk: hidden ? dark - visibleInk : 0,
    visible: visibleInk >= indices.length * 0.4,
  };
}

function frameForRow(marks: Mark[], paper: Paper) {
  const { src, frame, unit } = paper;
  const left = Math.min(...marks.map((p) => p.x));
  const right = Math.max(...marks.map((p) => p.x + p.w));
  const top = Math.min(...marks.map((p) => p.y));
  const bottom = Math.max(...marks.map((p) => p.y + p.h));
  const pad = Math.round(unit * 0.011);
  return {
    x: ((left - frame.x - pad) * src.width) / frame.w,
    y: ((top - frame.y) * src.height) / frame.h,
    w: ((right - left + 2 * pad) * src.width) / frame.w,
    h: ((bottom - top) * src.height) / frame.h,
  };
}

// Use only complete, separate beats of comparable dimensions. An ordinary
// change of scale between syllables remains the measured pen's decision.
function balanced(boxes: BBox[], src: Size) {
  const pitch = src.height / boxes.length;
  for (const [i, box] of boxes.entries()) {
    if (
      box.w < src.width * 0.26 ||
      box.w > src.width * 0.82 ||
      box.h < pitch * 0.54 ||
      box.h > pitch * 0.98
    )
      return false;
    if (i && boxes[i - 1].y + boxes[i - 1].h > box.y - pitch * 0.03)
      return false;
  }
  const heights = boxes.map((b) => b.h);
  return Math.min(...heights) >= Math.max(...heights) * 0.72;
}

function partialColumn(groups: Mark[][], missing: number) {
  if (groups.some((g) => g.length < 2 || g.length > 6)) return false;
  const hidden = groups.filter((g) => g.every((p) => p.hiddenInk > 0));
  if (!hidden.length || hidden.length === groups.length) return false;
  if (missing <= 0) return true;
  // Only credit ink from a fully hidden beat. Require two independently
  // erased strokes in a visible beat so a change in screentone cannot qualify.
  const recovered = hidden.flat().reduce((n, p) => n + p.hiddenInk, 0);
  return (
    recovered >= missing &&
    groups.some((g) => g.filter((p) => p.visible).length >= 2)
  );
}

export function outlinedVerticalFrames(
  src: PNG,
  clean: PNG,
  target: Size,
  text: string,
  missingDensity = 0,
) {
  if (
    target.height < target.width * 1.5 ||
    !/^[가-힣]{2,4}$/u.test(text) ||
    src.width !== clean.width ||
    src.height !== clean.height
  )
    return;
  const frame = letteringReferenceFrame(src, target);
  const pitch = frame.h / text.length,
    unit = Math.min(frame.w, pitch);
  const mask = new Uint8Array(src.width * src.height);
  for (let p = 0; p < mask.length; p++)
    if (src.data[4 * p + 1] < 125) mask[p] = 255;
  const paper = { src, clean, mask, frame, unit };
  const groups = Array.from(text, (): Mark[] => []);
  for (const part of titleIslands(mask, src.width, frame.w * frame.h * 0.002)) {
    const mark = outlinedMark(paper, part);
    if (mark) groups[Math.floor((part.cy - frame.y) / pitch)].push(mark);
  }
  if (!partialColumn(groups, missingDensity * frame.w * frame.h)) return;
  const boxes = groups.map((g) => frameForRow(g, paper));
  if (balanced(boxes, src)) return boxes;
}

export function motionInkField(
  src: PNG,
  clean: PNG,
  target: Size,
  text?: string,
) {
  return verticalField(
    src,
    clean,
    target,
    clearedPoints(src, clean, target),
    text,
  );
}

function verticalField<F extends { density: number; outlined: boolean }>(
  src: PNG,
  clean: PNG,
  target: Size,
  field: F | undefined,
  text?: string,
) {
  if (!field || field.density > 0.34) return;
  const missing = 0.017 - field.density;
  const frames =
    field.outlined && text
      ? outlinedVerticalFrames(src, clean, target, text, missing)
      : undefined;
  if (missing > 0 && !frames) return;
  // The measured density still governs nib width and ink pressure.
  return { ...field, frames, sparse: missing > 0 };
}

// Both pen variants use the same measured beats. The point cloud is
// still available through motionInkField when a phrase needs its trail.
export function motionLayout(
  src: PNG,
  clean: PNG,
  target: Size,
  text: string,
  vertical: boolean,
) {
  const frame = letteringReferenceFrame(src, target);
  const measured = tryMotionBeats(src, clean, frame, text, vertical);
  if (measured === null) return;
  if (measured) return verticalField(src, clean, target, measured, text);
  const field = motionInkField(src, clean, target, text);
  if (!field) return;
  const { points, ...pen } = field;
  const beats = pen.sparse
    ? undefined
    : motionBeats(src, points, text, vertical);
  return { ...pen, beats };
}
