import { buildExclusivePaddedWindowMasks } from "../src/main/inpainting/inpaintingWindowMask";
import { plane } from "./fixtures/dialoguePaper";
import { reviewBalloonMarks } from "../src/main/bubbleLayout/balloonMarks";
import {
  curve,
  fanFixture,
  ink as markInk,
  page as markPage,
  pairedShapes,
  text as markText,
} from "./fixtures/balloonMarks";
import { buildHayaiRegionManifest } from "../src/main/textDetection/hayaiRegionGeometry";
import type { ComicPageDetection } from "../src/main/bubbleLayout/contracts";
import { partitionSameBlockBubbleRegions } from "../src/main/bubbleLayout/bubbleSameBlockRegionPartition";
import {
  retainLargestMaskComponent,
  tightenBubbleRegion,
} from "../src/main/bubbleLayout/bubbleSameBlockRegionRaster";
import { maskComponents } from "../src/main/inpainting/rasterMasks";
import { it, expect } from "vitest";
import {
  width,
  height,
  n,
  word,
  frame,
  ink,
  raster,
  compare,
} from "./nativeRasterCompare.fixture";
import { makePage } from "./koharuTypographyMask.fixture";
import {
  intersectWindowMask,
  buildBubbleLayoutConstraintMask,
} from "../src/main/inpainting/bubbleLayoutConstraintMask";
import {
  unionWindowMasks,
  trimWindowMask,
} from "../src/main/inpainting/koharuTypographyMask";
import {
  cropBitmapFromPage,
  isolateMaskToWindow,
} from "../src/main/inpainting/imageRaster";
export function verifyWindowStages() {
  it("preserves alpha, offsets, clipped overlaps and cropped row pitch", () => {
    const data = ink.map((v, i) => v * ((i % 242) + 1));
    const a = { data, bounds: frame };
    const bitmap = raster();
    compare(["windowCrop"], () => [
      cropBitmapFromPage(bitmap, width, word),
      isolateMaskToWindow(data, width, word),
      trimWindowMask(a, 2),
    ]);
    for (const [x, y] of [
      [0, 0],
      [17, 42],
      [130, 137],
    ]) {
      const b = { data: x ? ink : data, bounds: { x, y, w: width, h: height } };
      compare(["windowIntersection", "windowUnion"], () => [
        intersectWindowMask(a, b),
        unionWindowMasks(b, a),
      ]);
    }
    expect(() =>
      unionWindowMasks(
        { data: new Uint8Array(n), bounds: frame },
        { data: new Uint8Array(n), bounds: frame },
      ),
    ).toThrow(/empty/);
  });
  it("projects half-pixel bands along either logical axis through the production bubble guide", () => {
    const page = makePage();
    const block = page.blocks[0];
    block.bbox = { x: 117.1875, y: 105.46875, w: 750, h: 750 };
    for (const direction of ["vertical", "horizontal"] as const) {
      block.bubbleLayout = {
        version: 1,
        direction,
        confidence: 1,
        insetRatio: 0,
        origin: "manual",
        regions: [
          {
            spans: [
              {
                blockStart: 0,
                blockEnd: 0.25,
                inlineStart: 0.25,
                inlineEnd: 0.75,
              },
              {
                blockStart: 0.25,
                blockEnd: 0.75,
                inlineStart: 0,
                inlineEnd: 1,
              },
              {
                blockStart: 0.75,
                blockEnd: 1,
                inlineStart: 0.125,
                inlineEnd: 0.875,
              },
            ],
          },
        ],
      };
      const res = compare(["windowSpans"], () =>
        buildBubbleLayoutConstraintMask(block, page, width, height, true),
      );
      expect(res?.data.some(Boolean)).toBe(true);
    }
  });
  it("delivers sorted independent masks even after reusing the native scratch storage", () => {
    const input = ink.slice();
    const groups = compare(["croppedMasks"], () =>
      maskComponents(input, width, height, 2),
    );
    expect(groups.length).toBeGreaterThan(2);
    const saved = groups[0].data.slice();
    input.fill(17);
    const next = compare(["croppedMasks"], () =>
      maskComponents(input, width, height, 1),
    );
    expect(next).toHaveLength(1);
    expect(groups[0].data).toEqual(saved);
    expect(groups[0].data.buffer).not.toBe(groups[1].data.buffer);
    expect(
      compare(["croppedMasks"], () =>
        maskComponents(input, width, height, n + 0.1),
      ),
    ).toEqual([]);
  });

  it("retains reading order for overlapping lobes and uses first-in-scan ties after the cut", () => {
    const lobe = (x: number, y: number, w: number, h: number) => {
      const data = Uint8Array.from({ length: w * h }, (_, i) => {
        const dx = (2 * (i % w)) / w - 1,
          dy = (2 * Math.floor(i / w)) / h - 1;
        return Number(dx * dx + dy * dy < 0.97);
      });
      return {
        bounds: { x, y, w, h },
        width: w,
        height: h,
        area: data.reduce((a, b) => a + b, 0),
        mask: data,
      };
    };
    const a = lobe(13.4, 10.5, 47, 42);
    const b = lobe(36.2, 14.65, 45, 44),
      c = lobe(20.3, 38.35, 43, 34);
    for (const gap of [3, 3.125, 4, 5.6, 6]) {
      compare(["bubbleGutter", "largestBubble", "bubbleExtents"], () =>
        partitionSameBlockBubbleRegions([c, a, b], gap),
      );
    }

    // Identical enclosing boxes can still have completely disjoint ink.
    const half = (first: boolean) => {
      const mask = new Uint8Array(n);
      const top = first ? 0 : n - width * 4;
      mask.fill(1, top, top + width * 4);
      return { bounds: frame, width, height, area: width * 4, mask };
    };
    const separate = [half(true), half(false)];
    expect(
      compare(["bubbleGutter"], () =>
        partitionSameBlockBubbleRegions(separate, 5),
      ),
    ).toEqual(separate);
    const flat = lobe(0, 0, 4, 94);
    const result = compare(["bubbleGutter"], () =>
      partitionSameBlockBubbleRegions([flat, { ...flat }], 6),
    );
    expect(result.length).toBe(1);
    const mask = new Uint8Array(n);
    mask.fill(17, 72, 84);
    mask.fill(17, width + 84, width + 96);
    const best = compare(["largestBubble", "bubbleExtents"], () => {
      const data = retainLargestMaskComponent(mask, width, height);
      return tightenBubbleRegion(
        { mask, bounds: frame, width, height, area: 24 },
        data,
      );
    });
    expect(best?.bounds).toEqual({ x: 72, y: 0, w: 12, h: 1 });
  });

  it("keeps disjoint detector-owned columns after exchanging two stray tails", () => {
    const w = 40,
      h = 40;
    function detection(
      x: number,
      y: number,
      rows: number,
      score: number,
    ): ComicPageDetection {
      const logits = new Float32Array(w * h).fill(-1);
      for (let row = y; row < y + rows; row++)
        logits.fill(1, row * w + x, row * w + x + 3);
      const other = x === 10 ? 3 : 10;
      logits.fill(1, y * w + other, y * w + other + 3);
      return {
        labelId: 0,
        label: "text",
        box: [x * 5, y * 5, (x + 3) * 5, (y + rows) * 5],
        score,
        mask: { width: w, height: h, logits },
      };
    }
    const detections = [detection(10, 4, 11, 0.95), detection(3, 4, 11, 0.85)];
    const result = compare(["textMask", "tailOverlap", "retainSide"], () =>
      buildHayaiRegionManifest({
        detections,
        imageWidth: 200,
        imageHeight: 200,
      }),
    );
    expect(result.dialogueRegions).toHaveLength(2);
  });
  it("agrees on long strips, unsupported detector margins, weak and empty proposals", () => {
    for (const tail of [0, 1, 2, 4, 12, 19, 36]) {
      const logits = new Float32Array(n).fill(-1);
      if (tail !== 0) {
        for (let y = 87; y < 112; y++)
          logits.fill(1, y * width + 50, y * width + 57);
        for (let i = 0; i < tail; i++)
          logits[(2 + Math.floor(i / 5)) * width + 51 + (i % 5)] = 1;
      }
      for (const box of [
        [50, 87, 57, 112],
        [50, 2, 57, 112],
      ] as [number, number, number, number][]) {
        const detection: ComicPageDetection = {
          labelId: 0,
          label: "text",
          score: 0.9,
          box,
          mask: { width, height, logits },
        };
        compare(["textMask"], () =>
          buildHayaiRegionManifest({
            imageWidth: width,
            imageHeight: height,
            detections: [detection],
          }),
        );
      }
    }
  });
  it("splits paired detections only when both child columns explain the parent", () => {
    const w = 125,
      h = 87;
    function column(
      left: boolean,
      right: boolean,
      label: "text" | "bubble" = "text",
    ): ComicPageDetection {
      const logits = new Float32Array(w * h).fill(-1);
      for (let y = 19; y < 65; y++) {
        if (left) logits.fill(1, y * w + 7, y * w + 40);
        if (right) logits.fill(1, y * w + 75, y * w + 94);
      }
      logits[1] = Number.NaN;
      return {
        labelId: label === "bubble" ? 2 : 0,
        label,
        score: 0.96,
        box: [left ? 7 : 75, 19, right ? 94 : 40, 65],
        mask: { width: w, height: h, logits },
      };
    }
    const detections = [
      column(true, true),
      column(true, false),
      column(false, true),
      column(false, true, "bubble"),
      column(false, false, "bubble"),
    ];
    const result = compare(
      ["detectionMoments", "textMask", "regionOverlap", "childCoverage"],
      () =>
        buildHayaiRegionManifest({ detections, imageWidth: w, imageHeight: h }),
    );
    expect(result.dialogueRegions).toHaveLength(2);
  });

  it("keeps effects when text and artwork take different detector paths", () => {
    const detection = (
      label: "text" | "onomatopoeia",
      x: number,
    ): ComicPageDetection => {
      const logits = new Float32Array(n).fill(-1);
      for (let y = 23; y < 64; y++)
        logits.fill(1, y * width + x, y * width + x + 19);
      return {
        labelId: label === "text" ? 0 : 1,
        label,
        box: [x, 23, x + 19, 64],
        score: 0.99,
        mask: { width, height, logits },
      };
    };
    const detections = [detection("text", 8), detection("onomatopoeia", 80)];
    const result = compare(["textMask", "detectionMoments"], () =>
      buildHayaiRegionManifest({
        imageWidth: width,
        imageHeight: height,
        detections,
      }),
    );
    expect(result.dialogueRegions).toHaveLength(1);
    expect(result.effectRegions).toHaveLength(1);
  });

  it("recognizes curved, floral and radiating strokes in either orientation, and preserves regular script", () => {
    for (const angle of [0, 0.33, 0.67, 1.12]) {
      const art = markInk(curve, angle);
      const result = compare(["balloonMark"], () =>
        reviewBalloonMarks(markPage(), art),
      );
      expect(result.detections[0].reviewAsDrawing).toBe(true);
    }
    for (const w of [true, false])
      for (const slopes of [
        [0.56, 0, -0.56],
        [0, 0, 0],
      ]) {
        const { original, draw } = fanFixture(slopes, w);
        const result = compare(["balloonMark"], () =>
          reviewBalloonMarks(original, draw),
        );
        expect(!!result.detections[0].reviewAsDrawing).toBe(!!slopes[0]);
      }
    for (const n of [4, 5, 6, 8]) {
      const { source, bitmap } = pairedShapes(n);
      compare(["balloonMark"], () => reviewBalloonMarks(source, bitmap));
    }
  });
  it("offsets a leading mark only when the following line is separated", () => {
    const t = markText();
    t.box = [24, 17, 72, 136];
    t.score = 0.45;
    const image = Buffer.alloc(140 * 174 * 4, 255);
    const dot = (x: number, y: number) => {
      const i = 4 * ((y + 17) * 140 + x + 24);
      image.fill(0, i, i + 3);
    };
    for (const [n, rise] of [0.4, 0, -0.4].entries())
      for (let x = -5; x <= 5; x++)
        for (let y = -1; y <= 1; y++)
          dot(23 + x, 6 + n * 9 + y + Math.round(x * rise));
    for (let i = 0; i < 12; i++) dot(21 + i, 44);
    const page = { imageWidth: 140, imageHeight: 174, detections: [t] };
    const result = compare(["balloonMark"], () =>
      reviewBalloonMarks(page, image),
    );
    expect(result.detections[0].firstGlyph).toBe(57);
    const blank = compare(["balloonMark"], () =>
      reviewBalloonMarks(page, Buffer.alloc(image.length, 255)),
    );
    expect(blank.detections[0].firstGlyph).toBeUndefined();
    // The ink at the edge of the scan may belong to a neighbouring column.
    dot(12, 7);
    const clipped = compare(["balloonMark"], () =>
      reviewBalloonMarks(page, image),
    );
    expect(clipped.detections[0].firstGlyph).toBeUndefined();
    image.fill(255);
    for (let i = 0; i < 12; i++) {
      dot(21 + i, 8);
      dot(21 + i, 44);
    }
    const straight = compare(["balloonMark"], () =>
      reviewBalloonMarks(page, image),
    );
    expect(straight.detections[0].firstGlyph).toBeUndefined();
    t.box = [0, 17, 48, 136];
    const atEdge = reviewBalloonMarks(page, image);
    expect(atEdge.detections[0].firstGlyph).toBeUndefined();
  });

  it("reserves overlapping glyphs before outer margins and leaves blank page rows untouched", () => {
    const core = [
      plane({ x: 2, y: 4, w: 30, h: 20 }, 255),
      plane({ x: 18, y: 9, w: 30, h: 20 }, 128),
      plane({ x: 1152, y: 1755, w: 48, h: 45 }, 77),
    ];
    const priority = [
      plane({ x: 2, y: 4, w: 3, h: 4 }),
      plane({ x: 20, y: 9, w: 4, h: 14 }),
      core[2],
    ];
    const at = (x: number) => x - 2 + (10 - 4) * 30;
    for (const gap of [0, 6]) {
      const get = (owners?: number[]) =>
        compare(["alphaPlan", "claimWindow", "ownedWindow"], () =>
          buildExclusivePaddedWindowMasks(
            core,
            1200,
            1800,
            gap,
            priority,
            owners,
          ),
        );
      const result = get();
      expect(result[0].core.data[at(19)]).toBe(1);
      expect(result[0].core.data[at(20)]).toBe(0);
      expect(result[1].core.data[30 + 2]).toBe(1);
      expect(result[2].core.data.every((v) => v === 1)).toBe(true);
      expect(result[2].input.bounds).toEqual({
        x: 1152 - gap,
        y: 1755 - gap,
        w: 48 + gap,
        h: 45 + gap,
      });
      expect(get([1, 1, 2])[0].input.data.some(Boolean)).toBe(false);
      expect(core[0].data.every((v) => v === 255)).toBe(true);
    }
  });
}
