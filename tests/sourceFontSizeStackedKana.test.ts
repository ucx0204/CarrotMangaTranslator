import { assert, describe, expect, it, vi } from "vitest";
import {
  estimatePageSourceFontSizes,
  estimateSourceFontSizeForItem,
} from "../src/main/pipeline/sourceFontSizeEstimator";
import { buildSourceFontCoreMask } from "../src/main/pipeline/sourceFontSizeRaster";
import { measureStackedPause } from "../src/main/pipeline/sourceFontSizePausePitch";
import {
  dottedReadingCells,
  measureStackedKana,
} from "../src/main/pipeline/sourceFontSizeTextEvidence";
import type { OverlayItem } from "../src/main/pipeline/types";
import { makeItem, makePage } from "./helpers/automaticFontMatchingV2Fixtures";

const bbox = { x: 0, y: 0, w: 1000, h: 1000 };
const width = 30,
  height = 60;
const item: OverlayItem = {
  ...makeItem(undefined, 0),
  bbox,
  jp: "あー",
  ko: "아—",
  direction: "horizontal",
};
const page = { ...makePage(), width, height };
const line = { candidateId: 1, bbox, sourceText: item.jp };
const lock = {
  contractVersion: "source-font-line-geometry-v1",
  source: "ocr-geometry-lock",
  lines: [line],
} as const;

function stackedRaster(lower = 4, x = 5, y = 4, marks?: number[]) {
  const bgra = new Uint8Array(width * height * 4).fill(255);
  const draw = (left: number, top: number, w: number, h: number) => {
    for (let row = top; row < top + h; row++) {
      for (let col = left; col < left + w; col++) {
        const offset = 4 * (row * width + col);
        bgra.fill(0, offset, offset + 3);
      }
    }
  };
  const body = (left: number, top: number) => {
    draw(left, top, 4, 22);
    draw(left + 16, top, 4, 22);
    draw(left, top + 8, 20, 4);
  };
  body(x, y);
  if (marks) for (const row of marks) draw(13, row, lower, lower);
  else if (lower === 20) body(x, 34);
  else draw(15 - lower / 2, 34, lower, 22);
  return { width, height, bgra };
}

