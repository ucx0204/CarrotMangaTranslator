import type { maskComponents } from "./rasterMasks";
import type { InpaintingWindowMask as Mask } from "./inpaintingEngine";
import { terminalPrint as print } from "./qwenTerminalKana";
import type { PixelRect } from "./maskGeometry";
import type { FluxPlanOptions } from "./qwenSelectedPlan";
import type {
  nativeKoharuTextInstance,
  readWindowMaskPixel,
} from "./koharuTypographyMask";

export type Stroke = {
  part: ReturnType<typeof maskComponents>[number];
  radius: number;
  solid: number;
};
export type SoundSource = Pick<
  FluxPlanOptions,
  "width" | "height" | "segmentation"
> &
  Partial<Pick<FluxPlanOptions, "block">>;
export type Sampling = {
  mask: typeof nativeKoharuTextInstance;
  read: typeof readWindowMaskPixel;
};
type Field = {
  body: Stroke[];
  selected: Stroke[];
  tone: Uint8Array;
  bounds: PixelRect;
  box: PixelRect;
  text: string;
};

function inside({ part: { rect: r } }: Stroke, b: PixelRect) {
  return (
    r.x >= b.x && r.y >= b.y && r.x + r.w <= b.x + b.w && r.y + r.h <= b.y + b.h
  );
}
function offset(a: Stroke, b: Stroke) {
  const p = a.part.rect,
    q = b.part.rect;
  return { x: q.x + q.w / 2 - p.x - p.w / 2, y: q.y + q.h / 2 - p.y - p.h / 2 };
}
function alike(a: Stroke, b: Stroke) {
  const ratio = (x: number, y: number) => Math.min(x, y) / Math.max(x, y);
  const p = a.part.rect,
    q = b.part.rect;
  return (
    ratio(p.w, q.w) >= 0.5 &&
    ratio(p.h, q.h) >= 0.45 &&
    ratio(a.radius, b.radius) >= 0.55 &&
    ratio(a.part.area, b.part.area) >= 0.3
  );
}

// Align both copies to the first printed stroke. Every smaller stroke
// must have a counterpart, even when the two copies slope across the page.
function repeated({ body, box }: Field, strokes: Stroke[]) {
  const n = strokes.length / 2;
  if (!Number.isInteger(n)) return [];
  const sorted = strokes.sort((a, b) => a.part.rect.x - b.part.rect.x);
  if (!body.includes(sorted[0]) || !body.includes(sorted[n])) return [];
  const shift = offset(sorted[0], sorted[n]);
  if (Math.abs(shift.x - box.w / 2) > box.w * 0.09) return [];
  for (let i = 0; i < n; i++) {
    const a = sorted[i],
      b = sorted[i + n],
      gap = offset(a, b);
    if (
      !alike(a, b) ||
      Math.abs(gap.x - shift.x) > box.w * 0.06 ||
      Math.abs(gap.y - shift.y) > box.h * 0.14
    )
      return [];
  }
  return sorted.filter((s) => !body.includes(s));
}

// One voicing stroke can join the first kana while the other stands
// above the next one. Never collect a run of ink along the top edge.
function accent({ body, box }: Field, strokes: Stroke[]) {
  const [first, next] = body
    .slice()
    .sort((a, b) => a.part.rect.x - b.part.rect.x);
  const p = first.part.rect,
    q = next.part.rect,
    height = box.h;
  const marks = strokes.filter((s) => {
    const r = s.part.rect;
    return (
      !body.includes(s) &&
      s.radius >= 2.5 &&
      r.h >= height * 0.2 &&
      r.h <= height * 0.46 &&
      r.w <= r.h * 0.6 &&
      r.x >= p.x + p.w &&
      r.x < p.x + p.w + height * 0.16 &&
      r.y + r.h / 2 <= p.y + p.h * 0.28 &&
      r.x < q.x + q.w &&
      r.x + r.w > q.x &&
      r.y + r.h <= q.y
    );
  });
  return marks.length === 1 ? marks : [];
}

