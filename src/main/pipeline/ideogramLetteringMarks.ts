import { upperPanelTemplate } from "./ideogramLetteringPanel";
import type { PNG } from "pngjs";
import { measureBrush } from "./ideogramLetteringBrush";
import { measureSoundRun } from "./ideogramLetteringBrushSpacing";
import {
  difference,
  type InkFrame,
  type InkSample,
} from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import type { PenBox } from "./ideogramLetteringPen";
import { pointTemplate, pointSequence } from "./ideogramLetteringPunctuation";
import { contain, type LetteringLayout } from "./ideogramLetteringPlacement";

type Corner = NonNullable<LetteringLayout["balloon"]>;
type Projection = { x: number; y: number };
const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(v, hi));

// Double contours on both sides of a stroke distinguish large sound
// lettering from the text and border of the balloon between the groups.
function groups(
  src: PNG,
  p: LetteringPalette,
  rays: InkSample[],
  scale: Projection,
  corner: Corner,
) {
  const {
    frame: f,
    inks: [ink],
  } = p;
  if (
    Math.round(f.w * scale.x) !== src.width ||
    Math.round(f.h * scale.y) !== src.height
  )
    return;
  const left = f.x + corner.left / scale.x;
  const bottom = f.y + corner.bottom / scale.y;
  const first = rays.filter((s) => s.x < left);
  const tail = rays.filter((s) => s.x >= left && s.y > bottom);
  if (Math.min(first.length, tail.length) < Math.max(24, rays.length * 0.2))
    return;
  if (first.length + tail.length < rays.length * 0.7) return;
  const extent = (samples: InkSample[]) => {
    const run = measureSoundRun(samples, ink.width * 1.5);
    return {
      x: (run.x - f.x) * scale.x,
      y: (run.y - f.y) * scale.y,
      w: run.w * scale.x,
      h: run.h * scale.y,
    };
  };
  const head = extent(first),
    marks = extent(tail);
  if (marks.y - head.y < src.height * 0.24) return;
  return { head, marks, first, tail };
}

function syllable(
  room: number,
  height: number,
  pad: number,
  ink: PenBox,
  original: PenBox,
) {
  const w = Math.min(room - 2 * pad, ink.w * 1.1, original.w);
  const h = Math.min(height - 2 * pad, ink.h * 1.12, w * 1.34, original.h);
  // Keep both dimensions close to the original pen's aspect and size.
  const rx = w / original.w,
    ry = h / original.h;
  if (Math.min(rx, ry) < 0.7 || Math.max(rx / ry, ry / rx) > 1.28) return;
  return {
    x: clamp(ink.x, pad + w / 2, room - pad - w / 2),
    y: clamp(ink.y, pad + h / 2, height - pad - h / 2),
    w,
    h,
  };
}

function punctuation(
  box: PenBox,
  ink: PenBox,
  count: number,
  w: number,
  h: number,
  pad: number,
  corner: Corner,
) {
  const height = Math.min(
    box.h * 0.46,
    ink.h * 1.2,
    h - corner.bottom - 2 * pad,
  );
  const step = Math.min(box.w * 0.28, height * 0.45);
  if (height < box.h * 0.36 || step < 24) return;
  const breadth = step * count;
  const end = Math.min(w - step * 0.85 - breadth, box.x + box.w);
  const start = corner.left + pad;
  if (end < start) return;
  const x = clamp(ink.x - breadth / 2, start, end);
  const y = clamp(
    ink.y,
    corner.bottom + pad + height / 2,
    h - pad - height / 2,
  );
  // Keep the marks on their observed ink even when the margin pushes back.
  if (
    Math.abs(x + breadth / 2 - ink.x) > step ||
    Math.abs(y - ink.y) > height / 2
  )
    return;
  const boxes = [box];
  for (let i = 0; i < count; i++)
    boxes.push({ x: x + step * (i + 0.5), y, w: step * 0.9, h: height });
  return boxes;
}

function descendingRun(
  run: PenBox[],
  letters: number,
  pair: NonNullable<ReturnType<typeof groups>>,
  corner: Corner,
  w: number,
  h: number,
  pad: number,
) {
  const last = run[letters - 1];
  if (last.x <= run[0].x || last.y - run[0].y < h * 0.16) return;
  // Align the dots with the last syllable to preserve the lower margin.
  const baseline = last.y + last.h / 2;
  for (let i = letters; i < run.length; i++) {
    const mark = run[i];
    const offset = (run.length - i - 1) * 0.02;
    mark.h *= 0.92;
    mark.x += (i - letters + 1) * mark.w * 0.32;
    mark.y = Math.min(mark.y, baseline - mark.h * (0.5 + offset));
  }
  const split = Math.ceil(letters / 2);
  function fit(
    boxes: PenBox[],
    target: PenBox,
    l: number,
    t: number,
    r: number,
    b: number,
  ) {
    const x = Math.min(...boxes.map((v) => v.x - v.w / 2)),
      y = Math.min(...boxes.map((v) => v.y - v.h / 2));
    const width = Math.max(...boxes.map((v) => v.x + v.w / 2)) - x,
      height = Math.max(...boxes.map((v) => v.y + v.h / 2)) - y;
    const size = Math.min(
      1,
      (r - l) / width,
      (b - t) / height,
      (target.w * 1.14) / width,
      (target.h * 1.14) / height,
    );
    if (size < 0.78) return;
    const left = clamp(target.x - (width * size) / 2, l, r - width * size),
      top = clamp(target.y - (height * size) / 2, t, b - height * size);
    return boxes.map((v) => ({
      x: left + (v.x - x) * size,
      y: top + (v.y - y) * size,
      w: v.w * size,
      h: v.h * size,
    }));
  }
  const head = fit(
    run.slice(0, split),
    pair.head,
    pad,
    pad,
    corner.left - pad,
    h - pad,
  );
  const tail = fit(
    run.slice(split),
    pair.marks,
    corner.left + pad,
    corner.bottom + pad,
    Math.min(w - 2 * pad, pair.marks.x + pad * 0.25),
    h - 3.4 * pad,
  );
  if (!head || !tail) return;
  return { boxes: head.concat(tail), vertical: false };
}
export function descendingMarks(
  src: PNG,
  p: LetteringPalette,
  rays: InkSample[],
  scale: Projection,
  run: PenBox[] | undefined,
  corner: Corner,
  letters: number,
) {
  if (!run?.length) return;
  const { width: w, height: h } = src;
  const pair = groups(src, p, rays, scale, corner);
  if (!pair) return;
  const pad = Math.min(w, h) * 0.04;
  if (letters > 1) return descendingRun(run, letters, pair, corner, w, h, pad);
  const basis = run.length === 1 ? pair.head : run[0];
  const body = syllable(corner.left, h, pad, pair.head, basis);
  if (!body) return;
  if (run.length === 1) return { boxes: [body], vertical: false };
  const boxes = punctuation(
    body,
    pair.marks,
    run.length - 1,
    w,
    h,
    pad,
    corner,
  );
  if (!boxes) return;
  const { vy } = measureBrush(src, { ...p, samples: pair.tail });
  if (vy.concentration < 0.35) return;
  const markLean = -Math.tan((clamp(vy.angle, -30, 30) * Math.PI) / 180) * 0.9;
  return { boxes, markLean, vertical: false };
}

