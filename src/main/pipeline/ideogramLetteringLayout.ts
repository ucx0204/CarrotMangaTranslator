import {
  slopingColumn,
  sharpenColumn,
  type TitleSlope,
} from "./ideogramLetteringTitleSlope";
import { titleColumn } from "./ideogramLetteringTitleColumn";
import { samplePoint } from "./ideogramLetteringPunctuation";
import { descendingTemplate } from "./ideogramLetteringMarks";
import { brushLettering } from "./ideogramLetteringBrushLayout";
import type { PNG } from "pngjs";
import { alpha, bounds } from "./ideogramLetteringPixels";
import type { InkFrame } from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import {
  placeLettering,
  type LetteringLayout,
} from "./ideogramLetteringPlacement";

type Placement = NonNullable<
  ReturnType<typeof placeLettering>
>["cells"][number] & { pointScale?: number };
export function separableLettering(layout: LetteringLayout) {
  return /^[가-힣]{2,5}$/.test(layout.text);
}

// Split only when the template has clear gaps near all of the requested
// syllable boundaries. Keep a multi-line, mixed, or ambiguous run intact.
function splitBoxes(
  projected: Uint32Array,
  box: InkFrame,
  layout: LetteringLayout,
) {
  const { text, vertical } = layout;
  if (!separableLettering(layout)) return [];
  const count = text.length,
    step = projected.length / count;
  const boxes: InkFrame[] = [];
  let start = 0;
  for (let n = 1; n <= count; n++) {
    let end = projected.length;
    if (n !== count) {
      end = Math.floor(n * step - step * 0.22);
      while (projected[end]) end++;
      if (end > n * step + step * 0.22) return [];
      while (end > start && !projected[end - 1]) end--;
    }
    if (end - start < step * 0.46) return [];
    if (vertical) boxes.push({ ...box, y: box.y + start, h: end - start });
    else boxes.push({ ...box, x: box.x + start, w: end - start });
    start = end;
    while (start < projected.length && !projected[start]) start++;
  }
  return boxes;
}

function templateCells(
  mask: Uint8Array,
  w: number,
  h: number,
  layout: LetteringLayout,
) {
  const box = bounds(mask, w, h, 64);
  const projection = new Uint32Array(layout.vertical ? box.h : box.w);
  let n = 0;
  for (let y = 0; y < box.h; y++)
    for (let x = 0; x < box.w; x++) {
      const k = (box.y + y) * w + box.x + x;
      if (mask[k] <= 36) continue;
      projection[layout.vertical ? y : x]++;
      n++;
    }
  return {
    box,
    fill: n / (box.w * box.h),
    glyphs: splitBoxes(projection, box, layout),
    columns: projection,
  };
}

function bilinear(
  mask: Uint8Array,
  w: number,
  x: number,
  y: number,
  box: InkFrame,
) {
  const i = Math.floor(x),
    j = Math.floor(y);
  if (
    i < box.x - 1 ||
    j < box.y - 1 ||
    i >= box.x + box.w ||
    j >= box.y + box.h
  )
    return 0;
  if (i < 0 || j < 0 || i >= w - 1 || j >= mask.length / w - 1) return 0;
  const fx = x - i,
    fy = y - j,
    k = j * w + i;
  const a = mask[k] + fx * (mask[k + 1] - mask[k]);
  const b = mask[k + w] + fx * (mask[k + w + 1] - mask[k + w]);
  return Math.round(a + fy * (b - a));
}

// Do not let the model's minimum short side squash a long one-line subtitle
// to a few pixels on the final page. Reserve this transparent margin for trim.
function displayFrame(w: number, h: number, source: InkFrame) {
  const scale = Math.min(w / source.w, h / source.h);
  const width = Math.min(w, Math.round(source.w * scale * 1.22));
  const height = Math.min(h, Math.round(source.h * scale * 1.22));
  return {
    x: Math.floor((w - width) / 2),
    y: Math.floor((h - height) / 2),
    w: width,
    h: height,
  };
}

export function drawCell(
  cell: Placement,
  src: Uint8Array,
  dst: Uint8Array,
  w: number,
  h: number,
  scale: { x: number; y: number },
) {
  const { c, s, box } = cell;
  const zoom = (cell.pointScale ?? 0) * Math.min(scale.x, scale.y);
  const smooth =
    zoom > 1.8 &&
    box.x >= 2 &&
    box.y >= 2 &&
    box.x + box.w <= w - 2 &&
    box.y + box.h <= h - 2;
  const cx = box.x + box.w / 2 - 0.5,
    cy = box.y + box.h / 2 - 0.5;
  const x0 = Math.floor(w / 2 + (cell.x - cell.ex) * scale.x);
  const x1 = Math.ceil(w / 2 + (cell.x + cell.ex) * scale.x);
  const y0 = Math.floor(h / 2 + (cell.y - cell.ey) * scale.y);
  const y1 = Math.ceil(h / 2 + (cell.y + cell.ey) * scale.y);
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const dx = (x + 0.5 - w / 2) / scale.x - cell.x,
        dy = (y + 0.5 - h / 2) / scale.y - cell.y;
      const u = ((dx * c + dy * s) * box.w) / cell.width + cx;
      const v = ((dy * c - dx * s) * box.h) / cell.height + cy;
      const k = y * w + x;
      const value = smooth
        ? samplePoint(src, w, u, v, zoom, box)
        : bilinear(src, w, u, v, box);
      dst[k] = Math.max(dst[k], value);
    }
}

