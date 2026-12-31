import { expect, it } from "vitest";
import type { PNG } from "pngjs";
import { reviewedSoundInk } from "../src/main/pipeline/ideogramLetteringSoundInk";
import { measureRelief } from "../src/main/pipeline/ideogramLetteringSoundRelief";
import { motionFinish } from "../src/main/pipeline/ideogramLetteringSoundFinish";
import { hatchFill } from "../src/main/pipeline/ideogramLetteringHatching";
import { toPlainSoundEffectBlock } from "../src/shared/soundEffectBlocks";
import { compare } from "./nativeRasterCompare.fixture";
import { box, raster } from "./soundPanels.fixture";
import { makeBlock } from "./unifiedInpaintingUiFixtures";

const block = toPlainSoundEffectBlock({
  ...makeBlock(),
  textColor: "#111111",
  sourceText: "トン",
  translatedText: "두둥",
});

function read(src: PNG, clean?: PNG) {
  return compare(["inkSurface"], () => {
    const probe = measureRelief(src, clean);
    const ink = reviewedSoundInk(block, src, src, probe.observe, probe.read);
    if (!ink) return;
    const { pattern, ...rest } = ink;
    return {
      ...rest,
      hatch: probe.hatching(),
      cast: probe.result(),
      toneSamples: pattern
        ? Array.from({ length: 93 }, (_, i) =>
            pattern(i * 377, (i % 29) / 2, 2),
          )
        : undefined,
    };
  });
}

function face() {
  const src = raster(216, 168);
  box(src, 12, 12, 186, 142, 17);
  box(src, 15, 15, 173, 129, 250);
  return src;
}

export function verifySurfaceStages() {
  it("expands hollow pressure before printing paper and keeps custom callbacks", () => {
    const src = face(),
      paper = raster(216, 168);
    const ink = reviewedSoundInk(block, src, src);
    if (!ink?.hollow) throw new Error("Expected a hollow outline");
    const mask = raster(216, 168, -1);
    box(mask, 108, 30, 29, 83, 31);
    box(mask, 11, 77, 55, 16, 64);
    for (let y = 30; y < 113; y++) mask.data[4 * (y * 216 + 108) + 3] = 109;
    const original = Buffer.from(mask.data);
    const paint = (pattern?: typeof ink.pattern) =>
      motionFinish(src, paper, { ...ink, pattern }, 3.4, 96, 12)(mask).data;
    const plain = compare(["hollowPrint"], () => paint());
    const hatched = compare(["hollowPrint"], () =>
      paint(hatchFill({ pitch: 8.4, line: 1.3, vertical: true }, 216, 1)),
    );
    const custom = compare(["strokeStrengthen"], () => paint(() => 138));
    expect(plain.equals(hatched)).toBe(false);
    expect(plain.equals(custom)).toBe(false);
    expect(mask.data.equals(original)).toBe(true);
  });
  it("separates raised contours from attached art and distinguishes missing and shared erasures", () => {
    const src = face();
    const paper = raster(216, 168);
    const cast = { dx: 7, dy: 7, pen: 3 };
    for (const clean of [undefined, src, paper]) {
      const measured = read(src, clean);
      expect(measured?.cast).toEqual(cast);
      expect(measured?.hollow).toBe(true);
    }
    expect(read(src, face())?.cast).toBeUndefined();
    expect(read(paper)).toBeUndefined();
    box(src, 36, 42, 24, 25, 22);
    for (let i = 0; i < 500; i++) src.data[i * 4] = 8;
    expect(read(src)).toBeUndefined();
  });
  it("preserves engraved line spacing and resolved dot centres with partially erased samples", () => {
    const src = face(),
      dots = face(),
      paper = raster(216, 168);
    for (let x = 28; x < 188; x += 13) box(src, x, 15, 2, 129, 17);
    expect(read(src, paper)?.hatch).toMatchObject({
      pitch: 13,
      line: 2,
      vertical: true,
    });
    function drawDot(x: number, y: number) {
      for (let j = -2; j <= 2; j++)
        for (let i = -2; i <= 2; i++) {
          if (i * i + j * j >= 2.4 ** 2) continue;
          box(dots, x + i, y + j, 1, 1, 18);
          if (i + j < 0) box(paper, x + i, y + j, 1, 1, 18);
        }
    }
    for (let y = 22; y < 139; y += 12)
      for (let x = 22; x < 183; x += 12) drawDot(x, y);
    expect(read(dots, paper)?.hatch?.dots).toBeDefined();
    expect(read(dots, dots)?.hatch?.dots).toBeUndefined();
  });
  it("carries both diagonal phases from independent toned openings", () => {
    const src = face();
    for (let y = 15; y < 144; y++)
      for (let x = 15; x < 188; x++) {
        const v = Math.round(
          182 +
            28 * (Math.cos(0.98 * (x + y)) + Math.cos(0.98 * (x + 168 - y))),
        );
        const k = 4 * (y * src.width + x);
        src.data.fill(v, k, k + 3);
      }
    box(src, 100, 15, 5, 129, 17);
    const measured = read(src, raster(216, 168));
    expect(measured?.toneSamples?.length).toBe(93);
  });
}
