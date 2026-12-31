import { deepStrictEqual } from "node:assert/strict";
import { assert, expect, it, vi } from "vitest";
import {
  createBubbleMaskOwnershipResolver,
  isMaskOwnedPoint,
} from "../src/main/bubbleLayout/bubbleMaskOwnership";
import { clipRegionsToOwnershipPartition } from "../src/main/bubbleLayout/bubbleRegionPartition";
import type { KoharuInstanceMask } from "../src/main/bubbleLayout/contracts";
import {
  tryReadingOwnerField,
  tryReadingOwnerClip,
} from "../src/main/runtimeSupport/nativeReadingLayoutOwners";
import {
  compare,
  useRuntime as stubRaster,
} from "./nativeRasterCompare.fixture";

const left = { x: 182.25, y: 512.125, w: 43, h: 69 };
const right = { x: 339.5, y: 510.75, w: 54.25, h: 58.5 };
const owners = [left, right];
const imageWidth = 638;
const imageHeight = 1201;
const width = 127;
const height = 97;
const strip = { y: 64, height: 1015, rows: 203, first: 44 };

function grid(): KoharuInstanceMask {
  const logits = new Float32Array(width * height + 1).subarray(1).fill(-1);
  for (let y = 12; y < 78; y++) {
    const narrow = y < 49 || y > 54;
    logits.fill(1, y * width + 30, y * width + 94);
    if (narrow) logits.fill(-1, y * width + 55, y * width + 63);
  }
  return { width, height, strip, logits };
}

function localRegion() {
  const bounds = { x: 139.25, y: 429.125, w: 340, h: 241 };
  const mask = Uint8Array.from({ length: bounds.w * bounds.h }, (_, i) =>
    i % 9 ? 7 : 0,
  );
  return {
    width: bounds.w,
    height: bounds.h,
    area: mask.reduce((n, b) => n + Number(b !== 0), 0),
    mask,
    bounds,
  };
}

function inspect(mask: KoharuInstanceMask) {
  const resolve = createBubbleMaskOwnershipResolver(
    imageWidth,
    imageHeight,
    "occupied",
  );
  const group = owners.map((ownerBox, i) => {
    const competingOwnerBoxes = [owners[1 - i]];
    const field = resolve(mask, ownerBox, competingOwnerBoxes);
    assert(field);
    const points = [];
    for (let y = 300; y < 710; y += 11)
      for (let x = 75; x < 590; x += 13)
        points.push(isMaskOwnedPoint(field, x, y, 3));
    const region = localRegion();
    const parts = clipRegionsToOwnershipPartition([region], {
      ownerBox,
      competingOwnerBoxes,
      competingBubbleBoxes: [],
      clipBox: region.bounds,
      scope: "full",
      gapPx: 3,
      ownerCount: 2,
      maskOwnership: field,
      sharedGroupId: "column",
    });
    return { points, parts };
  });
  return group;
}

function verifyFieldStorage() {
  it("shares paths only inside the original detector coordinates, including cropped strip halos", () => {
    const mask = grid();
    const before = mask.logits.slice();
    const result = compare(
      ["readingMask", "readingOwnerField", "readingOwnerClip"],
      () => inspect(mask),
    );
    expect(result[0].parts).toHaveLength(1);
    expect(result[1].parts).toHaveLength(1);
    expect(result[0].points).toContain(null);
    expect(result[0].points).toContain(false);
    expect(result[0].points).toContain(true);
    deepStrictEqual(mask.logits, before);
    const resolve = createBubbleMaskOwnershipResolver(
      imageWidth,
      imageHeight,
      "occupied",
    );
    const a = resolve(mask, left, [right]);
    const b = resolve(mask, right, [left]);
    assert(a?.window && b);
    expect(a.distances).toBe(b.distances);
    expect(a.costs).toBe(b.costs);
    expect(a.window).toEqual({ x: 29, y: 55, width: 66, height: 68 });
    expect(a.costs.length).toBe(66 * 68);
    expect(a.width).toBe(width);
    expect(a.height).toBe(strip.rows);
    expect(resolve(mask, left, [left])).toBeUndefined();
    expect(
      resolve({ ...mask, logits: new Float32Array(before.length) }, left, [
        right,
      ]),
    ).toBeUndefined();
  });

  it("keeps the same partition for a disconnected passage and a missing native clip operation", () => {
    const mask = grid();
    const solve = () =>
      createBubbleMaskOwnershipResolver(imageWidth, imageHeight, "occupied")(
        mask,
        left,
        [right],
      );
    const field = solve();
    assert(field?.window);
    const region = localRegion();
    const data = {
      ownerBox: left,
      competingOwnerBoxes: [right],
      competingBubbleBoxes: [],
      clipBox: region.bounds,
      scope: "full" as const,
      gapPx: 4,
      ownerCount: 2,
      maskOwnership: field,
      sharedGroupId: "single",
    };
    const run = () => clipRegionsToOwnershipPartition([region], data);
    const expected = run();
    try {
      stubRaster({ partitionMask: () => -1 });
      deepStrictEqual(run(), expected);
    } finally {
      vi.restoreAllMocks();
    }
    for (let y = 0; y < height; y++) mask.logits[y * width + 59] = -1;
    expect(solve()).toBeUndefined();
  });
}

function verifyFieldRejections() {
  it("declines non-private, invalid or incomplete detector records", () => {
    const mask = grid();
    const measure = (m = mask, boxes = owners) =>
      tryReadingOwnerField(m, boxes, width / imageWidth, 0.2, 64);
    expect(measure(mask, [left])).toBeUndefined();
    expect(
      measure({ ...mask, strip: { ...strip, first: 120 } }),
    ).toBeUndefined();
    expect(
      measure({
        ...mask,
        logits: new Float32Array(new SharedArrayBuffer(mask.logits.byteLength)),
      }),
    ).toBeUndefined();
    const missing = { plan: new Float64Array(1), costs: null, all: null };
    const window = { x: 12, y: 9, width: 11, height: 4 };
    expect(tryReadingOwnerClip(localRegion(), window, missing)).toBeUndefined();
    try {
      stubRaster({ readingMask: () => 1, readingOwnerField: () => 1 });
      expect(measure()).toBeUndefined();
      stubRaster({
        readingMask: (_w, _l, _p, _s, _o, stats) => {
          stats.set([1, 0, 0, 1, 1, 0, 0]);
          return 1;
        },
        readingOwnerField: () => undefined,
      });
      expect(measure()).toBeUndefined();
    } finally {
      vi.restoreAllMocks();
    }
  });
}

export function verifyReadingOwners() {
  verifyFieldStorage();
  verifyFieldRejections();
}
