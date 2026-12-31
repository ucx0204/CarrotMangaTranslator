import {
  tryFitRegistration,
  tryRegistrationReport,
  tryCompositeRegistered,
} from "../runtimeSupport/nativeRegistration";
import {
  contextSamples,
  makeSample,
  inside,
  type Sample,
  grayscale,
  smooth,
  sampleGray,
  sampleChannel,
  type Raster,
  type GrayRaster,
} from "./codexTypesettingPixelSampling";
import type { PixelRect } from "../../shared/region";
import {
  registerTypesettingSeams,
  typesettingSeamOffset,
  type TypesettingTransform as Transform,
} from "./codexTypesettingSeamRegistration";

/** Experimental gate: geometric agreement is necessary, not a semantic quality score. */
export function registerTypesettingPatch(
  source: Raster,
  generated: Raster,
  erase: PixelRect,
  permission?: Uint8Array,
) {
  validateRegistrationInputs(source, generated, permission);
  const {
    transform,
    samples,
    before,
    error,
    boundary,
    maskBoundary,
    allOpaque,
  } =
    tryRegistrationReport(source, generated, erase, permission) ??
    measureRegistration(source, generated, erase, permission);
  const enoughContext = samples >= 32;
  const supported = supportsErase(generated, erase, transform);
  const opaque = allOpaque || opaqueBackground(generated, erase, transform);
  const accepted =
    enoughContext &&
    supported &&
    opaque &&
    error <= 0.06 &&
    boundary.worst <= 0.12 &&
    permissionBoundaryAccepted(maskBoundary);
  return {
    accepted,
    transform,
    contextErrorBefore: before,
    contextErrorAfter: error,
    boundary,
    maskBoundary,
    samples,
    supported,
    opaque,
    reason: registrationReason(enoughContext, supported && opaque, accepted),
  };
}

function measureRegistration(
  source: Raster,
  generated: Raster,
  erase: PixelRect,
  permission?: Uint8Array,
) {
  const original = grayscale(source);
  const candidate = grayscale(generated);
  const samples = contextSamples(original, erase, permission);
  const before = sampleError(candidate, samples, { dx: 0, dy: 0, scale: 1 });
  const transform =
    tryFitRegistration(original, candidate, erase, permission) ??
    portableRegistration(original, candidate, erase, permission);
  const error = sampleError(candidate, samples, transform);
  const boundary = boundaryErrors(candidate, original, erase, transform);
  const maskBoundary = permission
    ? permissionBoundaryErrors(candidate, original, permission, transform)
    : null;
  return {
    transform,
    samples: samples.length,
    before,
    error,
    boundary,
    maskBoundary,
    allOpaque: false,
  };
}

function portableRegistration(
  original: GrayRaster,
  candidate: GrayRaster,
  erase: PixelRect,
  permission?: Uint8Array,
): Transform {
  const soft = smooth(original);
  const fitSamples = contextSamples(soft, erase, permission);
  const weights = weightSum(fitSamples);
  const fitCandidate = smooth(candidate);
  const identity = { dx: 0, dy: 0, scale: 1 };
  let transform: Transform = identity;
  let error = sampleError(fitCandidate, fitSamples, identity, weights);
  for (const step of [2, 0.5, 0.125]) {
    if (!weights || !error) break;
    const result = searchTransform(
      fitCandidate,
      fitSamples,
      transform,
      step,
      erase,
      weights,
      error,
    );
    if (result.error < error) ({ transform, error } = result);
  }
  return refineSeams(soft, fitCandidate, permission, transform);
}

function refineSeams(
  source: GrayRaster,
  candidate: GrayRaster,
  permission: Uint8Array | undefined,
  transform: Transform,
): Transform {
  if (!permission) return transform;
  const seams = registerTypesettingSeams(source, permission, (x, y, dx, dy) => {
    const point = transformedPoint(candidate, x, y, transform);
    return sampleGray(candidate, point.x + dx, point.y + dy);
  });
  return seams ? { ...transform, seams } : transform;
}

