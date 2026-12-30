import { assert, describe, expect, it } from "vitest";
import {
  createBubbleMaskOwnershipResolver,
  isMaskOwnedPoint,
} from "../src/main/bubbleLayout/bubbleMaskOwnership";
import {
  distanceFromMaskBoundary,
  erodeBinaryMask,
} from "../src/main/bubbleLayout/bubbleDistanceTransform";

describe("shared detector-mask ownership", () => {
  it("keeps each lobe with its source and shares a disjoint field for every owner", () => {
    const width = 64,
      height = 48;
    const logits = new Float32Array(width * height).fill(-1);
    for (let y = 2; y < 46; y++)
      for (let x = 2; x < 62; x++) {
        if (x < 35 || (x >= 45 && y > 10 && y < 36) || (y >= 22 && y <= 25))
          logits[y * width + x] = 1;
      }
    const mask = { width, height, logits };
    const left = { x: 22, y: 18, w: 10, h: 12 };
    const right = { x: 48, y: 16, w: 10, h: 14 };
    const resolve = createBubbleMaskOwnershipResolver(width, height);
    const a = resolve(mask, left, [right]);
    const b = resolve(mask, right, [left]);
    assert(a);
    assert(b);
    expect(a.distances).toBe(b.distances);
    expect(isMaskOwnedPoint(a, 32, 5, 2)).toBe(true);
    expect(isMaskOwnedPoint(b, 49, 33, 2)).toBe(true);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        expect(
          isMaskOwnedPoint(a, x, y, 2) === true &&
            isMaskOwnedPoint(b, x, y, 2) === true,
        ).toBe(false);
      }
    expect(resolve(mask, { x: 36, y: 0, w: 4, h: 4 }, [left])).toBeUndefined();
  });

  it("restores a trimmed detector strip and shares the exact weighted paths between both owners", () => {
    const logits = Float32Array.of(-1, 0.01, 2, 0.5, 4, 7, 0);
    const before = logits.slice();
    const mask = {
      width: 7,
      height: 1,
      logits,
      strip: { y: 120, height: 40, rows: 5, first: 2 },
    };
    const left = { x: 10, y: 136, w: 10, h: 8 };
    const right = { ...left, x: 50 };
    const resolve = createBubbleMaskOwnershipResolver(70, 250);
    const a = resolve(mask, left, [right]);
    const b = resolve(mask, right, [left]);
    assert(a);
    assert(b);
    expect(a.costs).toBe(b.costs);
    expect(a.distances).toBe(b.distances);
    expect([a.width, a.height, a.originY]).toEqual([7, 5, 120]);
    const step = Math.fround(1 + (1 / 1.2) ** 2);
    const row = 2 * mask.width;
    expect(a.costs).toEqual(
      new Float32Array(35).fill(26).fill(step, row + 1, row + 6),
    );
    const expected = new Float64Array(35).fill(Infinity);
    expected.set([0, step, 2 * step, 3 * step, 4 * step], row + 1);
    expect(a.distances[a.ownerIndex]).toEqual(expected);
    expect(b.distances[b.ownerIndex]).toEqual(expected.reverse());
    expect(isMaskOwnedPoint(a, 25, 140, 15)).toBe(true);
    expect(isMaskOwnedPoint(a, 25, 140, 16)).toBe(false);
    expect(isMaskOwnedPoint(a, 35, 140, 0)).toBe(false);
    expect(isMaskOwnedPoint(a, 25, 130, 0)).toBeNull();
    expect(isMaskOwnedPoint(a, 25, 119, 0)).toBeNull();
    expect(logits).toEqual(before);

    const disconnected = { ...mask, logits: logits.slice() };
    disconnected.logits[3] = 0;
    expect(resolve(disconnected, left, [right])).toBeUndefined();
    const oversized = { ...mask, strip: { ...mask.strip, rows: 150_000 } };
    expect(resolve(oversized, left, [right])).toBeUndefined();
    expect(resolve(mask, left, [left])).toBeUndefined();
    expect(resolve(mask, left, [])).toBeUndefined();
    expect(resolve(mask, left, [right])?.distances).toBe(a.distances);
  });

  it("retains the existing chamfer erosion contract", () => {
    const mask = new Uint8Array(81).fill(1);
    const distances = distanceFromMaskBoundary(mask, 9, 9);
    expect(distances[4 * 9 + 4]).toBe(4);
    expect(distances[0]).toBe(0);
    expect(
      Array.from(erodeBinaryMask(mask, 9, 9, 2)).reduce(
        (sum, value) => sum + value,
        0,
      ),
    ).toBe(9);
  });
});
