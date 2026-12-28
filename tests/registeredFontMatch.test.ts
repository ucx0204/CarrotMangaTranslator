import { afterEach, describe, expect, it, vi } from "vitest";
import { editorialFontFaces } from "../src/shared/automaticFontChoices";
import {
  createBlockFontCatalog,
  DEFAULT_BLOCK_FONT_CATALOG,
} from "../src/renderer/src/lib/fonts";
import { measureRegisteredFontMatch } from "../src/renderer/src/lib/registeredFontMatch";

const id = "7432f752-8615-4708-a3d6-57bbcb05bdda";
const [font] = createBlockFontCatalog(
  [{ id, label: "Sample", family: "MGTUser-Sample", fileName: `${id}.ttf` }],
  DEFAULT_BLOCK_FONT_CATALOG.preferences,
).customOptions;
const primary = '400 40px "MGTUser-Sample"';
const canvas = { getContext: vi.fn() };

// The renderer caches its canvas. Give each test fresh pixels and let the
// actual probe place each glyph and reduce its alpha samples into tiles.
function probeCanvas(ink: (css: string, char: string) => number) {
  const load = vi.fn(async (_css: string, _text: string) => [{} as FontFace]);
  vi.stubGlobal("document", { fonts: { load }, createElement: () => canvas });
  const data = new Uint8ClampedArray(280 * 112 * 4);
  const context = {
    font: "",
    save: vi.fn(),
    restore: vi.fn(),
    clearRect: vi.fn(() => data.fill(0)),
    measureText: () => ({
      actualBoundingBoxLeft: 2,
      actualBoundingBoxRight: 38,
      actualBoundingBoxAscent: 32,
      actualBoundingBoxDescent: 8,
    }),
    fillText: vi.fn((char: string, x: number, y: number) => {
      data[4 * (y * 280 + x) + 3] = ink(context.font, char);
    }),
    getImageData: vi.fn(() => ({ data })),
  };
  canvas.getContext.mockReturnValue(context);
  return { load, context };
}

afterEach(() => {
  canvas.getContext.mockReset();
  vi.unstubAllGlobals();
});

