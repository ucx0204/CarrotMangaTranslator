import type { MeasuredPaperPatch } from "./inpaintingEngine";
import { dilateBinaryMaskDisk as grow } from "./patternMaskMorphology";

import { restoreLitPaper, type PrintField } from "./workflowPrintDetail";

type Colour = number[];
type Paint = (
  ink: Uint8Array,
  data: Uint8Array,
  other: Uint8Array,
) => MeasuredPaperPatch | undefined;
type Stock = {
  colour: boolean;
  rule?: boolean;
  padding?: number;
  registered?: Uint8Array;
  foreground: Uint8Array;
  paint: Paint;
};

function difference(a: Buffer, i: number, b: Colour) {
  return Math.max(
    Math.abs(a[i] - b[0]),
    Math.abs(a[i + 1] - b[1]),
    Math.abs(a[i + 2] - b[2]),
  );
}

function bin(a: Buffer, p: number) {
  return ((a[p] >> 4) << 8) + ((a[p + 1] >> 4) << 4) + (a[p + 2] >> 4);
}
function median(values: number[]) {
  values.sort((a, b) => a - b);
  return values[values.length >> 1];
}

// A coloured panel can have an uneven bevel or end just inside the OCR
// box. Its dominant colour must recur in the gaps between the strokes.
function panelBin(f: PrintField) {
  const {
    mark,
    at,
    o: { bitmap: a },
    word,
  } = f;
  const bins = new Uint32Array(4096);
  let best = 0;
  for (let i = 0; i < mark.length; i++) {
    if (!f.inWord(i)) continue;
    const v = bin(a, at(i));
    if (++bins[v] > bins[best]) best = v;
  }
  if (bins[best] < word.w * word.h * 0.17) return;
  return best;
}
function panelColour(f: PrintField) {
  const {
    mark,
    at,
    o: { bitmap: a },
    word,
  } = f;
  const best = panelBin(f);
  if (best === undefined) return;
  const samples: number[][] = [[], [], []];
  for (let i = 0; i < mark.length; i++) {
    const j = at(i);
    if (f.inWord(i) && bin(a, j) === best)
      for (let c = 0; c < 3; c++) samples[c].push(a[j + c]);
  }
  const colour = samples.map(median);
  if (Math.max(...colour) - Math.min(...colour) < 48) return;
  let good = 0;
  for (let i = 0; i < mark.length; i++)
    if (f.inWord(i) && difference(a, at(i), colour) <= 14) good++;
  if (good > 0.33 * word.w * word.h) return colour;
}

function strip(f: PrintField, x: number, y: number) {
  const i = 4 * (y * f.o.width + x);
  return [0, 1, 2].map((c) =>
    median(Array.from({ length: 10 }, (_, j) => f.o.bitmap[i + 4 * j + c])),
  );
}

function sideColours(f: PrintField) {
  const { word: r, bounds, o } = f;
  if (r.w < 2 * r.h || r.x < 18 || r.x + r.w + 18 >= o.width) return;
  const rows: Colour[] = [];
  for (let y = bounds.y; y < bounds.y + bounds.h; y++) {
    const a = strip(f, r.x - 17, y),
      b = strip(f, r.x + r.w + 7, y);
    if (y >= r.y && y < r.y + r.h) {
      if (
        Math.max(...a) - Math.min(...a) < 48 ||
        a.some((c, i) => Math.abs(c - b[i]) > 15)
      )
        return;
    }
    rows.push(a.map((v, i) => Math.round((v + b[i]) / 2)));
  }
  return rows;
}

