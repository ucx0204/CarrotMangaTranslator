import { PNG } from "pngjs";
import type {
  SoundCell,
  SoundComposition,
} from "./ideogramLetteringSoundLayout";
import { letteringDistances } from "./ideogramLetteringEffects";
import {
  titleIslands,
  type TitleIsland,
} from "./ideogramLetteringNumeralShape";
import {
  screenFrequency,
  generatedScreen,
  screenFootprint,
} from "./ideogramLetteringScreen";

import { visitLetteringCounters } from "./ideogramLetteringStroke";
import { printWidths } from "./ideogramLetteringSoundInk";
import { printedDots, screenOnPaper } from "./ideogramLetteringScreenPaper";
import { clearedSoundDominates } from "./ideogramLetteringSoundClearance";
import { byte } from "./ideogramLetteringColors";

// Distinguish screen printed on the sound from hatching behind it. Use
// differences only to vote for entire ink islands: a dark stroke crossing a
// dark part of the picture must not be punched through at that crossing.
export function separateSoundInk(
  src: PNG,
  clean: PNG,
  target?: Pick<PNG, "width" | "height">,
) {
  const { width: w, height: h, data } = src;
  const mask = new Uint8Array(w * h);
  const n = mask.length;
  let dark = 0,
    changed = 0,
    reverse = 0;
  for (let i = 0; i < n; i++) {
    const k = i * 4,
      v = data[k + 1];
    if (Math.abs(data[k] - v) + Math.abs(v - data[k + 2]) > 40) return src;
    if (v < 122) {
      mask[i] = 255;
      dark++;
    }
    const delta = clean.data[k + 1] - v;
    if (v < 75 && delta > 50) changed++;
    if (v > 193 && delta < -50) reverse++;
  }
  if (!clearedSoundDominates(src, clean, changed, reverse, target)) return src;
  const { votes, covered } = selectClearedStrokes(src, clean, mask);
  if (
    dark - covered < n * 0.06 ||
    covered > n * 0.4 ||
    votes < strokeVotes(n, changed, covered)
  )
    return src;
  return preserveInterior(src, mask);
}
// A thin effect can occupy far less area than an unchanged balloon.
// Require nearly complete agreement on those small samples.
function strokeVotes(area: number, changed: number, covered: number) {
  return changed < area * 0.038
    ? Math.max(0.9 * changed, 0.86 * covered)
    : Math.max(0.76 * changed, 0.5 * covered);
}
export function selectClearedStrokes(
  { width: w, data }: PNG,
  clean: PNG,
  mask: Uint8Array,
) {
  const parts = titleIslands(mask, w, Math.max(16, mask.length * 0.0006));
  mask.fill(0);
  let covered = 0,
    votes = 0;
  for (const { indices } of parts) {
    let erased = 0;
    for (const i of indices)
      if (clean.data[i * 4 + 1] - data[i * 4 + 1] > 42) erased++;
    if (erased < indices.length * 0.31) continue;
    covered += indices.length;
    votes += erased;
    for (const i of indices) mask[i] = 255;
  }
  return { covered, votes };
}
function preserveInterior(src: PNG, mask: Uint8Array) {
  const { width, height, data } = src;
  // Retain the original fine print enclosed by each outline, including
  // pale dots too small to qualify as individual stroke components.
  visitLetteringCounters(mask, width, (q, size) => {
    for (let j = 0; j < size; j++) mask[q[j]] = 255;
  });
  const result = new PNG({ width, height });
  result.data.fill(255);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== 255) continue;
    const k = 4 * i;
    data.copy(result.data, k, k, k + 4);
  }
  return result;
}