function nativeInk(
  source: SoundSource,
  bounds: PixelRect,
  strokes: Stroke[],
  sample: Sampling,
) {
  // A neighboring balloon can touch the selection without reaching any ink.
  const margin = 12;
  const hits = source.segmentation?.detections.filter(
    ({ label, box: [l, t, r, b] }) =>
      label !== "panel" &&
      strokes.some(({ part: { rect: p } }) => {
        const x = bounds.x + p.x,
          y = bounds.y + p.y;
        return (
          l < x + p.w + margin &&
          r > x - margin &&
          t < y + p.h + margin &&
          b > y - margin
        );
      }),
  );
  if (hits?.length !== 1 || hits[0].label !== "onomatopoeia") return;
  const mask = sample.mask(hits[0], source, "onomatopoeia");
  if (mask)
    return (px: number, py: number) =>
      sample.read(mask, px + bounds.x, py + bounds.y);
}

function registered(
  field: Pick<Field, "bounds" | "tone">,
  strokes: Stroke[],
  read: (x: number, y: number) => number,
) {
  const tones: number[] = [];
  for (const {
    part: { rect, data, area },
  } of strokes) {
    const ink: number[] = [];
    for (let i = 0; i < data.length; i++) {
      if (!data[i]) continue;
      const x = rect.x + (i % rect.w),
        y = rect.y + Math.floor(i / rect.w);
      if (read(x, y)) ink.push(field.tone[y * field.bounds.w + x]);
    }
    if (ink.length < area * 0.93) return false;
    ink.sort((a, b) => a - b);
    tones.push(ink[Math.floor(ink.length * 0.25)]);
  }
  return Math.max(...tones) - Math.min(...tones) <= 16;
}

function candidates(field: Field) {
  const { text, body, selected, box } = field;
  const repeat = /^([ぁ-ゖァ-ヺ]{2})\1$/u.test(text);
  if (!repeat && !/^[ぁ-ゖァ-ヺ]\u3099/u.test(text.normalize("NFD"))) return [];
  const strokes = selected.filter((s) => s.part.area >= 11 && inside(s, box));
  if (strokes.length <= body.length || strokes.length > 10) return [];
  if (!body.every((s) => strokes.includes(s))) return [];
  return repeat ? repeated(field, strokes) : accent(field, strokes);
}

export function horizontalMarks(
  source: SoundSource,
  sample: Sampling | undefined,
  field: Field,
) {
  if (
    !sample ||
    source.block?.textRole !== "sound" ||
    source.block.bubbleLayout
  )
    return [];
  const marks = candidates(field);
  if (!marks.length) return [];
  const ink = field.body.concat(marks);
  const read = nativeInk(source, field.bounds, ink, sample);
  return read && registered(field, ink, read) ? marks : [];
}

type Body = Pick<Field, "bounds" | "tone"> & { model: Mask; owner: Mask };
const sample: Sampling = {
  mask: print.nativeKoharuTextInstance,
  read: print.readWindowMaskPixel,
};

function measured(mark: Stroke, field: Body) {
  const { bounds, model, owner } = field;
  const { rect, data } = mark.part;
  let active = 0;
  for (let i = 0; i < data.length; i++) {
    if (!data[i]) continue;
    const x = bounds.x + rect.x + (i % rect.w),
      y = bounds.y + rect.y + Math.floor(i / rect.w);
    if (!sample.read(owner, x, y)) return;
    if (sample.read(model, x, y)) active++;
  }
  return active / mark.part.area;
}

// Compare the interior of the print, not the faint antialiasing at its edge.
// A motion line can cross the same box but lacks the surrounding type's weight.
export function strokeWidth(part: Stroke["part"]): Stroke {
  const { w, h } = part.rect,
    width = w + 2,
    blank = new Uint8Array(width * (h + 2)).fill(1);
  part.data.forEach((v, i) => {
    if (v) blank[(1 + Math.floor(i / w)) * width + 1 + (i % w)] = 0;
  });
  const depth = print.printMaskGrid(width, h + 2).distance(blank);
  let radius = 0,
    thick = 0;
  for (const d of depth) {
    radius = Math.max(radius, d);
    thick += Number(d > 2);
  }
  return { part, radius, solid: thick / part.area };
}

