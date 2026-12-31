import type { PixelRect } from "../../shared/region";
import { paperRepair } from "./nativePaper";

type Mask = { bounds: PixelRect; data: Uint8Array };

export function tryShadedStock(
  frame: PixelRect,
  gray: Uint8Array,
  owner: Mask,
  instance: Mask,
  joined: boolean,
  blocked?: Uint8Array,
) {
  const stage = paperRepair(
    "shadedStock",
    frame,
    blocked ? frame : owner.bounds,
    instance.bounds,
  );
  const n = gray.length;
  if (!stage || n > (joined ? 30_000 : 180_000)) return;
  const text = new Uint8Array(n);
  const border = new Uint8Array(n);
  const distance = new Float32Array(n);
  const pixels = new Uint8Array(n * 3);
  const residual = new Uint8Array(n);
  const plan = Uint32Array.of(
    ...stage.layout,
    Number(joined),
    Number(!!blocked),
  );
  const status = stage.apply(
    frame.w,
    gray,
    blocked ?? owner.data,
    instance.data,
    plan,
    text,
    border,
    distance,
    pixels,
    residual,
  );
  if (status === 0) return null;
  if (status === 1)
    return { s: { gray, text, border, distance }, fit: { pixels, residual } };
}

// The two axes are retried with centered samples, then a smooth surface.
// Only allocate storage after a donor has passed the perimeter checks.
const axes = ["rows", "columns", "rows", "columns", undefined] as const;
export function tryRepeatingPaper(
  bitmap: Buffer,
  width: number,
  height: number,
  bounds: PixelRect,
) {
  const probe = paperRepair("paperPeriods", bounds);
  if (
    !probe ||
    !Number.isSafeInteger(height) ||
    width * height * 4 !== bitmap.length
  )
    return;
  const periods = new Uint32Array(axes.length);
  const status = probe.apply(width, bitmap, probe.layout, periods);
  if (status === 0) return null;
  if (status !== 1) return;
  return repeatedPatch(bitmap, width, bounds, periods);
}
function repeatedPatch(
  bitmap: Buffer,
  width: number,
  bounds: PixelRect,
  periods: Uint32Array,
) {
  const patch = paperRepair("repeatPatch", bounds);
  if (!patch) return;
  const data = new Uint8Array(bounds.w * bounds.h);
  for (const [mode, period] of periods.entries()) {
    if (!period) continue;
    const repeat = axes[mode];
    const length = repeat === "columns" ? bounds.h : bounds.w;
    if (period * length > data.length) return;
    const pixels = new Uint8Array(3 * period * length);
    const plan = Uint32Array.of(...patch.layout, mode, period);
    const result = patch.apply(width, bitmap, plan, data, pixels);
    if (result === 1) return { bounds, data, pixels, repeat };
    if (result !== 0) return;
  }
  return null;
}

export function tryJpegCast(
  raw: {
    bitmap: Buffer;
    width: number;
    word: PixelRect;
    sample: Mask & { ink: Uint8Array; pixels: Uint8Array };
  },
  offsets: Uint8Array,
) {
  const {
    bitmap,
    width,
    word,
    sample: { bounds, ink, pixels, data },
  } = raw;
  const stage = paperRepair("jpegCast", bounds, word);
  const status = stage?.apply(
    width,
    bitmap,
    ink,
    pixels,
    data,
    offsets,
    stage.layout,
  );
  if (status === 2) return -1;
  if (status === 1 || status === 0) return status;
}

export function tryRimStock(
  bitmap: Buffer,
  width: number,
  frame: PixelRect,
  word: PixelRect,
  owner: Mask,
) {
  const stage = paperRepair("rimStock", frame, word, owner.bounds);
  const n = frame.w * frame.h;
  if (!stage || n > 90_000) return;
  const tone = new Uint8Array(n);
  const white = stage.apply(width, bitmap, owner.data, stage.layout, tone);
  if (white === 0) return null;
  if (white !== undefined && white >= 252 && white <= 255)
    return { tone, pixels: Uint8Array.of(white, white, white) };
}

type RimField = {
  frame: PixelRect;
  word: PixelRect;
  tone: Uint8Array;
  owner: Mask;
  text: Mask;
  em: number;
};