// A long tail at the end of a line can reach under an adjacent character.
// Use the side of the main strokes through the middle of the line when
// that leaves a substantial recess, not the endpoint of the flourish.
function titleMargin(p: LetteringPalette, reverse: boolean) {
  const f = p.frame,
    ink = p.inks[0];
  const offsets = new Uint16Array(16).fill(f.w);
  for (const s of p.samples) {
    const x = s.x - f.x;
    const band = Math.floor((16 * (s.y - f.y)) / f.h);
    offsets[band] = Math.min(offsets[band], reverse ? f.w - x : x);
  }
  const edge = Math.min(...offsets);
  const middle = offsets.slice(4, 12).sort();
  const body = (middle[3] + middle[4]) * 0.5;
  if (
    middle[6] === f.w ||
    edge > f.w * 0.08 ||
    body - edge < Math.max(ink.width * 4, 0.11 * f.w)
  )
    return 0;
  return Math.min(f.w * 0.17, body - ink.width * 1.36);
}
function titleClearance(
  cell: Placement,
  p: LetteringPalette,
  glyphs: InkFrame[],
) {
  if (
    !glyphs.length ||
    p.inks.length !== 1 ||
    p.inks[0].hue < 0 ||
    cell.width < cell.height * 1.8
  )
    return;
  const left = titleMargin(p, false),
    right = titleMargin(p, true);
  if (!!left === !!right) return;
  const x = cell.x + p.frame.w * 0.5;
  const inset = Math.max(
    0,
    left - x + cell.width * 0.5,
    right + x + cell.width * 0.5 - p.frame.w,
  );
  if (inset < cell.width * 0.035 || inset > cell.width * 0.21) return;
  const ratio = 1 - inset / cell.width;
  cell.x += (left ? inset : -inset) * 0.5;
  cell.width *= ratio;
  cell.height *= ratio;
  cell.ex = cell.width * 0.5;
  cell.ey = cell.height * 0.5;
}

function tierLimits(values: number[]) {
  values.sort((a, b) => a - b);
  const trim = Math.floor(values.length * 0.2);
  return [values[trim], values[values.length - 1 - trim]];
}

// Confirm a sustained change of cap height on both sides of a title.
// Leave out punctuation at the edges. A single tall swash is not a word.
function titleTier(p: LetteringPalette) {
  const {
    frame: f,
    inks: [ink],
  } = p;
  const size = 12;
  const low = new Uint16Array(size).fill(f.h),
    high = new Uint16Array(size);
  for (const s of p.samples) {
    const slot = Math.floor((size * (s.x - f.x)) / f.w);
    low[slot] = Math.min(low[slot], s.y - f.y);
    high[slot] = Math.max(high[slot], s.y - f.y);
  }
  const heights = Array.from(high, (end, i) => end - low[i] + ink.width);
  for (let cut = 4; cut <= size - 4; cut++) {
    const first = heights.slice(1, cut),
      second = heights.slice(cut, -1);
    const [a, x] = tierLimits(first),
      [y, b] = tierLimits(second);

    if (Math.min(a, y) < f.h * 0.3) continue;
    if (Math.max(a / b, y / x) < 1.16) continue;
    const ratio = Math.max(0.62, Math.min(1.62, (a + x) / (y + b)));
    const part = cut / (cut + (size - cut) * ratio);
    return { ratio, part };
  }
}
function titleBreak(columns: Uint32Array, r: number, count: number) {
  const n = columns.length;
  const pos = Math.round(r * count);
  if (!pos || pos >= count || Math.abs(pos - r * count) > 0.23) return;
  const target = (n * pos) / count;
  let best = (n * 0.15) / count,
    gap: undefined | { a: number; b: number };
  for (let i = 1; i < n; i++) {
    if (columns[i]) continue;
    const a = i;
    while (i < n && !columns[i]) i++;
    const b = i;
    if (b - a < Math.max(2, (n * 0.04) / count)) continue;
    const distance =
      Math.abs((a + b) * 0.5 - target) -
      Math.min(b - a, (n * 0.14) / count) * 0.5;
    if (distance < best) {
      best = distance;
      gap = { a, b };
    }
  }
  return gap;
}
function titleLine(
  cell: Placement,
  p: LetteringPalette,
  columns: Uint32Array,
  layout: LetteringLayout,
) {
  const { width: w, box } = cell;
  if (p.noise || p.inks.length < 2 || w < cell.height * 3) return;
  cell.height = Math.min(cell.height, ((w * box.h) / box.w) * 1.4);
  cell.ey = cell.height * 0.5;
  const text = layout.text.replace(/[,.!?，。！？]$/u, "");
  if (!/^[가-힣]{3,12}$/u.test(text)) return;
  const tier = titleTier(p);
  if (!tier) return;
  const gap = titleBreak(columns, tier.part, text.length);
  if (!gap) return;
  const { ratio } = tier;
  const first = ratio >= 1 ? 1 : ratio;
  const second = ratio >= 1 ? 1 / ratio : 1;
  const space = ((gap.b - gap.a) * w) / box.w;
  const unit = (w - space) / (gap.a * first + (box.w - gap.b) * second);
  function fit(x: number, start: number, length: number, scale: number) {
    const width = length * unit * scale;
    const height = cell.height * scale;
    return {
      ...cell,
      x: x + width * 0.5,
      width,
      height,
      ex: width * 0.5,
      ey: height * 0.5,
      box: { ...box, x: box.x + start, w: length },
    };
  }
  const a = fit(cell.x - w * 0.5, 0, gap.a, first);
  const b = fit(a.x + a.ex + space, gap.b, box.w - gap.b, second);
  return [a, b];
}

