import type {
  selectedPaperGradient,
  MeasuredPaperPatch,
} from "./qwenPaperGradient";
import { screenedPrintFragment, screenedSoundBoundary } from "./qwenSoundPen";
import { continueSoundLines } from "./screenedSoundLines";
import { boxAverage, screenedSoundTexture } from "./screenedSoundTexture";

type Face = NonNullable<ReturnType<typeof screenedSoundBoundary>>;
type PixelRect = Face["bounds"];
type Tone = NonNullable<ReturnType<typeof screenedSoundTexture>>;
type Options = Parameters<typeof selectedPaperGradient>[0] & {
  measureIdeogramOutline?: boolean;
  measureQwenBrush?: boolean;
};

export function neutralCrop({ bitmap, width }: Options, b: PixelRect) {
  const gray = new Uint8Array(b.w * b.h);
  for (let i = 0; i < gray.length; i++) {
    const j = ((Math.floor(i / b.w) + b.y) * width + b.x + (i % b.w)) * 4;
    const g = bitmap[j + 1];
    if (bitmap[j + 3] !== 255 || g !== bitmap[j] || g !== bitmap[j + 2]) return;
    gray[i] = g;
  }
  return gray;
}

// The holes in a halftone face repeat in two directions. Random grain
// and parallel hatching must not authorise a direct repair.
function printedInlay(f: Face) {
  const { w } = f.bounds;
  const dots: number[] = [];
  for (let i = 0; i < f.gray.length; i++)
    if (!f.distance[i] && f.gray[i] < 130) dots.push(i);
  if (dots.length < 100) return false;
  const hits: { x: number; y: number }[] = [];
  for (let y = 0; y <= 8; y++)
    for (let x = -8; x <= 8; x++) {
      if (x * x + y * y < 6) continue;
      let n = 0;
      for (const p of dots) {
        const j = p + y * w + x;
        n += Number(!f.distance[j] && f.gray[j] < 160);
      }
      if (n > 0.44 * dots.length) hits.push({ x, y });
    }
  return hits.some((a) =>
    hits.some(
      (b) =>
        Math.abs(a.x * b.y - a.y * b.x) >
        0.7 * Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y),
    ),
  );
}

// Measure a density envelope, rejecting dark ink and transparent or coloured ink.
// The matching area never supplies raw artwork or pixels to paste.
function densityAt(o: Options, i: number) {
  const { bitmap: a, width: w } = o;
  let sum = 0;
  for (let y = -2; y <= 2; y++)
    for (let x = -2; x <= 2; x++) {
      const p = 4 * (i + y * w + x);
      if (a[p + 3] !== 255 || a[p] !== a[p + 1] || a[p] !== a[p + 2])
        return -0.5;
      if (a[p + 1] <= 24) return -0.5;
      sum += a[p + 1];
    }
  if (sum < 148 * 25) return -0.5;
  return Math.min(1, Math.max(0, (224 - sum / 25) / 26));
}

function anchors(o: Options, f: Face) {
  const b = f.bounds;
  const near = new Uint8Array(f.data.length);
  const pos: number[] = [],
    neg: number[] = [];
  const offset = (i: number) =>
    (b.y + Math.floor(i / b.w)) * o.width + b.x + (i % b.w);
  for (let i = 0; i < near.length; i++) {
    if (
      Math.min(
        i % b.w,
        b.w - (i % b.w) - 1,
        Math.floor(i / b.w),
        b.h - Math.floor(i / b.w) - 1,
      ) < 2 ||
      f.ink[i] ||
      f.distance[i] < f.radius + 2 ||
      f.distance[i] > f.radius + 20
    )
      continue;
    const v = densityAt(o, offset(i));
    if (v > 0.6) {
      near[i] = 1;
      pos.push(offset(i));
    } else if (v >= 0 && v < 0.1) neg.push(i);
  }
  const { clear, support } = screenedPrintFragment(near, neg, b);
  return { pos, clear: clear.map(offset), near, support };
}

function quality(
  o: Options,
  points: number[],
  offset: number,
  positive: boolean,
) {
  let sum = 0,
    n = 0;
  const step = Math.max(1, Math.floor(points.length / 180));
  for (let i = 0; i < points.length; i += step) {
    const z = densityAt(o, points[i] + offset);
    sum += !positive && z < 0 ? 0.5 : z;
    n++;
  }
  return sum / Math.max(1, n);
}

// Bound search by one page axis and the evidence on both sides of the edge.
// A matching solid area without the neighbouring clear tone cannot win.
function findRepeat(
  o: Options,
  b: PixelRect,
  marks: ReturnType<typeof anchors>,
) {
  const { pos, clear } = marks;
  const { width: w, height: h } = o;
  let best = 0.64,
    shift;
  for (const x of [true, false]) {
    const extent = x ? b.w : b.h;
    let r = Infinity,
      end = Infinity;
    for (const i of pos.concat(clear)) {
      const a = x ? i % w : Math.floor(i / w);
      r = Math.min(r, a);
      end = Math.min(end, (x ? w : h) - a);
    }
    for (let k = Math.max(3 - r, -1024); k <= Math.min(1024, end - 3); k++) {
      if (Math.abs(k) < extent) continue;
      const delta = x ? k : k * w;
      const hit = quality(o, pos, delta, true);
      if (hit < Math.max(0.75, best)) continue;
      const score = hit - quality(o, clear, delta, false);
      if (score > best) {
        best = score;
        shift = x ? { dx: k, dy: 0 } : { dx: 0, dy: k };
      }
    }
  }
  return shift;
}

