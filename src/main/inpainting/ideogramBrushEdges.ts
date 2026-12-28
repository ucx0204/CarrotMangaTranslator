import {
  selectedBrushInstance,
  detectedBrushTap,
  touchesBalloon,
} from "./ideogramSoundTip";
import { printMaskGrid } from "./qwenPrintedPigment";
import type { ComicPageDetection } from "../bubbleLayout/contracts";
import {
  nativeKoharuTextInstance,
  readWindowMaskPixel,
  unionWindowMasks,
  trimWindowMask,
} from "./koharuTypographyMask";
import type { PixelRect } from "./maskGeometry";
import type { FluxPlan, FluxPlanOptions } from "./qwenSelectedPlan";
import type { InpaintingWindowMask } from "./inpaintingEngine";

type Source = FluxPlanOptions & { bitmap: Buffer };
function box(d: ComicPageDetection) {
  const [x, y, r, b] = d.box;
  return { x, y, w: r - x, h: b - y };
}

function containedText(src: PixelRect, d: ComicPageDetection) {
  const t = box(d);
  return (
    d.label === "text" &&
    !!d.mask &&
    t.w * t.h < 0.06 * src.w * src.h &&
    t.x >= src.x &&
    t.y >= src.y &&
    t.x + t.w <= src.x + src.w &&
    t.y + t.h <= src.y + src.h &&
    Math.max(t.h, t.w) > 2 * Math.min(t.h, t.w)
  );
}
export function dominantSound(src: PixelRect, d: ComicPageDetection) {
  const t = box(d);
  return (
    d.label === "onomatopoeia" &&
    !!d.mask &&
    t.w * t.h >= 0.55 * src.w * src.h &&
    t.x >= src.x - 0.07 * src.w &&
    t.y >= src.y - 0.07 * src.h &&
    t.x + t.w <= src.x + 1.07 * src.w &&
    t.y + t.h <= src.y + 1.07 * src.h
  );
}
function separated(
  input: Source,
  mask: InpaintingWindowMask,
  d: ComicPageDetection,
) {
  const [x, y, right, bottom] = d.box;
  const margin = Math.max(
    20,
    Math.ceil(0.055 * Math.min(input.width, input.height)),
  );
  const { data, bounds: b } = mask;
  return !data.some((on, i) => {
    if (!on) return false;
    const col = b.x + (i % b.w),
      row = b.y + Math.floor(i / b.w);
    return (
      col >= Math.floor(x) - margin &&
      col < Math.ceil(right) + margin &&
      row >= Math.floor(y) - margin &&
      row < Math.ceil(bottom) + margin
    );
  });
}

// A single sound can span several panels. The detector may return a small,
// independent dialogue reading in a gap between its strokes.
export function separateSoundReading(input: Source): Source {
  const { segmentation: s, sourceRect: r } = input;
  if (!s || s.contextualText?.has(input.block.id)) return input;
  const words = s.detections.filter((d) => containedText(r, d));
  if (words.length !== 1) return input;
  const sounds = s.detections.filter((d) => dominantSound(r, d));
  if (sounds.length !== 1) return input;
  const mask = nativeKoharuTextInstance(sounds[0], input, "onomatopoeia");
  if (!mask) return input;
  if (!separated(input, mask, words[0])) return input;
  return {
    ...input,
    segmentation: {
      ...s,
      detections: s.detections.filter((d) => d !== words[0]),
    },
  };
}
type End = { vertical: boolean; sign: number; edge: number };
function ends(plan: FluxPlan, b: PixelRect) {
  const a = plan.modelMask.bounds,
    c = plan.compositeMask.bounds;
  const list: End[] = [];
  if (a.x === c.x && a.x > b.x)
    list.push({ vertical: true, sign: -1, edge: a.x });
  if (a.y === c.y && a.y > b.y)
    list.push({ vertical: false, sign: -1, edge: a.y });
  if (a.x + a.w === c.x + c.w && a.x + a.w < b.x + b.w)
    list.push({ vertical: true, sign: 1, edge: a.x + a.w - 1 });
  if (a.y + a.h === c.y + c.h && a.y + a.h < b.y + b.h)
    list.push({ vertical: false, sign: 1, edge: a.y + a.h - 1 });
  return list;
}

