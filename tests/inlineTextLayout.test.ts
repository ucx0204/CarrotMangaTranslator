/** @vitest-environment jsdom */
import {
  assert,
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { fitLineInk } from "../src/renderer/src/lib/blockTextMeasurement";
import { resolveBlockTextLayout } from "../src/renderer/src/lib/overlayLayout";
import { DEFAULT_BLOCK_FONT_CATALOG } from "../src/renderer/src/lib/fonts";
import { makeBlock } from "./helpers/workspacePointerFixtures";

import { resolveBubbleWrappedText } from "../src/renderer/src/lib/bubbleBlockTextLayout";
import { createTextRunStyleResolver } from "../src/renderer/src/lib/textStyleRunResolution";

import * as inlineSlots from "../src/renderer/src/lib/inlineBubbleLineSlots";

const original = HTMLCanvasElement.prototype.getContext;
beforeAll(() =>
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({ font: "", measureText: () => ({ width: 10 }) }),
  }),
);
afterAll(() =>
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: original,
  }),
);
const size = { width: 1000, height: 1000 };
describe("glyph overhang at fixed line edges", () => {
  const context = {
    font: "",
    measureText: (text: string) => ({
      width: 10 * text.length,
      actualBoundingBoxLeft: 2,
      actualBoundingBoxRight: 10 * text.length + 3,
    }),
  };
  const layout = (patch: Parameters<typeof makeBlock>[1], bubble = false) => {
    const block = makeBlock(bubble, {
      translatedText: "가나",
      fontSizePx: 20,
      fontSizeIntent: "manual",
      autoFitText: false,
      ...patch,
    });
    return resolveBlockTextLayout(
      block,
      block.translatedText,
      size,
      size,
      DEFAULT_BLOCK_FONT_CATALOG,
    );
  };
  function useContext(value: typeof context) {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(
      value as CanvasRenderingContext2D,
    );
  }
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext");
    useContext(context);
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["left", 2],
    ["center", undefined],
    ["right", -3],
  ] as const)(
    "uses only the spare width needed for %s alignment",
    (textAlign, offset) => {
      for (const bubble of [false, true]) {
        const result = layout({ textAlign }, bubble);
        const line = result.lines?.[0];
        expect(Boolean(line?.slot)).toBe(bubble);
        expect(line?.inkOffsetPx).toBe(offset);
        expect(line?.width).toBe(20);
        expect(result.overflow).toBe(false);
      }
    },
  );
  it("reports an impossible fixed fit even when the advances fit exactly", () => {
    const result = layout({
      textAlign: "left",
      bbox: { x: 0, y: 0, w: 20, h: 100 },
    });
    expect(result.fontSizePx).toBe(20);
    expect(result.lines).toHaveLength(1);
    expect(result.overflow).toBe(true);
  });
  it("respects the width scale on the last styled run", () => {
    const result = layout({
      textAlign: "right",
      translatedText: "가[width=1.5]나[/width]",
    });
    expect(result.lines?.[0].inkOffsetPx).toBe(-5);
  });
  it("uses the cell origin for upright text rather than the line advance", () => {
    vi.spyOn(context, "measureText").mockReturnValue({
      width: 20,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: 21,
    });
    const result = layout({
      renderDirection: "vertical",
      bbox: { x: 0, y: 0, w: 24, h: 150 },
    });
    expect(result.lines?.[0].inkOffsetPx).toBe(-1);
    expect(result.overflow).toBe(false);
  });
  it("includes narrow and blank runs in the advance but only visible ink in the limits", () => {
    vi.spyOn(context, "measureText").mockImplementation((text) =>
      text === "." || text === " "
        ? {
            width: 1,
            actualBoundingBoxLeft: 0,
            actualBoundingBoxRight: text === "." ? 1 : 0,
          }
        : { width: 10, actualBoundingBoxLeft: 4, actualBoundingBoxRight: 15 },
    );
    for (const bubble of [false, true]) {
      for (const prefix of [".", " "])
        expect(
          layout(
            { translatedText: prefix + "**가**", textAlign: "left" },
            bubble,
          ).lines?.[0].inkOffsetPx,
        ).toBe(3);
      expect(
        layout({ translatedText: "**가** ", textAlign: "right" }, bubble)
          .lines?.[0].inkOffsetPx,
      ).toBe(-4);
    }
  });
  it("accounts for trailing tracking and per-glyph scale in right alignment", () => {
    for (const bubble of [false, true]) {
      expect(
        layout(
          {
            translatedText: "가**나**",
            letterSpacing: -0.1,
            textAlign: "right",
          },
          bubble,
        ).lines?.[0].inkOffsetPx,
      ).toBe(-5);
      expect(
        layout(
          {
            translatedText: "가[letter-spacing=0.2]나[/letter-spacing]",
            textAlign: "right",
          },
          bubble,
        ).lines?.[0].inkOffsetPx,
      ).toBeUndefined();
      expect(
        layout(
          {
            translatedText: "[width=1.5]가나[/width]",
            letterSpacing: -0.1,
            textAlign: "right",
          },
          bubble,
        ).lines?.[0].inkOffsetPx,
      ).toBe(-7);
    }
  });
  it("leaves cached slots untouched on partial failure and clears stale offsets on reuse", () => {
    const block = makeBlock(true, { textAlign: "left" });
    const first = layout({ textAlign: "left" }, true).lines?.[0];
    assert(first?.slot);
    const clean = { ...first, inkOffsetPx: undefined };
    const narrow = { ...clean, slot: { ...first.slot, availableWidth: 20 } };
    const lines = [clean, narrow];
    const originalLines = structuredClone(lines);
    expect(fitLineInk(lines, block, 20, 200)).toBeNull();
    expect(lines).toEqual(originalLines);
    const centered = fitLineInk(
      [first],
      { ...block, textAlign: "center" },
      20,
      200,
    );
    expect(centered?.[0].inkOffsetPx).toBeUndefined();
    expect(first.inkOffsetPx).toBe(2);
  });
  it("wraps and probes a fixed non-bubble line only once", () => {
    const measureText = vi.fn(context.measureText);
    const getImageData = vi.fn(() => ({ data: new Uint8ClampedArray(64) }));
    const raster = {
      ...context,
      measureText,
      getImageData,
      clearRect: vi.fn(),
      fillText: vi.fn(),
    };
    useContext(raster);
    expect(layout({ textAlign: "left" }).overflow).toBe(false);
    expect(measureText.mock.calls.map(([text]) => text)).toEqual([
      "가",
      "나",
      "가나",
    ]);
    expect(getImageData).toHaveBeenCalledTimes(1);
  });
  it.each([0.8, 1.2])(
    "uses unscaled slot and column coordinates at %s width",
    (fontWidthScale) => {
      for (const bubble of [false, true]) {
        const plain = layout({ textAlign: "left", fontWidthScale }, bubble);
        expect(plain.lines?.[0].inkOffsetPx).toBe(
          Math.ceil(2 + 1 / fontWidthScale),
        );
        const block = makeBlock(bubble, {
          renderDirection: "vertical",
          lineHeight: 1.25,
          fontWidthScale,
        });
        const line = plain.lines?.[0];
        assert(line);
        const column = {
          ...line,
          slot: line.slot && { ...line.slot, blockOffsetPx: 0 },
          runs: [{ ...line.runs[0], renderedFontSizePx: 40 }],
        };
        vi.spyOn(context, "measureText").mockReturnValue({
          width: 40,
          actualBoundingBoxLeft: 0,
          actualBoundingBoxRight: 41,
        });
        expect(
          fitLineInk([column], block, 20, 50 * fontWidthScale)?.[0].inkOffsetPx,
        ).toBe(-Math.ceil(1 + 1 / fontWidthScale));
        vi.mocked(context.measureText).mockRestore();
      }
    },
  );
  it("centers vertical line boxes including incoming leading", () => {
    const block = makeBlock(false, {
      renderDirection: "vertical",
      lineHeight: 1.25,
    });
    const source = layout({}).lines?.[0];
    assert(source);
    const first = { ...source, lineBoxHeightPx: 30 };
    const lines = [first, { ...first, leadingOffsetPx: 10 }];
    vi.spyOn(context, "measureText").mockReturnValue({
      width: 20,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: 21,
    });
    expect(
      fitLineInk(lines, block, 20, 70)?.map((line) => line.inkOffsetPx),
    ).toEqual([-1, undefined]);
    expect(fitLineInk(lines, block, 20, 69)).toBeNull();
  });
  it.each([
    [7.5, 128, 1],
    [8, 128, 0],
    [8.1, 128, 0],
    [7.5, 129, 0],
  ])(
    "bounds the edge probe at %spx overhang and %spx size",
    (left, fontSizePx, calls) => {
      const data = new Uint8ClampedArray(64);
      data[3] = 1;
      const getImageData = vi.fn(() => ({ data }));
      const raster = {
        ...context,
        getImageData,
        clearRect: vi.fn(),
        fillText: vi.fn(),
        measureText: () => ({
          width: 10,
          actualBoundingBoxLeft: left,
          actualBoundingBoxRight: 10,
        }),
      };
      useContext(raster);
      const line = layout({
        textAlign: "left",
        translatedText: "가",
        fontSizePx,
        bbox: { x: 0, y: 0, w: 300, h: 300 },
      }).lines?.[0];
      expect(line?.inkOffsetPx).toBe(Math.ceil(left));
      expect(getImageData).toHaveBeenCalledTimes(calls);
    },
  );
  it("does not grant eight spare pixels for a blank edge probe", () => {
    const raster = {
      ...context,
      clearRect: vi.fn(),
      fillText: vi.fn(),
      getImageData: () => ({ data: new Uint8ClampedArray(64) }),
      measureText: (text: string) => ({
        width: 10,
        actualBoundingBoxLeft: text === "가" ? 8 : 0,
        actualBoundingBoxRight: 9,
      }),
    };
    useContext(raster);
    expect(
      layout({
        translatedText: "가**나**",
        textAlign: "left",
        bbox: { x: 0, y: 0, w: 21, h: 100 },
      }).overflow,
    ).toBe(true);
  });
  it.each(["manual", "source-match"] as const)(
    "keeps a failed %s bubble plan marked as overflowing",
    (fontSizeIntent) => {
      const block = makeBlock(true, { fontSizeIntent, textAlign: "left" });
      const result = resolveBubbleWrappedText(
        block,
        "가",
        20,
        10,
        50,
        DEFAULT_BLOCK_FONT_CATALOG,
      );
      expect(result?.consumedAll).toBe(true);
      expect(result?.fits).toBe(false);
    },
  );
  it("considers another generated bubble wrap before reducing size", () => {
    const block = makeBlock(true, {
      fontSizeIntent: "source-match",
      textAlign: "left",
      wordBreak: "break-all",
    });
    const result = resolveBubbleWrappedText(
      block,
      "가나",
      20,
      20,
      100,
      DEFAULT_BLOCK_FONT_CATALOG,
    );
    expect(result?.lines.map((line) => line.runs[0].text)).toEqual([
      "가",
      "나",
    ]);
    expect(result?.fits).toBe(true);
  });
  it("retries a different break in the same two slots when the ranked split overhangs", () => {
    vi.spyOn(context, "measureText").mockImplementation((text) => ({
      width: text.length * 10,
      actualBoundingBoxLeft: text === "나다" ? 4 : 0,
      actualBoundingBoxRight: text.length * 10,
    }));
    const block = makeBlock(true, {
      fontSizeIntent: "source-match",
      textAlign: "left",
      wordBreak: "break-all",
      lineHeight: 1.25,
    });
    const result = resolveBubbleWrappedText(
      block,
      "가나다",
      20,
      21,
      50,
      DEFAULT_BLOCK_FONT_CATALOG,
    );
    expect(result?.lines.map((line) => line.runs[0].text)).toEqual([
      "가나",
      "다",
    ]);
    expect(result?.fits).toBe(true);
  });
  it("reserves the advance but no ink for scaled vertical spaces", () => {
    vi.spyOn(context, "measureText").mockImplementation((text) => ({
      width: 20,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: text === "　" ? 0 : 20,
    }));
    for (const bubble of [false, true]) {
      const result = layout(
        {
          renderDirection: "vertical",
          translatedText: "가[width=2]　[/width]나",
          lineHeight: 1.25,
          bbox: { x: 0, y: 0, w: 25, h: 140 },
        },
        bubble,
      );
      expect(result.overflow).toBe(false);
      expect(result.lines?.[0].inkOffsetPx).toBeUndefined();
    }
  });
  it("rejects a vertical glyph wider than the complete column after inline scaling", () => {
    vi.spyOn(context, "measureText").mockReturnValue({
      width: 20,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: 20,
    });
    const result = layout({
      renderDirection: "vertical",
      translatedText: "[width=1.5]가[/width]",
      bbox: { x: 0, y: 0, w: 25, h: 140 },
    });
    expect(result.overflow).toBe(true);
  });
  it.each(["——", "…", "⋯", "‥", "~", "〜", "～", "∼"])(
    "measures vertical SVG %s independently of the source glyph",
    (glyph) => {
      vi.spyOn(context, "measureText").mockReturnValue({
        width: 40,
        actualBoundingBoxLeft: 1,
        actualBoundingBoxRight: 42,
      });
      const result = layout({
        renderDirection: "vertical",
        translatedText: glyph,
        bbox: { x: 0, y: 0, w: 25, h: 140 },
      });
      expect(result.overflow).toBe(false);
    },
  );
  it("does not reserve a transparent fringe reported by fractional metrics", () => {
    const data = new Uint8ClampedArray(16 * 4);
    const getImageData = vi.fn(() => ({ data }));
    const raster = {
      ...context,
      clearRect: vi.fn(),
      fillText: vi.fn(),
      getImageData,
    };
    useContext(raster);
    const result = layout({ textAlign: "left" });
    expect(getImageData).toHaveBeenCalled();
    expect(result.lines?.[0].inkOffsetPx).toBeUndefined();
    data[6 * 4 + 3] = 1;
    expect(layout({ textAlign: "left" }).lines?.[0].inkOffsetPx).toBe(2);
    data[10 * 4 + 3] = 1;
    expect(layout({ textAlign: "right" }).lines?.[0].inkOffsetPx).toBe(-3);
  });
});

