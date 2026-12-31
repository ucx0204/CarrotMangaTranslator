import type { BackgroundGlyph } from "../application/backgroundSoundEvidence";
import { isRasterRect } from "./nativeRaster";
import type { PixelRect } from "../../shared/region";
import { acquireRaster } from "./nativeRasterBinding";
import { isRasterSize, pairFrames } from "./nativeWindows";

function fits(mask: Uint8Array, w: number) {
  return (
    mask.length >= 1024 &&
    mask.length <= 4_000_000 &&
    isRasterSize(w, mask.length / w)
  );
}

function widths(values: Float64Array, i = 0) {
  return { broad: values[i], area: values[i + 1], variation: values[i + 2] };
}

export function tryStrokeWidths(mask: Uint8Array, w: number) {
  if (!fits(mask, w)) return;
  const out = new Float64Array(3);
  if (acquireRaster()?.strokeWidths?.(w, mask, out) === 1) return widths(out);
}

export function tryStrokeHistogram(mask: Uint8Array, w: number) {
  if (!fits(mask, w)) return;
  const read = acquireRaster()?.strokeWidthBins;
  if (!read) return;
  const out = new Uint32Array(768);
  if (read(w, mask, out) === 1) return out;
}

export function tryStrokeFit(
  guide: Uint8Array,
  w: number,
  raw: Uint8Array,
  base: ReturnType<typeof widths>,
) {
  if (!fits(guide, w) || raw.length !== guide.length * 4) return;
  const fit = acquireRaster()?.strokeFit;
  if (!fit) return;
  const mask = new Uint8Array(guide.length),
    stats = new Float64Array(7);
  const status = fit(
    w,
    guide,
    raw,
    new Float64Array([base.broad, base.area]),
    mask,
    stats,
  );
  if (status === 0) return null;
  if (status === 1) {
    const [risk, change, strength, gesture] = stats;
    return {
      risk,
      change,
      strength,
      gesture,
      mask,
      measured: widths(stats, 4),
    };
  }
}

export function tryStrokeCounts(
  mask: Uint8Array,
  w: number,
  pen: number,
  scale: number,
) {
  if (!fits(mask, w)) return;
  const counts = new Uint32Array(4);
  if (
    acquireRaster()?.strokeCounts?.(
      w,
      mask,
      new Float64Array([pen, scale]),
      counts,
    ) === 1
  ) {
    const [parts, gaps, smallParts, smallGaps] = counts;
    return {
      full: { parts, gaps },
      small: { parts: smallParts, gaps: smallGaps },
    };
  }
}

export function tryStrokePress(
  guide: Uint8Array,
  w: number,
  ink: Uint8Array,
  pen: number,
  radius: number,
  scale: number,
  hollow: boolean,
) {
  if (!fits(guide, w)) return false;
  const args = new Float64Array([pen, radius, scale, Number(hollow)]);
  return acquireRaster()?.strokePress?.(w, guide, args, ink) !== undefined;
}

export function tryStrengthenEdges(
  mask: Uint8Array,
  w: number,
  d: Uint16Array,
  r: number,
  guard: number,
) {
  return (
    fits(mask, w) &&
    acquireRaster()?.strokeStrengthen?.(
      w,
      d,
      new Float64Array([r, guard]),
      mask,
    ) === 1
  );
}

export function trySetLetterAlpha(
  mask: Uint8Array,
  w: number,
  data: Uint8Array,
) {
  return (
    mask.length >= 1024 &&
    acquireRaster()?.setLetterAlpha?.(w, mask, data) === 1
  );
}
type ColorSample = {
  x: number;
  y: number;
  weight: number;
  color: number;
  flank: number;
  opposite: number;
};

export function tryInkField(
  samples: ColorSample[],
  f: PixelRect,
  nx: number,
  unit: number,
  values: Uint8Array,
) {
  const read = acquireRaster()?.inkField;
  if (!read || samples.length < 8 || samples.length > 32768) return false;
  const rays = new Float64Array(samples.length * 6);
  let i = 0;
  for (const s of samples) {
    rays[i++] = s.x;
    rays[i++] = s.y;
    rays[i++] = s.weight;
    rays[i++] = s.color;
    rays[i++] = s.flank;
    rays[i++] = s.opposite;
  }
  const frame = Float64Array.of(f.x, f.y, f.w, f.h, unit);
  return read(nx, rays, frame, values) === 1;
}
type Surface = {
  line: number;
  grainAngle: boolean;
  width: number;
  scale: number;
  fill: number;
  rim: number;
  base?: readonly number[];
  mean: number;
  body: readonly number[];
  outer: readonly number[];
  luma?: Uint32Array;
  wire?: {
    radius: number;
    dx: number;
    dy: number;
    directional: boolean;
    accent: number;
    light: readonly number[];
    shadow: readonly number[];
  };
};
function surfaceValues(s: Surface) {
  const tail = s.wire;
  const values = [
    s.line,
    Number(s.grainAngle),
    s.width,
    s.scale,
    s.fill,
    s.rim,
    Number(!!s.base),
    s.mean,
    ...s.body,
    ...s.outer,
  ];
  if (tail)
    values.push(
      tail.radius,
      tail.directional ? tail.dx : 0,
      tail.directional ? tail.dy : 0,
      Number(tail.directional),
      tail.accent,
      ...tail.light,
      ...tail.shadow,
    );
  return Float64Array.from(values);
}
const noLuma = Uint32Array.of(0);
export function tryPrintFinish(
  layer: Uint8Array,
  mask: Uint8Array,
  width: number,
  frame: PixelRect,
  s: Surface,
  distances: Uint16Array,
) {
  const print = acquireRaster()?.printFinish;
  if (
    !print ||
    !fits(mask, width) ||
    !isRasterRect(frame) ||
    layer.length !== frame.w * frame.h * 4
  )
    return false;
  const plan = Uint32Array.of(frame.x, frame.y, frame.w, frame.h);
  return (
    print(
      width,
      mask,
      plan,
      surfaceValues(s),
      s.luma ?? noLuma,
      layer,
      distances,
    ) === 1
  );
}

