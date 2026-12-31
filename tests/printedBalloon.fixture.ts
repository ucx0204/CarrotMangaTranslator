import { missingBalloonReadings } from "../src/main/inpainting/qwenBalloonReadings";
import { maskComponents } from "../src/main/inpainting/rasterMasks";
import { restoreQwenPaper } from "../src/main/inpainting/qwenPaper";

export function printedBalloon() {
  const width = 120;
  const height = 104;
  const dark = new Uint8Array(width * height);
  const stencil = new Uint8Array(dark.length);
  const original = Buffer.alloc(4 * dark.length, 255);
  const restored = Buffer.from(original);
  function print(
    x: number,
    y: number,
    w: number,
    h: number,
    selected: boolean,
    erased: boolean,
    outline = false,
  ) {
    for (let row = 0; row < h; row++) {
      for (let col = 0; col < w; col++) {
        if (outline && row && col && row < h - 1 && col < w - 1) continue;
        const i = (y + row) * width + x + col;
        dark[i] = 1;
        stencil[i] = Number(selected);
        original.fill(25, 4 * i, 4 * i + 3);
        if (!erased) restored.fill(25, 4 * i, 4 * i + 3);
      }
    }
  }
  const readings = () =>
    missingBalloonReadings(
      original,
      restored,
      maskComponents(dark, width, height, 4),
      stencil,
      width,
      height,
    ).map(({ rect }) => [rect.x, rect.y]);
  return {
    print,
    original,
    restored,
    stencil,
    height,
    readings,
    width,
    restore: () => restoreQwenPaper(original, stencil, width, height),
  };
}
