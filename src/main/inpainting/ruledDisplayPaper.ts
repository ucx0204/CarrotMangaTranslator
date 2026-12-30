import type { TranslationBlock as Block } from "../../shared/textTypes";
import type { bboxToPixelRect, PixelRect } from "./maskGeometry";
import type { maskComponents } from "./rasterMasks";
import type { dilateBinaryMaskDisk } from "./patternMaskMorphology";
import type { PaperSelection } from "./qwenAutomaticDialogue";
import { paperColor } from "./flatDialoguePaper";
import { reviewedMasthead } from "./qwenMastheadRows";
import { measurePrintedRibbons } from "./printedRibbonPaper";

type Target = PaperSelection & { hasProtectedMask?: boolean };
type Part = ReturnType<typeof maskComponents>[number];
type Grid = {
  parts: typeof maskComponents;
  dilate: typeof dilateBinaryMaskDisk;
};
type Plate = {
  bounds: PixelRect;
  ink: Uint8Array;
  paper: Uint8Array;
  field: PixelRect;
  lines: number[];
};

function approved(o: Target, b: Block) {
  return (
    o.conditionOnTypography &&
    (o.measureIdeogramOutline || o.measureQwenBrush) &&
    o.mode === "flux-region" &&
    !o.workflowDialogueRunId &&
    !o.hasProtectedMask &&
    (o.blockIds?.includes(b.id) || o.blockId === b.id) &&
    reviewedMasthead(o.page, b)
  );
}

function freeStanding(o: Target, b: Block) {
  const s = o.typographySegmentation;
  return (
    s &&
    s.imageWidth === o.width &&
    s.imageHeight === o.height &&
    !o.sourceEraseConstraintsByBlock?.[b.id] &&
    !o.bubbleLayoutConstraintBlockIds?.includes(b.id) &&
    !o.sharedInpaintGroupIdsByBlock?.[b.id]?.length &&
    (b.sourceText ?? "").replace(/\s/g, "").length >= 12
  );
}

// Evidence for separate rows on both sides of a divider, from the current
// page. Missing display type in between need not have its own OCR box.
function spansRows(o: Target, box: PixelRect, lines: number[]) {
  const rows = new Set<number>();
  for (const d of o.typographySegmentation?.detections ?? []) {
    const [x, y, r, b] = d.box;
    if (d.label !== "text" && d.label !== "onomatopoeia") continue;
    if (x < box.x || y < box.y || r > box.x + box.w || b > box.y + box.h)
      continue;
    if (r - x < box.w * 0.25 || b - y < box.h * 0.035) continue;
    rows.add(lines.filter((v) => v < (y + b) / 2 - box.y).length);
  }
  return rows;
}

function scan(o: Target, box: PixelRect, color: number[]) {
  const { w, h } = box;
  const ink = new Uint8Array(w * h),
    flat = new Uint8Array(w * h);
  for (let y = 0, i = 0; y < h; y++) {
    let p = ((y + box.y) * o.width + box.x) * 4;
    for (let x = 0; x < w; x++, i++, p += 4) {
      const distance = Math.max(
        Math.abs(o.bitmap[p] - color[0]),
        Math.abs(o.bitmap[p + 1] - color[1]),
        Math.abs(o.bitmap[p + 2] - color[2]),
      );
      ink[i] = Number(distance > 34);
      flat[i] = Number(distance <= 5);
    }
  }
  return { ink, flat };
}

function mark(part: Part, w: number, mask: Uint8Array) {
  const { rect: r, data } = part;
  for (let i = 0; i < data.length; i++)
    if (data[i]) mask[(r.y + Math.floor(i / r.w)) * w + r.x + (i % r.w)] = 1;
}

function rules(parts: Part[], { w, h }: PixelRect) {
  const cuts: number[] = [];
  for (const { rect: r } of parts) {
    if (r.w < w * 0.2 || r.w < 12 * r.h || r.h > 0.04 * h) continue;
    const y = r.y + r.h / 2;
    if (
      y < h * 0.08 ||
      y > h * 0.92 ||
      cuts.some((c) => Math.abs(y - c) < h * 0.025)
    )
      continue;
    cuts.push(y);
  }
  cuts.sort((a, b) => a - b);
  if (
    cuts.length >= 2 &&
    cuts.length <= 8 &&
    cuts.every((v, i) => !i || v - cuts[i - 1] >= h * 0.065)
  )
    return cuts;
}

