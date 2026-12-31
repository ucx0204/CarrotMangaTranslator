import { assert, expect, it } from "vitest";
import { compare } from "./nativeRasterCompare.fixture";
import { box, raster } from "./soundPanels.fixture";
import {
  findStrokes,
  printedRows,
  trackedSoundCells,
} from "../src/main/pipeline/ideogramLetteringTitleEvidence";
import { applyTitleGradient } from "../src/main/pipeline/ideogramLetteringTitleGradient";
import {
  tryPalePigment,
  tryTitleLines,
  tryTitleTracks,
} from "../src/main/runtimeSupport/nativeTitleEvidence";

type RGB = [number, number, number];
function lettering() {
  const src = raster(240, 211);
  const clean = raster(240, 211);
  const rgb: RGB = [224, 22, 72];
  const samples = [];
  for (let x = 14; x < 218; x += 3) {
    for (const top of [21, 95]) {
      for (let y = top; y < top + 22; y += 2) {
        src.data.set(rgb, 4 * (y * src.width + x));
        samples.push({ x, y, rgb, hue: 11, weight: 1, width: 10 });
      }
    }
  }
  const ribbon = [200, 68, 29, 255];
  for (let y = 139; y < 191; y++) {
    for (let x = 8; x < 229; x++) {
      const k = 4 * (y * src.width + x);
      const ink = x < 122 ? [255, 227, 150, 255] : [255, 255, 255, 255];
      const paper = x % 24 < 6 || y < 152 || y > 180;
      src.data.set(paper ? ribbon : ink, k);
      clean.data.set(ribbon, k);
    }
  }
  return { src, clean, samples };
}

export function verifyTitleEvidence() {
  it("aligns weighted sloping rows with sorted endpoints and stable score ties", () => {
    const size = { width: 249, height: 320 };
    const marks = Array.from({ length: 2471 }, (_, i) => {
      const y = (i % 220) + 39.5;
      const x = 29.3 + ((i * 7) % 31) + (i % 2) * 131 + (y - 130) * 0.19;
      return { x, y, weight: (i % 59) / 60 };
    });
    for (const vertical of [true, false]) {
      const pts = vertical
        ? marks
        : marks.map(({ x, y, weight }) => ({ x: y, y: x, weight }));
      const [a, b] = compare(["titleLines"], () =>
        findStrokes(pts, vertical, size, 31),
      );
      expect(a.slope).toBeGreaterThan(0.11);
      expect(a.slope).toBe(b.slope);
    }
    const tiny = marks.slice(0, 19);
    expect(
      compare(["titleLines"], () => findStrokes(tiny, false, size, 0)),
    ).toEqual([]);
    expect(tryTitleLines([], true, size, 2)).toBeUndefined();
    expect(tryTitleLines(tiny, true, size, 2.5)).toBeUndefined();
    expect(tryTitleLines(tiny, true, size, 65)).toBeUndefined();
  });

  it("finds a smaller reversed caption and keeps pale and white words separate", () => {
    const { src, clean, samples } = lettering();
    const result = compare(["titleLines", "titleTracks", "palePigment"], () => {
      const rows = printedRows(src, clean, samples, false, 18);
      assert(rows);
      const line = rows.lines.at(-1);
      assert(line?.light);
      const cells = [18.2, 136.1, 220, 18.2, 41.2].map((x) => ({
        x,
        y: 148.7,
        w: 84.3,
        h: 32.9,
        ink: [255, 255, 255] as RGB,
      }));
      cells[3].y = 30;
      applyTitleGradient(src, clean, { ...line, slope: -0.18 }, [], cells);
      return { lines: rows.lines, cells };
    });
    expect(result.lines).toHaveLength(3);
    expect(result.cells[0].ink).toEqual([255, 227, 150]);
    expect(result.cells[3].ink).toEqual([255, 255, 255]);
    expect(result.cells[1].ink).toEqual([255, 255, 255]);
    expect(tryPalePigment(src, clean, result.cells[0], 1)).toBeUndefined();
    expect(tryPalePigment(src, raster(), result.cells[0], 0)).toBeUndefined();
  });

  it("traces two distinct erased slant tracks and rejects a surviving print", () => {
    const src = raster(193, 264);
    const clean = raster(193, 264);
    for (let i = 0; i < 181; i++) {
      const x = 56 - Math.round(i * 0.26);
      box(src, x, i + 56, 32, 1);
      box(src, x + 91, i + 22, 32, 1);
    }
    const words = ["소곤…", "소곤…"];
    const [visible, blank] = compare(["titleTracks"], () =>
      [clean, src].map((paper) => trackedSoundCells(src, paper, words, true)),
    );
    expect(visible).toHaveLength(6);
    expect(blank).toBeUndefined();
    expect(tryTitleTracks(src, raster())).toBeUndefined();
    expect(tryTitleTracks(src, clean, 0)).toBeUndefined();
  });
}
