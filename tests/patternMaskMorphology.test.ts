import { expect, it } from "vitest";
import { dilateBinaryMaskDisk } from "../src/main/inpainting/patternMaskMorphology";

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