function validateRegistrationInputs(
  source: Raster,
  generated: Raster,
  permission?: Uint8Array,
): void {
  if (source.width !== generated.width || source.height !== generated.height)
    throw new Error("합성 정합 입력의 해상도가 다릅니다.");
  if (permission && permission.length !== source.width * source.height)
    throw new Error("합성 허용 마스크의 해상도가 다릅니다.");
}

function permissionBoundaryAccepted(
  boundary: ReturnType<typeof permissionBoundaryErrors> | null,
): boolean {
  return (
    !boundary ||
    (boundary.samples > 0 && boundary.mean <= 0.06 && boundary.worst <= 0.12)
  );
}

/** Test preserved pixels at the actual splice, including holes inside its bbox. */
function permissionBoundaryErrors(
  generated: GrayRaster,
  source: GrayRaster,
  permission: Uint8Array,
  transform: Transform,
) {
  const groups = new Map<string, Sample[]>();
  for (let y = 1; y < source.height - 1; y++) {
    for (let x = 1; x < source.width - 1; x++) {
      const at = y * source.width + x;
      if (
        permission[at] ||
        ![-1, 1, -source.width, source.width].some(
          (offset) => permission[at + offset],
        )
      )
        continue;
      const key = `${Math.floor(x / 16)}:${Math.floor(y / 16)}`;
      const group = groups.get(key) ?? [];
      group.push(makeSample(source, x, y));
      groups.set(key, group);
    }
  }
  const all = [...groups.values()].flat();
  return {
    samples: all.length,
    mean: sampleError(generated, all, transform),
    worst: Math.max(
      0,
      ...[...groups.values()].map((group) =>
        sampleError(generated, group, transform),
      ),
    ),
  };
}

function registrationReason(
  context: boolean,
  coverage: boolean,
  accepted: boolean,
): string {
  if (!context) return "정합을 검증할 주변 문맥이 부족합니다.";
  if (!coverage)
    return "생성 배경이 제거 영역 전체를 불투명하게 덮지 못합니다.";
  return accepted
    ? "주변 문맥과 합성 경계의 기하 검사 통과; 시각 검수는 별도입니다."
    : "생성 배경과 원본의 선·명암 경계가 맞지 않습니다.";
}

function supportsErase(
  image: Pick<Raster, "width" | "height">,
  erase: PixelRect,
  transform: Transform,
): boolean {
  const start = transformedPoint(image, erase.x, erase.y, transform);
  const end = transformedPoint(
    image,
    erase.x + erase.w - 1,
    erase.y + erase.h - 1,
    transform,
  );
  return (
    start.x >= 0 && start.y >= 0 && end.x < image.width && end.y < image.height
  );
}

function opaqueBackground(
  image: Raster,
  erase: PixelRect,
  transform: Transform,
): boolean {
  for (let y = erase.y; y < erase.y + erase.h; y++) {
    for (let x = erase.x; x < erase.x + erase.w; x++) {
      const point = transformedPoint(image, x, y, transform);
      if (sampleChannel(image, point.x, point.y, 3) < 254.5) return false;
    }
  }
  return true;
}

/** Samples generated coordinates; never modifies the input or pixels outside erase. */
export function compositeRegisteredPatch(
  base: Raster,
  generated: Raster,
  erase: PixelRect,
  offset: { x: number; y: number },
  transform: Transform,
  permission?: Uint8Array,
  blendOpacity?: Float64Array,
): void {
  if (
    blendOpacity &&
    blendOpacity.length !== generated.width * generated.height
  )
    throw new Error("배경 접합 alpha의 해상도가 다릅니다.");
  if (
    tryCompositeRegistered(
      base,
      generated,
      erase,
      offset,
      transform,
      permission,
      blendOpacity,
    )
  )
    return;
  for (let y = erase.y; y < erase.y + erase.h; y++) {
    for (let x = erase.x; x < erase.x + erase.w; x++) {
      if (permission && !permission[y * generated.width + x]) continue;
      const point = transformedPoint(generated, x, y, transform);
      const destination = ((y + offset.y) * base.width + x + offset.x) * 4;
      const alpha = blendOpacity?.[y * generated.width + x] ?? 1;
      for (let channel = 0; channel < 4; channel++) {
        base.data[destination + channel] = Math.round(
          sampleChannel(generated, point.x, point.y, channel) * alpha +
            base.data[destination + channel] * (1 - alpha),
        );
      }
    }
  }
}

