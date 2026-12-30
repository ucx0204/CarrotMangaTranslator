import { assert, describe, expect, it, vi } from "vitest";
import {
  estimatePageSourceFontSizes,
  estimateSourceFontSizeForItem,
} from "../src/main/pipeline/sourceFontSizeEstimator";
import type { FontMatchingRasterPage } from "../src/main/pipeline/fontMatchingPagePixelPreprocessing";
import type { OverlayItem } from "../src/main/pipeline/types";
import { captionWarnings } from "./workflowDialogueLayout.fixture";

describe("source font-size raster estimator", () => {
  it.each([1, 2])(
    "recovers body size beside a separate dot column at scale %s",
    (scale) => {
      for (const direction of ["vertical", "horizontal"] as const) {
        const vertical = direction === "vertical";
        const raster = createRaster(
          (vertical ? 76 : 188) * scale,
          (vertical ? 188 : 76) * scale,
          (setBlack) => {
            const point = (x: number, y: number) => {
              for (let dx = 0; dx < scale; dx += 1)
                for (let dy = 0; dy < scale; dy += 1)
                  setBlack(
                    (vertical ? x : y) * scale + dx,
                    (vertical ? y : x) * scale + dy,
                  );
            };
            for (const top of [55, 95, 135]) {
              fillRect(point, 7, top, 4, 26);
              fillRect(point, 33, top, 4, 26);
              fillRect(point, 7, top + 11, 30, 4);
            }
            for (let y = 7; y < 177; y += 10) fillRect(point, 65, y, 4, 4);
          },
        );
        const estimate = estimateSourceFontSizeForItem(
          raster,
          makeItem({ sourceText: "...かはっ!", direction }),
        );
        assert(estimate);
        expect(estimate.facePx / scale).toBeGreaterThan(26);
        expect(estimate.facePx / scale).toBeLessThan(34);
      }
    },
  );

  it("does not infer a body face from two columns of punctuation alone", () => {
    const raster = createRaster(76, 188, (setBlack) => {
      for (const x of [8, 65])
        for (let y = 7; y < 177; y += 10) fillRect(setBlack, x, y, 4, 4);
    });
    expect(
      estimateSourceFontSizeForItem(
        raster,
        makeItem({ sourceText: "・・・・・・", direction: "vertical" }),
      ),
    ).toBeUndefined();
  });

  it("measures single CJK ink while leaving blank crops and isolated dots abstained", () => {
    const raster = createRaster(50, 40, (setBlack) =>
      fillRect(setBlack, 18, 10, 12, 20),
    );
    const item = makeItem({ jp: "わ", sourceText: "わ" });
    expect(estimateSourceFontSizeForItem(raster, item)?.facePx).toBeGreaterThan(
      17,
    );
    expect(estimateSourceFontSizeForItem(raster, item)?.facePx).toBeLessThan(
      22,
    );
    expect(
      estimateSourceFontSizeForItem(
        createRaster(50, 40, () => undefined),
        item,
      ),
    ).toBeUndefined();
    expect(
      estimateSourceFontSizeForItem(raster, makeItem({ sourceText: "." })),
    ).toBeUndefined();
  });

  it("keeps a stable single-line raster scale despite ambiguous OCR ellipsis spelling", () => {
    const raster = createRaster(100, 30, (setBlack) => {
      for (let glyph = 0; glyph < 4; glyph += 1)
        fillRect(setBlack, 5 + glyph * 23, 5, 12, 20);
    });
    const canonical = estimateSourceFontSizeForItem(
      raster,
      makeItem({ sourceText: "原…文字" }),
    );
    assert(canonical);
    const dots = estimateSourceFontSizeForItem(
      raster,
      makeItem({ sourceText: "原...文字" }),
    );
    assert(dots);
    expect(dots.facePx / canonical.facePx).toBeGreaterThan(0.9);
    expect(dots.facePx / canonical.facePx).toBeLessThan(1.1);
  });

  it("skips raster loading when source-size fitting is disabled", async () => {
    const loadRaster = vi.fn(async () =>
      createRaster(100, 30, () => undefined),
    );

    await expect(
      estimatePageSourceFontSizes({
        enabled: false,
        items: [makeItem()],
        page: { id: "page-disabled", width: 100, height: 30 } as never,
        loadRaster,
      }),
    ).resolves.toEqual([]);
    expect(loadRaster).not.toHaveBeenCalled();
  });

  it("measures a clean ordinary source line and returns an auditable face", () => {
    const raster = createRaster(100, 30, (setBlack) => {
      for (let glyph = 0; glyph < 4; glyph += 1) {
        fillRect(setBlack, 5 + glyph * 23, 5, 12, 20);
      }
    });

    const estimate = estimateSourceFontSizeForItem(
      raster,
      makeItem({ sourceText: "原文文字", jp: "原文文字" }),
    );

    expect(estimate?.method).toBe("raster-core-v1");
    expect(estimate?.confidence).toBeGreaterThanOrEqual(0.5);
    expect(estimate?.facePx).toBeGreaterThan(18);
    expect(estimate?.facePx).toBeLessThan(24);
  });

  it("refines a full page while preserving abstained item slots", async () => {
    const raster = createRaster(100, 30, (setBlack) => {
      for (let glyph = 0; glyph < 4; glyph += 1) {
        fillRect(setBlack, 5 + glyph * 23, 5, 12, 20);
      }
    });
    const loadRaster = vi.fn(async () => raster);

    const estimates = await estimatePageSourceFontSizes({
      enabled: true,
      items: [
        makeItem({ id: 1 }),
        makeItem({ id: 2 }),
        makeItem({ id: 3, textRole: "sound" }),
      ],
      page: { id: "page-refine", width: 100, height: 30 } as never,
      loadRaster,
    });

    expect(loadRaster).toHaveBeenCalledOnce();
    expect(estimates).toHaveLength(3);
    expect(estimates[0]?.method).toBe("raster-core-v1");
    expect(estimates[1]?.method).toBe("raster-core-v1");
    expect(estimates[2]).toBeUndefined();
  });

  it.each([1, 2])(
    "recovers the body of thin vertical kana across %i column(s) only for Korean reading",
    async (columns) => {
      // Narrow vertical stems and short crossbars understate the visible height.
      const raster = createRaster(32 * columns, 96, (setBlack) => {
        for (let col = 0; col < columns; col++)
          for (let line = 0; line < 3; line++) {
            const x = 4 + 32 * col,
              y = 4 + 32 * line;
            fillRect(setBlack, x, y, 3, 23);
            fillRect(setBlack, x, y + 21, 20, 2);
          }
      });
      const text = "サイト".repeat(columns);
      const item = makeItem({
        jp: text,
        sourceText: text,
        direction: "vertical",
      });
      const page = {
        id: "vertical-ink",
        width: raster.width,
        height: raster.height,
      } as never;
      const read = vi.fn(async () => raster);
      const items = [
        item,
        { ...item, id: 2, fontRole: "dialogue" as const },
        { ...item, id: 3, translatedText: "영역\n번역" },
        { ...item, id: 4, translatedText: "Title" },
        { ...item, id: 5, sourceText: "日曜日".repeat(columns) },
        { ...item, id: 6, sourceText: "ト!!".repeat(columns) },
        { ...item, id: 7, translatedText: "<b>제목</b>" },
        { ...item, id: 8, textRole: "sound" },
        { ...item, id: 9, sourceText: "あ" },
        { ...item, id: 10, sourceText: undefined, translatedText: undefined },
      ];
      const input = { enabled: true, page, items, loadRaster: read };
      const raw = await estimatePageSourceFontSizes(input);
      expect(raw[0]?.facePx).toBeCloseTo(16, 0);
      read.mockClear();
      const matched = await estimatePageSourceFontSizes({
        ...input,
        matchKoreanReading: true,
      });
      expect(read).toHaveBeenCalledOnce();
      expect(matched[0]?.facePx).toBeCloseTo(20);
      expect(matched[0]?.method).toEqual(raw[0]?.method);
      expect(matched.slice(1, 9)).toEqual(raw.slice(1, 9));
      expect(matched[9]).toEqual(matched[0]);
      expect(await estimatePageSourceFontSizes(input)).toEqual(raw);
    },
  );

  it("matches the dominant ink when a second column mixes letters and six small dots", async () => {
    const raster = createRaster(68, 150, (draw) => {
      for (const x of [5, 43]) {
        for (let y = 2; y < (x === 5 ? 60 : 150); y += 30) {
          fillRect(draw, x + 4, y, 12, 20);
          fillRect(draw, x, y + 10, 20, 2);
        }
      }
      for (let y = 60; y < 108; y += 8) fillRect(draw, 13, y, 4, 4);
    });
    const item = makeItem({
      direction: "vertical",
      sourceText: "どうするんだよ......",
      translatedText: "어떻게 할 건데......",
    });
    const input = {
      enabled: true,
      page: { id: "dotted", width: 68, height: 150 } as never,
      items: [item],
      loadRaster: vi.fn(async () => raster),
    };
    const raw = await estimatePageSourceFontSizes(input);
    assert(raw[0]);
    expect(raw[0].facePx).toBeCloseTo(13.56, 2);
    input.loadRaster.mockClear();
    const [reading] = await estimatePageSourceFontSizes({
      ...input,
      matchKoreanReading: true,
    });
    expect(input.loadRaster).toHaveBeenCalledOnce();
    expect(reading?.facePx).toBe(20);
    expect(reading?.method).toEqual(raw[0]?.method);
    expect(reading?.confidence).toBeLessThanOrEqual(raw[0].confidence);
    expect(await estimatePageSourceFontSizes(input)).toEqual(raw);
    for (const change of [
      { sourceText: "......どうするんだよ" },
      { translatedText: "어떻게 할 건데?" },
      { translatedText: "어떻게\n할 건데......" },
      { fontRole: "dialogue" as const },
    ]) {
      const [other] = await estimatePageSourceFontSizes({
        ...input,
        items: [{ ...item, ...change }],
        matchKoreanReading: true,
      });
      expect(other).toEqual(raw[0]);
    }
  });

  it("leaves consistent multi-column bodies and non-Japanese captions untouched", async () => {
    const raster = createRaster(96, 192, (draw) => {
      for (const x of [5, 37, 69])
        for (let y = 3; y < 192; y += 32) {
          fillRect(draw, x, y, 2, 24);
          fillRect(draw, x + 20, y, 2, 24);
          fillRect(draw, x, y + 10, 22, 3);
        }
    });
    const items = [
      "あの頃から今".repeat(3),
      "原本地文字様".repeat(3),
      "",
      "あ".repeat(161),
    ].map((sourceText, i) =>
      makeItem({ sourceText, id: i + 1, direction: "vertical" }),
    );
    const input = {
      items,
      enabled: true,
      page: { id: "measured", width: 96, height: 192 } as never,
      loadRaster: async () => raster,
    };
    const standard = await estimatePageSourceFontSizes(input);
    expect(standard[0]?.facePx).toBeGreaterThan(19);
    expect(standard.slice(2)).toEqual([undefined, undefined]);
    expect(
      await estimatePageSourceFontSizes({ ...input, matchKoreanReading: true }),
    ).toEqual(standard);
  });

  it("honours cancellation during a failed source load before comparing columns", async () => {
    const warnings = await captionWarnings();
    const controller = new AbortController();
    const input = {
      enabled: true,
      matchKoreanReading: true,
      items: [makeItem({ direction: "vertical" })],
      signal: controller.signal,
      page: { id: "cancelled", width: 72, height: 160 } as never,
      loadRaster: async () => createRaster(24, 40, () => {}),
    };
    await expect(estimatePageSourceFontSizes(input)).resolves.toEqual([]);
    const fail = await warnings();
    expect(fail).toContain("Source font-size matching failed closed");
    await expect(
      estimatePageSourceFontSizes({
        ...input,
        loadRaster: () => {
          controller.abort();
          return input.loadRaster();
        },
      }),
    ).rejects.toThrow(/dimensions/);
    await expect(estimatePageSourceFontSizes(input)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(await warnings()).toBe(fail);
  });

  it("rejects touching strokes and excessive ink heights even when the source is all kana", async () => {
    const item = makeItem({
      jp: "こちら",
      sourceText: "こちら",
      direction: "vertical",
    });
    for (const h of [14, 26, 31, 32]) {
      const raster = createRaster(32, 96, (setBlack) => {
        for (let y = 0; y < 96; y += 32) {
          fillRect(setBlack, 4, y, 3, h);
          fillRect(setBlack, 4, y + h - 2, 20, 2);
        }
      });
      const input = {
        enabled: true,
        page: {
          id: "ink",
          width: raster.width,
          height: raster.height,
        } as never,
        items: [item],
        loadRaster: async () => raster,
      };
      const raw = await estimatePageSourceFontSizes(input);
      expect(
        await estimatePageSourceFontSizes({
          ...input,
          matchKoreanReading: true,
        }),
      ).toEqual(raw);
    }
  });

  it.each([
    [23, 22, true],
    [22, 23, true],
    [21, 23, false],
    [17, 23, false],
    [25, 25, false],
  ] as const)(
    "corroborates narrow kana with two independent columns at %i and %i pixels",
    async (left, right, supported) => {
      const raster = createRaster(64, 96, (draw) => {
        for (const [x, height] of [
          [4, left],
          [36, right],
        ])
          for (const y of [2, 34, 66]) {
            fillRect(draw, x, y, 3, height);
            fillRect(draw, x, y + height - 2, 18, 2);
          }
      });
      const item = makeItem({
        sourceText: "あれこれです",
        direction: "vertical",
      });
      const input = {
        enabled: true,
        page: { id: "columns", width: 64, height: 96 } as never,
        items: [item],
        loadRaster: async () => raster,
      };
      const [raw] = await estimatePageSourceFontSizes(input);
      const [reading] = await estimatePageSourceFontSizes({
        ...input,
        matchKoreanReading: true,
      });
      expect(raw?.facePx).toBeLessThan(15);
      if (supported) expect(reading?.facePx).toBeCloseTo(Math.sqrt(18 * 22));
      else expect(reading).toEqual(raw);
      expect(estimateSourceFontSizeForItem(raster, item)).toEqual(raw);
    },
  );

  it("abstains for sound effects and strongly rotated ordinary text", () => {
    const raster = createRaster(100, 30, (setBlack) => {
      fillRect(setBlack, 5, 5, 80, 20);
    });

    expect(
      estimateSourceFontSizeForItem(raster, makeItem({ textRole: "sound" })),
    ).toBeUndefined();
    expect(
      estimateSourceFontSizeForItem(raster, makeItem({ angle: 9 })),
    ).toBeUndefined();
  });

  it("abstains when background texture creates too many components", () => {
    const raster = createRaster(100, 30, (setBlack) => {
      for (let index = 0; index < 24; index += 1) {
        fillRect(
          setBlack,
          2 + (index % 12) * 8,
          2 + Math.floor(index / 12) * 15,
          2,
          2,
        );
      }
    });

    expect(
      estimateSourceFontSizeForItem(
        raster,
        makeItem({ sourceText: "原文", jp: "原文" }),
      ),
    ).toBeUndefined();
  });

  it("uses robust OCR-line measurements when a merged crop is noisy", () => {
    const raster = createRaster(200, 100, (setBlack) => {
      for (let glyph = 0; glyph < 4; glyph += 1) {
        fillRect(setBlack, 5 + glyph * 23, 5, 12, 20);
        fillRect(setBlack, 105 + glyph * 23, 75, 12, 20);
      }
      for (let index = 0; index < 80; index += 1) {
        fillRect(
          setBlack,
          2 + (index % 20) * 10,
          36 + Math.floor(index / 20) * 8,
          2,
          2,
        );
      }
    });
    const merged = makeItem({
      sourceText: "原文文字原文文字",
      jp: "原文文字原文文字",
      bbox: { x: 0, y: 0, w: 1000, h: 1000 },
    });

    expect(estimateSourceFontSizeForItem(raster, merged)).toBeUndefined();
    const estimate = estimateSourceFontSizeForItem(raster, {
      ...merged,
      sourceFontLineGeometry: {
        contractVersion: "source-font-line-geometry-v1",
        source: "ocr-geometry-lock",
        lines: [
          {
            candidateId: 1,
            bbox: { x: 0, y: 0, w: 500, h: 300 },
            sourceText: "原文文字",
          },
          {
            candidateId: 2,
            bbox: { x: 500, y: 700, w: 500, h: 300 },
            sourceText: "原文文字",
          },
        ],
      },
    });

    expect(estimate?.method).toBe("raster-core-v1");
    expect(estimate?.confidence).toBeGreaterThanOrEqual(0.5);
    expect(estimate?.facePx).toBeGreaterThan(18);
    expect(estimate?.facePx).toBeLessThan(24);
  });

  it("measures same-candidate recognition segments as distinct source lines", () => {
    const raster = createRaster(200, 100, (setBlack) => {
      for (let glyph = 0; glyph < 4; glyph += 1) {
        fillRect(setBlack, 5 + glyph * 23, 5, 12, 20);
        fillRect(setBlack, 105 + glyph * 23, 80, 12, 12);
      }
      for (let index = 0; index < 80; index += 1) {
        fillRect(
          setBlack,
          2 + (index % 20) * 10,
          36 + Math.floor(index / 20) * 8,
          2,
          2,
        );
      }
    });
    const merged = makeItem({
      sourceText: "原文文字原文文字",
      jp: "原文文字原文文字",
      bbox: { x: 0, y: 0, w: 1000, h: 1000 },
    });
    const estimate = estimateSourceFontSizeForItem(raster, {
      ...merged,
      sourceFontLineGeometry: {
        contractVersion: "source-font-line-geometry-v1",
        source: "ocr-geometry-lock",
        lines: [
          {
            candidateId: 1,
            bbox: { x: 0, y: 0, w: 500, h: 300 },
            sourceText: "原文文字",
          },
          {
            candidateId: 1,
            bbox: { x: 500, y: 700, w: 500, h: 300 },
            sourceText: "原文文字",
          },
        ],
      },
    });

    expect(estimate?.method).toBe("raster-core-v1");
    expect(estimate?.confidence).toBeGreaterThanOrEqual(0.5);
    expect(estimate?.facePx).toBeGreaterThan(14);
    expect(estimate?.facePx).toBeLessThan(19);
  });

  it("uses one exact OCR line when the merged source glyph count is contradictory", () => {
    const raster = createRaster(100, 30, (setBlack) => {
      for (let glyph = 0; glyph < 4; glyph += 1) {
        fillRect(setBlack, 5 + glyph * 23, 5, 12, 20);
      }
    });
    const merged = makeItem({
      sourceText: "原文文字1234",
      jp: "原文文字1234",
    });
    const mergedEstimate = estimateSourceFontSizeForItem(raster, merged);
    const lineEstimate = estimateSourceFontSizeForItem(raster, {
      ...merged,
      sourceFontLineGeometry: {
        contractVersion: "source-font-line-geometry-v1",
        source: "ocr-geometry-lock",
        lines: [
          {
            candidateId: 1,
            bbox: { x: 0, y: 0, w: 1000, h: 1000 },
            sourceText: "原文文字",
          },
        ],
      },
    });

    expect(mergedEstimate?.facePx).toBeLessThan(16);
    expect(lineEstimate?.facePx).toBeGreaterThan(18);
    expect(lineEstimate?.facePx).toBeLessThan(24);
  });

  it("measures only code-authorized source-size voters", () => {
    const raster = createRaster(200, 60, (setBlack) => {
      for (let glyph = 0; glyph < 4; glyph += 1) {
        fillRect(setBlack, 5 + glyph * 23, 5, 12, 20);
        fillRect(setBlack, 105 + glyph * 23, 40, 12, 10);
      }
    });
    const estimate = estimateSourceFontSizeForItem(raster, {
      ...makeItem({
        sourceText: "原文文字注釈文字",
        jp: "原文文字注釈文字",
        bbox: { x: 0, y: 0, w: 1000, h: 1000 },
      }),
      sourceCandidateMembership: {
        contractVersion: "font-matching-ocr-candidate-membership-v2",
        source: "semantic_ocr_fixed_block_request_v6",
        bindingId: "test-membership",
        originalCandidateIds: [1, 2],
        voterCandidateIds: [1],
      },
      sourceFontLineGeometry: {
        contractVersion: "source-font-line-geometry-v1",
        source: "ocr-geometry-lock",
        lines: [
          {
            candidateId: 1,
            bbox: { x: 0, y: 0, w: 500, h: 500 },
            sourceText: "原文文字",
          },
          {
            candidateId: 2,
            bbox: { x: 500, y: 500, w: 500, h: 500 },
            sourceText: "注釈文字",
          },
        ],
      },
    });

    expect(estimate?.facePx).toBeGreaterThan(18);
    expect(estimate?.facePx).toBeLessThan(24);
  });
});

function makeItem(overrides: Partial<OverlayItem> = {}): OverlayItem {
  return {
    id: 1,
    type: "nonsolid",
    textRole: "ordinary",
    bbox: { x: 0, y: 0, w: 1000, h: 1000 },
    jp: "原文文字",
    ko: "번역문",
    sourceText: "原文文字",
    translatedText: "번역문",
    direction: "horizontal",
    angle: 0,
    confidence: 1,
    ...overrides,
  };
}

function createRaster(
  width: number,
  height: number,
  draw: (setBlack: (x: number, y: number) => void) => void,
): FontMatchingRasterPage {
  const bgra = new Uint8Array(width * height * 4).fill(255);
  draw((x, y) => {
    const offset = (y * width + x) * 4;
    bgra[offset] = 0;
    bgra[offset + 1] = 0;
    bgra[offset + 2] = 0;
    bgra[offset + 3] = 255;
  });
  return { width, height, bgra };
}

function fillRect(
  setBlack: (x: number, y: number) => void,
  left: number,
  top: number,
  width: number,
  height: number,
): void {
  for (let y = top; y < top + height; y += 1) {
    for (let x = left; x < left + width; x += 1) setBlack(x, y);
  }
}