describe("registered Hangul font measurement", () => {
  it("skips failed faces, centers each glyph and stops at the first exact weight", async () => {
    const { load, context } = probeCanvas((css) => {
      if (css.startsWith(primary)) return 120;
      if (css.startsWith('700 40px "MGT Nanum Gothic"')) return 120;
      return 100;
    });
    load.mockImplementation(async (css) => {
      if (css.includes("MGT Mongtori")) throw new Error("Font failed to load");
      return [{} as FontFace];
    });
    await expect(measureRegisteredFontMatch(font)).resolves.toEqual({
      id,
      reference: "nanum-gothic",
      weight: 700,
      distance: 0,
    });
    expect(load).toHaveBeenNthCalledWith(1, primary, "가나한글봄눈말힘빛꿈");
    expect(load).toHaveBeenLastCalledWith(
      expect.stringContaining('700 40px "MGT Nanum Gothic"'),
      "가나한글봄눈말힘빛꿈",
    );
    expect(context.fillText).toHaveBeenNthCalledWith(1, "가", 10, 40);
    expect(context.fillText).toHaveBeenNthCalledWith(10, "꿈", 234, 96);
    expect(context.restore.mock.calls).toHaveLength(
      context.save.mock.calls.length,
    );
  });

  it("rejects an undeclared registration before drawing any fallback", async () => {
    const { load, context } = probeCanvas(() => 100);
    load.mockResolvedValueOnce([]);
    await expect(measureRegisteredFontMatch(font)).resolves.toBeUndefined();
    expect(context.fillText).not.toHaveBeenCalled();
  });

  it("does not trust a Hangul probe if a fallback failed to load", async () => {
    const { load, context } = probeCanvas(() => 100);
    load.mockImplementation(async (css) =>
      css.includes("MGT Nanum Myeongjo") ? [] : [{} as FontFace],
    );
    await expect(measureRegisteredFontMatch(font)).resolves.toBeUndefined();
    expect(context.fillText).not.toHaveBeenCalled();
  });

  it.each([
    ["nanum-gothic", '700 40px "MGT Nanum Gothic"', true],
    ["dohyeon", '400 40px "MGT Dohyeon"', undefined],
  ] as const)(
    "checks stroke direction in an equal-ink %s match",
    async (reference, css, limit) => {
      const { context } = probeCanvas(() => 0);
      const { data } = context.getImageData();
      context.fillText.mockImplementation((_char, x, y) => {
        const source = context.font.startsWith(primary);
        // Four pixels in the same tile. A horizontal and a vertical stroke
        // have equal mass but very different directional edge counts.
        const alpha = source || context.font.startsWith(css) ? 150 : 20;
        for (let i = 0; i < 4; i++) {
          const offset = source ? i : i * 280;
          data[4 * (y * 280 + x + offset) + 3] = alpha;
        }
      });
      const match = await measureRegisteredFontMatch(font);
      expect(match).toMatchObject({ reference, distance: 0 });
      expect(match?.emphasisOnly).toBe(limit);
    },
  );

  it("rejects even one Hangul glyph drawn by the fallback family", async () => {
    const { load } = probeCanvas((css, char) =>
      char === "꿈" && css.includes("MGT Nanum Myeongjo") ? 110 : 100,
    );
    await expect(measureRegisteredFontMatch(font)).resolves.toBeUndefined();
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("rejects an empty mapped glyph even when both fallback probes look identical", async () => {
    const { load } = probeCanvas((_css, char) => (char === "꿈" ? 0 : 100));
    await expect(measureRegisteredFontMatch(font)).resolves.toBeUndefined();
    expect(load).toHaveBeenCalledTimes(3);
  });

  it.each([true, false])(
    "keeps a secondary emphasis face only between two measured widths (%s)",
    async (between) => {
      const { context } = probeCanvas(() => 0);
      const { data } = context.getImageData();
      context.fillText.mockImplementation((_char, x, y) => {
        const draw = (w: number, h: number, alpha: number) => {
          for (let i = 0; i < w; i++)
            for (let j = 0; j < h; j++)
              data[4 * ((y + j) * 280 + x + i) + 3] = alpha;
        };
        if (context.font.startsWith(primary)) return draw(4, 2, 100);
        if (context.font.startsWith('700 40px "MGT Nanum Gothic"'))
          return draw(1, 4, 190);
        if (context.font.startsWith('800 40px "MGT Nanum Gothic"'))
          return between ? draw(3, 3, 80) : draw(3, 1, 240);
      });
      const match = await measureRegisteredFontMatch(font);
      expect(match).toMatchObject({
        reference: "nanum-gothic",
        weight: 700,
        emphasisOnly: true,
      });
      if (between)
        expect(match?.emphasisAlternative).toMatchObject({
          reference: "nanum-gothic",
          weight: 800,
        });
      else expect(match?.emphasisAlternative).toBeUndefined();
    },
  );

  it("keeps the closest non-exact weight across the complete reference palette", async () => {
    const { load } = probeCanvas((css) => {
      if (css.startsWith(primary)) return 100;
      if (css.startsWith('400 40px "MGT Nanum Myeongjo"')) return 105;
      return 120;
    });
    await expect(measureRegisteredFontMatch(font)).resolves.toEqual({
      id,
      reference: "nanum-myeongjo",
      weight: 400,
      distance: 5 ** 2 / (100 ** 2 + 105 ** 2),
    });
    expect(load).toHaveBeenCalledTimes(3 + editorialFontFaces.length);
  });

  it("rejects a large contrast change even if every stroke is aligned", async () => {
    probeCanvas((css) => (css.startsWith(primary) ? 100 : 151));
    await expect(measureRegisteredFontMatch(font)).resolves.toBeUndefined();
  });

  it("clears and restores the shared canvas after a read failure", async () => {
    const { context } = probeCanvas(() => 100);
    context.getImageData.mockImplementationOnce(() => {
      throw new Error("Canvas unavailable");
    });
    await expect(measureRegisteredFontMatch(font)).rejects.toThrow(
      "Canvas unavailable",
    );
    expect(context.clearRect).toHaveBeenCalledTimes(2);
    expect(context.restore).toHaveBeenCalledOnce();
  });
});
