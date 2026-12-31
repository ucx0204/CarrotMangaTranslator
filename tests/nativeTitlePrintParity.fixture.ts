import { assert, expect, it } from "vitest";
import { PNG } from "pngjs";
import { compare } from "./nativeRasterCompare.fixture";
import { raster } from "./soundPanels.fixture";
import {
  cover,
  frame,
  titleText,
  translated,
} from "./ideogramTitleBands.fixture";
import { colourTitleBands } from "../src/main/ideogramTitleBands";
import { colourTitle } from "../src/main/pipeline/ideogramLetteringColourTitle";
import {
  printColumnInk,
  type ColumnCell,
} from "../src/main/pipeline/ideogramLetteringColumnInk";
import { titleInkGradient } from "../src/main/pipeline/ideogramLetteringTitleGradient";
import {
  tryColumnShadow,
  tryModelPen,
  tryTitleCell,
  tryTitleColors,
  tryTitleLight,
  tryTitlePlate,
  tryTitleProjection,
} from "../src/main/runtimeSupport/nativeTitlePrint";

function partialMask(w: number, h: number) {
  const image = raster(w, h, -1);
  for (let i = 0; i < w * h; i++) {
    const run = (i % w) % 29;
    const value = run < 7 ? 0 : run > 21 ? 255 : (i * 113) % 256;
    image.data[4 * i + 3] = value;
  }
  return image;
}

function columns(): ColumnCell[] {
  const field = {
    nx: 12,
    ny: 8,
    values: Uint8Array.from({ length: 6 * 13 * 9 }, (_, i) => (i * 79) % 256),
  };
  const base: [number, number, number] = [155, 91, 73];
  const gradient = titleInkGradient(field, -0.1, 1.21, base);
  return [
    {
      x: 1.5,
      y: 2.125,
      w: 77.5,
      h: 87,
      glow: 0.135,
      paperEdge: true,
      ink: [10, 25, 15],
    },
    {
      x: 66.9,
      y: 22.7,
      w: 65,
      h: 93.3,
      glow: 0.08,
      angle: 0.2,
      halo: [104, 81, 240],
      ink: base,
      gradient,
    },
    {
      x: 102,
      y: 90,
      w: 39,
      h: 49,
      glow: 0,
      panel: { x: 99.8, y: 88, w: 44, h: 55 },
      ink: [165, 201, 191],
    },
  ];
}

export function verifyTitlePrint() {
  it("keeps original title masks including furigana in offset RGBA and BGRA frames", () => {
    const image = raster(frame.w + 51, frame.h + 44);
    PNG.bitblt(cover(), image, 0, 0, frame.w, frame.h, 21, 36);
    const crop = { ...frame, x: 21, y: 36 };
    for (const swap of [false, true]) {
      if (swap)
        for (let i = 0; i < image.data.length; i += 4) {
          const r = image.data[i];
          image.data[i] = image.data[i + 2];
          image.data[i + 2] = r;
        }
      const result = compare(["titleProjection"], () =>
        colourTitleBands(image, crop, titleText),
      );
      expect(result?.rows).toHaveLength(3);
    }
    const blank = raster(frame.w, frame.h, 21);
    expect(
      compare(["titleProjection"], () =>
        colourTitleBands(blank, frame, titleText),
      ),
    ).toBeUndefined();
  });

  it("matches the full colour title, label, gradient, plate and light backing at two scales", () => {
    const source = cover(),
      before = Buffer.from(source.data);
    const mask = partialMask(frame.w, frame.h),
      scaled = partialMask(719, 447);
    const result = compare(
      [
        "titleProjection",
        "titleColors",
        "titleLight",
        "titlePlate",
        "titleCell",
        "modelPen",
      ],
      () => {
        const plan = colourTitle(source, source, translated, titleText);
        assert(plan);
        return {
          ink: (plan.cells as ColumnCell[]).map((cell) => cell.ink),
          drawing: plan.display(mask).data,
          scaled: plan.display(scaled, source).data,
        };
      },
    );
    expect(result.ink.length).toBeGreaterThan(10);
    expect(source.data.equals(before)).toBe(true);
  });

  it("blends per-cell shadows in order before applying all ink to the unchanged glyphs", () => {
    const reference = raster(143, 131, 114);
    for (let k = 0; k < reference.data.length; k += 4) {
      reference.data[k] = (k * 37) % 256;
      reference.data[k + 1] = (k * 57 + 3) % 245;
    }
    for (const mask of [partialMask(143, 131), partialMask(155, 165)]) {
      const old = Buffer.from(mask.data);
      const [plain, fitted] = compare(
        ["titleCell", "columnShadow", "modelPen"],
        () =>
          [undefined, reference].map(
            (source) => printColumnInk(mask, columns(), source).data,
          ),
      );
      expect(fitted.equals(plain)).toBe(false);
      expect(mask.data.equals(old)).toBe(true);
    }
  });

  it("falls back on custom paint, short colour fields and invalid layers without partial writes", () => {
    const src = cover(),
      other = partialMask(132, 163);
    const ink = new Uint8Array(frame.w * frame.h);
    const tiny = raster(3, 2);
    const before = Buffer.from(src.data);
    const cell = columns()[0];
    expect(tryTitleProjection(src, { ...frame, x: 0.3 })).toBeUndefined();
    expect(tryTitleProjection(src, { ...frame, x: -1 })).toBeUndefined();
    expect(tryTitleProjection(src, { ...frame, y: 65536 })).toBeUndefined();
    expect(tryTitleProjection(src, { ...frame, w: 5000 })).toBeUndefined();
    expect(tryTitleProjection(src, { ...frame, x: 10 })).toBeUndefined();
    expect(
      tryTitleColors(src, frame, ink, { ...frame, w: 0, plate: false }),
    ).toBeUndefined();
    expect(
      tryTitleColors(src, frame, ink.subarray(8), { ...frame, plate: false }),
    ).toBeUndefined();
    expect(
      tryTitleColors(tiny, frame, ink, { ...frame, plate: false }),
    ).toBeUndefined();
    expect(
      tryTitleLight(src, ink, new Float32Array(2), new Float32Array(2)),
    ).toBe(false);
    expect(tryTitlePlate(src, { ...frame, x: 2 }, cell.ink, [1, 2, 3])).toBe(
      false,
    );
    expect(tryModelPen(tiny, cell, src)).toBeUndefined();
    expect(tryModelPen(src, cell, tiny)).toBeUndefined();
    expect(tryModelPen(src, { ...cell, w: 0 }, src)).toBeUndefined();
    expect(tryColumnShadow(src, cell, other, 2)).toBe(false);
    expect(tryColumnShadow(src, cell, src, 2)).toBe(false);
    expect(tryTitleCell(src, cell, other, 1, 0)).toBe(false);
    expect(
      tryTitleCell(
        src,
        { ...cell, gradient: () => new Float64Array(3) },
        src,
        1,
        0,
      ),
    ).toBe(false);
    const bad = titleInkGradient({ nx: 2, ny: 3, values: ink }, 0, 1, cell.ink);
    expect(tryTitleCell(src, { ...cell, gradient: bad }, cover(), 1, 0)).toBe(
      false,
    );
    expect(src.data.equals(before)).toBe(true);
  });
}
