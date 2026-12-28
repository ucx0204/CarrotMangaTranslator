import type { PNG } from "pngjs";
import { interpolateInk, letteringColorField } from "./ideogramLetteringColors";
import type { InkFrame } from "./ideogramLetteringEdges";
import { letteringDistances } from "./ideogramLetteringEffects";

// Recover only ink color and high-frequency light within the central strokes.
// Neighbors near the old letter edge do not vote. No source shape or source
// transparency is used for the new syllables.
function samples(src: PNG, d: Uint16Array) {
  const { width: w, data } = src,
    votes = [];
  for (let y = 0; y < src.height; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const i = y * w + x;
      if (d[i] < 38) continue;
      const k = i * 4;
      const color = (data[k] << 16) | (data[k + 1] << 8) | data[k + 2];
      votes.push({
        x,
        y,
        color,
        weight: 1,
        flank: 0xffffff,
        opposite: 0xffffff,
      });
    }
  }
  return votes;
}
function brightness(data: Uint8Array, i: number) {
  const k = 4 * i;
  return (data[k] + 2 * data[k + 1] + data[k + 2]) / 4;
}
function sparkle(
  src: PNG,
  inside: Uint16Array,
  frame: InkFrame,
  steps: number[],
) {
  const votes = samples(src, inside);
  if (votes.length < 32) return;
  const field = {
    ...letteringColorField(votes, frame),
    rows: undefined,
    split: undefined,
  };
  const rgb = new Float64Array(3);
  const unit = (x: number) => Math.min(0.999, Math.max(0, x));
  return function pigment(i: number) {
    const x = i % src.width,
      y = Math.floor(i / src.width);
    interpolateInk(
      field,
      unit((x - frame.x) / frame.w),
      unit((y - frame.y) / frame.h),
      rgb,
    );
    const amount = unit((inside[i] - 24) / 60);
    if (!amount) return rgb;
    const original = brightness(src.data, i);
    let sum = original,
      count = 1;
    for (const step of steps) {
      if (inside[i + step] < 28) continue;
      sum += brightness(src.data, i + step);
      count++;
    }
    const tone = (rgb[0] + 2 * rgb[1] + rgb[2]) * 0.25;
    const wash = Math.min(4, Math.max(-2, (original - tone) * 0.12));
    const delta = Math.min(14, Math.max(-12, original - sum / count + wash));
    for (let j = 0; j < 3; j++) rgb[j] += 1.15 * amount * delta;
    return rgb;
  };
}

export function numeralInk(src: PNG, center: Uint8Array, frame: InkFrame) {
  const w = src.width;
  const steps = [
    3,
    -3,
    w * 3,
    -w * 3,
    2 * w + 2,
    2 * w - 2,
    -2 * w + 2,
    -2 * w - 2,
  ];
  return sparkle(
    src,
    letteringDistances(center, w, undefined, true),
    frame,
    steps,
  );
}
type Pigment = NonNullable<ReturnType<typeof numeralInk>>;
function transfer(
  layer: PNG,
  src: PNG,
  mask: Uint8Array,
  metal: Uint8Array,
  pigment: Pigment,
) {
  const dst = layer.data;
  for (let i = 0; i < mask.length; i++) {
    const k = 4 * i;
    if (metal[i] === 255) {
      for (let j = 0; j < 3; j++) dst[k + j] = src.data[k + j];
      mask[i] = 255;
    } else if (metal[i]) {
      for (let j = 0; j < 3; j++) dst[k + j] = Math.max(160, src.data[k + j]);
    } else if (mask[i]) {
      const rgb = pigment(i);
      for (let j = 0; j < 3; j++)
        dst[k + j] = Math.round(
          255 - ((255 - Math.round(rgb[j])) * mask[i]) / 255,
        );
    }
  }
}
export function printNumeralInk(
  layer: PNG,
  src: PNG,
  mask: Uint8Array,
  d: Uint16Array,
  metal: Uint8Array,
  pigment: Pigment,
  unit: number,
) {
  const w = layer.width,
    dst = layer.data;
  transfer(layer, src, mask, metal, pigment);
  letteringDistances(mask, w, d);
  const fade = 0.13 * unit,
    limit = unit * 0.23 + fade + 0.5;
  for (let i = 0; i < mask.length; i++) {
    const k = 4 * i;
    if (d[i] > limit * 12) continue;
    if (!mask[i] && !metal[i]) dst[k] = dst[k + 1] = dst[k + 2] = 255;
    dst[k + 3] = Math.round(255 * Math.min(1, (limit - d[i] / 12) / fade) ** 2);
  }
}
