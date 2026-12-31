import type { PNG } from "pngjs";
import { tryMotionMarks, tryWordRim } from "../runtimeSupport/nativeLetterArt";
import { sampleLetteringPlane } from "./ideogramLetteringAlignment";
import { byte } from "./ideogramLetteringColors";
import { printColumnInk, type ColumnCell } from "./ideogramLetteringColumnInk";
import { letteringDistances } from "./ideogramLetteringEffects";
import {
  titleIslands,
  type TitleIsland,
} from "./ideogramLetteringNumeralShape";
import { printSoundInk, type SoundInk } from "./ideogramLetteringSoundInk";
import { strengthenEdges } from "./ideogramLetteringSoundContour";
import type { SoundCell } from "./ideogramLetteringSoundLayout";
import { soundPressure } from "./ideogramLetteringSoundPen";

type Ring = {
  x: number;
  y: number;
  r: number;
  line: number;
  ratio: number;
  shape?: (u: number, v: number) => number;
};
const clamp = (x: number, l: number, h: number) => Math.max(l, Math.min(x, h));

export function printEffect(
  cells: SoundCell[],
  ink: SoundInk | undefined,
  density: number,
  reverse: boolean,
  outlinedPen = 0,
) {
  if (reverse) {
    const white: ColumnCell[] = cells.map((c) => ({
      ...c,
      glow: 0.196,
      ink: [255, 255, 255],
    }));
    return (mask: PNG, model?: PNG) => printColumnInk(mask, white, model);
  }
  const unit = Math.min(...cells.map((c) => Math.max(c.w, c.h)));
  // Preserve a broad white surround on screened paper, limited by the
  // smallest printed cell so it cannot overwhelm the replacement text.
  const surround = ink?.hollow ? 0 : Math.min(unit * 0.135, outlinedPen * 1.35);
  const rim = Math.max(
    1.6,
    surround,
    Math.min(unit * 0.051, ink?.rim ?? unit * 0.045),
  );
  const profile = ink
    ? { ...ink, rim }
    : { rim, hollow: false, tone: Math.round(18 * density), pen: 1.5 };
  return (layer: PNG, model?: PNG) =>
    printSoundInk(soundPressure(layer, model), profile);
}

