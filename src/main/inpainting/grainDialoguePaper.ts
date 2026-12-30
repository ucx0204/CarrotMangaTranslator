import type { TranslationBlock as Block } from "../../shared/textTypes";
import type { PixelRect as Rect } from "./maskGeometry";
import { resolveFluxBubbleConstraint } from "./patternBlockEligibility";
import {
  detached,
  measurePaperInk,
  repeatedPaperMarks,
} from "./flatDialoguePaper";
import { jpegRingingProbe } from "./jpegDialogueRinging";
import type {
  PaperSelection as Options,
  Reading,
} from "./qwenAutomaticDialogue";

type Part = ReturnType<typeof measurePaperInk>["parts"][number];
type Column = { box: number[]; detected: (x: number, y: number) => number };
type TestPoint = (x: number, y: number) => boolean;
type Support = { near: TestPoint; owns: TestPoint };
type Register = (o: Options, b: Block, raw: Reading) => Support | undefined;
type Layout = { em: number; columns: number; rows: number };
type Field = { frame: Rect; word: Rect; gray: Uint8Array; column: Column };

function between(n: number, lo: number, hi: number) {
  return n >= lo && n <= hi;
}
function layout(b: Block, word: Rect) {
  const em = b.sourceFontFacePx ?? 0;
  if (
    !between(em, 16, 56) ||
    b.confidence < 0.75 ||
    (b.sourceFontSizeConfidence ?? 0) < 0.6
  )
    return;
  const n = Array.from(b.sourceText.replace(/\s/g, "")).length;
  const columns = Math.round(word.w / (em * 1.35)),
    rows = n / columns;
  if (
    word.h <= word.w ||
    columns < 2 ||
    !between(rows, 3, 10) ||
    !Number.isInteger(rows)
  )
    return;
  const gap = word.w / columns,
    step = word.h / rows;
  if (between(gap / em, 1.1, 1.65) && between(step / em, 1, 1.35))
    return { em, rows, columns };
}

// A split balloon can have a shared group and still have separate erase
// rasters. No peer contributes to the sample or to a single changed pixel.
function owner(o: Options, b: Block) {
  const mask = o.sourceEraseConstraintsByBlock?.[b.id];
  return (
    mask &&
    !mask.outlinedReading &&
    b.bubbleLayout?.origin === "detected" &&
    resolveFluxBubbleConstraint(o, b) === mask
  );
}
function exclusive(o: Options, b: Block) {
  if (
    !owner(o, b) ||
    o.page.soundEffectReview?.regions.length ||
    o.typographySegmentation?.contextualText?.has(b.id)
  )
    return false;
  return independentPaperGroup(o, b);
}
export function independentPaperGroup(o: Options, b: Block) {
  const groups = o.sharedInpaintGroupIdsByBlock;
  const mine = groups?.[b.id];
  if (!groups || !mine?.length) return true;
  const peers = Object.keys(groups).filter(
    (id) => id !== b.id && groups[id].includes(mine[0]),
  );
  if (mine.length !== 1 || peers.length !== 1 || groups[peers[0]].length !== 1)
    return false;
  const peer = o.page.blocks.find((k) => k.id === peers[0]);
  return peer && owner(o, peer);
}
function singlePrint(o: Options, f: Rect) {
  const hits = o.typographySegmentation?.detections
    .filter((d) => d.label === "text" || d.label === "onomatopoeia")
    .filter(
      ({ box: [x, y, r, t] }) =>
        x < f.x + f.w && y < f.y + f.h && r > f.x && t > f.y,
    );
  return (
    hits?.length === 1 && hits[0].label === "text" && hits[0].score >= 0.75
  );
}