// Holes in a glyph and highlights inside a ribbon are not paper. Count
// only exposed edges reaching the same continuous sheet as the title.
function surrounded(
  { rect: r, data }: Part,
  { ink, paper, bounds: { w } }: Plate,
) {
  let total = 0,
    blank = 0;
  const steps = [1, -1, w, -w];
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const p = (r.y + Math.floor(i / r.w)) * w + r.x + (i % r.w);
    for (const d of steps) {
      if (ink[p + d]) continue;
      total++;
      blank += paper[p + d];
    }
  }
  return total > 0 && blank >= total * 0.42;
}

function detached(part: Part, plate: Plate) {
  const { rect: r } = part,
    {
      bounds: { w, h },
      field,
      lines,
    } = plate;
  if (
    r.x <= field.x ||
    r.y <= field.y ||
    r.x + r.w >= field.x + field.w ||
    r.y + r.h >= field.y + field.h
  )
    return false;
  if (r.w >= 0.3 * w || r.h >= 0.31 * h || r.w > 10 * r.h) return false;
  // A short section at the far end of a broken rule can resemble a dash.
  if (
    r.h < h * 0.02 &&
    lines.some((v) => Math.abs(v - r.y - r.h / 2) < h * 0.015)
  )
    return false;
  return surrounded(part, plate);
}

function populated(row: Part[], box: PixelRect) {
  const bodies = row.filter(
    ({ rect: r }) => r.h >= box.h * 0.042 && r.w >= box.w * 0.012,
  );
  if (bodies.length < 3) return false;
  const left = Math.min(...bodies.map((p) => p.rect.x));
  const right = Math.max(...bodies.map((p) => p.rect.x + p.rect.w));
  return (
    right - left >= box.w * 0.31 &&
    bodies.reduce((sum, p) => sum + p.area, 0) >= 0.004 * box.w * box.h
  );
}

function titleRows(o: Target, plate: Plate, parts: Part[]) {
  const { bounds, lines } = plate;
  const detected = spansRows(o, bounds, lines);
  if (detected.size < 2) return;
  const rows: Part[][] = Array.from({ length: lines.length + 1 }, () => []);
  for (const part of parts) {
    if (!detached(part, plate)) continue;
    const r = part.rect;
    rows[lines.filter((v) => v < r.y + r.h / 2).length].push(part);
  }
  const occupied = rows.map((row) => populated(row, bounds));
  if (
    occupied.filter(Boolean).length < 3 ||
    [...detected].some((i) => !occupied[i])
  )
    return;
  // Do not promote a pasted seal or isolated ornament into an extra line.
  return rows.filter((_, i) => occupied[i]).flat();
}

type Stroke = {
  from: number;
  to: number;
  y: number;
  left: number[];
  right: number[];
};
function ruleBank(o: Target, box: PixelRect, x: number, y: number) {
  const start = 4 * ((y + box.y) * o.width + box.x + x);
  return [0, 1, 2].map((c) => {
    let sum = 0;
    for (let i = 0; i < 5; i++) sum += o.bitmap[start + 4 * i + c];
    return sum / 5;
  });
}

// Only continue a split rule behind erased lettering. Matching profiles
// on both sides preserve both weight and antialiasing. A real gap with
// no crossing type, a flourish or a cut through artwork is left alone.
function interruptedRule(
  o: Target,
  plate: Plate,
  selected: Uint8Array,
  level: number,
  from: number,
  to: number,
) {
  const { bounds, ink } = plate;
  const out: Stroke[] = [];
  let covered = 0;
  const mid = Math.floor(level),
    radius = Math.min(4, Math.ceil(bounds.h * 0.004));
  for (let y = mid - radius; y <= mid + radius; y++) {
    const left = ruleBank(o, bounds, from - 10, y);
    const right = ruleBank(o, bounds, to + 5, y);
    if (left.some((v, c) => Math.abs(v - right[c]) > 16)) return [];
    if (Math.min(...left) > 224) continue;
    for (let x = from; x < to; x++) {
      const i = y * bounds.w + x;
      if (ink[i] && !selected[i]) return [];
      covered += selected[i];
    }
    const endpoint = (x: number, color: number[]) => {
      const start = 4 * ((y + bounds.y) * o.width + x + bounds.x);
      return Number(color.every((v, c) => o.bitmap[start + c] >= v - 6));
    };
    out.push({
      from: from - endpoint(from - 1, left),
      to: to + endpoint(to, right),
      y,
      left,
      right,
    });
  }
  if (covered < 0.04 * (to - from) || out.length > radius + 1) return [];
  return out;
}
function repairs(o: Target, plate: Plate, selected: Uint8Array, parts: Part[]) {
  const { w, h } = plate.bounds;
  const strokes = parts
    .map((p) => p.rect)
    .filter((r) => r.w >= Math.max(18, w * 0.04, r.h * 4.5) && r.h < h * 0.025);
  return plate.lines.flatMap((level) => {
    const bars = strokes
      .filter((r) => Math.abs(r.y + r.h / 2 - level) <= 1.5)
      .sort((a, b) => a.x - b.x);
    if (bars.length !== 2) return [];
    const from = bars[0].x + bars[0].w,
      to = bars[1].x;
    if (to - from < w * 0.027 || to - from > w * 0.225) return [];
    return interruptedRule(o, plate, selected, level, from, to);
  });
}
function joinRules(
  strokes: Stroke[],
  data: Uint8Array,
  pixels: Uint8Array,
  width: number,
) {
  for (const { from, to, y, left, right } of strokes)
    for (let x = from; x < to; x++) {
      const i = y * width + x;
      data[i] = 1;
      const t = (x - from) / (to - from);
      for (let c = 0; c < 3; c++)
        pixels[3 * i + c] = Math.round((1 - t) * left[c] + t * right[c]);
    }
}

