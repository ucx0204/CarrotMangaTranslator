import { PNG } from "pngjs";
import { assert, expect, it, vi } from "vitest";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import { composeSoundSheet } from "../src/main/pipeline/ideogramLetteringSoundSheet";
import type { LetteringGuideRenderer } from "../src/main/pipeline/ideogramLetteringTemplate";
import { layGlyph } from "../src/main/pipeline/ideogramLetteringGlyphProjection";
import {
  measureStrokeTrials,
  strokeDrawing,
} from "../src/main/pipeline/ideogramLetteringSoundContour";
import {
  directionError,
  spectrumError,
} from "../src/main/pipeline/ideogramLetteringSoundNib";
import {
  compare,
  useRuntime as stubRaster,
} from "./nativeRasterCompare.fixture";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

const size = { width: 159, height: 131 };
const projection = {
  lean: 0.077,
  tilt: -0.092,
  arc: 0.081,
  curl: 0.049,
  sx: 0.16,
  sy: 0.19,
};

function sample() {
  const sheet = new PNG({ width: 96, height: 113 });
  for (let y = 7; y < 106; y++)
    for (let x = 6; x < 89; x++) {
      const line = Math.min(x % 43, y % 33);
      sheet.data[(y * sheet.width + x) * 4 + 3] =
        line < 11 ? 255 : line === 11 ? 136 : 0;
    }
  return sheet;
}

// All four rows contain the same two strokes. Both poses have equal
// pressure, density and legibility, but they occupy opposite sides.
async function tiedFaces(profile?: Float64Array) {
  const text = "가";
  const block = { ...makeBlock(), translatedText: text };
  const renderer: LetteringGuideRenderer = {
    async render(_, dims, cells) {
      assert(cells);
      const template = new PNG(dims);
      for (const { x, y } of cells)
        for (let j = y + 16; j < y + 48; j++)
          for (const start of [x + 12, x + 24])
            for (let i = start; i < start + 6; i++)
              template.data[(i + j * dims.width) * 4 + 3] = 255;
      return {
        text,
        template: PNG.sync.read(PNG.sync.write(template, { filterType: 0 })),
      };
    },
  };
  const cell = { x: 8, y: 16, w: 54, h: 96 };
  const { layer } = await composeSoundSheet(
    {
      page: makePage(),
      block,
      item: {
        blockId: block.id,
        sourceText: block.sourceText,
        translatedText: text,
      },
      dimensions: { ...size, target: size },
      reviewed: true,
    },
    renderer,
    {
      cells: [cell],
      alternate: [{ ...cell, x: 94 }],
      arrangement: "row",
      fontFamily: "jua",
      display: (image) => image,
      hand: {
        profile,
        weight: 7,
        hollow: false,
        stem: 0,
        across: 0,
        pen: 0.02,
        swing: 0,
        energy: 0,
        narrow: 0,
        density: 0.15,
      },
    },
    text,
    sample(),
  );
  return layer.data;
}

export function verifySheetStages() {
  it("keeps the chosen glyph when a measured pen direction needs a portable histogram", async () => {
    const runtime = acquireRaster();
    assert(runtime);
    const profile = Float64Array.from({ length: 54 }, (_, i) => (i % 7) / 54);
    const ref = stubRaster({}).mockReturnValue(null);
    const expected = await tiedFaces(profile).finally(() => ref.mockRestore());
    for (const available of [true, false]) {
      const glyphProfile = vi.fn(
        available ? runtime.glyphProfile : () => undefined,
      );
      const mock = stubRaster({ ...runtime, glyphProfile });
      const actual = await tiedFaces(profile).finally(() => mock.mockRestore());
      expect(actual.equals(expected)).toBe(true);
      expect(glyphProfile).toHaveBeenCalled();
    }
  });

  it("keeps a first-place tie and skips the remaining contour counts", async () => {
    const runtime = acquireRaster();
    assert(runtime?.glyphMask && runtime.strokeCounts);
    const fallback = stubRaster({}).mockReturnValue(null);
    const portable = await tiedFaces().finally(() => fallback.mockRestore());
    const glyphMask = vi.fn(runtime.glyphMask),
      strokeCounts = vi.fn(runtime.strokeCounts);
    const native = stubRaster({ ...runtime, glyphMask, strokeCounts });
    const result = await tiedFaces().finally(() => native.mockRestore());
    expect(result.equals(portable)).toBe(true);
    expect(result[(40 * size.width + 15) * 4 + 3]).toBe(255);
    expect(result[(40 * size.width + 101) * 4 + 3]).toBe(0);
    expect(glyphMask).toHaveBeenCalledTimes(8);
    expect(strokeCounts).toHaveBeenCalledTimes(1);
  });

  it("reuses the exact winning mask for brush scores and pressure at both resolutions", () => {
    const sheet = sample();
    const from = { x: 6, y: 7, w: 83, h: 99 };
    const text = "가을";
    const profile = Float64Array.from({ length: 54 }, (_, i) => (i % 7) / 54);
    for (const scale of [1.04, 0.725]) {
      const result = compare(
        [
          "glyphMask",
          "glyphProfile",
          "strokeWidths",
          "strokeCounts",
          "setLetterAlpha",
        ],
        () => {
          const read = measureStrokeTrials(
            size.width,
            size.height,
            text,
            scale,
          );
          const layer = new PNG(size);
          const guide = {
            ...size,
            mask: new Uint8Array(size.width * size.height),
          };
          for (const x of [-2.5, 83]) {
            layGlyph(
              read ? guide : layer,
              sheet,
              from,
              false,
              {
                x,
                y: 12,
                w: 84,
                h: 106.5,
                angle: x > 0 ? -0.085 : 0.125,
              },
              projection,
            );
          }
          const trial = read?.(guide.mask);
          const drawing = strokeDrawing(layer, trial);
          const original = Buffer.from(layer.data);
          const hist = trial?.histogram();
          const angle = hist
            ? spectrumError(hist, profile)
            : directionError(layer, profile, drawing.base.broad);
          const loss = trial ? trial.loss() : drawing.loss(text, scale);
          drawing.press(1.2, scale, false);
          return {
            original,
            loss,
            angle,
            base: drawing.base,
            layer: layer.data,
          };
        },
      );
      expect(result.base.area).toBeGreaterThan(100);
      expect(result.angle).toBeGreaterThan(0);
    }
  });

  it("honours an existing opacity on overlapping cells without RGBA scratch", () => {
    const sheet = sample();
    const from = { x: 6, y: 7, w: 8, h: 99 };
    compare(["glyphMask"], () => {
      const target = {
        ...size,
        mask: new Uint8Array(size.width * size.height).fill(87),
      };
      layGlyph(target, sheet, from, true, {
        x: 29,
        y: 18,
        w: 109,
        h: 39,
        angle: Math.PI / 2,
      });
      return target.mask;
    });
  });
}