// The ordinary gradient failed. Require bright paper inside the reading
// and a darker surround that explains why a distant estimate is unreliable.
function paper({ bitmap, width }: Options, f: Rect, word: Rect) {
  const g = new Uint8Array(f.w * f.h);
  let clear = 0,
    shade = 0;
  for (let i = 0; i < g.length; i++) {
    const x = f.x + (i % f.w),
      y = f.y + Math.floor(i / f.w),
      p = 4 * (y * width + x);
    const t = (g[i] = bitmap[p + 1]),
      b = bitmap[p],
      r = bitmap[p + 2];
    if (bitmap[p + 3] !== 255 || Math.max(b, t, r) - Math.min(b, t, r) > 10)
      return;
    if (
      x >= word.x &&
      x < word.x + word.w &&
      y >= word.y &&
      y < word.y + word.h
    )
      clear += Number(t >= 240);
    else shade += Number(t > 120 && t < 235);
  }
  const area = word.w * word.h;
  if (clear >= 0.57 * area && shade > 0.6 * (g.length - area)) return g;
}

function looseTip(g: Uint8Array, i: number, w: number) {
  let neighbors = 0;
  for (let row = i - w; row <= i + w; row += w)
    for (let j = row - 1; j <= row + 1; j++)
      if (j !== i && g[j] < 150) neighbors++;
  return neighbors < 2;
}

function measure(part: Part, { gray: g, frame: f, column }: Field) {
  const r = part.rect;
  let dark = 0,
    solid = 0,
    hits = 0,
    seen = 0,
    tip = false;
  part.data.forEach((v, i) => {
    if (!v) return;
    const x = r.x + (i % r.w),
      y = r.y + Math.floor(i / r.w),
      k = x + f.w * y;
    const detected = column.detected(f.x + x, f.y + y);
    hits += detected;
    solid += Number(g[k] < 80);
    if (g[k] < 150) {
      dark++;
      seen += detected;
    }
    if (!detected && g[k] < 180 && looseTip(g, k, f.w)) tip = true;
  });
  return { dark, solid, hits, seen, tip };
}

// One compact body per measured type cell. Reject rules or art joining
// adjacent letters, even when one text detection covers both.
function aligned(letters: Part[], { em, rows, columns }: Layout) {
  const boxes = letters.map((n) => n.rect);
  const left = Math.min(...boxes.map((b) => b.x)),
    top = Math.min(...boxes.map((b) => b.y));
  const span = (Math.max(...boxes.map((b) => b.x + b.w)) - left) / columns;
  const pitch = (Math.max(...boxes.map((b) => b.y + b.h)) - top) / rows;
  const empty = { x: Infinity, y: Infinity, r: 0, b: 0, area: 0 };
  const cells = Array.from({ length: rows * columns }, () => ({ ...empty }));
  for (const { rect: r, area } of letters) {
    const col = Math.floor((r.x - left) / span),
      row = Math.floor((r.y - top) / pitch);
    if (
      r.x + r.w > left + (col + 1) * span ||
      r.y + r.h > top + (row + 1) * pitch
    )
      return false;
    const t = cells[col + row * columns];
    t.x = Math.min(t.x, r.x);
    t.y = Math.min(t.y, r.y);
    t.r = Math.max(t.r, r.x + r.w);
    t.b = Math.max(t.b, r.y + r.h);
    t.area += area;
  }
  return cells.every((t) => {
    const w = t.r - t.x,
      h = t.b - t.y;
    return (
      Math.min(w, h) > 0.62 * em &&
      Math.max(w, h) < 1.16 * em &&
      t.area > 0.12 * w * h &&
      t.area < 0.65 * w * h
    );
  });
}

function connectedRule(g: Uint8Array, i: number, w: number) {
  for (const step of [1, w, w - 1, w + 1]) {
    if (g[i - step] < 210) continue;
    let low = 255,
      high = 0,
      length = 0;
    for (let k = i; g[k] < 210; k += step) {
      low = Math.min(low, g[k]);
      high = Math.max(high, g[k]);
      length++;
    }
    if (length >= 5 && high - low < 32) return true;
  }
  return false;
}