function capScan(b: PixelRect, width: number, { vertical, sign, edge }: End) {
  const start = vertical ? b.y : b.x;
  const stop = start + (vertical ? b.h : b.w);
  const offset = sign * (vertical ? 1 : width);
  const stride = sign * (vertical ? 1 : b.w);
  const first = vertical ? b.x : b.y,
    last = first + (vertical ? b.w : b.h) - 1;
  const room = sign < 0 ? edge - first : last - edge;
  const reach = Math.min(14, room - 1);
  if (edge >= first && edge <= last && reach >= 3)
    return { start, stop, offset, stride, reach };
}

function capEnd(pixels: Uint8Array, opts: Source, plan: FluxPlan, end: End) {
  const { sourceRect: b, width, bitmap } = opts;
  const scan = capScan(b, width, end);
  if (!scan) return;
  const { start, stop, offset, stride, reach } = scan;
  const { vertical, edge } = end;
  let dark = 0;
  const segments = [];
  for (let t = start; t < stop; t++) {
    const x = vertical ? edge : t,
      y = vertical ? t : edge;
    const i = y * width + x;
    if (bitmap[i * 4 + 1] < 96 && bitmap[(i + offset * reach) * 4 + 1] < 110)
      dark++;
    if (!readWindowMaskPixel(plan.modelMask, x, y)) continue;
    const last = brightTip(bitmap, i, offset, reach);
    if (last) segments.push({ pos: (y - b.y) * b.w + x - b.x, last });
  }
  markSegments(pixels, segments, stride, stop - start, dark);
}

function markSegments(
  pixels: Uint8Array,
  segments: Array<{ pos: number; last: number }>,
  stride: number,
  span: number,
  dark: number,
) {
  if (dark < 0.47 * span || segments.length < 5 || segments.length > 0.3 * span)
    return;
  for (const { pos, last } of segments)
    for (let j = 1; j <= last; j++) pixels[pos + j * stride] = 1;
}
function brightTip(
  original: Buffer,
  start: number,
  step: number,
  reach: number,
) {
  let last = 0;
  for (let j = 1; j <= reach; j++) {
    const p = 4 * (start + j * step);
    if (original[p + 3] !== 255) return;
    if (Math.min(original[p], original[p + 1], original[p + 2]) >= 190) {
      last = j;
    }
  }
  if (
    last > 0 &&
    last < reach &&
    original[4 * (start + (last + 1) * step) + 1] < 162
  )
    return last;
}

// A dark field may be mistaken for a panel rule, cutting the white keyline
// at exactly the same location in both the core and its wider envelope.
export function completeClippedBrush(
  options: Source,
  plan: FluxPlan,
  native?: InpaintingWindowMask,
) {
  if (
    !plan.measuredBrush ||
    plan.featherPx !== 0 ||
    plan.constraint !== plan.compositeMask
  )
    return;
  const b = options.sourceRect;
  if (b.w * b.h > 850000) return;
  const sides = ends(plan, b);
  if (!sides.length) return;
  const pixels = new Uint8Array(b.w * b.h);
  for (const side of sides) capEnd(pixels, options, plan, side);
  if (!pixels.some(Boolean)) return;
  // Keep the same four-pixel search band around the measured ends.
  const field = { bounds: b, data: pixels };
  const { bounds: r, data } = native ? trimWindowMask(field, 4) : field;
  const cap = {
    bounds: r,
    data: Uint8Array.from(printMaskGrid(r.w, r.h).distance(data), (d) =>
      Number(d <= 4),
    ),
  };
  const opaque = cap.data.every(
    (v, i) =>
      !v ||
      options.bitmap[
        ((r.y + Math.floor(i / r.w)) * options.width + r.x + (i % r.w)) * 4 + 3
      ] === 255,
  );
  if (!opaque) return;
  if (native) {
    const addition = lightEnd(options, plan, native, cap);
    return addition && includeBrushStroke(plan, addition);
  }
  const owned = unionWindowMasks(plan.compositeMask, cap);
  return { ...plan, compositeMask: owned, constraint: owned };
}

