import { expect, it } from "vitest";
import { PNG } from "pngjs";
import { tryLayerBitmap } from "../src/main/pipeline/ideogramLetteringLayerContrast";
import {
  columnSamples,
  titleStacks,
} from "../src/main/pipeline/ideogramLetteringTitlePanels";
import { compare } from "./nativeRasterCompare.fixture";
import { verifyBadgeStages } from "./nativeInkBadgeParity.fixture";
import { verifyTextureStages } from "./nativeInkTextureParity.fixture";
import { verifySheetStages } from "./nativeInkSheetParity.fixture";
import { verifySurfaceStages } from "./nativeInkSurfaceParity.fixture";
import { verifyEchoStages } from "./nativeInkEchoParity.fixture";
import { verifyInkBitmaps } from "./nativeInkBitmapParity.fixture";
import { verifyMotionLayouts } from "./nativeInkMotionParity.fixture";
import { verifyInkPen } from "./nativeInkPenParity.fixture";
import { verifyTitleSurvey } from "./nativeInkTitleParity.fixture";

export function verifyInkShapeStages() {
  verifyBadgeStages();
  verifyTextureStages();
  verifySheetStages();
  verifySurfaceStages();
  verifyEchoStages();
  verifyInkBitmaps();
  verifyMotionLayouts();
  verifyInkPen();
  verifyTitleSurvey();
  it("retains the scan order, weights, hues and flank colours on both axes", () => {
    const src = new PNG({ width: 243, height: 217 });
    src.data.fill(247);
    const tones = [
      [18, 18, 18],
      [251, 45, 20],
      [44, 16, 249],
      [89, 178, 6],
    ];
    for (let y = 13; y < 204; y++)
      for (let x = 14; x < 229; x++) {
        const ink = tones[Math.floor(x / 35) % 4];
        const paper = [231, 239, 237];
        const at = 4 * (y * src.width + x);
        src.data.set(x % 35 < 13 && y % 31 < 14 ? ink : paper, at);
      }
    for (const vertical of [true, false]) {
      const run = (cleared: boolean) =>
        compare(["titlePoints"], () => columnSamples(src, vertical, cleared));
      expect(run(true).length).toBeGreaterThan(500);
      run(false);
    }
    src.data.fill(244);
    expect(compare(["titlePoints"], () => columnSamples(src, true))).toEqual(
      [],
    );
  });

  it("matches reverse square stacks including a half-pixel centre and a solid rule", () => {
    const src = new PNG({ width: 128, height: 136 });
    src.data.fill(245);
    function square(x: number, y: number) {
      for (let j = 0; j < 23; j++)
        for (let i = 0; i < 23; i++) {
          if (x !== 44 && i >= 2 && i < 21 && j >= 2 && j < 21) continue;
          src.data[4 * ((y + j) * src.width + x + i)] = 17;
        }
    }
    for (const x of [4, 44, 86]) for (const y of [2, 30, 58]) square(x, y);
    expect(compare(["titleStacks"], () => titleStacks(src))).toEqual([
      { x: 97.5, y: 2, size: 23, bottom: 81, count: 3 },
      { x: 15.5, y: 2, size: 23, bottom: 81, count: 3 },
    ]);
  });
  it("matches every channel and alpha value in the premultiplied resize input", () => {
    const layer = new PNG({ width: 256, height: 256 });
    const expected = Buffer.alloc(layer.data.length);
    for (let a = 0; a < 256; a++) {
      for (let c = 0; c < 256; c++) {
        const at = 4 * (a * 256 + c);
        layer.data.set([c, 255 - c, c ^ 85, a], at);
        for (let i = 0; i < 3; i++)
          expected[at + i] = Math.round((a * layer.data[at + 2 - i]) / 255);
        expected[at + 3] = a;
      }
    }
    const original = Buffer.from(layer.data);
    compare(["layerBitmap"], () => tryLayerBitmap(layer) ?? expected);
    expect(layer.data.equals(original)).toBe(true);
    layer.gamma = 0.5;
    expect(tryLayerBitmap(layer)).toBeUndefined();
  });
}