function softStroke(g: Uint8Array, i: number, w: number) {
  const l = g[i - 1],
    r = g[i + 1],
    t = g[i - w],
    b = g[i + w],
    v = g[i];
  if (Math.min(l, r, t, b) > Math.min(128, v + 80)) return false;
  if (Math.max(Math.min(l, r), Math.min(t, b)) > v + 180) return false;
  if (Math.max(l + r, t + b) > 2 * v + 384) return false;
  return v >= 150 || !connectedRule(g, i, w);
}

function interior(r: Rect, f: Rect, word: Rect) {
  const x = f.x + r.x,
    y = f.y + r.y;
  return (
    Math.min(
      x - word.x,
      y - word.y,
      word.x + word.w - x - r.w,
      word.y + word.h - y - r.h,
    ) >= 3 && detached(r, f, word)
  );
}

function lettering(field: Field, parts: Part[]) {
  const { frame: f, word } = field;
  const letters: Part[] = [];
  let missed = 0,
    detected = 0,
    total = 0,
    darkTotal = 0,
    darkSeen = 0;
  for (const part of parts) {
    const { dark, solid, hits, seen, tip } = measure(part, field),
      { area } = part;
    darkTotal += dark;
    darkSeen += seen;
    if (area < 8 || dark < 0.4 * area || solid < 0.17 * area) {
      if (hits) return;
      missed += dark;
      continue;
    }
    if (tip || hits < 0.4 * area || !interior(part.rect, f, word)) return;
    detected += hits;
    total += area;
    letters.push(part);
  }
  if (
    missed <= 0.01 * total &&
    darkSeen >= 0.93 * darkTotal &&
    detected >= 0.9 * total
  )
    return letters;
}

function strokes(field: Field, geo: Layout) {
  const { gray: g, frame: f, word } = field;
  const seed = new Uint8Array(g.length);
  for (let y = word.y; y < word.y + word.h; y++) {
    let i = (y - f.y) * f.w + word.x - f.x;
    for (let x = 0; x < word.w; x++, i++) seed[i] = Number(g[i] < 210);
  }
  const { parts, distance } = measurePaperInk(f, seed, 1);
  const letters = lettering(field, parts);
  if (!letters?.length || repeatedPaperMarks(letters) || !aligned(letters, geo))
    return;
  const ink = new Uint8Array(g.length);
  for (const { rect: r, data } of letters)
    data.forEach((v, i) => {
      if (v) ink[r.x + (i % r.w) + (r.y + Math.floor(i / r.w)) * f.w] = 1;
    });
  if (ink.some((v, i) => v && !softStroke(g, i, f.w))) return;
  return { ink, d: distance(ink) };
}

function even(g: Uint8Array, d: Float32Array, w: number) {
  const shades = new Uint16Array(256);
  for (let i = 0; i < g.length; i++) {
    if (d[i] <= 1 || d[i] > 6) continue;
    const level = g[i];
    if (level < (d[i] <= 3 ? 228 : 234)) return;
    if (d[i] <= 2 || level >= 246) continue;
    if (level < 245) shades[level]++;
    for (const step of [1, w, w - 1, w + 1])
      if (g[i - step] === level && g[i + step] === level) return;
  }
  return shades;
}

