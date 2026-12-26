/** @vitest-environment jsdom */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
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