// Look for small white loops inside broad strokes. A normal counter
// has a white center. A loop has an ink core as well as an ink surround.
function loopShape({ indices, w, h }: TitleIsland, r: number, size: number) {
  return (
    r >= 4 &&
    r <= size * 0.065 &&
    Math.min(w, h) >= Math.max(w, h) * 0.65 &&
    indices.length <= w * h * 0.62 &&
    indices.length >= w * h * 0.09
  );
}
function loop(src: PNG, clean: PNG, part: TitleIsland) {
  const { width, data } = src;
  const { indices, cx: x, cy: y, w, h } = part;
  const r = (w + h) * 0.25;
  if (!loopShape(part, r, Math.min(width, src.height))) return;
  const k = 4 * (Math.round(y) * width + Math.round(x)) + 1;
  if (data[k] > 94 || clean.data[k] - data[k] < 54) return;
  let outside = 0,
    shell = 0;
  for (const i of indices) {
    const d = Math.hypot(
      ((i % width) - x) / w,
      (Math.floor(i / width) - y) / h,
    );
    if (d > 0.29 && d < 0.61) shell++;
  }
  if (shell < indices.length * 0.73) return;
  for (let i = 0; i < 16; i++) {
    const px = Math.round(x + Math.cos((i * Math.PI) / 8) * w * 0.63);
    const py = Math.round(y + Math.sin((i * Math.PI) / 8) * h * 0.63);
    if (data[4 * (py * width + px) + 1] < 94) outside++;
  }
  if (outside < 12) return;
  return {
    x,
    y,
    r,
    line: clamp(indices.length / (Math.PI * r * 1.7), 1, r * 0.46),
    ratio: w / h,
  };
}
// Irregular flecks of paper in a worn black brush have no ink center.
// Check that the surrounding stroke disappeared with the lettering;
// background dots and the counters of the source must stay behind.
function fleckShape({ w, h, indices }: TitleIsland, r: number, size: number) {
  return (
    r >= 1.75 &&
    r <= size * 0.034 &&
    Math.min(w, h) >= Math.max(w, h) * 0.43 &&
    indices.length >= w * h * 0.38
  );
}
function chipShape(src: PNG, part: TitleIsland, r: number) {
  const { indices, x, y, w, h, cx, cy } = part;
  const size = { w: w + 2, h: h + 2 },
    coverage = new Uint8Array(size.w * size.h);
  for (const i of indices) {
    const u = (i % src.width) - x + 1,
      v = Math.floor(i / src.width) - y + 1;
    coverage[v * size.w + u] = src.data[i * 4 + 1];
  }
  return (u: number, v: number) =>
    sampleLetteringPlane(
      coverage,
      size,
      cx - x + 1 + u * r,
      cy - y + 1 + v * r,
    ) / 255;
}
function fleck(src: PNG, clean: PNG, part: TitleIsland) {
  const { cx: x, cy: y, w, h } = part;
  const r = (w + h) * 0.25;
  if (!fleckShape(part, r, Math.min(src.width, src.height))) return;
  if (src.data[4 * (Math.round(y) * src.width + Math.round(x)) + 1] < 150)
    return;
  let dark = 0,
    removed = 0;
  for (let j = 0; j < 16; j++) {
    const angle = (j * Math.PI) / 8;
    const u = Math.round(x + 0.91 * w * Math.cos(angle)),
      v = Math.round(y + 0.91 * h * Math.sin(angle));
    if (u < 0 || u >= src.width) continue;
    const k = 4 * (v * src.width + u) + 1;
    if (src.data[k] < 120) dark++;
    if (clean.data[k] - src.data[k] > 66) removed++;
  }
  if (dark >= 12 && removed >= 11)
    return {
      x,
      y,
      r,
      line: r * 2,
      ratio: w / h,
      shape: chipShape(src, part, r),
    };
}
function rings(src: PNG, clean: PNG) {
  const native = tryMotionMarks(src, clean);
  if (native === undefined) return scanRings(src, clean);
  return native?.map(({ chip, ...mark }) => ({
    ...mark,
    shape: chip && chipShape(src, chip, mark.r),
  }));
}

function scanRings(src: PNG, clean: PNG) {
  const { width: w, height: h, data } = src;
  const white = new Uint8Array(w * h);
  for (let i = 0; i < white.length; i++)
    if (data[4 * i + 1] > 146) white[i] = 255;
  const marks: Ring[] = [];
  const chips: Ring[] = [];
  for (const island of titleIslands(white, w, 8)) {
    const test = island.indices.length >= 20 && loop(src, clean, island);
    if (test) marks.push(test);
    else {
      const chip = fleck(src, clean, island);
      if (chip) chips.push(chip);
    }
  }
  if (!marks.length && chips.length >= 4) marks.push(...chips);
  if (marks.length < 3 || marks.length > 24) return;
  return marks.sort((a, b) => b.r - a.r);
}

function settle(depth: Uint16Array, w: number, ring: Ring, drawn: Ring[]) {
  const { x, y, r } = ring,
    h = depth.length / w;
  const radius = Math.max(
    Math.ceil(r * 5),
    Math.round(0.13 * Math.sqrt(depth.length)),
  );
  const step = Math.max(1, Math.round(r * 0.21));
  let cost = Infinity,
    location: Ring | undefined;
  for (
    let j = Math.max(0, Math.floor(y - radius));
    j < Math.min(y + radius, h);
    j += step
  )
    for (
      let i = Math.max(0, Math.floor(x - radius));
      i < Math.min(x + radius, w);
      i += step
    ) {
      const size = Math.min(r, depth[j * w + i] / 15);
      if (size < Math.max(2.5, r * 0.5)) continue;
      const score = Math.hypot(i - x, j - y) + 4.8 * (r - size);
      if (
        score >= cost ||
        drawn.some((b) => Math.hypot(i - b.x, j - b.y) < 1.28 * (size + b.r))
      )
        continue;
      location = { ...ring, x: i, y: j, r: size, line: (ring.line * size) / r };
      cost = score;
    }
  return location;
}
function highlight(
  { data, width: w, height: h }: PNG,
  { x, y, r, line, ratio, shape }: Ring,
) {
  const aspect = Math.sqrt(ratio);
  const a = Math.ceil(r * 1.35);
  for (let j = Math.max(0, y - a); j <= Math.min(h - 1, y + a); j++)
    for (let i = Math.max(0, x - a); i <= Math.min(w - 1, x + a); i++) {
      const d = Math.hypot((i - x) / aspect, (j - y) * aspect);
      const ink = shape
        ? shape((i - x) / r, (j - y) / r)
        : clamp(0.5 + line / 2 - Math.abs(d - r + line / 2), 0, 1);
      if (!ink) continue;
      const k = 4 * (j * w + i);
      for (let z = 0; z < 3; z++)
        data[k + z] = byte(data[k + z] + ink * (245 - data[k + z]));
    }
}
function decorate(layer: PNG, mask: Uint8Array, marks: Ring[]) {
  const { width: w, height: h } = layer;
  const depth = letteringDistances(mask, w, undefined, true);
  const drawn: Ring[] = [];
  for (const mark of marks) {
    const spot = settle(
      depth,
      w,
      {
        ...mark,
        x: mark.x * w,
        y: mark.y * h,
        r: mark.r * Math.sqrt(w * h),
        line: mark.line * Math.sqrt(w * h),
      },
      drawn,
    );
    if (!spot) continue;
    drawn.push(spot);
    highlight(layer, spot);
  }
}