function searchTransform(
  image: GrayRaster,
  samples: Sample[],
  initial: Transform,
  step: number,
  erase: PixelRect,
  weights: number,
  error: number,
) {
  let transform = initial;
  const radius = step === 2 ? 5 : 3;
  for (let scale = -2; scale <= 2; scale++) {
    for (let position = 0; position < (radius * 2 + 1) ** 2; position++) {
      const x = (position % (radius * 2 + 1)) - radius;
      const y = Math.floor(position / (radius * 2 + 1)) - radius;
      const proposal = {
        dx: initial.dx + x * step,
        dy: initial.dy + y * step,
        scale: initial.scale + scale * step * 0.01,
      };
      // A better context score must never expose original glyphs at a clipped edge.
      if (!supportsErase(image, erase, proposal)) continue;
      const next = sampleError(image, samples, proposal, weights, error);
      if (next < error) {
        error = next;
        transform = proposal;
      }
    }
  }
  return { transform, error };
}

function weightSum(samples: Sample[]) {
  return samples.reduce((total, sample) => total + sample.weight, 0);
}

function sampleError(
  image: GrayRaster,
  samples: Sample[],
  transform: Transform,
  weights = weightSum(samples),
  best = Infinity,
) {
  if (!weights) return 1;
  let total = 0;
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    const { x, y } = transformedPoint(image, sample.x, sample.y, transform);
    const value = sampleGray(image, x, y);
    total += sample.weight * Math.abs(value - sample.value);
    // With a fixed denominator and nonnegative terms, the partial error
    // is a lower bound. Keep the original division and strict tie order.
    if ((i & 31) === 31 && total / weights >= best) return best;
  }
  return total / weights;
}

function boundaryErrors(
  generated: GrayRaster,
  source: GrayRaster,
  erase: PixelRect,
  transform: Transform,
) {
  const sides: Sample[][] = [[], [], [], []];
  for (
    let y = Math.max(2, erase.y - 5);
    y < Math.min(source.height - 2, erase.y + erase.h + 5);
    y++
  ) {
    for (
      let x = Math.max(2, erase.x - 5);
      x < Math.min(source.width - 2, erase.x + erase.w + 5);
      x++
    ) {
      if (inside(x, y, erase, 0)) continue;
      const side =
        x < erase.x ? 0 : x >= erase.x + erase.w ? 1 : y < erase.y ? 2 : 3;
      sides[side].push(makeSample(source, x, y));
    }
  }
  const errors = sides.map((samples) =>
    samples.length ? sampleError(generated, samples, transform) : null,
  );
  return {
    sides: errors,
    worst: Math.max(0, ...errors.filter((value) => value !== null)),
  };
}

function transformedPoint(
  image: { width: number; height: number },
  x: number,
  y: number,
  transform: Transform,
) {
  const cx = (image.width - 1) / 2;
  const cy = (image.height - 1) / 2;
  const point = {
    x: (x - cx) * transform.scale + cx + transform.dx,
    y: (y - cy) * transform.scale + cy + transform.dy,
  };
  if (transform.seams) {
    const offset = typesettingSeamOffset(transform.seams, x, y);
    point.x = Math.max(0, Math.min(image.width - 1, point.x + offset.dx));
    point.y = Math.max(0, Math.min(image.height - 1, point.y + offset.dy));
  }
  return point;
}
