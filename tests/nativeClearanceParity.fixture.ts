import {
  soundNib,
  directionError,
} from "../src/main/pipeline/ideogramLetteringSoundNib";
import {
  dryGrain,
  dryPrint,
} from "../src/main/pipeline/ideogramLetteringSoundGrain";
import {
  selectClearedStrokes,
  separateSoundInk,
} from "../src/main/pipeline/ideogramLetteringSeparation";
import { it, assert, expect } from "vitest";
import { raster, box, drawing, panel } from "./soundPanels.fixture";
import { soundClearance } from "../src/main/pipeline/ideogramLetteringSoundClearance";
import {
  shadowLetters,
  clearedPoints,
} from "../src/main/pipeline/ideogramLetteringSoundClusters";
import { compare } from "./nativeRasterCompare.fixture";
export function verifyClearanceStages() {
  it("keeps the fractional pen measurements and order in padded selections", () => {
    const { src, clean } = drawing(true, false);
    const values = compare(
      ["clearedPoints", "shadowLetters"],
      () =>
        [
          clearedPoints(src, clean, { width: 183, height: 412 }),
          clearedPoints(src, clean, src),
          clearedPoints(src, src, src),
          shadowLetters(src),
        ] as const,
    );
    expect(values[0]?.points.length).toBeGreaterThan(100);
    expect(values[2]).toBeUndefined();
    const light = raster(192, 192, 0);
    for (let i = 24; i < 164; i++) box(light, i, 45, 1, 92, 100 + (i % 12) * 6);
    box(light, 72, 74, 46, 40, 255);
    expect(compare(["shadowLetters"], () => shadowLetters(light))).toBe(false);
    box(light, 68, 69, 56, 50, 255);
    expect(compare(["shadowLetters"], () => shadowLetters(light))).toBe(true);
  });
  it("bends only connected rows while retaining the glyph foot on mirrored art", () => {
    for (const vertical of [false, true])
      for (const flip of [false, true]) {
        const { src, clean, mark } = drawing(vertical, flip);
        compare(["soundDivider", "soundLanes", "soundShift"], () => {
          const move = soundClearance(src, clean, src);
          assert(move);
          const layer = raster(src.width, src.height, -1);
          mark(layer, 18, 23, 157, 150, 0);
          mark(layer, 18, 268, 157, 48, 0);
          const second = raster(257, 367, -1);
          box(second, 5, 12, 241, 234, 14);
          return [move(layer).data, move(second).data];
        });
      }
  });
  it("moves the entire stroke inside a restored panel divider", () => {
    for (const vertical of [false, true])
      for (const flip of [false, true]) {
        const { src, clean, layer, mark } = panel(vertical, flip);
        compare(["soundDivider", "soundShift"], () => {
          const move = soundClearance(src, clean, src);
          assert(move);
          const glyph = layer();
          mark(glyph, 59, 25, 94, 70);
          return move(glyph).data;
        });
      }
  });
  it("keeps the counters of removed strokes without borrowing an untouched panel rule", () => {
    const { src, clean } = panel();
    const got = compare(
      ["soundEvidence", "soundSelect", "soundPreserve"],
      () => separateSoundInk(src, clean, src).data,
    );
    expect(got.equals(src.data)).toBe(false);
    src.data[4] = 15;
    expect(
      compare(["soundEvidence"], () => separateSoundInk(src, clean) === src),
    ).toBe(true);
  });
  it("keeps dry brush fibres, original mask alpha and optional pressure at different resolutions", () => {
    for (const vertical of [true, false]) {
      const src = raster(147, 167, 36);
      for (let x = 10; x < 132; x += 5) {
        if (vertical) box(src, x, 24, 1, 127, 248);
        else box(src, 15, x, 112, 1, 248);
      }
      const mask = raster(125, 129, -1);
      box(mask, 13, 8, 88, 98);
      const got = compare(["dryGrain", "grainPrint"], () => {
        const grain = dryGrain(src);
        assert(grain);
        const paint = (model?: typeof mask) =>
          dryPrint(raster(mask.width, mask.height, 18), mask, grain, model)
            .data;
        return {
          grain,
          plain: paint(),
          model: paint(raster(50, 43, 91)),
          outside: paint(raster(60, 62)),
        };
      });
      expect(got.grain.vertical).toBe(vertical);
      expect(got.plain.equals(got.outside)).toBe(true);
      expect(got.plain.equals(got.model)).toBe(false);
    }
    expect(compare(["dryGrain"], () => dryGrain(raster()))).toBeUndefined();
  });
  it("measures the same angle distribution and stroke direction on a generated mask", () => {
    const src = raster(262, 310),
      clean = raster(262, 310),
      mask = raster(262, 310, -1);
    for (let y = 14; y < 285; y++) {
      const x = 25 + Math.round(32 * Math.sin(y / 51) + y * 0.42);
      box(src, x, y, 21, 1);
      box(mask, x + 3, y, 20, 1);
      if (y % 43 < 15) box(src, 168, y, 68, 1, 16);
    }
    const field = clearedPoints(src, clean, src);
    assert(field);
    const got = compare(
      ["nibDirections", "soundSelect", "wholePen", "nibOutline"],
      () => {
        const strokes = Uint8Array.from(
          { length: src.width * src.height },
          (_, i) => (src.data[i * 4 + 1] < 120 ? 255 : 0),
        );
        const evidence = selectClearedStrokes(src, clean, strokes);
        const nib = soundNib(src, clean, field);
        return {
          strokes,
          evidence,
          nib,
          error: directionError(mask, nib.profile, 14),
        };
      },
    );
    expect(got.evidence.covered).toBeGreaterThan(0);
    expect(got.error).toBeGreaterThan(0);
  });

  it("does not bend lettering in an empty panel", () => {
    const empty = raster(140, 300);
    expect(
      compare(["soundLanes"], () => soundClearance(empty, empty, empty)),
    ).toBeUndefined();
  });
}