// Leave runs containing only marks together. Only detach the suffix of a
// syllable when a continuous blank column separates every symbol.
function dividedTemplate(text: string, box: InkFrame, columns: Uint32Array) {
  if (/^[!！?？]{1,3}$/u.test(text)) return [box];
  if (!/^[가-힣][─—!！?？]{1,3}$/u.test(text) || !/[─—?？]/u.test(text)) return;
  let i = box.w,
    split = 0;
  for (let j = text.length - 1; j > 0; j--) {
    const end = i;
    while (columns[i - 1]) i--;
    if (i === end) return;
    split = i;
    while (i > 0 && !columns[i - 1]) i--;
    if (split - i < Math.max(2, 0.035 * box.h)) return;
  }
  if (i < box.h * 0.72 || i > box.h * 1.22) return;
  return [
    { ...box, w: i },
    { ...box, x: box.x + split, w: box.w - split },
  ];
}

function fittedTemplate(
  box: InkFrame,
  target: PenBox,
  angle: number,
  scale: Projection,
  frame: InkFrame,
  area: InkFrame,
) {
  const side = Math.min(target.h * 1.08, (target.w * 1.06 * box.h) / box.w);
  const size = {
    width: (side * box.w) / box.h / scale.x,
    height: side / scale.y,
  };
  const room = { x: 0, y: 0, w: area.w / scale.x, h: area.h / scale.y };
  const cell = contain(room, 0, 0, angle, size, box, 0.5);
  if (cell.height * scale.y < Math.max(72, 0.75 * box.h)) return;
  const dx = cell.ex * scale.x,
    dy = cell.ey * scale.y;
  cell.x =
    clamp(target.x, area.x + dx, area.x + area.w - dx) / scale.x - frame.w / 2;
  cell.y =
    clamp(target.y, area.y + dy, area.y + area.h - dy) / scale.y - frame.h / 2;
  return cell;
}

function templateParts(
  p: LetteringPalette,
  layout: LetteringLayout,
  box: InkFrame,
  columns: Uint32Array,
) {
  if (p.inks.length !== 1 || p.inks[0].hue === -2) return;
  const selected = layout.brush?.ink;
  if (selected !== undefined && difference(selected, p.inks[0].color) > 16)
    return;
  return (
    dividedTemplate(layout.text, box, columns) ??
    pointSequence(layout, box, columns)
  );
}

export function descendingTemplate(
  src: PNG,
  p: LetteringPalette,
  scale: Projection,
  layout: LetteringLayout,
  columns: Uint32Array,
  box: InkFrame,
) {
  const corner = layout.balloon;
  if (!corner) return;
  if (corner.panelBottom !== undefined)
    return upperPanelTemplate(
      src,
      p,
      scale,
      layout,
      columns,
      box,
      corner.panelBottom,
    );
  const boxes = templateParts(p, layout, box, columns);
  if (!boxes) return;
  const rays: InkSample[] = [];
  measureBrush(src, p, rays);
  const pair = groups(src, p, rays, scale, corner);
  const { width: w, height: h } = src;
  if (!pair) return;
  if (!Array.isArray(boxes))
    return pointTemplate(box, p, scale, corner, pair, boxes);
  const pad = Math.min(w, h) * 0.04;
  const left = { x: pad, y: pad, w: corner.left - 2 * pad, h: h - 2 * pad };
  const right = {
    x: corner.left + pad,
    y: corner.bottom + pad,
    w: w - corner.left - 4 * pad,
    h: h - corner.bottom - 3 * pad,
  };
  function tilt(samples: InkSample[], max: number) {
    const { vy } = measureBrush(src, { ...p, samples });
    return (clamp(vy.angle, -max, max) * Math.PI) / 180;
  }
  const first = fittedTemplate(
    boxes[0],
    pair.head,
    tilt(pair.first, 14),
    scale,
    p.frame,
    left,
  );
  if (!first) return;
  if (!boxes[1]) return [first];
  const marks = fittedTemplate(
    boxes[1],
    pair.marks,
    tilt(pair.tail, 24),
    scale,
    p.frame,
    right,
  );
  if (marks) return [first, marks];
}
