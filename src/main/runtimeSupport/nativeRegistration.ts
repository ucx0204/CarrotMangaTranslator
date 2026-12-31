import { isRasterRect } from "./nativeRaster";
import type { PixelRect } from "../../shared/region";
import type {
  Raster,
  GrayRaster,
} from "../pipeline/codexTypesettingPixelSampling";
import type { TypesettingTransform as Transform } from "../pipeline/codexTypesettingSeamRegistration";
import {
  acquireRaster,
  disableRaster,
  isPrivateView,
} from "./nativeRasterBinding";
import { isRasterSize } from "./nativeWindows";

function privateCrop(image: GrayRaster | Raster, channels: number) {
  const { width, height, data } = image;
  return (
    isRasterSize(width, height) &&
    data.length === width * height * channels &&
    (channels === 1
      ? data instanceof Float32Array
      : data instanceof Uint8Array) &&
    isPrivateView(data)
  );
}

function eligible(
  image: GrayRaster | Raster,
  erase: PixelRect,
  mask?: Uint8Array,
) {
  const n = image.width * image.height;
  return (
    n >= 1024 &&
    n <= 4_000_000 &&
    isRasterRect(erase) &&
    erase.x + erase.w <= image.width &&
    erase.y + erase.h <= image.height &&
    (!mask ||
      (mask instanceof Uint8Array && mask.length === n && isPrivateView(mask)))
  );
}

function readFit(data: Float64Array): Transform | undefined {
  const [dx, dy, scale, spacing, columns, rows] = data;
  if (![dx, dy, scale].every(Number.isFinite) || scale <= 0) return;
  if (!spacing) return { dx, dy, scale };
  if (!isRasterSize(columns, rows) || 6 + columns * rows * 2 !== data.length)
    return;
  const offsets = Array.from({ length: columns * rows }, (_, i) => {
    const x = data[6 + 2 * i],
      y = data[7 + 2 * i];
    return Number.isFinite(x) && Number.isFinite(y) ? { dx: x, dy: y } : null;
  });
  return { dx, dy, scale, seams: { spacing, columns, rows, offsets } };
}

function validFit(a: GrayRaster, b: GrayRaster) {
  return (
    privateCrop(a, 1) &&
    privateCrop(b, 1) &&
    a.width === b.width &&
    a.height === b.height
  );
}

function optionalSize(view?: Uint8Array | Float64Array) {
  return view?.length ?? 0;
}

function registrationBuffers(
  { width, height }: GrayRaster | Raster,
  erase: PixelRect,
  mask?: Uint8Array,
) {
  const step = Math.max(24, Math.ceil(Math.sqrt((width * height) / 256)));
  const cells = mask
    ? (Math.ceil((width - 1) / step) + 1) * (Math.ceil((height - 1) / step) + 1)
    : 0;
  return {
    result: new Float64Array(6 + 2 * cells),
    frame: Uint32Array.of(erase.x, erase.y, erase.w, erase.h),
  };
}

// Fit and measure against the very same source snapshot. An opacity
// shortcut is valid only if the entire generated frame is opaque.
export function tryRegistrationReport(
  source: Raster,
  candidate: Raster,
  erase: PixelRect,
  mask?: Uint8Array,
) {
  const apply = acquireRaster()?.registrationReport;
  if (
    !apply ||
    !eligible(source, erase, mask) ||
    !repairPair(source, candidate, source.width * source.height)
  )
    return;
  const { result, frame } = registrationBuffers(source, erase, mask);
  const report = new Float64Array(11);
  if (
    apply(
      source.width,
      source.data,
      candidate.data,
      frame,
      mask ?? absentMask,
      result,
      report,
    ) !== 1
  )
    return;
  const transform = readFit(result);
  if (!transform) return;
  const sides = Array.from(report.subarray(3, 7), (v) => (v < 0 ? null : v));
  return {
    transform,
    samples: report[0],
    before: report[1],
    error: report[2],
    boundary: { sides, worst: Math.max(0, ...report.subarray(3, 7)) },
    maskBoundary: mask
      ? { samples: report[7], mean: report[8], worst: report[9] }
      : null,
    allOpaque: report[10] === 1,
  };
}

export function tryFitRegistration(
  source: GrayRaster,
  candidate: GrayRaster,
  erase: PixelRect,
  mask?: Uint8Array,
) {
  const { width, data } = source;
  if (!validFit(source, candidate) || !eligible(source, erase, mask)) return;
  const fit = acquireRaster()?.fitRegistration;
  if (!fit) return;
  const { result, frame } = registrationBuffers(source, erase, mask);
  try {
    if (
      fit(
        data,
        candidate.data,
        data.length,
        width,
        frame,
        frame.length,
        mask ?? null,
        optionalSize(mask),
        result,
        result.length,
      ) === 1
    )
      return readFit(result);
  } catch (error) {
    disableRaster(error);
  }
}

function packWarp({ dx, dy, scale, seams }: Transform) {
  if (!seams) return Float64Array.of(dx, dy, scale, 0, 0, 0);
  const { spacing, columns, rows, offsets } = seams;
  if (columns * rows !== offsets.length || offsets.length > 16384) return;
  const data = new Float64Array(6 + 2 * offsets.length);
  data.set([dx, dy, scale, spacing, columns, rows]);
  offsets.forEach((v, i) => {
    data[6 + 2 * i] = v?.dx ?? NaN;
    data[7 + 2 * i] = v?.dy ?? NaN;
  });
  return data;
}