function displayPaper(
  o: Target,
  bounds: PixelRect,
  color: number[],
  { parts, dilate }: Grid,
) {
  const { w, h } = bounds,
    area = w * h;
  const { ink, flat } = scan(o, bounds, color);
  const strokes = parts(ink, w, h, Math.max(8, Math.round(area * 0.000065)));
  const lines = rules(strokes, bounds);
  if (!lines) return;
  const blank = parts(
    ink.map((v) => 1 - v),
    w,
    h,
    area * 0.28,
  )[0];
  if (!blank || blank.rect.w < 0.63 * w || blank.rect.h < 0.52 * h) return;
  const paper = new Uint8Array(area);
  mark(blank, w, paper);
  const stable = paper.reduce((n, v, i) => n + v * flat[i], 0);
  if (stable < blank.area * 0.72) return;
  const plate = { ink, paper, bounds, lines, field: blank.rect };
  const glyphs = titleRows(o, plate, strokes);
  if (!glyphs) return;
  const selected = new Uint8Array(area);
  for (const glyph of glyphs) mark(glyph, w, selected);
  const guard = dilate(
    ink.map((v, i) => Number(v && !selected[i])),
    w,
    h,
    1,
  );
  const data = dilate(
    selected,
    w,
    h,
    Math.max(2, Math.min(5, Math.round(Math.min(w, h) * 0.007))),
  );
  for (let i = 0; i < area; i++) if (guard[i]) data[i] = 0;
  return { data, joins: repairs(o, plate, selected, strokes) };
}

function suitable({ w, h }: PixelRect) {
  return Math.min(w, h) >= 144 && w * h <= 1_600_000 && w >= h * 0.7;
}
export function measureRuledDisplay(
  o: Target,
  b: Block,
  project: typeof bboxToPixelRect | undefined,
  grid: Grid,
) {
  if (!project || !approved(o, b) || !freeStanding(o, b)) return;
  const bounds = project(b.bbox, o.page, "center");
  if (!suitable(bounds)) return;
  const color = paperColor({
    original: o.bitmap,
    stride: o.width,
    bounds,
    word: bounds,
    maxChroma: 255,
  });
  if (!color) return;
  const display = displayPaper(o, bounds, color, grid);
  if (!display) return;
  return combinedPaper(o, bounds, color, grid, display, b.sourceText);
}
function combinedPaper(
  o: Target,
  bounds: PixelRect,
  color: number[],
  grid: Grid,
  display: NonNullable<ReturnType<typeof displayPaper>>,
  source: string,
) {
  const { data, joins } = display;
  const ribbons = measurePrintedRibbons(
    o.bitmap,
    o.width,
    bounds,
    grid.parts,
    grid.dilate,
    source,
  );
  if (!ribbons && !joins.length)
    return { bounds, data, pixels: Uint8Array.from(color) };
  const pixels = ribbons?.pixels ?? new Uint8Array(data.length * 3);
  for (let i = 0; i < data.length; i++) {
    if (ribbons?.data[i]) data[i] = 1;
    else if (data[i]) pixels.set(color, i * 3);
  }
  joinRules(joins, data, pixels, bounds.w);
  return { bounds, data, pixels };
}