// Measuring high frequencies inside the strokes excludes the white keyline,
// the tone of the paper and the lines of the drawing behind the sound.
function sampleScreen({ width: w, height: h, data }: PNG, box: TitleIsland) {
  const a = new Float64Array(w + h),
    b = new Float64Array(w + h);
  const shades = new Float64Array(5),
    counts = new Uint32Array(5);
  const inside = screenFootprint(box, w);
  let total = 0,
    onInk = 0;
  for (let y = box.y + 4; y < box.y + box.h - 4; y++) {
    const band = Math.floor((5 * (y - box.y)) / box.h);
    for (let x = box.x + 4; x < box.x + box.w - 4; x++) {
      const k = (y * w + x) * 4;
      const mean =
        (data[k - 8] + data[k + 8] + data[k - 8 * w] + data[k + 8 * w]) / 4;
      const detail = data[k] - mean;
      a[x + y] += detail;
      b[x + h - y] += detail;
      total += Math.abs(detail);
      if (inside(x, y)) onInk += Math.abs(detail);
      if (Math.abs(detail) > 32 || mean < 140) {
        shades[band] += data[k];
        counts[band]++;
      }
    }
  }
  if (
    onInk < total * 0.56 ||
    total < 20 * box.w * box.h ||
    counts.some((n) => n === 0)
  )
    return;
  const wave = screenFrequency(a, b, total * 1.5, 333);
  if (!wave) return;
  const tones = shades.map((v, i) => v / counts[i]);
  return { box, wave, tones, pale: Math.min(...tones) > 128 };
}

type DotPrint = { width: number; tones: Float64Array };
type Print = NonNullable<ReturnType<typeof sampleScreen>> & { dots?: DotPrint };

function dotValue(tones: Float64Array, pattern: number) {
  const x = Math.min(23, Math.max(0, (pattern + 2) * 6 - 0.5)),
    i = Math.floor(x);
  return tones[i] + (tones[Math.min(23, i + 1)] - tones[i]) * (x - i);
}

function measuredPrints(src: PNG) {
  const { width: w, height: h, data } = src;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) {
    const k = i * 4;
    if (
      Math.abs(data[k] - data[k + 1]) + Math.abs(data[k + 1] - data[k + 2]) >
      40
    )
      return;
    if (data[k] < 132) mask[i] = 255;
  }
  const boxes = titleIslands(mask, w, Math.max(100, w * h * 0.004));
  const prints: Print[] = [];
  for (const box of boxes) {
    if (
      box.w < w * 0.12 ||
      box.h < h * 0.12 ||
      box.w > w * 0.89 ||
      box.h > h * 0.89
    )
      continue;
    const print = sampleScreen(src, box);
    if (print) prints.push(print);
  }
  return consistentPrints(src, prints, mask);
}
function consistentPrints(src: PNG, prints: Print[], mask: Uint8Array) {
  const { width: w, height: h } = src;
  // Small isolated screentone fragments near a panel edge belong to the artwork.
  const area = prints.reduce((n, p) => n + p.box.w * p.box.h, 0);
  if (area < w * h * 0.075) return;
  const first = prints[0].wave.rate;
  if (prints.some((p) => Math.abs(p.wave.rate - first) > 0.015)) return;
  const tones = printedDots(src, prints, mask);
  if (tones) {
    const dots = { width: printWidths(mask, w)(0.8), tones };
    for (const print of prints) print.dots = dots;
  }
  return prints;
}

// A rotated minimum-area rectangle measures each glyph independently.
// The diagonal joining their centers is not the tilt of either glyph.
function angleOf(box: TitleIsland, w: number) {
  let best = Infinity,
    angle = 0;
  for (let deg = -32; deg <= 32; deg += 2) {
    const a = (deg * Math.PI) / 180,
      c = Math.cos(a),
      s = Math.sin(a);
    let x = Infinity,
      y = Infinity,
      r = -Infinity,
      b = -Infinity;
    for (const i of box.indices) {
      const px = i % w,
        py = Math.floor(i / w),
        u = px * c + py * s,
        v = py * c - px * s;
      x = Math.min(x, u);
      r = Math.max(r, u);
      y = Math.min(y, v);
      b = Math.max(b, v);
    }
    const area = (r - x + 1) * (b - y + 1);
    if (area < best) {
      best = area;
      angle = a;
    }
  }
  return angle;
}