function material(
  { bitmap, width }: Options,
  { gray: g, frame: f }: Field,
  d: Float32Array,
) {
  const shades = even(g, d, f.w);
  if (!shades) return;
  const bank: number[] = [],
    sums = new Uint32Array(4),
    counts = new Uint32Array(4);
  let sum = 0,
    sq = 0;
  for (let i = 0; i < g.length; i++) {
    if (d[i] <= 3 || d[i] > 5) continue;
    const x = i % f.w,
      y = Math.floor(i / f.w),
      t = Number(x >= f.w / 2) + 2 * Number(y >= f.h / 2);
    const at = 4 * ((f.y + y) * width + x + f.x),
      level = g[i];
    if (
      Math.abs(bitmap[at] - level) > 3 ||
      Math.abs(bitmap[at + 2] - level) > 3
    )
      return;
    sums[t] += level;
    counts[t]++;
    sum += level;
    sq += level * level;
    bank.push(at);
  }
  if (shades.some((n) => n > 0.02 * bank.length)) return;
  const avg = sum / bank.length,
    v = sq / bank.length - avg * avg;
  if (!between(avg, 250, 254) || !between(v, 2, 16)) return;
  if (counts.some((n, j) => n < 64 || Math.abs(sums[j] / n - avg) > 0.8))
    return;
  return { bank, avg };
}

// owns checks an 8 by 8 area plus three pixels on each side. Cover every
// row, including the gaps, and six pixels beyond the first and last stroke.
function guarded({ data, bounds: f }: Reading["sample"], owns: TestPoint) {
  for (let y = 0; y < f.h; y++) {
    const row = data.subarray(f.w * y, f.w * (y + 1)),
      end = row.lastIndexOf(1);
    if (end < 0) continue;
    for (let x = row.indexOf(1); x < end; x += 14)
      if (!owns(f.x + x - 3, f.y + y - 3)) return false;
    if (!owns(f.x + end - 3, f.y + y - 3)) return false;
  }
  return true;
}

function contains([l, t, r, b]: number[], x: number, y: number) {
  return x >= l && y >= t && x < r && y < b;
}
function paint(
  raw: Reading,
  field: Field,
  d: Float32Array,
  stock: { bank: number[]; avg: number },
  check: Support,
) {
  const { bitmap, width } = raw;
  const { bounds: f, data, pixels } = raw.sample;
  const { gray: g, column } = field;

  const cells = new Set<number>();
  let next = 0;
  for (let i = 0; i < g.length; i++) {
    if (d[i] > 1 || g[i] >= stock.avg - 10) continue;
    const x = f.x + (i % f.w),
      y = f.y + Math.floor(i / f.w);
    if (d[i] > 0 && g[i] >= 230 && !column.detected(x, y)) continue;
    if (!contains(column.box, x + 0.5, y + 0.5) || !check.near(x, y)) return;
    data[i] = 1;
    cells.add((x & ~7) + (y & ~7) * width);
    const donor = stock.bank[next++ % stock.bank.length];
    pixels.set(bitmap.subarray(donor, donor + 3), 3 * i);
  }
  if (!guarded(raw.sample, check.owns)) return;
  const codec = jpegRingingProbe(bitmap, width, "luminance");
  const starts = Uint32Array.from(cells).sort();
  if (codec.select(starts, true) && starts.every(codec.edge))
    return { bounds: f, data, pixels };
}

export function measureGrainDialoguePaper(
  o: Options,
  b: Block,
  word: Rect,
  frame: Rect,
  read: () => Column | undefined,
  register: Register,
) {
  if (
    frame.w * frame.h > 32768 ||
    frame.w !== word.w + 20 ||
    frame.h !== word.h + 20
  )
    return;
  const geo = layout(b, word);
  if (!geo || !exclusive(o, b) || !singlePrint(o, frame)) return;
  const gray = paper(o, frame, word);
  if (!gray) return;
  const column = read();
  if (!column) return;
  const field = { gray, column, frame, word };
  const print = strokes(field, geo);
  if (!print) return;
  const stock = material(o, field, print.d);
  if (!stock) return;
  const data = new Uint8Array(gray.length);
  const pixels = new Uint8Array(3 * gray.length);
  const sample = {
    bounds: frame,
    ink: print.ink,
    data,
    pixels,
    residual: gray,
  };
  const raw = { bitmap: o.bitmap, width: o.width, word, sample };
  const check = register(o, b, raw);
  if (check) return paint(raw, field, print.d, stock, check);
}