// Split a keyline across the original edge. Drawing all of it inwards
// turns a thin white stroke into solid black after page downsampling.
function outside(mask: Uint8Array, w: number, layer: PNG, pen: number) {
  const d = letteringDistances(mask, w);
  strengthenEdges(mask, w, d, pen, Math.max(2, pen * 0.67));
  for (let i = 0; i < mask.length; i++) layer.data[i * 4 + 3] = mask[i];
}
export function motionFinish(
  style: PNG,
  paper: PNG,
  ink: SoundInk,
  rim: number,
  unit: number,
  weight: number,
) {
  const { width: w, height: h } = style;
  const loops = !ink.hollow && weight > 7 ? rings(style, paper) : undefined;
  const marks = loops?.map((b) => ({
    ...b,
    x: b.x / w,
    y: b.y / h,
    r: b.r / Math.sqrt(w * h),
    line: b.line / Math.sqrt(w * h),
  }));
  return (mask: PNG, model?: PNG) => {
    const scale = mask.width / (model?.width ?? mask.width);
    const pen = Math.min(ink.pen, unit * 0.032) * scale;
    const layer = soundPressure(mask);
    if (!marks && !ink.hollow)
      return printSoundInk(layer, { ...ink, pen, rim: rim * scale });
    const a = new Uint8Array(mask.width * mask.height);
    for (let i = 0; i < a.length; i++) a[i] = mask.data[i * 4 + 3];
    if (ink.hollow) outside(a, mask.width, layer, pen * 0.62);
    const finished = printSoundInk(layer, { ...ink, pen, rim: rim * scale });
    if (marks) decorate(finished, a, marks);
    return finished;
  };
}

// The white paint surrounds a whole word. Tracing all its internal
// holes would put tiny black dots in ㅁ and ㅇ when the page shrinks.
export function rimAroundWord(layer: PNG, width: number, tone: number) {
  if (tryWordRim(layer, width, tone)) return layer;
  const { width: w, height: h, data } = layer;
  const paper = new Uint8Array(w * h);
  for (let i = 0; i < paper.length; i++) paper[i] = 255 - data[4 * i + 3];
  for (const hole of titleIslands(paper, w, 1)) {
    for (const i of hole.indices) {
      const k = i * 4;
      const v = 255 - byte(((255 - data[k]) * data[k + 3]) / 255);
      data[k] = data[k + 1] = data[k + 2] = v;
      data[k + 3] = 255;
    }
  }
  const dist = letteringDistances(paper, w, undefined, true);
  for (let i = 0; i < dist.length; i++) {
    const k = i * 4;
    const coverage = byte(255 * (width + 0.5 - dist[i] / 12));
    if (!coverage || data[k + 3] === 255) continue;
    const a = data[k + 3],
      opacity = Math.max(a, coverage);
    const v = byte((a * data[k] + tone * (opacity - a)) / opacity);
    data[k] = data[k + 1] = data[k + 2] = v;
    data[k + 3] = opacity;
  }
  return layer;
}
