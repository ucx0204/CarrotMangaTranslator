import { assert, expect, it } from "vitest";
import { compare } from "./nativeRasterCompare.fixture";
import { box, raster } from "./soundPanels.fixture";
import { cover, titleText, translated } from "./ideogramTitleBands.fixture";
import { colourTitle } from "../src/main/pipeline/ideogramLetteringColourTitle";
import {
  spread,
  intact,
  easeTitleWeight,
} from "../src/main/pipeline/ideogramLetteringWeight";
import {
  tryEaseWeight,
  tryTitleIntegrity,
  tryTitleSpread,
  tryTitleCrossbars,
} from "../src/main/runtimeSupport/nativeTitlePressure";

const width = 140;
const area = { x: 10, y: 10, w: 120, h: 100 };

function bars() {
  const mask = new Uint8Array(width * 120);
  for (let y = 10; y < 110; y++)
    for (let x = 14; x < 130; x += 20)
      mask.fill(255, y * width + x, y * width + x + 12);
  return mask;
}

export function verifyTitlePressure() {
  it("preserves partial endpoint coverage and the split between two title pens", () => {
    const mask = Uint8Array.from(
      { length: 73 * 83 },
      (_, i) => (51 * i + 3 * (i >> 6)) % 256,
    );
    const before = mask.slice();
    const result = compare(["titleSpread"], () => [
      spread(mask, 73, [0.25, 2.51], 32.7, false),
      spread(mask, 73, [0.75, 1.25], 51.1, false, 1),
      spread(mask, 73, [0.35, 2], 49.2, true),
      spread(mask, 73, [1.3, 0], 15, true, 73),
    ]);
    expect(result[0].some((v, i) => v < mask[i])).toBe(true);
    expect(result[2].some((v, i) => v > mask[i])).toBe(true);
    expect(mask).toEqual(before);
  });

  it("vetoes lost counters independently at all three opacity thresholds", () => {
    const mask = bars();
    const scratch = new Uint8Array(mask.length * 4);
    const result = compare(["titleIntegrity"], () =>
      [89, 90, 127, 128, 179, 180].map((a) => {
        const next = mask.slice();
        for (let y = 52; y < 66; y++)
          next.fill(a, y * width + 18, y * width + 22);
        return intact(mask, next, width, scratch);
      }),
    );
    expect(result).toEqual([false, false, false, false, false, true]);
  });

  it("measures the pen before thinning and leaves rejected strokes unchanged", () => {
    const heavy = bars();
    const before = heavy.slice();
    const { mask, stroke, refused } = compare(["easeWeight"], () => {
      const mask = heavy.slice();
      const rejected = easeTitleWeight(mask, width, area, 25);
      const refused = mask.slice();
      const stroke = easeTitleWeight(mask, width, area);
      return { mask, stroke, rejected, refused };
    });
    expect(stroke).toBeGreaterThan(10);
    expect(mask.some((v, i) => v < heavy[i])).toBe(true);
    expect(refused).toEqual(before);
    expect(heavy).toEqual(before);
  });

  it("clips crossbar pressure to each cell and preserves a thin detached stroke", () => {
    const src = cover();
    const data = compare(["titleCrossbars"], () => {
      const plan = colourTitle(src, src, translated, titleText);
      assert(plan?.shape);
      const boxes = plan.cells.map((_, i) => ({
        x: 9 + i * 85,
        y: 8,
        w: 70,
        h: 115,
      }));
      const sheet = raster(boxes.length * 85, 135, -1);
      for (const { x, y } of boxes) {
        box(sheet, x + 9, y, 13, 115);
        box(sheet, x, y + 28, 68, 12);
      }
      box(sheet, boxes[7].x + 40, 101, 21, 1);
      const original = Buffer.from(sheet.data);
      plan.shape(sheet, boxes);
      return {
        changed: !sheet.data.equals(original),
        dot: sheet.data[(101 * sheet.width + boxes[7].x + 49) * 4 + 3],
        pixels: sheet.data,
      };
    });
    expect(data.changed).toBe(true);
    expect(data.dot).toBe(255);
  });

  it("declines invalid grids, Buffer slices and unsupported axes before changing inputs", () => {
    const mask = bars();
    const original = mask.slice();
    const sheet = raster(132, 148);
    const pixels = Buffer.from(sheet.data);
    expect(tryTitleCrossbars(sheet, { ...area, x: 10.5 }, 1, 0.5)).toBe(false);
    expect(tryTitleCrossbars(sheet, { ...area, x: 50 }, 1, 0.5)).toBe(false);
    expect(tryTitleCrossbars(raster(2, 2), area, 1, 0.5)).toBe(false);
    expect(
      tryTitleIntegrity(mask, mask.subarray(width), width),
    ).toBeUndefined();
    expect(tryTitleSpread(mask, width, [1, 0], 5, false, 3)).toBeUndefined();
    expect(tryTitleSpread(mask, width, [0], 5, false, 1)).toBeUndefined();
    expect(
      tryTitleSpread(Buffer.from(mask), width, [1, 0], 5, true, 1),
    ).toBeUndefined();
    expect(tryEaseWeight(mask, width, { ...area, h: NaN })).toBeUndefined();
    expect(tryEaseWeight(Buffer.from(mask), width, area)).toBeUndefined();
    expect(mask).toEqual(original);
    expect(sheet.data.equals(pixels)).toBe(true);
  });
}