function transferredShape(
  o: Options,
  b: PixelRect,
  marks: ReturnType<typeof anchors>,
  shift: { dx: number; dy: number },
) {
  const { w, h } = b;
  const weights = new Float32Array(w * h);
  for (let i = 0; i < weights.length; i++) {
    const x = b.x + (i % w) + shift.dx,
      y = b.y + Math.floor(i / w) + shift.dy;
    if (x < 3 || y < 3 || x + 3 >= o.width || y + 3 >= o.height) continue;
    weights[i] = Math.max(0, densityAt(o, y * o.width + x));
  }
  boxAverage(weights, b, new Float32Array(weights.length), 2);
  const amount = marks.support(weights);
  let overlap = 0;
  for (let i = 0; i < amount.length; i++) overlap += amount[i] * marks.near[i];
  if (overlap < 0.65 * marks.pos.length) return;
  for (let i = 0; i < weights.length; i++)
    weights[i] = amount[i] * Math.max(0, Math.min(1, (weights[i] - 0.27) * 2));
  return weights;
}
function repeatedPrint(o: Options, f: Face, tone: Tone) {
  const { deep } = tone;
  const marks = anchors(o, f);
  const field = new Float32Array(f.data.length);
  if (marks.pos.length < 32) return deep ? undefined : field;
  if (
    !deep ||
    deep.error > 35 ||
    deep.correlation < 0.65 ||
    marks.clear.length < 35
  )
    return;
  const shift = findRepeat(o, f.bounds, marks);

  if (!shift) return;
  const weights = transferredShape(o, f.bounds, marks, shift);
  if (!weights) return;
  for (let i = 0; i < field.length; i++) {
    const contrast = Math.max(0, Math.min(1, (tone.density[i] - 0.48) * 2.85));
    field[i] = weights[i] * contrast;
  }
  return field;
}

function restore(o: Options, f: Face, tone: Tone) {
  const motif = repeatedPrint(o, f, tone);
  if (!motif) return;
  const { density, screen } = tone;
  const data = f.data;
  const gray = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const mix = Math.min(1, Math.max(0, (density[i] - 0.32) * 4));
    const print =
      screen.center + (screen.value(i) - screen.center) * screen.gain;
    const light = 255 - (255 - Math.min(255, Math.max(0, print))) * mix;
    const deep = tone.deep?.value(i) ?? light;
    gray[i] = Math.max(0, Math.round(light * (1 - motif[i]) + deep * motif[i]));
  }
  if (!continueSoundLines(f, gray)) return;
  return writePatch(f, tone, gray);
}
// Keep the hard contour in the selection. A faint outer fringe can only
// be lifted where the surface and its neighbours are unmarked white.
function writePatch(f: Face, tone: Tone, gray: Uint8Array) {
  const { bounds: b, data } = f;
  const pixels = new Uint8Array(3 * gray.length);
  for (let i = 0; i < gray.length; i++) {
    const x = i % b.w,
      y = Math.floor(i / b.w);
    const within = Math.min(x, y, b.w - x - 1, b.h - y - 1) >= 14;
    if (
      within &&
      f.distance[i] <= f.radius + 4.5 &&
      !f.ink[i] &&
      f.gray[i] > 237 &&
      f.gray[i] < 255 &&
      tone.density[i] < 0.22
    )
      data[i] = 1;
    if (!data[i]) continue;
    if (!within) return;
    pixels.fill(gray[i], 3 * i, 3 * i + 3);
  }
  return { bounds: b, data, pixels };
}

function hasOwner(o: Options, id: string) {
  return (
    o.sourceEraseConstraintsByBlock?.[id] ||
    o.bubbleLayoutConstraintBlockIds?.includes(id) ||
    o.sharedInpaintGroupIdsByBlock?.[id]?.length ||
    o.excludedBlockIds?.includes(id)
  );
}
function uncontested(
  o: Options,
  block: Parameters<typeof selectedPaperGradient>[1],
  word: PixelRect,
) {
  const s = o.typographySegmentation;
  if (
    !s ||
    s.contextualText?.has(block.id) ||
    block.bubbleLayout ||
    block.inpaintExcluded ||
    !block.sourceText?.trim()
  )
    return false;
  if (hasOwner(o, block.id)) return false;
  if (s.imageWidth !== o.width || s.imageHeight !== o.height) return false;
  return !s.detections.some(
    ({ label, box: [x, y, r, b] }) =>
      (label === "text" || label === "onomatopoeia") &&
      x < word.x + word.w &&
      y < word.y + word.h &&
      r > word.x &&
      b > word.y,
  );
}

function enabled(
  o: Options,
  block: Parameters<typeof selectedPaperGradient>[1],
) {
  return (
    block.textRole === "sound" &&
    block.bboxSpace !== "pixels" &&
    o.mode === "flux-region" &&
    o.conditionOnTypography &&
    (o.measureIdeogramOutline || o.measureQwenBrush)
  );
}
/** Handle undetected outlined, screened lettering only after the source
 * confirms its faces, paper and every crossing of the erase boundary. */
export function measureScreenedSound(
  o: Options,
  block: Parameters<typeof selectedPaperGradient>[1],
  word: PixelRect,
  b: PixelRect,
): MeasuredPaperPatch | undefined {
  if (!enabled(o, block) || !uncontested(o, block, word)) return;
  if (
    Math.min(word.w, word.h) < 50 ||
    b.w * b.h > 160000 ||
    b.w !== word.w + 28 ||
    b.h !== word.h + 28
  )
    return;
  const gray = neutralCrop(o, b);
  if (!gray) return;
  const face = screenedSoundBoundary(gray, b, 14);

  if (!face || !printedInlay(face)) return;
  const tone = screenedSoundTexture(face);
  if (tone) return restore(o, face, tone);
}