type Part = ReturnType<ReturnType<typeof printMaskGrid>["components"]>[number];

function edgeSamples(p: Part, { vertical, sign, edge }: End) {
  const r = p.rect,
    span = vertical ? r.h : r.w,
    depth = vertical ? r.w : r.h;
  if (depth < 3 || depth >= 14 || span < 10 || span > 100 || p.area < 2 * span)
    return;
  const row = sign > 0 ? 0 : depth - 1;
  if ((vertical ? r.x : r.y) + row !== edge + sign) return;
  return Array.from({ length: span }, (_, t) => ({
    x: vertical ? edge : r.x + t,
    y: vertical ? r.y + t : edge,
    lit: p.data[vertical ? t * r.w + row : row * r.w + t],
  }));
}

// At the cut, each shoulder must meet the same white arc outside the
// stencil. The dark ink between them must continue into the selected brush.
function arch(
  image: Source,
  model: InpaintingWindowMask,
  native: InpaintingWindowMask,
  p: Part,
  side: End,
) {
  const samples = edgeSamples(p, side);
  if (!samples) return false;
  const step = 4 * side.sign * (side.vertical ? 1 : image.width);
  const profile = samples
    .map(({ x, y, lit }) => {
      if (
        !readWindowMaskPixel(native, x, y) ||
        !readWindowMaskPixel(model, x, y)
      )
        return "-";
      const i = 4 * (y * image.width + x) + 1;
      if (image.bitmap[i] < 90 && image.bitmap[i - step] < 90) return "d";
      return lit && image.bitmap[i] >= 190 ? "w" : "-";
    })
    .join("");
  return (
    /ww.*ddd.*ww/.test(profile) &&
    profile.lastIndexOf("w") - profile.indexOf("w") >= 0.6 * samples.length
  );
}

// A panel divider, another line of type or exposed screen beside the
// white tip would make the area behind that tip ambiguous.
function darkBank(image: Source, r: PixelRect, { vertical, sign }: End) {
  const { bitmap, width, sourceRect: b } = image;
  const span = vertical ? r.h : r.w;
  const start = vertical ? r.x : r.y,
    end = start + (vertical ? r.w : r.h);
  const at = sign > 0 ? end : start - 3;
  const first = vertical ? b.x : b.y;
  if (at < first || at + 3 > first + (vertical ? b.w : b.h)) return false;
  const offset = (vertical ? r.y * width + at : at * width + r.x) * 4;
  return Array.from(
    { length: span },
    (_, t) => offset + t * 4 * (vertical ? width : 1),
  ).every((k) =>
    [0, 1, 2].every((j) => {
      const i = k + j * 4 * (vertical ? 1 : width);
      return (
        bitmap[i + 3] === 255 &&
        Math.max(bitmap[i], bitmap[i + 1], bitmap[i + 2]) < 96
      );
    }),
  );
}