function colouredPanel(f: PrintField): Stock | undefined {
  const {
    bounds: { w, h },
    o: { bitmap },
    at,
  } = f;
  const solid = panelColour(f);
  const rows = solid ? [solid] : sideColours(f);
  if (!rows) return;
  const colour = (i: number) => solid ?? rows[Math.floor(i / w)];
  const error = (i: number) => difference(bitmap, at(i), colour(i));
  // On a darker stock, leave the dim antialiasing along a pale frame out
  // of the initial component so it cannot join a letter to the frame.
  const threshold = solid && Math.max(...solid) < 220 ? 100 : 67;
  const foreground = f.mark.map((_, i) => Number(error(i) > threshold));
  const paint: Paint = (ink, data, other) => {
    const edge = grow(data, w, h, 2);
    const pixels = solid
      ? Uint8Array.from(solid)
      : new Uint8Array(3 * data.length);
    let total = 0,
      errors = 0,
      body = 0;
    for (let i = 0; i < data.length; i++) {
      if (!edge[i]) continue;
      if (!data[i]) {
        total++;
        errors += Number(!other[i] && error(i) > 24);
        continue;
      }
      if (ink[i]) body++;
      else if (other[i] || !f.allowed(i)) data[i] = 0;
      if (!solid) pixels.set(colour(i), i * 3);
    }
    if (supportedPanel(body, total, errors))
      return { bounds: f.bounds, data, pixels };
  };
  return { colour: true, foreground, paint };
}
function supportedPanel(ink: number, edge: number, errors: number) {
  return ink >= 48 && edge >= 50 && errors <= 0.15 * edge;
}

function exposedRows(f: PrintField, g: Uint8Array, data: Uint8Array) {
  const { w, h } = f.bounds,
    rows = new Int16Array(h).fill(-1);
  for (let y = 0; y < h; y++) {
    const samples: number[] = [];
    for (let i = y * w; i < y * w + w; i++) {
      if (!data[i] && f.allowed(i) && g[i] >= 165) samples.push(g[i]);
    }
    if (samples.length >= Math.max(5, w * 0.04)) rows[y] = median(samples);
  }
  return rows;
}

function smoothRows(rows: Int16Array) {
  return rows.map((_, y) => {
    const samples: number[] = [];
    for (let k = Math.max(0, y - 4); k <= Math.min(rows.length - 1, y + 4); k++)
      if (rows[k] > 0) samples.push(rows[k]);
    return samples.length ? median(samples) : -1;
  });
}

function paperLevels(f: PrintField, g: Uint8Array, data: Uint8Array) {
  const { w, h } = f.bounds,
    wide = grow(data, w, h, 2);
  const rows = smoothRows(exposedRows(f, g, data));
  let edge = 0,
    white = 0,
    mismatch = 0;
  for (let i = 0; i < wide.length; i++) {
    if (!wide[i] || data[i]) continue;
    edge++;
    white += Number(g[i] >= 247);
    mismatch += Number(Math.abs(g[i] - rows[Math.floor(i / w)]) > 13);
  }
  if (edge < 32) return;
  if (white > 0.92 * edge) return rows.fill(255);
  if (mismatch < 0.06 * edge) return rows;
}

function neutralPixels(count: number, solid: boolean, reverse: boolean) {
  return solid
    ? new Uint8Array(3).fill(reverse ? 0 : 255)
    : new Uint8Array(3 * count);
}

function neutralPaper(f: PrintField, g: Uint8Array, reverse = false): Stock {
  const {
    bounds: { w },
  } = f;
  const foreground = g.map((v) => Number(v < 150));
  const paint: Paint = (ink, data, other) => {
    const rows = paperLevels(f, g, data);
    if (!rows) return;
    const solid = rows.every((v) => v === 255);
    if (reverse && !solid) return;
    const pixels = neutralPixels(data.length, solid, reverse);
    for (let i = 0; i < data.length; i++) {
      if (!data[i]) continue;
      const tone = rows[Math.floor(i / w)];
      if (tone < 180) return;
      // The component must fit the automatically detected lobe. A clipped
      // tip can be restored only inside the original reading.
      if (!f.allowed(i) && !f.inWord(i)) data[i] = 0;
      if (!ink[i] && other[i]) data[i] = 0;
      if (!solid) pixels.fill(tone, 3 * i, 3 * i + 3);
    }
    return { bounds: f.bounds, data, pixels };
  };
  return { colour: false, padding: reverse ? 3 : undefined, foreground, paint };
}