// Space-separated vertical captions can inherit an almost empty em per
// space. Shorten whole word gaps only if every break is unambiguous.
function verticalWords(
  cell: Placement,
  profile: Uint32Array,
  layout: LetteringLayout,
  p: LetteringPalette,
) {
  if (!p.narrow || cell.height < cell.width * 5) return;
  if (!/^[가-힣]+(?: [가-힣]+){1,5}$/u.test(layout.text)) return;
  const words = layout.text.split(" ");
  const count = layout.text.length - (words.length - 1) * 0.5;
  const step = profile.length / count;
  const boxes: InkFrame[] = [];
  let start = 0;
  for (let i = 0; i < profile.length; i++) {
    if (profile[i]) continue;
    const end = i;
    while (i < profile.length && !profile[i]) i++;
    if (i - end < step * 0.44) continue;
    boxes.push({ ...cell.box, y: cell.box.y + start, h: end - start });
    start = i;
  }
  boxes.push({ ...cell.box, y: cell.box.y + start, h: profile.length - start });
  if (
    boxes.length !== words.length ||
    boxes.some((b, i) => Math.abs(b.h / step - words[i].length) > 0.45)
  )
    return;
  const gap = step * 0.375;
  const total = boxes.reduce((v, b) => v + b.h, 0) + (boxes.length - 1) * gap;
  const scale = cell.height / total;
  let pos = cell.y - cell.height * 0.5;
  return boxes.map((box) => {
    const height = box.h * scale;
    const width = Math.min(
      p.frame.w * 0.906 - 2 * Math.abs(cell.x),
      cell.width * Math.min(1.08, profile.length / total),
    );
    const y = pos + height * 0.5;
    pos += height + gap * scale;
    return {
      ...cell,
      box,
      y,
      width,
      height,
      ex: width * 0.5,
      ey: height * 0.5,
    };
  });
}

function titleCells(
  cells: Placement[],
  palette: LetteringPalette,
  layout: LetteringLayout,
  columns: Uint32Array,
  glyphs: InkFrame[],
) {
  if (cells.length !== 1 || cells[0].angle || layout.text.includes("\n"))
    return cells;
  const cell = cells[0];
  if (layout.vertical)
    return verticalWords(cell, columns, layout, palette) ?? cells;
  titleClearance(cell, palette, glyphs);
  return titleLine(cell, palette, columns, layout) ?? cells;
}
export type LetteringProjection = LetteringLayout & { slope?: TitleSlope };
export function layoutLettering(
  source: PNG,
  template: PNG,
  palette: LetteringPalette,
  layout: LetteringProjection,
) {
  const { width: w, height: h } = template;
  const mask = alpha(template);
  const { box, fill, glyphs, columns } = templateCells(mask, w, h, layout);
  const plan = layout.slope
    ? slopingColumn(layout.slope, box, columns, layout.text)
    : placeLettering(source, palette, layout, box, glyphs, fill);
  if (!plan) return;
  const { cells, angle } = plan;
  const frame = displayFrame(w, h, palette.frame);
  const scale = { x: frame.w / palette.frame.w, y: frame.h / palette.frame.h };
  const placed = new Uint8Array(mask.length);
  const brush = layout.brush
    ? brushLettering(source, palette, layout, plan, scale, placed)
    : undefined;
  const column = titleColumn(palette, layout, glyphs);
  if (!brush) {
    const run =
      column ??
      (layout.balloon
        ? descendingTemplate(source, palette, scale, layout, columns, box)
        : titleCells(cells, palette, layout, columns, glyphs));
    if (!run) return;
    for (const cell of run) drawCell(cell, mask, placed, w, h, scale);
  }
  sharpenColumn(placed, layout.slope);
  const coverage = inkCoverage(placed);
  if (!coverage) return;
  return {
    brush: column ? { vertical: true, column: true } : brush,
    frame,
    scale,
    placed,
    area: bounds(placed, w, h),
    coverage,
    angle: column ? 0 : angle,
  };
}

export function inkCoverage(placed: Uint8Array) {
  let n = 0;
  for (const a of placed) if (a >= 128) n++;
  const ratio = n / placed.length;
  if (ratio >= 0.004 && ratio <= 0.6) return ratio;
}