function adjacent(mark: Stroke, anchors: Stroke[], height: number) {
  const r = mark.part.rect;
  return anchors.some(({ part: { rect: p }, radius }) => {
    const gapX = Math.max(p.x - r.x - r.w, r.x - p.x - p.w);
    const gapY = Math.max(p.y - r.y - r.h, r.y - p.y - p.h);
    return (
      Math.min(gapX, gapY) < 0 &&
      Math.max(gapX, gapY) < 0.22 * height &&
      mark.radius >= 0.52 * radius &&
      mark.radius <= 1.25 * radius
    );
  });
}

function nearbyPrint(field: Body, marks: Stroke[]) {
  const anchors: Stroke[] = [],
    missing: Stroke[] = [];
  for (const mark of marks) {
    const fraction = measured(mark, field);
    if (fraction === undefined || mark.solid < 0.19) continue;
    const { rect: r } = mark.part;
    const { w, h } = field.bounds;
    if (fraction === 1) anchors.push(mark);
    else if (
      fraction < 0.15 &&
      Math.min(r.x, r.y, w - r.x - r.w, h - r.y - r.h) >= 4 &&
      Math.max(r.w, r.h) < 0.65 * h
    )
      missing.push(mark);
  }
  if (anchors.length < 3 || missing.length !== 1) return;
  if (adjacent(missing[0], anchors, field.bounds.h))
    return { anchors, stroke: missing[0] };
}

// Only connect the detached stroke to the conditioning stencil. Its full
// antialiased shoulder already belongs to this print, with clean paper
// beyond that shoulder. A clipped proposal cannot borrow the artwork.
function isolatedMark(field: Body, mark: Stroke) {
  const { bounds: b, tone, owner, model } = field;
  const ink = new Uint8Array(tone.length);
  print.mergeMaskIntoPage(ink, b.w, mark.part.rect, mark.part.data);
  const distance = print.printMaskGrid(b.w, b.h).distance(ink);
  let bank = 0,
    paper = 0;
  const selected: number[] = [];
  for (let i = 0; i < distance.length; i++) {
    const d = distance[i];
    if (d > 3) continue;
    const x = b.x + (i % b.w),
      y = b.y + Math.floor(i / b.w);
    if (d > 1.5) {
      bank++;
      if (tone[i] < 112) return;
      if (tone[i] > 230) paper++;
    }
    if (d > 2) continue;
    if (!sample.read(owner, x, y)) return;
    selected.push((y - model.bounds.y) * model.bounds.w + x - model.bounds.x);
  }
  if (paper < 0.9 * bank) return;
  const data = new Uint8Array(model.data);
  for (const i of selected) data[i] = 1;
  return { ...model, data };
}

function neutralSource(bitmap: Buffer, stride: number, r: PixelRect) {
  for (let y = r.y; y < r.y + r.h; y++)
    for (let x = r.x; x < r.x + r.w; x++) {
      const offset = 4 * (y * stride + x);
      const b = bitmap[offset],
        g = bitmap[offset + 1],
        red = bitmap[offset + 2];
      if (
        bitmap[offset + 3] !== 255 ||
        Math.max(b, g, red) - Math.min(b, g, red) > 12
      )
        return false;
    }
  return true;
}

function horizontalKana(text: string, { w, h }: PixelRect) {
  return (
    /^[ぁ-ゖァ-ヺー]{2,9}$/u.test(text.normalize("NFC").trim()) &&
    w >= 98 &&
    w <= 560 &&
    h >= 29 &&
    h <= 145 &&
    w >= 1.52 * h
  );
}

export function completeIsolatedStroke(
  bitmap: Buffer,
  source: SoundSource & Required<Pick<SoundSource, "block">>,
  bounds: PixelRect,
  model: Mask,
  owner: Mask,
) {
  const { w, h } = bounds;
  if (
    !horizontalKana(source.block.sourceText, bounds) ||
    !neutralSource(bitmap, source.width, bounds)
  )
    return;
  const tone = print.nativeLuminance(bitmap, source.width, bounds);
  const marks = print.printMaskGrid(w, h).components(
    tone.map((v) => Number(v < 112)),
    28,
  );
  if (marks.length < 4 || marks.length > 18) return;
  const field = { tone, bounds, model, owner };
  const selected = nearbyPrint(field, marks.map(strokeWidth));
  if (!selected) return;
  const ink = selected.anchors.concat(selected.stroke);
  const read = nativeInk(source, bounds, ink, sample);
  if (read && registered(field, ink, read))
    return isolatedMark(field, selected.stroke);
}
