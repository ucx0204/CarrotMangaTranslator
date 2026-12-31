import { deepStrictEqual } from "node:assert/strict";
import { assert, expect, it, vi } from "vitest";
import { KOHARU_LAYOUT_LABELS } from "../src/main/bubbleLayout/constants";
import type {
  ComicPageDetection,
  ComicPageDetectionResult,
} from "../src/main/bubbleLayout/contracts";
import { buildHayaiRegionManifest } from "../src/main/textDetection/hayaiRegionGeometry";
import { tryReadingRegions } from "../src/main/runtimeSupport/nativeReadingLayoutRegions";
import {
  compare,
  useRuntime as stubRaster,
} from "./nativeRasterCompare.fixture";

type Box = ComicPageDetection["box"];
const width = 193;
const height = 193;

function proposal(
  labelId: ComicPageDetection["labelId"],
  box: Box,
  pieces: Box[] = [box],
  score = 0.94,
): ComicPageDetection {
  const logits = new Float32Array(width * height + 1).subarray(1).fill(-1);
  for (const [x, y, r, b] of pieces)
    for (let j = y; j < b; j++) logits.fill(1, j * width + x, j * width + r);
  return {
    label: KOHARU_LAYOUT_LABELS[labelId],
    labelId,
    box,
    score,
    mask: { width, height, logits },
  };
}

function page(detections: ComicPageDetection[]): ComicPageDetectionResult {
  return { imageWidth: width, imageHeight: height, detections };
}

function verify(detections: ComicPageDetection[]) {
  const copies = detections.map((d) => d.mask?.logits.slice());
  const result = compare(["readingMask", "readingRegions"], () =>
    buildHayaiRegionManifest(page(detections)),
  );
  detections.forEach((d, i) => deepStrictEqual(d.mask?.logits, copies[i]));
  return result;
}

function verifyOwnership() {
  it("reprojects the surviving body after the first peer takes its horizontal tail", () => {
    const body: Box = [92, 54, 112, 84];
    const result = verify([
      proposal(0, body, [body, [22, 64, 26, 70], [94, 150, 100, 155]]),
      proposal(0, [15, 60, 40, 80]),
      proposal(0, [85, 142, 112, 166]),
      proposal(0, [161, 10, 165, 156]),
      {
        ...proposal(0, [140, 25.25, 146, 90.1], [[140, 15, 146, 151]]),
        verifiedColumn: "pair",
      },
    ]);
    expect(result.diagnostics.rejectedDialogueCount).toBe(1);
    const boxes = result.dialogueRegions.map((r) => r.bbox);
    expect(boxes).toContainEqual([87, 49, 117, 89]);
    expect(boxes).toContainEqual([135, 20, 151, 96]);
  });

  it("respects nonaligned byte edges, disjoint children and original source ids after an empty mask", () => {
    const left: Box = [9, 32, 40, 77],
      right: Box = [84, 32, 109, 77];
    const result = verify([
      proposal(0, left, []),
      proposal(0, [9, 32, 109, 77], [left, right]),
      proposal(0, left),
      proposal(0, right),
      proposal(2, right),
      proposal(1, left),
    ]);
    expect(result.dialogueRegions.map((r) => r.sourceDetectionIds)).toEqual([
      ["T004"],
      ["T002", "T003"],
    ]);
    expect(result.diagnostics.rejectedEffectCount).toBe(1);
  });

  it("keeps uncut dialogue separate after other pairs have been repaired", () => {
    const result = verify([
      proposal(0, [92, 54, 98, 116]),
      proposal(0, [64, 82, 126, 88]),
      proposal(0, [10, 10, 30, 30]),
      proposal(0, [38, 10, 58, 30]),
    ]);
    expect(result.diagnostics).toMatchObject({
      dialogueOwnershipSkips: 1,
      dialogueOverlapCuts: 1,
      dialogueOverlapMerges: 0,
    });
  });
}