/** Both page channels are symmetric in the luminance and saturation tests.
 * A zero is an ordinary rejection. Undefined keeps the legacy scan. */
export function tryBrushSample(
  width: number,
  data: Uint8Array,
  box: PixelRect,
  gray: Uint8Array,
) {
  const { x, y, w, h } = box;
  return acquireRaster()?.brushSample?.(
    width,
    data,
    Uint32Array.of(x, y, w, h),
    gray,
  );
}

export function tryBrushRules(w: number, gray: Uint8Array, guard: Uint8Array) {
  return acquireRaster()?.brushRules?.(w, gray, guard) === 1;
}

export function tryBrushStrokes({
  gray,
  w,
  h,
  min,
  vertical,
}: {
  gray: Uint8Array;
  w: number;
  h: number;
  min: number;
  vertical: boolean;
}) {
  const scan = acquireRaster()?.brushStrokes;
  if (!scan || gray.length !== w * h) return;
  const out = new Float64Array(6 * 140);
  const count = scan(w, gray, Uint32Array.of(min, Number(vertical)), out);
  if (count === undefined || count < 0 || count > 140) return;
  const strokes = [];
  for (let i = 0; i < count * 6; i += 6)
    strokes.push({
      x: out[i],
      y: out[i + 1],
      length: out[i + 2],
      width: out[i + 3],
      slope: out[i + 4],
      vertical,
      scuffed: out[i + 5],
    });
  return strokes;
}

type BrushGrid = {
  w: number;
  h: number;
  gray: Uint8Array;
  protected: Uint8Array;
};
type Brush = { nib: number; all: Array<{ x: number; y: number }> };

export function tryBrushLayers(
  field: BrushGrid,
  s: Brush,
  cells: BackgroundGlyph[],
) {
  const apply = acquireRaster()?.brushLayers;
  if (!apply || !cells.length) return;
  const { gray, protected: guard, w } = field;
  const plan = Float64Array.of(
    s.nib,
    s.all.length,
    ...s.all.flatMap(({ x, y }) => [x, y]),
    ...cells.flatMap(({ x, y, w, h }) => [x, y, w, h]),
  );
  const ink = new Uint8Array(gray.length),
    open = new Uint8Array(gray.length),
    stats = new Float64Array(cells.length * 2);
  const status = apply(w, gray, guard, plan, ink, open, stats);
  if (status === 0) return null;
  if (status !== 1) return;
  const glyphs = exposedGlyphs(cells, stats);
  return glyphs.length >= 2 ? { ink, open, glyphs } : null;
}

function exposedGlyphs(cells: BackgroundGlyph[], stats: Float64Array) {
  return cells.filter((g, i) => {
    g.visible = stats[2 * i];
    g.paper = stats[2 * i + 1];
    return g.visible > 0.09;
  });
}

type AxisStroke = {
  x: number;
  y: number;
  width: number;
  length: number;
  slope: number;
};
export function tryBrushRow(
  f: BrushGrid,
  strokes: { nib: number; bars: AxisStroke[]; diagonal: AxisStroke[] },
) {
  const run = acquireRaster()?.brushLines;
  if (!run) return;
  const { bars, nib, diagonal } = strokes;
  const params = Float64Array.of(
    nib,
    bars.length,
    ...bars.flatMap(({ x, y, length, width, slope }) => [
      x,
      y,
      length,
      width,
      slope,
    ]),
    ...diagonal.flatMap(({ x, y }) => [x, y]),
  );
  const ink = new Uint8Array(f.gray.length),
    open = new Uint8Array(f.gray.length),
    out = new Float64Array(1 + 22 * 8);
  const count = run(f.w, f.gray, f.protected, params, ink, open, out);
  if (count === 0) return null;
  if (count === undefined || count < 4 || count > 22) return;
  const cells = [];
  for (let j = 1; j < 8 * count; j += 8) {
    const [cx, cy, x, y, w, h, visible, paper] = out.subarray(j, j + 8);
    cells.push({ cx, cy, part: { rect: { x, y, w, h } }, visible, paper });
  }
  return { ink, open, cells, pitch: out[0] };
}

export function tryMarkReading(
  bitmap: Buffer,
  width: number,
  height: number,
  box: PixelRect,
  thickness: number,
) {
  const run = acquireRaster()?.markReading;
  if (
    !run ||
    !isRasterSize(width, height) ||
    bitmap.length !== width * height * 4 ||
    !isRasterRect(box) ||
    !isRasterSize(thickness, 1, 1024)
  )
    return false;
  const plan = Uint32Array.of(box.x, box.y, box.w, box.h, thickness);
  return run(width, plan, bitmap) === 1;
}
export function tryTitleReading(data: Buffer, width: number, box: PixelRect) {
  const run = acquireRaster()?.titleReading;
  if (run && isRasterRect(box))
    return run(width, data, Uint32Array.of(box.x, box.y, box.w, box.h));
}
export function tryReadingStrokes(
  data: Buffer,
  width: number,
  target: PixelRect,
  speech: PixelRect,
) {
  const run = acquireRaster()?.readingStrokes;
  if (
    !run ||
    !isRasterRect(target) ||
    !isRasterRect(speech) ||
    data.length > 4_000_000
  )
    return;
  const mask = new Uint8Array(data.length / 4);
  const status = run(width, data, pairFrames(target, speech), mask);
  if (status === 0) return null;
  if (status === 1) return mask;
}
