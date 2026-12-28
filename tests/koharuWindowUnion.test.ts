import { expect, it } from "vitest";
import { unionWindowMasks } from "../src/main/inpainting/koharuTypographyMask";

it("projects overlapping source views in either order and owns the trimmed binary output", () => {
  const pixels = Uint8Array.from([9, 0, 255, 0, 0, 1, 2, 0, 128, 0, 5]);
  const original = pixels.slice();
  const a = { bounds: { x: 1, y: 3, w: 3, h: 2 }, data: pixels.subarray(1, 7) };
  const b = {
    bounds: { x: 2, y: 2, w: 2, h: 3 },
    data: pixels.subarray(4, 10),
  };
  for (const result of [unionWindowMasks(a, b), unionWindowMasks(b, a)]) {
    expect(result).toEqual({
      bounds: { x: 2, y: 2, w: 2, h: 3 },
      data: Uint8Array.from([0, 1, 1, 0, 1, 1]),
    });
    expect(result.data.buffer).not.toBe(pixels.buffer);
    result.data.fill(0);
    expect(pixels).toEqual(original);
  }
});

it("keeps holes and handles the same soft mask, nested crops and disjoint extents", () => {
  const mask = {
    bounds: { x: 1, y: 2, w: 3, h: 2 },
    data: Uint8Array.from([32, 0, 0, 0, 0, 255]),
  };
  const inside = {
    bounds: { x: 2, y: 2, w: 1, h: 2 },
    data: Uint8Array.from([1, 0]),
  };
  const outside = {
    bounds: { x: 5, y: 3, w: 1, h: 1 },
    data: Uint8Array.of(8),
  };
  expect(unionWindowMasks(mask, mask)).toEqual({
    bounds: mask.bounds,
    data: Uint8Array.from([1, 0, 0, 0, 0, 1]),
  });
  expect(unionWindowMasks(mask, inside)).toEqual({
    bounds: mask.bounds,
    data: Uint8Array.from([1, 1, 0, 0, 0, 1]),
  });
  expect(unionWindowMasks(mask, outside)).toEqual({
    bounds: { x: 1, y: 2, w: 5, h: 2 },
    data: Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 1, 0, 1]),
  });
  expect(mask.data).toEqual(Uint8Array.from([32, 0, 0, 0, 0, 255]));
});

it("preserves the empty mask error and ignores empty margins around active ink", () => {
  const empty = {
    bounds: { x: 0, y: 0, w: 4, h: 5 },
    data: new Uint8Array(20),
  };
  const mark = { bounds: { x: 2, y: 2, w: 1, h: 1 }, data: Uint8Array.of(255) };
  expect(() => unionWindowMasks(empty, empty)).toThrow(
    "Koharu typography mask unexpectedly became empty.",
  );
  expect(unionWindowMasks(mark, empty)).toEqual({
    bounds: mark.bounds,
    data: Uint8Array.of(1),
  });
});