export function tryRimLetters(
  { frame, word, tone, owner, text, em }: RimField,
  white: number,
) {
  const stage = paperRepair(
    "rimLetters",
    frame,
    word,
    owner.bounds,
    text.bounds,
  );
  if (!stage || tone.length > 90_000) return;
  const data = new Uint8Array(tone.length);
  const status = stage.apply(
    frame.w,
    tone,
    owner.data,
    text.data,
    stage.layout,
    Float64Array.of(em, white),
    data,
  );
  if (status === 0) return null;
  if (status === 1) return data;
}

export function tryBalloonEllipsis(
  bitmap: Buffer,
  width: number,
  instance: Mask,
  bounds: PixelRect,
  balloon: Mask,
  fringe: number,
) {
  const stage = paperRepair(
    "balloonEllipsis",
    bounds,
    instance.bounds,
    balloon.bounds,
  );
  const n = bounds.w * bounds.h;
  if (
    !stage ||
    n < 1024 ||
    n > 600_000 ||
    !Number.isSafeInteger(fringe) ||
    fringe < 0 ||
    fringe > 64
  )
    return;
  const data = new Uint8Array(n);
  const status = stage.apply(
    width,
    bitmap,
    instance.data,
    balloon.data,
    Uint32Array.of(fringe, ...stage.layout),
    data,
  );
  if (status === 0) return null;
  if (status === 1) return { bounds, data };
}

// Reuse the host's Gaussian function for the discrete offsets along the pen.
// The far estimate starts five samples after the first clean pixel.
const hatchWeights = new Float64Array(29 * 4);
const gaussian = (x: number) => Math.exp(-x * x);
for (let d = 0; d <= 28; d++) {
  hatchWeights[4 * d] = gaussian(d / 2.6);
  if (d >= 5) hatchWeights[4 * d + 1] = gaussian((d - 5) / 3.15);
  hatchWeights[4 * d + 2] = gaussian(d / (0.9 * Math.SQRT2));
  hatchWeights[4 * d + 3] = gaussian(d / (3.3 * Math.SQRT2));
}

function hatchParameters(angle: number, box: readonly number[] = []) {
  return Float64Array.of(
    ...box,
    Math.cos(angle),
    Math.sin(angle),
    ...hatchWeights,
  );
}

type HatchedField = {
  gray: Uint8Array;
  distance: Float32Array;
  bounds: PixelRect;
  center: PixelRect;
  core: Uint8Array;
  box: readonly number[];
  constraint: Mask;
  balloon: Mask;
  radius: number;
  allowed: Uint8Array;
};

export function tryHatchedDialogue(
  field: HatchedField,
  angle: number,
  energy: Float32Array,
) {
  const {
    gray,
    distance,
    bounds,
    center,
    radius,
    core,
    allowed,
    constraint,
    balloon,
    box,
  } = field;
  const stage = paperRepair(
    "hatchedDialogue",
    bounds,
    center,
    constraint.bounds,
    balloon.bounds,
  );
  if (
    !stage ||
    box.length !== 4 ||
    gray.length > 1_000_000 ||
    !Number.isSafeInteger(radius) ||
    radius < 1 ||
    radius > 128
  )
    return;
  const pixels = new Uint8Array(gray.length * 3);
  const status = stage.apply(
    bounds.w,
    gray,
    distance,
    energy,
    core,
    constraint.data,
    balloon.data,
    Uint32Array.of(radius, ...stage.layout),
    hatchParameters(angle, box),
    allowed,
    pixels,
  );
  if (status === 0) return null;
  if (status === 1) return { bounds, data: allowed, pixels };
}

export function tryHatchedBrush(
  width: number,
  box: PixelRect,
  masks: {
    gray: Uint8Array;
    clean: Uint8Array;
    obstacle: Uint8Array;
    selected: Uint8Array;
  },
  angle: number,
  decoded: Buffer,
  originalCopy: Buffer,
) {
  const stage = paperRepair("hatchedBrush", box);
  return (
    stage?.apply(
      width,
      masks.gray,
      masks.clean,
      masks.obstacle,
      masks.selected,
      stage.layout,
      hatchParameters(angle),
      decoded,
      originalCopy,
    ) === 1
  );
}