describe("canonical inline spacing layout", () => {
  it("fails closed if reflow never settles instead of hanging the editor", () => {
    let calls = 0;
    const unstableGeometry = vi
      .spyOn(inlineSlots, "resolveInlineBubbleSlots")
      .mockImplementation((_lines, slots) =>
        slots.map((slot) => ({
          ...slot,
          blockOffsetPx: slot.blockOffsetPx + (++calls % 2 ? 1 : 2),
        })),
      );
    try {
      const block = makeBlock(true, {
        translatedText: "[line-height=2]a[/line-height]",
        fontSizePx: 10,
        autoFitText: false,
        fontSizeIntent: "manual",
      });
      expect(
        resolveBubbleWrappedText(
          block,
          block.translatedText,
          10,
          100,
          30,
          DEFAULT_BLOCK_FONT_CATALOG,
        ),
      ).toBeNull();
      expect(calls).toBeGreaterThan(1);
      expect(calls).toBeLessThan(100);
    } finally {
      unstableGeometry.mockRestore();
    }
  });

  it("rejects partial leading that moves lines outside the permitted shape", () => {
    const block = makeBlock(true, {
      translatedText: "a\n[line-height=4]b[/line-height]\nc",
      fontSizePx: 10,
      lineHeight: 1,
      autoFitText: false,
      fontSizeIntent: "manual",
    });
    expect(
      resolveBubbleWrappedText(
        block,
        block.translatedText,
        10,
        100,
        30,
        DEFAULT_BLOCK_FONT_CATALOG,
      ),
    ).toBeNull();
  });
  it("resolves inherited font metrics separately from inline tracking and opacity", () => {
    const resolver = createTextRunStyleResolver(
      makeBlock(false, {
        fontSizePx: 0,
        textOpacity: 0.5,
      }),
      10,
      DEFAULT_BLOCK_FONT_CATALOG,
    );
    expect(
      resolver({
        text: "a",
        bold: false,
        italic: false,
        letterSpacing: 0.25,
        opacity: 0.7,
      }),
    ).toMatchObject({
      fontSizePx: 10,
      letterSpacingEm: 0.25,
      opacity: 0.7,
    });
    expect(resolver({ text: "b", bold: false, italic: false })).toMatchObject({
      fontSizePx: 10,
      opacity: 0.5,
    });
    expect(
      resolver({ text: "b", bold: false, italic: false }).letterSpacingEm,
    ).toBeUndefined();
  });

  it.each(["horizontal", "vertical"] as const)(
    "keeps the three-line example's second gap in %s",
    (direction) => {
      const block = makeBlock(false, {
        renderDirection: direction,
        translatedText:
          "그래도 난..\n[line-height=2]널 믿을 수[/line-height]\n있잖아?",
        fontSizePx: 10,
        lineHeight: 1.2,
        autoFitText: false,
        fontSizeIntent: "manual",
        bbox: { x: 0, y: 0, w: 200, h: 200 },
        wordBreak: "break-all",
      });
      const result = resolveBlockTextLayout(
        block,
        block.translatedText,
        size,
        size,
        DEFAULT_BLOCK_FONT_CATALOG,
      );
      expect(result.lines?.map((line) => line.leadingOffsetPx)).toEqual([
        0, 8, 0,
      ]);
      expect(
        result.lines?.map((line) => line.runs.map((run) => run.text).join("")),
      ).toEqual(["그래도 난..", "널 믿을 수", "있잖아?"]);
    },
  );
  it.each(["horizontal", "vertical"] as const)(
    "uses measured variable slots in a %s shape",
    (direction) => {
      const block = makeBlock(true, {
        renderDirection: direction,
        translatedText: "가\n[line-height=2]나[/line-height]\n다",
        fontSizePx: 10,
        lineHeight: 1.2,
        autoFitText: false,
        fontSizeIntent: "manual",
        renderBbox: { x: 0, y: 0, w: 200, h: 200 },
      });
      if (!block.bubbleLayout) throw new Error("Missing fixture shape");
      block.bubbleLayout.direction = direction;
      const result = resolveBlockTextLayout(
        block,
        block.translatedText,
        size,
        size,
        DEFAULT_BLOCK_FONT_CATALOG,
      );
      const offsets = result.lines?.map((line) => line.slot?.blockOffsetPx);
      expect(offsets).toHaveLength(3);
      if (!offsets || offsets.some((value) => value === undefined))
        throw new Error("Expected actual shape slots");
      expect(Math.abs(Number(offsets[1]) - Number(offsets[0]))).toBeCloseTo(20);
      expect(Math.abs(Number(offsets[2]) - Number(offsets[1]))).toBeCloseTo(12);
    },
  );
});