function axisLength(box: TitleIsland, vertical: boolean) {
  return vertical ? box.w : box.h;
}
function overlaps(cell: SoundCell, prev?: SoundCell) {
  return (
    !!prev &&
    Math.abs(prev.x - cell.x) < cell.w * 0.92 &&
    Math.abs(prev.y - cell.y) < cell.h * 0.92
  );
}

// Use source positions when the number of distinct printed areas agrees.
// Otherwise interpolate across the run in reading order. The Japanese
// character count is independent of the number of translated syllables.
function placement(
  prints: Print[],
  { width: w, height: h }: PNG,
  count: number,
) {
  const vertical = h > w * 1.32;
  const major = vertical ? h : w,
    minor = vertical ? w : h;
  const slot = major / count;
  const step = slot * 0.91;
  const main = (b: TitleIsland) => (vertical ? b.cy : b.cx);
  const cross = (b: TitleIsland) => (vertical ? b.cx : b.cy);
  const sorted = prints.slice().sort((a, b) => main(a.box) - main(b.box));
  const cells: SoundCell[] = [],
    inks: Print[] = [];
  for (let j = 0; j < count; j++) {
    const index = Math.floor(((j + 0.5) * sorted.length) / count);
    const print = sorted[index],
      { box } = print;
    const angle = angleOf(box, w) * 0.82;
    const center = major / 2 + (j + 0.5 - count / 2) * step;
    const drift = Math.max(
      -0.033 * slot,
      Math.min(0.033 * slot, (main(box) - center) * 0.25),
    );
    const natural = count === prints.length;
    const offset = natural
      ? cross(box)
      : minor / 2 + (cross(box) - minor / 2) * 0.44;
    const a = slot * 0.66,
      b = Math.min(
        minor * 0.78,
        a * 1.27,
        Math.max(a * 0.89, axisLength(box, vertical)),
      );
    const width = vertical ? b : a,
      height = vertical ? a : b;
    const c = Math.abs(Math.cos(angle)),
      s = Math.abs(Math.sin(angle));
    const dx = (width * c + height * s) / 2 + w * 0.036,
      dy = (height * c + width * s) / 2 + h * 0.05;
    const cx = Math.min(
      w - dx,
      Math.max(dx, vertical ? offset : center + drift),
    );
    const cy = Math.min(
      h - dy,
      Math.max(dy, vertical ? center + drift : offset),
    );
    if (dx > w / 2 || dy > h / 2) return;
    const cell = {
      x: cx - width / 2,
      y: cy - height / 2,
      w: width,
      h: height,
      angle,
    };
    if (overlaps(cell, cells.at(-1))) return;
    cells.push(cell);
    inks.push(print);
  }
  return { cells, inks };
}
function screenValue(
  { tones, wave, pale, dots }: Print,
  cell: SoundCell,
  x: number,
  y: number,
  h: number,
) {
  const v = Math.max(0, Math.min(1, (y - cell.y) / cell.h));
  const t = Math.max(0, Math.min(4, v * 5 - 0.5)),
    j = Math.floor(t);
  const level = tones[j] + (tones[Math.min(j + 1, 4)] - tones[j]) * (t - j);
  const k = Math.PI * 2 * wave.rate;
  const pattern =
    Math.cos((x + y) * k - wave.ph1) + Math.cos((x + h - y) * k - wave.ph2);
  if (dots) return dotValue(dots.tones, pattern);
  if (pale) return byte(128 + 4 * (128 + 0.42 * (level - 150) + 90 * pattern));
  return byte(128 + 4 * (level * 1.6 - 204 + 50 * (v - 0.5) + 90 * pattern));
}