// In a narrow white balloon, a stroke touching the adjacent panel can be
// connected to the entire frame. Measure a vertical rule from unprinted rows
// before extracting the ink, and keep the same profile across the gap.
function ruleProfile({ word, bounds }: PrintField, g: Uint8Array) {
  if (word.h < 2 * word.w) return;
  const { w, x, y } = bounds;
  const rule = new Uint8Array(w).fill(255);
  let first = w,
    last = -1;
  for (let col = word.x - x; col < word.x + word.w - x; col++) {
    const values = Array.from(
      { length: word.h },
      (_, j) => g[(word.y - y + j) * w + col],
    ).sort((a, b) => a - b);
    const level = values[Math.floor(0.85 * word.h)];
    if (level >= 241 || level <= 62 || values[word.h >> 1] < level - 28)
      continue;
    rule[col] = level;
    first = Math.min(first, col);
    last = col;
  }
  if (last <= first || last - first > word.w * 0.2) return;
  if (first + x - word.x < word.w * 0.7 && last + x - word.x > word.w * 0.3)
    return;
  if (rule.slice(first, last + 1).some((v) => v === 255)) return;
  return rule;
}

function ruledPaper(f: PrintField, g: Uint8Array, rule: Uint8Array): Stock {
  const {
    bounds: { w, h },
  } = f;
  const foreground = g.map((v, i) =>
    Number(v < Math.min(175, rule[i % w] - 40)),
  );
  const paint: Paint = (ink, data, other) => {
    const pixels = new Uint8Array(3 * data.length),
      edge = grow(data, w, h, 2);
    let total = 0,
      exposed = 0,
      support = 0;
    for (let i = 0; i < data.length; i++) {
      const tone = rule[i % w];
      if (edge[i] && !data[i]) {
        total++;
        if (!other[i]) {
          exposed++;
          support += Number(Math.abs(g[i] - tone) < 22);
        }
      }
      if (other[i] && !ink[i]) data[i] = 0;
      if (data[i]) pixels.fill(tone, 3 * i, 3 * i + 3);
    }
    if (total >= 32 && exposed >= 0.75 * total && support >= 0.98 * exposed)
      return { bounds: f.bounds, pixels, data };
  };
  return { colour: false, rule: true, padding: 4, foreground, paint };
}

function litPaper(f: PrintField): Stock | undefined {
  if (f.word.w * f.word.h > 64000) return;
  return {
    colour: false,
    padding: 3,
    foreground: f.mark.map((_, i) => Number(f.o.bitmap[f.at(i) + 1] < 115)),
    paint: (ink, data) => restoreLitPaper(f, ink, data),
  };
}

// White display type on a gray ramp can be cropped by a page edge, so an
// individual letter need not be a closed island. Look for a consistent ink
// and paper separation across the rows before accepting any such fragments.
function rampRows(f: PrintField, gray: Uint8Array) {
  const { w, h } = f.bounds;
  const raw = new Int16Array(h).fill(-1);
  for (let y = 0; y < h; y++) {
    const samples: number[] = [];
    for (let i = y * w; i < (y + 1) * w; i++)
      if (f.inWord(i) && gray[i] <= 196) samples.push(gray[i]);
    if (samples.length < 0.26 * f.word.w) continue;
    const level = median(samples);
    const good = samples.filter((v) => Math.abs(v - level) < 13).length;
    if (good > 0.58 * samples.length) raw[y] = level;
  }
  const rows = smoothRows(raw);
  const stable = raw.filter((v, j) => v >= 0 && Math.abs(rows[j] - v) < 8);
  if (
    stable.length < 0.85 * f.word.h ||
    Math.max(...stable) - Math.min(...stable) < 24
  )
    return;
  return rows.map((level, y) => {
    const value = raw[y];
    if (value > level + 14 || level < 24) return -1;
    if (value < 0 && !(raw[y - 1] >= 0 && raw[y + 1] >= 0)) return -1;
    // Keep the dark printed panel rule where a letter meets the frame.
    return value >= 0 && value < level - 12 ? value : level;
  });
}

function rampInk(f: PrintField, gray: Uint8Array, rows: Int16Array) {
  const { w, h, x } = f.bounds;
  const nearby = grow(f.mark, w, h, Math.min(16, Math.ceil(0.12 * f.em)));
  const ink = new Uint8Array(f.mark.length);
  let marked = 0,
    matched = 0,
    unmatched = 0;
  for (let i = 0; i < ink.length; i++) {
    const tone = rows[Math.floor(i / w)];
    if (tone < 0 || !f.allowed(i)) continue;
    const u = x + (i % w);
    if (u < f.word.x - 4 || u >= f.word.x + f.word.w + 5) continue;
    marked += f.mark[i];
    if (gray[i] <= tone + 0.45 * (255 - tone)) continue;
    matched += f.mark[i];
    if (nearby[i]) ink[i] = 1;
    else unmatched++;
  }
  if (
    matched >= 0.52 * marked &&
    matched > 0.08 * f.word.w * f.word.h &&
    unmatched < 0.18 * matched
  )
    return { ink, matched };
}

