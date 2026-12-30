import { describe, expect, it } from "vitest";
import {
  compositeGeneratedPageWithWindowMasks,
  distanceToMask,
} from "../src/main/inpainting/pageMaskComposite";

describe("generated page typography composite", () => {
  it("never feathers an empty or excluded core back into a nearby allowed pixel", () => {
    const width = 4,
      height = 4,
      bounds = { x: 1, y: 1, w: 2, h: 2 };
    for (const source of ["empty", "excluded", "outside page mask"]) {
      const bitmap = createBitmap(width, height, 10);
      const pageMask = new Uint8Array(width * height).fill(1);
      const core = new Uint8Array(4);
      const allowed = new Uint8Array(4).fill(1);
      if (source !== "empty") core[0] = 1;
      if (source === "excluded") allowed[0] = 0;
      if (source === "outside page mask") pageMask[5] = 0;
      compositeGeneratedPageWithWindowMasks({
        bitmap,
        generated: createBitmap(width, height, 220),
        width,
        height,
        pageMask,
        compositeConstraints: [{ bounds, data: allowed }],
        compositeFeatherPx: [8],
        compositeMasks: [{ bounds, data: core }],
      });
      expect(bitmap, source).toEqual(createBitmap(width, height, 10));
    }
  });

  it("rejects an incomplete write boundary or native image before blending", () => {
    const bitmap = createBitmap(2, 2, 10);
    const generated = createBitmap(2, 2, 250);
    const plane = new Uint8Array(4).fill(1);
    const apply = (pageMask: Uint8Array, image: Buffer) =>
      compositeGeneratedPageWithWindowMasks({
        bitmap,
        generated: image,
        pageMask,
        width: 2,
        height: 2,
        compositeMasks: [{ bounds: { x: 0, y: 0, w: 2, h: 2 }, data: plane }],
      });
    expect(() => apply(plane.subarray(1), generated)).toThrow("bitmap size");
    expect(() => apply(plane, generated.subarray(1))).toThrow("bitmap size");
    expect(bitmap).toEqual(createBitmap(2, 2, 10));
  });
  it("keeps the core fully opaque and feathers only inside its envelope", () => {
    const width = 9;
    const height = 9;
    const bitmap = createBitmap(width, height, 10);
    const generated = createBitmap(width, height, 250);
    const core = new Uint8Array(width * height);
    const envelope = new Uint8Array(width * height);
    core[4 * width + 4] = 1;
    for (let x = 2; x <= 6; x += 1) envelope[4 * width + x] = 1;

    compositeGeneratedPageWithWindowMasks({
      bitmap,
      compositeConstraints: [
        { bounds: { x: 0, y: 0, w: width, h: height }, data: envelope },
      ],
      compositeFeatherPx: [3],
      compositeMasks: [
        { bounds: { x: 0, y: 0, w: width, h: height }, data: core },
      ],
      generated,
      height,
      width,
    });

    expect(readValue(bitmap, width, 4, 4)).toBe(250);
    expect(readValue(bitmap, width, 5, 4)).toBeGreaterThan(10);
    expect(readValue(bitmap, width, 5, 4)).toBeLessThan(250);
    expect(readValue(bitmap, width, 1, 4)).toBe(10);
    expect(readValue(bitmap, width, 4, 3)).toBe(10);
  });

  it("rejects a composite inventory that cannot bind every mask", () => {
    expect(() =>
      compositeGeneratedPageWithWindowMasks({
        bitmap: createBitmap(2, 2, 10),
        compositeFeatherPx: [],
        compositeMasks: [
          {
            bounds: { x: 0, y: 0, w: 2, h: 2 },
            data: new Uint8Array(4),
          },
        ],
        generated: createBitmap(2, 2, 250),
        height: 2,
        width: 2,
      }),
    ).toThrow("inventory drifted");
  });
});

function createBitmap(width: number, height: number, value: number): Buffer {
  const bitmap = Buffer.alloc(width * height * 4);
  for (let offset = 0; offset < bitmap.length; offset += 4) {
    bitmap[offset] = value;
    bitmap[offset + 1] = value;
    bitmap[offset + 2] = value;
    bitmap[offset + 3] = 255;
  }
  return bitmap;
}

function readValue(
  bitmap: Buffer,
  width: number,
  x: number,
  y: number,
): number {
  return bitmap[(y * width + x) * 4] ?? -1;
}
it("keeps chamfer distances including clipped corners and a completely empty mask", () => {
  const data = Uint8Array.of(4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1);
  const d = Math.SQRT2;
  expect(distanceToMask(data, 4, 4)).toEqual(
    Float32Array.of(0, 1, 2, 3, 1, d, d + 1, 2, 2, d + 1, d, 1, 3, 2, 1, 0),
  );
  expect(distanceToMask(new Uint8Array(5), 1, 5)).toEqual(
    new Float32Array(5).fill(7),
  );
  const row = Uint8Array.of(0, 0, 255, 0, 0);
  for (const w of [1, 5])
    expect(distanceToMask(row, w, 5 / w)).toEqual(
      Float32Array.of(2, 1, 0, 1, 2),
    );
});
