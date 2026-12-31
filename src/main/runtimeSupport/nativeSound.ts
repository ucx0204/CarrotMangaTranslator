import { isRasterRect } from "./nativeRaster";
import type { PixelRect } from "../../shared/region";
import { acquireRaster } from "./nativeRasterBinding";
import { isRasterSize } from "./nativeWindows";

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