function lightEnd(
  image: Source,
  plan: FluxPlan,
  native: InpaintingWindowMask,
  cap: InpaintingWindowMask,
) {
  const { bitmap, width } = image;
  const b = cap.bounds;
  const sides = ends(plan, image.sourceRect);
  const grid = printMaskGrid(b.w, b.h);
  const tips = new Uint8Array(b.w * b.h);
  for (let i = 0; i < tips.length; i++) {
    const x = b.x + (i % b.w),
      y = b.y + Math.floor(i / b.w);
    if (!cap.data[i] || readWindowMaskPixel(plan.compositeMask, x, y)) continue;
    const k = 4 * (y * width + x);
    tips[i] = Number(Math.min(bitmap[k], bitmap[k + 1], bitmap[k + 2]) >= 150);
  }
  const add = new Uint8Array(tips.length);
  for (const p of grid.components(tips, 24)) {
    const r = { ...p.rect, x: p.rect.x + b.x, y: p.rect.y + b.y };
    const side = sides.find((s) =>
      arch(image, plan.modelMask, native, { ...p, rect: r }, s),
    );
    if (
      !side ||
      !darkBank(image, r, side) ||
      touchesBalloon(image.segmentation, r)
    )
      continue;
    const linked = p.data.reduce(
      (n, v, i) =>
        n +
        (v &&
          readWindowMaskPixel(
            native,
            r.x + (i % r.w),
            r.y + Math.floor(i / r.w),
          )),
      0,
    );
    if (linked < 0.95 * p.area) continue;
    p.data.forEach((v, i) => {
      if (v)
        add[(p.rect.y + Math.floor(i / r.w)) * b.w + p.rect.x + (i % r.w)] = 1;
    });
  }
  if (!add.some(Boolean)) return;
  const distance = grid.distance(add);
  const data = cap.data.map((v, i) => Number(v && distance[i] <= 1.5));
  return { bounds: b, data };
}

export function completeSelectedBrush(
  image: Source,
  plan: FluxPlan,
  request: Parameters<typeof selectedBrushInstance>[0],
) {
  if (
    plan.measuredBrush !== true ||
    !plan.measuredSoundOutline ||
    plan.featherPx ||
    plan.constraint !== plan.compositeMask ||
    image.sourceRect.w * image.sourceRect.h > 850000
  )
    return;
  const native = selectedBrushInstance(request, image.block, image.sourceRect);
  if (!native) return;
  const clipped = completeClippedBrush(image, plan, native);
  if (clipped) return clipped;
  const tap = detectedBrushTap(image, plan, native);
  return tap && includeBrushStroke(plan, tap);
}

function includeBrushStroke(plan: FluxPlan, addition: InpaintingWindowMask) {
  const modelMask = {
    ...plan.modelMask,
    ...unionWindowMasks(plan.modelMask, addition),
  };
  const owned = unionWindowMasks(plan.compositeMask, addition);
  return { ...plan, modelMask, compositeMask: owned, constraint: owned };
}

function insideFrame(
  { box: [l, t, r, b], score }: ComicPageDetection,
  f: PixelRect,
) {
  return (
    score >= 0.5 &&
    score <= 1 &&
    l >= f.x &&
    t >= f.y &&
    r <= f.x + f.w &&
    b <= f.y + f.h
  );
}
// A title can share the page with panels and other readings. Only accept
// the exact registered detector instance, including its antialiased ends.
export function measureColumnHalo(
  mark: ComicPageDetection,
  core: InpaintingWindowMask,
  frame: PixelRect,
  size: { width: number; height: number },
  owned: Uint8Array,
) {
  if (!insideFrame(mark, frame)) return;
  const ink = nativeKoharuTextInstance(mark, size);
  if (!ink?.data.some(Boolean)) return;
  const native = trimWindowMask(ink);
  const r = native.bounds,
    s = core.bounds;
  if (
    r.x !== s.x ||
    r.y !== s.y ||
    r.w !== s.w ||
    r.h !== s.h ||
    !Buffer.from(core.data).equals(native.data)
  )
    return;
  const { w, h } = frame,
    { distance } = printMaskGrid(w, h);
  const face = owned.map((_, i) =>
    readWindowMaskPixel(core, frame.x + (i % w), frame.y + Math.floor(i / w)),
  );
  return {
    face,
    radius: distance(face),
    inner: distance(owned.map((v) => Number(!v))),
    distance,
  };
}