// A thick white outline can pass the white-ink test by itself. Look only
// at detected strokes that the ramp paint would leave exposed. A lone
// narrow rule across the letters is not evidence of dark lettering.
function outlinedRampInk(
  f: PrintField,
  gray: Uint8Array,
  rows: Int16Array,
  ink: Uint8Array,
  matched: number,
) {
  const { w, h } = f.bounds;
  const white = (i: number) => ink[i] && gray[i] > 203;
  // A wide crossbar can obscure two rows. Nearby levels are evidence
  // only for rejecting that patch, never a replacement paint colour.
  const tone = (y: number) =>
    rows[y] < 0 ? Math.min(rows[y - 2] ?? -1, rows[y + 2] ?? -1) : rows[y];
  const enclosed = (i: number, step: number, reach: number) => {
    for (let d = 1; d <= Math.min(4, reach); d++)
      if (white(i - step * d) && white(i + step * d)) return true;
    return false;
  };
  let dark = 0,
    strokes = 0,
    left = w,
    top = h,
    right = 0,
    bottom = 0;
  for (let i = 0; i < gray.length; i++) {
    if (!f.mark[i] || gray[i] >= 77 || !f.inWord(i) || !f.allowed(i)) continue;
    const x = i % w,
      y = Math.floor(i / w);
    if (gray[i] >= tone(y) - 27) continue;
    dark++;
    if (
      enclosed(i, 1, Math.min(x, w - 1 - x)) ||
      enclosed(i, w, Math.min(y, h - 1 - y))
    ) {
      strokes++;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right - left < 4 || bottom - top < 4) return false;
  return strokes >= Math.max(16, 0.08 * matched, 0.4 * dark);
}

function reverseRamp(f: PrintField, gray: Uint8Array) {
  if (f.word.w < 32 || f.word.h < 30 || f.word.h > 4096) return;
  const rows = rampRows(f, gray);
  if (!rows) return;
  const print = rampInk(f, gray, rows);
  if (!print) return;
  const { ink, matched } = print;
  if (outlinedRampInk(f, gray, rows, ink, matched)) return null;
  const paint: Paint = (_, data) => {
    const pixels = new Uint8Array(data.length * 3);
    for (let i = 0; i < data.length; i++) {
      if (!data[i]) continue;
      const v = rows[Math.floor(i / f.bounds.w)];
      if (v < 0 || !f.allowed(i) || gray[i] < v - 27) data[i] = 0;
      else pixels.fill(v, 3 * i, 3 * i + 3);
    }
    return { bounds: f.bounds, data, pixels };
  };
  return { colour: false, registered: ink, foreground: ink, padding: 3, paint };
}

export function measurePrintSurface(f: PrintField): Stock | undefined {
  const { gray } = f;
  if (!gray) return colouredPanel(f) ?? litPaper(f);
  // Reverse print beside hair or a gutter needs the same closed-stroke
  // test as black type. Only restore it on proven solid black.
  let black = 0,
    grayPaper = 0;
  for (let i = 0; i < gray.length; i++) {
    if (!f.inWord(i)) continue;
    if (gray[i] <= 18) black++;
    else if (gray[i] < 190) grayPaper++;
  }
  const area = f.word.w * f.word.h;
  if (black > area * 0.6)
    return neutralPaper(
      f,
      gray.map((v) => 255 - v),
      true,
    );
  if (grayPaper > area * 0.35) {
    const ramp = reverseRamp(f, gray);
    // A measured outline rules out both this patch and a plain paper fill.
    if (ramp === null) return;
    if (ramp) return ramp;
  }
  const rule = ruleProfile(f, gray);
  return rule ? ruledPaper(f, gray, rule) : neutralPaper(f, gray);
}
