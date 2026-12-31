import type { BlockBubbleCandidate } from "../src/main/bubbleLayout/bubbleMaskTypes";
import { deepStrictEqual } from "node:assert/strict";
import { assert, expect, it, vi } from "vitest";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import {
  createBubbleClaimResolver,
  createBubbleMaskOwnershipResolver,
  isMaskOwnedPoint,
} from "../src/main/bubbleLayout/bubbleMaskOwnership";
import { clipRegionsToOwnershipPartition } from "../src/main/bubbleLayout/bubbleRegionPartition";
import type { KoharuInstanceMask } from "../src/main/bubbleLayout/contracts";

import {
  createSharedBubbleRefiner,
  isTextInkOutsideBalloon,
  refineKoharuBubbleMask,
} from "../src/main/bubbleLayout/koharuMaskRefinement";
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

function inspect(mask: KoharuInstanceMask, compact = false) {
  const resolve = compact
    ? createBubbleClaimResolver(imageWidth, imageHeight)
    : createBubbleMaskOwnershipResolver(imageWidth, imageHeight, "occupied");
  const group = owners.map((ownerBox, i) => {
    const competingOwnerBoxes = [owners[1 - i]];
    const field = resolve(mask, ownerBox, competingOwnerBoxes, 3);
    assert(field);
    const points = [];
    for (const gap of [0, 3, 3.75])
      for (let y = 300; y < 710; y += 11)
        for (let x = 75; x < 590; x += 13)
          points.push(isMaskOwnedPoint(field, x, y, gap));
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

function verifyClaims() {
  it("retains both configured and zero-gap votes, and restores paths for another gutter", () => {
    const mask = grid();
    const before = mask.logits.slice();
    const result = compare(
      ["bubbleClaims", "claimedPixels", "readingOwnerField"],
      () => inspect(mask, true),
    );
    deepStrictEqual(result, inspect(mask));
    deepStrictEqual(mask.logits, before);
    const resolve = createBubbleClaimResolver(imageWidth, imageHeight);
    const a = resolve(mask, left, [right], 3);
    const b = resolve(mask, right, [left], 3);
    assert(a && "claims" in a && b && "claims" in b);
    expect(a.claims).toBe(b.claims);
    expect(a.claims.byteLength).toBe(a.window.width * a.window.height);
    expect(a.paths()).toBe(b.paths());
    const other = resolve(mask, right, [left], 7);
    assert(other && "claims" in other);
    expect(a.claims).not.toBe(other.claims);
    expect(resolve(mask, left, [left], 3)).toBeUndefined();
    expect(
      resolve(
        { ...mask, logits: new Float32Array(before.length) },
        left,
        [right],
        3,
      ),
    ).toBeUndefined();
  });

  it("uses the exact point path after a declined clip and falls back when claims are unavailable", () => {
    const mask = grid();
    const field = createBubbleClaimResolver(imageWidth, imageHeight)(
      mask,
      left,
      [right],
      3,
    );
    assert(field && "claims" in field);
    const region = localRegion();
    const clip = (gapPx: number) =>
      clipRegionsToOwnershipPartition([region], {
        ownerBox: left,
        competingOwnerBoxes: [right],
        competingBubbleBoxes: [],
        clipBox: region.bounds,
        scope: "full",
        gapPx,
        ownerCount: 2,
        maskOwnership: field,
        sharedGroupId: "field",
      });
    const reference = [0, 3, 7].map(clip);
    const expected = inspect(mask, false);
    const use = stubRaster({
      bubbleClaims: () => undefined,
      claimedPixels: () => undefined,
    });
    try {
      deepStrictEqual([0, 3, 7].map(clip), reference);
      deepStrictEqual(inspect(mask, true), expected);
    } finally {
      use.mockRestore();
    }
  });
}

function sharedCandidates(mask: KoharuInstanceMask) {
  const resolve = createBubbleClaimResolver(imageWidth, imageHeight);
  const bubbleBox = { x: 118.125, y: 320.25, w: 375.5, h: 380.875 };
  return owners.map((ownerBox, i): BlockBubbleCandidate => {
    const competingOwnerBoxes = [owners[1 - i]];
    return {
      bubbleBox,
      bubbleDetection: {
        labelId: 2,
        label: "bubble",
        box: [118, 320, 494, 701],
        score: 0.95,
        mask,
      },
      promptBoxes: [ownerBox],
      score: 0.9,
      ownershipPartition: {
        ownerBox,
        competingOwnerBoxes,
        competingBubbleBoxes: [bubbleBox],
        ownerCount: 2,
        clipBox: bubbleBox,
        scope: "full",
        gapPx: 3,
        sharedGroupId: "shared",
        maskOwnership: resolve(mask, ownerBox, competingOwnerBoxes, 3),
      },
    };
  });
}

function groupedPage(
  mask: KoharuInstanceMask,
  sourceEraseMask: boolean,
  miss: boolean,
) {
  const page = { imageWidth, imageHeight, sourceEraseMask };
  const candidates = sharedCandidates(mask);
  if (miss) candidates[1].promptBoxes = [{ x: 2, y: 322, w: 5, h: 7 }];
  const shared = createSharedBubbleRefiner([{ owner: 0, candidates }], page);
  return candidates.map((candidate) => {
    const item = shared(candidate);
    if (item !== undefined) return item;
    const raw = refineKoharuBubbleMask({
      ...page,
      mask,
      bubbleBox: candidate.bubbleBox,
      promptBoxes: candidate.promptBoxes,
      policy: "balanced",
      fontSizePx: 20,
      outlineWidthPx: 1,
    });
    return (
      raw && {
        ...raw,
        regions: clipRegionsToOwnershipPartition(
          raw.regions,
          candidate.ownershipPartition,
        ),
      }
    );
  });
}

function verifySharedBalloons() {
  it("projects independently trimmed text and balloon masks into the same reading before rejecting a corner claim", () => {
    const page = { imageWidth, imageHeight };
    const reading = { x: 89.4, y: 392.2, w: 140.2, h: 157.3 };
    const balloon = grid();
    const text = { ...grid(), strip: { ...strip, first: 54 } };
    text.logits.fill(-1);
    for (let y = 22; y < 44; y++)
      text.logits.fill(1, y * width + 19, y * width + 27);
    const check = () =>
      compare(["instanceMask"], () =>
        isTextInkOutsideBalloon(text, balloon, reading, page),
      );
    expect(check()).toBe(true);
    text.logits[23 * width + 32] = 1;
    expect(check()).toBe(false);
    expect(
      isTextInkOutsideBalloon(
        text,
        balloon,
        { ...reading, x: imageWidth },
        page,
      ),
    ).toBe(false);
  });

  it("shares projection, threshold and components while keeping every owner's prompt coverage and crop", () => {
    const mask = grid();
    for (let y = 31; y < 38; y++)
      mask.logits.fill(-1, y * width + 42, y * width + 48);
    const original = mask.logits.slice();
    for (const erase of [false, true]) {
      const [a, b] = compare(
        ["bubbleClaims", "readingBalloonGroup", "cropRuns"],
        () => groupedPage(mask, erase, false),
      );
      assert(a && b);
      expect(a.regions).toHaveLength(1);
      expect(b.regions).toHaveLength(1);
      expect(a.regions[0].mask.buffer).not.toBe(b.regions[0].mask.buffer);
      const miss = compare(["readingBalloonGroup"], () =>
        groupedPage(mask, erase, true),
      );
      expect(miss[1]).toBeNull();
      deepStrictEqual(miss[0], a);
      deepStrictEqual(mask.logits, original);
    }
  });

  it("declines divergent crops, offset corruption and a missing run decoder", () => {
    const mask = grid();
    const candidates = sharedCandidates(mask);
    const read = () =>
      createSharedBubbleRefiner([{ owner: 0, candidates }], {
        imageWidth,
        imageHeight,
      });
    const box = candidates[1].bubbleBox;
    candidates[1].bubbleBox = { ...box, y: 328 };
    expect(read()(candidates[0])).toBeUndefined();
    candidates[1].bubbleBox = box;
    const variants: Parameters<typeof stubRaster>[0][] = [
      { readingBalloonGroup: () => undefined },
      { ...acquireRaster(), cropRuns: () => undefined },
      {
        ...acquireRaster(),
        readingBalloonGroup: (
          _w,
          _logits,
          _frame,
          _plan,
          _claims,
          _spans,
          rows,
        ) => {
          rows.set([0.95, 1, 154, 372, 12, 13, 15, 3]);
          return 1;
        },
      },
    ];
    for (const variant of variants) {
      const use = stubRaster(variant);
      try {
        expect(read()(candidates[0])).toBeUndefined();
      } finally {
        use.mockRestore();
      }
    }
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
  verifyClaims();
  verifySharedBalloons();
  verifyFieldRejections();
}
