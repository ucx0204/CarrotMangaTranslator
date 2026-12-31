import { deepStrictEqual } from "node:assert/strict";
import { expect, it } from "vitest";
import {
  MAX_BUBBLE_LAYOUT_REGIONS,
  MAX_BUBBLE_REGION_SPANS,
  type BubbleLayout,
  type BubbleShapeRegion,
} from "../src/shared/bubbleLayout";
import { padBubbleShapeProfile } from "../src/main/bubbleLayout/bubbleShapeProfilePadding";
import { tryBubblePadding } from "../src/main/runtimeSupport/nativeReadingGeometryProfile";
import {
  compare,
  useRuntime as stubRaster,
} from "./nativeRasterCompare.fixture";

function stepped(n: number, shift: number): BubbleShapeRegion {
  return {
    spans: Array.from({ length: n }, (_, i) => ({
      blockStart: i / n,
      blockEnd: (i + 1) / n,
      inlineStart: shift + ((i * 41) % 17) / 93,
      inlineEnd: shift + 0.29 + ((i * 13) % 11) / 47,
    })).filter((_, i) => (i + 1) % 9 !== 0),
  };
}

function layout(...regions: BubbleShapeRegion[]): BubbleLayout {
  return {
    version: 1,
    direction: "vertical",
    confidence: 0.95,
    insetRatio: 0.012,
    origin: "detected",
    regions,
  };
}

const split = {
  spans: [
    { blockStart: 0, blockEnd: 0.25, inlineStart: 0, inlineEnd: 1 },
    { blockStart: 0.75, blockEnd: 1, inlineStart: 0, inlineEnd: 1 },
  ],
};

export function verifyBubblePadding() {
  it("keeps tapered and separated lobes in a shared crop at each padding ratio", () => {
    for (const source of [
      layout(split),
      layout(stepped(96, 0), split, stepped(41, 0.42)),
      layout(
        stepped(3, 0),
        stepped(7, 0.11),
        stepped(31, 0.2),
        stepped(256, 0.4),
      ),
    ]) {
      const before = structuredClone(source);
      for (const ratio of [1e-7, 0.12, 0.5, 0.7, Infinity]) {
        const padded = compare(["bubblePadding"], () =>
          padBubbleShapeProfile(source, ratio),
        );
        if (ratio === 0.5 && source.regions.length === 1)
          expect(padded).toBeNull();
        if (ratio === 0.5 && source.regions.length === 3)
          expect(padded?.bubbleLayout.regions).toHaveLength(2);
        deepStrictEqual(source, before);
      }
    }
  });

  it("keeps unsupported regions and incomplete native replies on the portable path", () => {
    const source = layout(stepped(37, 0));
    for (const invalid of [
      layout(),
      layout({ spans: [] }),
      layout(...Array(MAX_BUBBLE_LAYOUT_REGIONS + 1).fill(split)),
      layout({
        spans: Array(MAX_BUBBLE_REGION_SPANS + 1).fill(split.spans[0]),
      }),
      layout({ spans: [...split.spans].reverse() }),
    ]) {
      expect(tryBubblePadding(invalid, 0.5, 1e-7)).toBeUndefined();
    }
    const portable = compare(["bubblePadding"], () =>
      padBubbleShapeProfile(source, 0.12),
    );
    for (const status of [undefined, 0.5, 1000, -2, 50, 2]) {
      const spy = stubRaster({
        bubblePadding: (_n, _input, out) => {
          out[4] = status ?? 0;
          return status === 2 || status === 50 ? 1 : status;
        },
      });
      try {
        deepStrictEqual(padBubbleShapeProfile(source, 0.12), portable);
      } finally {
        spy.mockRestore();
      }
    }
  });
}
