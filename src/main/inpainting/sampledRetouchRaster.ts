import {
  trySampleTiles,
  tryBlendSample,
  trySampleChanged,
  tryApplySample,
  trySampleDifference,
} from "../runtimeSupport/nativeRetouch";
import type { RetouchCoverage } from "../../shared/sampledRetouch";
import type { InpaintingMaskStroke } from "../../shared/inpaintingTypes";
import {
  buildRetouchCoverage,
  visitRetouchCoverage,
  type SampledRetouchSettings,
} from "../../shared/sampledRetouch";
import { createPoissonDomain, solvePoissonChannel } from "./retouchPoisson";

export type RetouchPatch = {
  positions: Int32Array;
  pixels: Uint8Array;
  scratchBytes: number;
};

/** Inputs are immutable until the complete patch has been calculated successfully. RGBA, straight alpha. */
export function rasterSampledRetouch(
  destination: Uint8Array,
  source: Uint8Array,
  width: number,
  height: number,
  stroke: InpaintingMaskStroke,
  settings: SampledRetouchSettings,
  mode: "clone" | "heal",
  check: () => void = () => {},
): RetouchPatch {
  if (
    destination.length !== width * height * 4 ||
    source.length !== destination.length
  )
    throw new Error("복사 원본과 페이지 크기가 일치하지 않습니다.");
  const { offset, hardness } = settings;
  const coverage = buildRetouchCoverage(
    width,
    height,
    stroke.points,
    stroke.radiusPx,
    hardness,
    check,
  );
  const positions = new Int32Array(coverage.pixels);
  const amounts = new Float32Array(coverage.pixels);
  const page = { destination, source, width };
  const count =
    trySampleTiles(
      page,
      coverage,
      settings,
      mode === "heal",
      positions,
      amounts,
    ) ??
    selectSamples(coverage, page, height, settings, mode, positions, amounts);
  const active = positions.subarray(0, count);
  const pixels = new Uint8Array(count * 4);
  const displacement = offset.y * width + offset.x;
  blendSamples(page, mode, active, amounts, pixels, displacement, check);
  check();
  return {
    positions: active,
    pixels,
    scratchBytes: coverage.tiles.length * 256 ** 2 * 4 + coverage.pixels * 256,
  };
}

type PagePair = { destination: Uint8Array; source: Uint8Array; width: number };

function blendSamples(
  page: PagePair,
  mode: "clone" | "heal",
  active: Int32Array,
  amounts: Float32Array,
  pixels: Uint8Array,
  displacement: number,
  check: () => void,
) {
  const { destination, source, width } = page;
  const domain = mode === "heal" ? createPoissonDomain(active, width) : null;
  let cloned = false;
  for (let channel = 0; channel < 3; channel++) {
    check();
    if (cloned) continue;
    if (
      !domain &&
      channel === 0 &&
      tryBlendSample(page, active, amounts, pixels, displacement, -1, null)
    ) {
      cloned = true;
      continue;
    }
    const correction = domain
      ? solvePoissonChannel(
          domain,
          (p) =>
            !destination[p * 4 + 3] || !source[(p + displacement) * 4 + 3]
              ? 0
              : (destination[p * 4 + channel] -
                  source[(p + displacement) * 4 + channel]) /
                255,
          check,
        )
      : null;
    if (
      correction &&
      tryBlendSample(
        page,
        active,
        amounts,
        pixels,
        displacement,
        channel,
        correction,
      )
    )
      continue;
    blendChannel(
      destination,
      source,
      active,
      amounts,
      pixels,
      displacement,
      channel,
      correction,
    );
  }
}

function selectSamples(
  coverage: RetouchCoverage,
  { destination, source, width }: PagePair,
  height: number,
  settings: SampledRetouchSettings,
  mode: "clone" | "heal",
  positions: Int32Array,
  amounts: Float32Array,
) {
  const { offset, opacity } = settings;
  let count = 0;
  visitRetouchCoverage(coverage, width, (p, amount, x, y) => {
    const sx = x + offset.x,
      sy = y + offset.y;
    const border = mode === "heal" ? 1 : 0;
    if (
      !inside(sx, sy, width, height, border) ||
      !inside(x, y, width, height, border)
    )
      return;
    if (source[(sy * width + sx) * 4 + 3] === 0) return;
    if (mode === "heal" && destination[p * 4 + 3] === 0) return;
    positions[count] = p;
    amounts[count++] = amount * opacity;
  });

  return count;
}

export function retouchPatchChanged(image: Uint8Array, patch: RetouchPatch) {
  const native = trySampleChanged(image, patch);
  if (native !== undefined) return native;
  for (let i = 0; i < patch.positions.length; i++) {
    const p = patch.positions[i] * 4;
    for (let c = 0; c < 4; c++)
      if (image[p + c] !== patch.pixels[i * 4 + c]) return true;
  }
  return false;
}

export function applyRetouchPatch(
  image: Uint8Array,
  patch: RetouchPatch,
): void {
  if (tryApplySample(image, patch)) return;
  for (let i = 0; i < patch.positions.length; i++)
    image.set(patch.pixels.subarray(i * 4, i * 4 + 4), patch.positions[i] * 4);
}

/** Same threshold as persistRetouchDifferenceMask; alpha and all RGB channels count. */
export function updateRetouchDifferenceMask(
  original: Uint8Array,
  image: Uint8Array,
  mask: Uint8Array,
  positions?: Int32Array,
  changedValue: 1 | 255 = 1,
): void {
  if (trySampleDifference(original, image, mask, positions, changedValue))
    return;
  const count = positions?.length ?? mask.length;
  for (let i = 0; i < count; i++) {
    const p = positions ? positions[i] : i;
    const o = p * 4;
    const a = original[o + 3],
      b = image[o + 3];
    // Match nativeImage.toBitmap's premultiplied channels, including transparent PNGs.
    mask[p] =
      Math.abs(
        Math.round((original[o] * a) / 255) - Math.round((image[o] * b) / 255),
      ) > 2 ||
      Math.abs(
        Math.round((original[o + 1] * a) / 255) -
          Math.round((image[o + 1] * b) / 255),
      ) > 2 ||
      Math.abs(
        Math.round((original[o + 2] * a) / 255) -
          Math.round((image[o + 2] * b) / 255),
      ) > 2 ||
      Math.abs(original[o + 3] - image[o + 3]) > 2
        ? changedValue
        : 0;
  }
}

function blendChannel(
  destination: Uint8Array,
  source: Uint8Array,
  active: Int32Array,
  amounts: Float32Array,
  pixels: Uint8Array,
  displacement: number,
  channel: number,
  correction: Float32Array | null,
): void {
  const count = active.length;
  for (let i = 0; i < count; i++) {
    const p = active[i] * 4;
    const s = p + displacement * 4;
    const a = (source[s + 3] / 255) * amounts[i];
    const da = destination[p + 3] / 255;
    const outAlpha = a + da * (1 - a);
    const color = Math.max(
      0,
      Math.min(255, source[s + channel] + (correction?.[i] ?? 0) * 255),
    );
    pixels[i * 4 + channel] = outAlpha
      ? Math.round(
          (color * a + destination[p + channel] * da * (1 - a)) / outAlpha,
        )
      : 0;
    if (channel === 0) pixels[i * 4 + 3] = Math.round(outAlpha * 255);
  }
}

function inside(
  x: number,
  y: number,
  width: number,
  height: number,
  border: number,
): boolean {
  return (
    x >= border && y >= border && x < width - border && y < height - border
  );
}