function verifyEffectGrouping() {
  it("uses the panel scale rule, preserves tied scores and merges a crossed drawing", () => {
    const result = verify([
      proposal(3, [8, 7, 59, 32]),
      proposal(1, [20, 10, 30, 20]),
      proposal(1, [44, 10, 54, 20]),
      proposal(1, [44, 10, 54, 20]),
      { ...proposal(0, [92, 54, 98, 116]), reviewAsDrawing: true },
      proposal(1, [64, 82, 126, 88]),
      proposal(1, [156, 20, 188, 186], undefined, 0.44),
    ]);
    expect(result.effectRegions.map((r) => r.sourceDetectionIds)).toEqual([
      ["F002", "F003"],
      ["T005", "F006"],
    ]);
    expect(result.diagnostics).toMatchObject({
      rejectedEffectCount: 2,
      effectOverlapMerges: 1,
    });
  });

  it("excludes sparse full-page proposals and retains narrow print along the last row", () => {
    const corners: Box[] = [
      [3, 6, 6, 9],
      [145, 142, 148, 145],
    ];
    const result = verify([
      proposal(0, [3, 6, 148, 145], corners),
      proposal(1, [3, 6, 148, 145], corners, 0.4),
      proposal(0, [172, 171, 193, 193]),
      proposal(
        0,
        [24, 17, 80, 94],
        [
          [24, 93, 25, 94],
          [79, 17, 80, 18],
        ],
      ),
    ]);
    expect(result.diagnostics.rejectedDialogueCount).toBe(1);
    expect(result.diagnostics.rejectedEffectCount).toBe(1);
    expect(result.dialogueRegions.at(-1)?.bbox).toEqual([167, 166, 193, 193]);
  });
}

function verifyReadingFallbacks() {
  it("does not retain a partial detector page after an unsupported grid or failed native measurement", () => {
    const detection = proposal(0, [21, 36, 47, 75]);
    const source = page([detection, proposal(2, [17, 32, 52, 81])]);
    const run = (input = source) =>
      tryReadingRegions(input, [], [], () => "id");
    const expected = buildHayaiRegionManifest(source);
    const mask = detection.mask;
    assert(mask);
    try {
      const stage = vi.fn(() => 1);
      stubRaster({ readingMask: stage, readingRegions: () => 2 });
      expect(run(page([]))).toBeUndefined();
      expect(run(page([{ ...detection, mask: undefined }]))).toBeUndefined();
      expect(
        run(page([detection, { ...detection, mask: { ...mask, width: 192 } }])),
      ).toBeUndefined();
      expect(
        run(page([{ ...detection, mask: { ...mask, height: 1 } }])),
      ).toBeUndefined();
      expect(stage).not.toHaveBeenCalled();
      expect(run()).toBeUndefined();
      for (const status of [102, undefined]) {
        stubRaster({ readingMask: () => status, readingRegions: () => 9 });
        expect(run()).toBeUndefined();
        deepStrictEqual(buildHayaiRegionManifest(source), expected);
      }
      stubRaster({ readingMask: () => 0, readingRegions: () => undefined });
      expect(run()?.dialogue).toEqual([]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("validates counts, complete region data, source slots and native geometry before accepting output", () => {
    const source = page([
      proposal(0, [21, 36, 47, 75]),
      proposal(2, [12, 27, 63, 109]),
    ]);
    const words = [1, 0, 0, 0, 0, 0, 0, 0, 0, 12, 27, 63, 109, 0.91, 1, 0];
    try {
      for (const [index, value, count] of [
        [0, 0, 16],
        [0, 4, 16],
        [0, 1, undefined],
        [0, 1, 24],
        [9, -1, 16],
        [12, 201, 16],
        [13, 1.1, 16],
        [12, Number.NaN, 16],
        [14, 2, 16],
        [15, 200, 16],
      ] as const) {
        stubRaster({
          readingMask: () => 1,
          readingRegions: (_width, _packed, _rows, _plan, out) => {
            out.set(words);
            out[index] = value;
            return count;
          },
        });
        expect(tryReadingRegions(source, [], [], () => "id")).toBeUndefined();
      }
    } finally {
      vi.restoreAllMocks();
    }
  });
}

export function verifyReadingRegions() {
  verifyOwnership();
  verifyEffectGrouping();
  verifyReadingFallbacks();
}