function outlineShade(
  body: number,
  distance: number,
  other: number,
  pen: number,
  width: number,
) {
  if (width) {
    const fade = Math.max(0, Math.min(1, -distance - width * 1.45));
    const fill = 255 + (body - 255) * fade;
    return fill * Math.min(1, Math.max(0, -distance - width * 0.65 + 0.5));
  }
  if (distance <= 0)
    return body * Math.min(1, Math.max(0, -distance - pen * 0.66 + 0.5));
  const bevel = Math.min(distance - 0.35, 0.8 - pen * 0.8 - other);
  return 255 * Math.max(Math.min(distance, other) - 0.8, bevel);
}

function screenBorder(print: Print, pen: number, light: boolean, model?: PNG) {
  const width = Math.min(print.dots?.width ?? 0, pen * 2);
  const margin = width ? width * 0.4 + 0.75 : pen * 1.8;
  const texture = width ? undefined : model;
  const shiftX = light ? 0 : Math.round(1.4 * pen),
    shiftY = light ? 0 : Math.round(2.45 * pen);
  return { width, margin, texture, shiftX, shiftY };
}

// Reprint the measured screen only within the new model silhouette. Keep
// the unprinted bevel and the outside white keyline separate from the dots.
function printEffect(
  layer: PNG,
  prints: Print[],
  cells: SoundCell[],
  light: boolean,
  model?: PNG,
) {
  const { data, width: w, height: h } = layer;
  const alpha = new Uint8Array(w * h);
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
  const outside = letteringDistances(alpha, w),
    inside = letteringDistances(alpha, w, undefined, true);
  const pen = Math.min(w, h) * 0.0085;
  const { width, margin, texture, shiftX, shiftY } = screenBorder(
    prints[0],
    pen,
    light,
    model,
  );
  const vertical = h > w * 1.32;
  for (let i = 0; i < alpha.length; i++) {
    const x = i % w,
      y = Math.floor(i / w);
    const j = Math.min(
      cells.length - 1,
      Math.floor((vertical ? y / h : x / w) * cells.length),
    );
    const distance = (outside[i] - inside[i]) / 12;
    const translated = i + shiftY * w - shiftX;
    const other =
      x >= shiftX && y + shiftY < h
        ? (outside[translated] - inside[translated]) / 12
        : 4096;
    const edge = Math.min(distance, other);
    const opacity = byte((margin + 0.5 - edge) * 255);
    if (!opacity) {
      data.fill(0, i * 4, i * 4 + 4);
      continue;
    }
    const body =
      texture?.data[4 * i + 1] ?? screenValue(prints[j], cells[j], x, y, h);
    const value = outlineShade(body, distance, other, pen, width);
    data[4 * i] = data[4 * i + 1] = data[4 * i + 2] = byte(value);
    data[4 * i + 3] = opacity;
  }
  return layer;
}

export function screenedEffect(
  src: PNG,
  text: string,
  local = src,
  clean?: PNG,
): SoundComposition | undefined {
  if (!/^[가-힣]+$/u.test(text)) return;
  const prints = measuredPrints(src);
  if (!prints || screenOnPaper(src, clean, prints)) return;
  const locations = src === local ? prints : (measuredPrints(local) ?? prints);
  const pose = placement(locations, local, text.length);
  if (!pose) return;
  const { cells } = pose;
  const inks =
    locations === prints
      ? pose.inks
      : cells.map(
          (_, i) =>
            prints[Math.floor(((i + 0.5) * prints.length) / cells.length)],
        );
  const light = prints.every((p) => p.pale || p.dots);
  const order =
    local.height > local.width * 1.32 ? "top to bottom" : "left to right";
  return {
    cells,
    fontFamily: "black-han-sans",
    arrangement: "the same layout, " + order,
    sample: light && !prints[0].dots ? generatedScreen : undefined,
    display: (layer, model) => printEffect(layer, inks, cells, light, model),
  };
}