function privateTarget(
  base: Raster,
  generated: Raster,
  opacity?: Float64Array,
) {
  return (
    privateCrop(base, 4) &&
    privateCrop(generated, 4) &&
    base.data.buffer !== generated.data.buffer &&
    (!opacity ||
      (opacity instanceof Float64Array &&
        isPrivateView(opacity) &&
        opacity.buffer !== base.data.buffer))
  );
}

export function tryCompositeRegistered(
  base: Raster,
  generated: Raster,
  erase: PixelRect,
  offset: { x: number; y: number },
  transform: Transform,
  mask?: Uint8Array,
  opacity?: Float64Array,
) {
  const x = erase.x + offset.x,
    y = erase.y + offset.y;
  if (
    !privateTarget(base, generated, opacity) ||
    !eligible(generated, erase, mask) ||
    !isRasterRect({ ...erase, x, y })
  )
    return false;
  const paint = acquireRaster()?.compositeRegistered;
  if (!paint) return false;
  const warp = packWarp(transform);
  if (!warp) return false;
  const rect = Uint32Array.of(
    erase.x,
    erase.y,
    erase.w,
    erase.h,
    generated.width,
    base.width,
    x,
    y,
  );
  try {
    return (
      paint(
        base.data,
        base.data.length,
        generated.data,
        generated.data.length,
        rect,
        rect.length,
        warp,
        warp.length,
        mask ?? null,
        optionalSize(mask),
        opacity ?? null,
        optionalSize(opacity),
      ) === 1
    );
  } catch (error) {
    return disableRaster(error);
  }
}

// One zero byte denotes an absent permission mask or painted core. Eligible
// crops always contain at least 1,024 samples.
const absentMask = new Uint8Array(1);

function repairPair(original: Raster, generated: Raster, n: number) {
  return (
    n >= 1024 &&
    n <= 4_000_000 &&
    privateCrop(original, 4) &&
    privateCrop(generated, 4) &&
    original.width === generated.width &&
    original.height === generated.height &&
    n === generated.width * generated.height
  );
}

export function tryRepairSeed(
  original: Raster,
  repaired: Raster,
  permission: Uint8Array,
  painted?: Uint8Array,
) {
  const apply = acquireRaster()?.repairSeed;
  const n = permission.length;
  if (
    !apply ||
    !repairPair(original, repaired, n) ||
    (painted && painted.length !== n)
  )
    return;
  const seed = new Uint8Array(n);
  const limits = new Float64Array(2);
  if (
    apply(
      original.width,
      original.data,
      repaired.data,
      permission,
      painted ?? absentMask,
      seed,
      limits,
    ) === 1
  ) {
    return { seed, thresholds: { fine: limits[0], coarse: limits[1] } };
  }
}

export function tryRepairOpacity(
  width: number,
  core: Uint8Array,
  permission: Uint8Array,
  selection: Uint8Array,
  painted: Uint8Array | undefined,
  radius: number,
) {
  const apply = acquireRaster()?.repairOpacity;
  const n = permission.length;
  if (!apply || n < 1024 || n > 4_000_000 || (painted && painted.length !== n))
    return;
  const opacity = new Float64Array(n);
  const changedPixels = apply(
    width,
    core,
    permission,
    selection,
    painted ?? absentMask,
    Uint32Array.of(radius),
    opacity,
  );
  if (changedPixels !== undefined) return { opacity, changedPixels };
}

export function tryBackgroundWeights(
  mask: { bounds: PixelRect; data: Uint8Array },
  bounds: PixelRect,
  core: number,
  feather: number,
) {
  const apply = acquireRaster()?.backgroundWeights;
  const n = bounds.w * bounds.h;
  if (
    !apply ||
    n < 1024 ||
    n > 4_000_000 ||
    !isRasterRect(bounds) ||
    !isRasterRect(mask.bounds)
  )
    return;
  const b = mask.bounds;
  const plan = Uint32Array.of(
    b.x - bounds.x,
    b.y - bounds.y,
    b.w,
    b.h,
    core,
    feather,
  );
  const weights = new Float64Array(n);
  if (apply(bounds.w, mask.data, plan, weights) === 1) return weights;
}

export function tryRepairTone(
  original: Raster,
  generated: Raster,
  excluded: Uint8Array,
) {
  const apply = acquireRaster()?.repairTone;
  const n = excluded.length;
  if (!apply || !repairPair(original, generated, n)) return;
  const data = Buffer.allocUnsafe(n * 4);
  const records = new Uint32Array(27);
  if (
    apply(
      original.width,
      original.data,
      generated.data,
      excluded,
      data,
      records,
    ) !== 1
  )
    return;
  const curves = [0, 1, 2].map((c) => {
    const knots = [{ value: 0, corrected: 0, samples: 0 }];
    for (let i = c * 9; i < (c + 1) * 9; i += 3) {
      const samples = records[i + 2];
      if (samples)
        knots.push({ value: records[i], corrected: records[i + 1], samples });
    }
    knots.push({ value: 255, corrected: 255, samples: 0 });
    return knots;
  });
  return { output: { ...generated, data }, curves };
}