describe("Korean sizing for two stacked cells labelled horizontal by OCR", () => {
  it("measures the upper letter over three printed marks only in an unchanged automatic reading", async () => {
    const raster = stackedRaster(4, 5, 4, [34, 44, 54]);
    const printed = { ...item, jp: "あ...", ko: "아..." };
    const geometry = { ...lock, lines: [{ ...line, sourceText: printed.jp }] };
    const items: OverlayItem[] = [
      printed,
      { ...printed, sourceFontLineGeometry: geometry },
      { ...printed, ko: "아…" },
      { ...printed, ko: "아아..." },
      { ...printed, ko: "아\n..." },
      { ...printed, jp: "...あ" },
      { ...printed, jp: "A..." },
      { ...printed, fontRole: "dialogue" },
      { ...printed, textRole: "sound" },
      { ...printed, confidence: 0.5 },
      { ...printed, sourceFontLineGeometry: lock },
    ];
    const saved = structuredClone(items);
    const read = vi.fn(async () => raster);
    const opts = { page, items, enabled: true, loadRaster: read };
    const before = await estimatePageSourceFontSizes(opts);
    read.mockClear();
    const after = await estimatePageSourceFontSizes({
      ...opts,
      matchKoreanReading: true,
    });
    expect(read).toHaveBeenCalledOnce();
    for (const result of after.slice(0, 3)) {
      expect(result?.facePx).toBeCloseTo(Math.sqrt(20 * 22));
      expect(result?.confidence).toBeLessThanOrEqual(0.75);
    }
    expect(after.slice(3)).toEqual(before.slice(3));
    expect(before[0]?.facePx).toBeLessThan(18);
    expect(items).toEqual(saved);
    expect(await estimatePageSourceFontSizes(opts)).toEqual(before);
  });
  it("rejects strokes, missing marks and a lower cell which does not align with the word", () => {
    const fixture = (marks = [34, 44, 54]) => {
      const core = buildSourceFontCoreMask(stackedRaster(4, 5, 4, marks), bbox);
      assert(core);
      return core;
    };
    const upper = { w: 20, h: 22, t: 4, b: 26, mass: 200, center: 15 };
    const dots = { w: 4, h: 24, t: 34, b: 58, mass: 48, center: 15 };
    const core = fixture(),
      base = {
        facePx: 16,
        confidence: 0.72,
        method: "raster-core-v1" as const,
      };
    expect(measureStackedPause(core, upper, dots, base)?.facePx).toBeCloseTo(
      20.8,
    );
    expect(measureStackedPause(core, undefined, dots, base)).toBeUndefined();
    expect(measureStackedPause(core, upper, undefined, base)).toBeUndefined();
    for (const update of [{ facePx: 12 }, { facePx: 20 }, { confidence: 0.5 }])
      expect(
        measureStackedPause(core, upper, dots, { ...base, ...update }),
      ).toBeUndefined();
    for (const change of [
      { w: 8 },
      { center: 20 },
      { t: 32 },
      { t: 27 },
      { b: 48 },
      { mass: 180 },
    ])
      expect(
        measureStackedPause(core, upper, { ...dots, ...change }, base),
      ).toBeUndefined();
    for (const change of [
      { w: 12 },
      { h: 18 },
      { h: 32 },
      { t: 12 },
      { mass: 10 },
    ])
      expect(
        measureStackedPause(core, { ...upper, ...change }, dots, base),
      ).toBeUndefined();
    for (const change of [
      fixture([34, 41, 54]),
      fixture([34, 54]),
      { ...core, componentCount: 9 },
    ]) {
      expect(measureStackedPause(change, upper, dots, base)).toBeUndefined();
    }
  });
  it("uses ink in the selected line once, without changing raw font-ranking values or direction", async () => {
    const raster = stackedRaster();
    const read = vi.fn(async () => raster);
    const items: OverlayItem[] = [
      item,
      { ...item, sourceFontLineGeometry: lock },
      { ...item, jp: "え！", ko: "에!" },
      { ...item, sourceText: "お!", translatedText: "오!" },
      { ...item, ko: "아?" },
      { ...item, fontRole: "dialogue" },
      { ...item, ko: "아\n—" },
      { ...item, ko: "Oh!" },
      { ...item, jp: "AB" },
      { ...item, ko: "아아아—" },
      { ...item, textRole: "sound" },
      { ...item, confidence: 0.3 },
    ];
    const before = structuredClone(items);
    const options = { items, page, enabled: true, loadRaster: read };
    const raw = await estimatePageSourceFontSizes(options);
    const ranked = estimateSourceFontSizeForItem(raster, item);
    expect(raw[0]).toEqual(ranked);
    assert(ranked);
    expect(ranked.facePx).toBeLessThan(18);
    read.mockClear();
    const result = await estimatePageSourceFontSizes({
      ...options,
      matchKoreanReading: true,
    });
    expect(read).toHaveBeenCalledOnce();
    for (const size of result.slice(0, 4)) {
      expect(size?.facePx).toBeCloseTo(Math.sqrt(20 * 22));
      expect(size?.confidence).toBeLessThanOrEqual(ranked.confidence);
    }
    expect(result.slice(4)).toEqual(raw.slice(4));
    expect(items).toEqual(before);
    expect(await estimatePageSourceFontSizes(options)).toEqual(raw);
  });

  it("rejects a changed or merged source, and a line omitted by the voter selection", async () => {
    const lines = [
      [{ ...line, sourceText: "うー" }],
      [{ ...line, bbox: { ...bbox, x: 0.01 } }],
      [line, { ...line, candidateId: 2 }],
    ];
    const options = {
      page,
      enabled: true,
      loadRaster: async () => stackedRaster(),
      items: lines.map((value) => ({
        ...item,
        sourceFontLineGeometry: { ...lock, lines: value },
        sourceCandidateMembership: {
          contractVersion: "font-matching-ocr-candidate-membership-v2" as const,
          source: "semantic_ocr_fixed_block_request_v6" as const,
          bindingId: "B001",
          originalCandidateIds: [1, 2],
          voterCandidateIds: [1],
        },
      })),
    };
    options.items.push({
      ...options.items[0],
      sourceFontLineGeometry: { ...lock, lines: [{ ...line, candidateId: 2 }] },
    });
    const raw = await estimatePageSourceFontSizes(options);
    expect(raw.every(Boolean)).toBe(true);
    expect(
      await estimatePageSourceFontSizes({
        ...options,
        matchKoreanReading: true,
      }),
    ).toEqual(raw);
  });

  it("requires clear margins, plausible components and an independently aligned lower cell", () => {
    const read = (w: number, x = 5, y = 4) => {
      const core = buildSourceFontCoreMask(stackedRaster(w, x, y), bbox);
      assert(core);
      return core;
    };
    const base = {
      confidence: 0.82,
      facePx: 16,
      method: "raster-core-v1" as const,
    };
    const regular = read(4);
    const check = (core: typeof regular, subject = item, estimate = base) =>
      measureStackedKana({ core, fromLine: false }, subject, estimate);
    const other = { ...item, jp: "ああ", ko: "그래." };
    expect(check(read(20), other)?.facePx).toBeCloseTo(Math.sqrt(20 * 22));
    expect(check(read(10), other)).toBeUndefined();
    expect(check(read(4), { ...item, ko: "아" })).toBeUndefined();
    for (const mask of [
      read(10),
      read(20),
      read(4, 0),
      read(4, 5, 10),
      { ...regular, width: 11 },
      { ...regular, width: 170 },
      { ...regular, height: 40 },
      { ...regular, height: 100 },
      { ...regular, componentCount: 14 },
      { ...regular, foregroundRatio: 0.04 },
      { ...regular, foregroundRatio: 0.42 },
    ])
      expect(check(mask)).toBeUndefined();
    for (const change of [{ facePx: 11 }, { facePx: 20 }, { confidence: 0.6 }])
      expect(check(regular, item, { ...base, ...change })).toBeUndefined();
  });
});

describe("dotted Japanese reading cells", () => {
  it("counts complete three-dot cells only for a shorter Korean body with the same ending", () => {
    expect(dottedReadingCells("どうして...?", "어째서...?")).toBe(6);
    expect(dottedReadingCells("くっ......", "큭……")).toBe(4);
    for (const [jp, ko] of [
      ["ガキ...?", "꼬맹이…?"],
      ["ねえ...?", "여기...?"],
      ["どうして...", "어째서"],
      ["どう...して", "어째서..."],
      ["どうして...", "어\n째서..."],
    ])
      expect(dottedReadingCells(jp, ko)).toBeUndefined();
  });
});
