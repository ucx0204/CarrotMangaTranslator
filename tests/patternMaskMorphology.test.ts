import { neutralCrop } from "../src/main/inpainting/neutralBitmap";
import { expect, it } from "vitest";
import { selectMaskPixels } from "../src/main/inpainting/selectMaskPixels";
import { maskComponents } from "../src/main/inpainting/rasterMasks";
import {
  dilateBinaryMaskDisk,
  localLuminanceEdge,
} from "../src/main/inpainting/patternMaskMorphology";

function referenceDisk(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number,
) {
  const output = new Uint8Array(mask.length);
  for (const [index, value] of mask.entries()) {
    if (!value) continue;
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const x = (index % width) + dx;
        const y = Math.floor(index / width) + dy;
        if (
          x >= 0 &&
          x < width &&
          y >= 0 &&
          y < height &&
          dx * dx + dy * dy <= radius * radius
        ) {
          output[y * width + x] = 1;
        }
      }
    }
  }
  return output;
}

it("keeps disk dilation pixel-exact across gaps, clipped borders and fractional radii", () => {
  const width = 23,
    height = 17;
  const indices = new Uint8Array(width * height);
  const cases = [
    indices,
    indices.map((_, i) => (i % 4 ? 255 : 0)),
    indices.map((_, i) =>
      i % 37 === 1 || i % width < 2 || i >= width * (height - 1) ? 99 : 0,
    ),
    indices.map((_, i) => (i === Math.floor(indices.length / 2) ? 1 : 0)),
  ];
  for (const mask of cases) {
    expect(dilateBinaryMaskDisk(mask, width, height, 0)).toBe(mask);
    for (const radius of [1, 1.5, 2, 5, 9, 18, 24]) {
      expect(dilateBinaryMaskDisk(mask, width, height, radius)).toEqual(
        referenceDisk(mask, width, height, radius),
      );
    }
  }
});
it("finds 8-connected ink, not neighboring rows that wrap past the edge", () => {
  const w = 8,
    h = 7;
  const source = Uint8Array.from([
    1, 1, 0, 0, 0, 0, 0, 9, 0, 0, 1, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 9, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 0,
    1, 0, 0, 1, 0, 0,
  ]);
  const data = new Uint8Array(w * h + 7).subarray(7);
  data.set(source);
  const found = maskComponents(data, w, h, 2.9);
  expect(found.map(({ area, rect }) => [area, rect])).toEqual([
    [10, { x: 1, y: 4, w: 6, h: 3 }],
    [3, { x: 0, y: 0, w: 3, h: 2 }],
    [3, { x: 5, y: 0, w: 3, h: 3 }],
  ]);
  expect([...found[0].data]).toEqual([
    0, 1, 0, 0, 1, 0, 1, 1, 1, 1, 1, 1, 0, 1, 0, 0, 1, 0,
  ]);
  expect([...found[2].data]).toEqual([0, 0, 1, 0, 1, 0, 1, 0, 0]);
  expect(maskComponents(data, w, h, 3.1)).toEqual([found[0]]);
  expect(data).toEqual(source);
  expect(maskComponents(new Uint8Array(10), 1, 10, 0)).toEqual([]);
  expect(
    maskComponents(Uint8Array.of(0, 2, 80, 255, 0), 1, 5, 0)[0].rect,
  ).toEqual({ x: 0, y: 1, w: 1, h: 3 });
  expect(maskComponents(Uint8Array.of(1, 2, 3), 3, 1, 0)[0].area).toBe(3);
});
it("measures the strongest edge in the clipped 3x3 neighborhood", () => {
  const lum = Float32Array.of(0, 0, 0, 5, 40, 0, 7, 5, 151);
  expect(localLuminanceEdge(lum, 3, 3, 0, 0)).toBe(40);
  expect(localLuminanceEdge(lum, 3, 3, 1, 1)).toBe(111);
  expect(localLuminanceEdge(lum, 3, 3, 1, 2)).toBe(146);
  expect(localLuminanceEdge(Float32Array.of(6), 1, 1, 0, 0)).toBe(0);
});
it("checks equality of every channel and opacity only inside the selected box", () => {
  const bitmap = Buffer.alloc(28).subarray(4);
  const source = { bitmap, width: 3 };
  for (const [i, v] of [12, 197, 255, 13, 32, 8].entries()) {
    bitmap.fill(v, 4 * i, 4 * i + 3);
    bitmap[4 * i + 3] = 255;
  }
  const rect = { x: 1, y: 0, w: 2, h: 2 };
  bitmap[3] = 0;
  expect(neutralCrop(source, rect)).toEqual(Uint8Array.of(197, 255, 32, 8));
  for (const offset of [0, 1, 2, 3]) {
    bitmap[20 + offset]--;
    expect(neutralCrop(source, rect)).toBeUndefined();
    bitmap[20 + offset]++;
  }
  expect(neutralCrop(source, { ...rect, h: 4 })).toBeUndefined();
});

it("selects distances on the cropped grid in order without rounding the boundary", () => {
  const source = new Float32Array([
    255,
    4,
    4.001,
    3.999,
    0,
    6.5,
    6.501,
    7,
    Infinity,
    255,
  ]);
  const distance = source.subarray(1, 9);
  const saved = source.slice();
  const reach = [4, 6.5];
  const visited: number[] = [];
  const ink = selectMaskPixels(distance, (d, i) => {
    visited.push(i);
    return d <= reach[Math.floor(i / 4)];
  });
  expect(visited).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  expect(ink).toEqual(new Uint8Array([1, 0, 1, 1, 1, 0, 0, 0]));
  expect(selectMaskPixels(distance, (d) => d < 4)).toEqual(
    new Uint8Array([0, 0, 1, 1, 0, 0, 0, 0]),
  );
  expect(source).toEqual(saved);
});

it("keeps the source tones independent of the writable binary mask", () => {
  const gray = new Uint8Array([0, 147, 148, 191, 192, 255]);
  const saved = gray.slice();
  const fine = selectMaskPixels(gray, (v) => v < 148);
  const solid = selectMaskPixels(gray, (v) => v < 192);
  expect(fine).toEqual(new Uint8Array([1, 1, 0, 0, 0, 0]));
  expect(solid).toEqual(new Uint8Array([1, 1, 1, 1, 0, 0]));
  solid.fill(0);
  expect(fine[0]).toBe(1);
  expect(gray).toEqual(saved);
  expect(selectMaskPixels(gray.subarray(3, 3), () => true)).toHaveLength(0);
});
