import { PNG } from "pngjs";
import { it, expect } from "vitest";
import {
  compare,
  width,
  height,
  n,
  word,
  frame,
} from "./nativeRasterCompare.fixture";
import { visitLetteringCounters } from "../src/main/pipeline/ideogramLetteringStroke";
import {
  glyphBoxes,
  layGlyph,
} from "../src/main/pipeline/ideogramLetteringGlyphProjection";
import {
  flattenTransparency,
  restoreContrast,
  restoreSmallInk,
} from "../src/main/pipeline/ideogramLetteringLayerContrast";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";

export function verifyGlyphStages() {
  it("walks counters in sampling order, including combs and one-pixel islands", () => {
    for (const columns of [1, 2, 3, 31, 256, 509]) {
      const length = Math.ceil(n / columns) * columns;
      compare(["letterCounters"], () => {
        const scratch = new Uint32Array(length + 5);
        const cases = [
          (i: number) => (i % columns) % 2 === 0 && i >= columns,
          (i: number) => ((i % columns) + Math.floor(i / columns)) % 2 === 0,
          (i: number) => Math.imul(i, 1123417317) % 29 > 0,
          (i: number) =>
            i % columns === 1 ||
            i % columns === columns - 2 ||
            i < columns * 2 ||
            i >= length - 2 * columns,
        ];
        return cases.map((isInk) => {
          const mask = Uint8Array.from({ length }, (_, i) =>
            isInk(i) ? (i % 3 ? 255 : 64) : 0,
          );
          const groups: number[] = [];
          visitLetteringCounters(
            mask,
            columns,
            (q, n) => {
              groups.push(n);
              for (let i = 0; i < n; i++) {
                groups.push(q[i]);
                mask[q[i]] = 249;
              }
            },
            scratch,
          );
          return { groups, mask };
        });
      });
    }
  });

  it("keeps subpixel placements, rotations, punctuation, bends and opacity exactly", () => {
    compare(["glyphBounds", "placeGlyph"], () => {
      const sheet = new PNG({ width, height }),
        target = new PNG({ width: 119, height: 158 });
      for (let y = 30; y < 80; y++)
        for (let x = 28; x < 85; x++)
          sheet.data[(y * width + x) * 4 + 3] = (y + x * 7) % 256;
      const [from] = glyphBoxes(sheet, [{ ...frame, glyph: "톡" }]);
      const layers = [];
      const bend = {
        lean: 0.2,
        tilt: -0.28,
        arc: 0.217,
        curl: -0.345,
        sx: 0.3,
        sy: 0.47,
      };
      for (const angle of [0, Math.PI / 2, -Math.PI / 6, 1.57, 6]) {
        layGlyph(
          target,
          sheet,
          from,
          false,
          { ...word, x: -12.125, w: 112.75, angle },
          angle === 0 ? undefined : bend,
        );
        layGlyph(target, sheet, { ...from, w: 12 }, true, {
          ...word,
          y: 81.45,
          angle,
        });
        layers.push(Buffer.from(target.data));
      }
      return { from, layers };
    });
    const stage = acquireRaster()?.placeGlyph;
    const dst = new Uint8Array(n * 4).fill(17);
    expect(
      stage?.(
        width,
        new Uint8Array(dst.length),
        Float64Array.of(width, 0, 0, 5, 5, 7, 8, 2, 2, 0, NaN),
        dst,
      ),
    ).toBeUndefined();
    expect(dst.every((x) => x === 17)).toBe(true);
  });

  it("preserves transparent colours, faint keylines, and the tiny monochrome print test", () => {
    compare(["flattenReference", "letterContrast", "tinyStrokes"], () => {
      const image = new PNG({ width, height });
      for (let i = 0; i < n; i++) {
        const v = 120 + (i % 103);
        image.data.set([v, v, v, i % 256], 4 * i);
      }
      restoreContrast(image);
      const first = Buffer.from(image.data);
      restoreSmallInk(image, 0.43);
      const enhanced = Buffer.from(image.data);
      image.data[0] = 1;
      restoreSmallInk(image, 0.88);
      flattenTransparency(image);
      return { first, enhanced, output: image.data };
    });
  });
}
