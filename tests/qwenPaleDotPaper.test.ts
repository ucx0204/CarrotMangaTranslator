import { expect, it } from "vitest";
import { restoreQwenPaleDotPaper } from "../src/main/inpainting/qwenPaleDotPaper";
import { sampleMaskedBoundary } from "../src/main/inpainting/qwenSourceContinuation";

function printedDots(scattered = false) {
  const width = 180,
    height = 164;
  const inkBounds = { x: 54, y: 51, w: 68, h: 59 };
  const original = Buffer.alloc(width * height * 4, 255);
  const stencil = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const dx = (x % 19) - 9,
        dy = (y % 21) - 10;
      const dot = scattered
        ? Math.abs(Math.sin(x * 76.22 + y * 31.65) * 921.17) % 1 < 0.2
        : dx * dx + dy * dy <= 16;
      const level = dot ? 203 : 253;
      original.fill(level, 4 * i, 4 * i + 3);
      if (x >= 54 && x < 122 && y >= 51 && y < 110) stencil[i] = 255;
    }
  }
  const clean = Buffer.from(original);
  for (let y = 65; y < 96; y++) {
    for (let x = 65; x < 110; x++) {
      if ((x > 81 && x < 86) || (y > 75 && y < 80)) {
        original.fill(14, 4 * (y * width + x), 4 * (y * width + x) + 3);
      }
    }
  }
  const crop = { width, height, original, stencil, inkBounds };
  const boundary = sampleMaskedBoundary(crop);
  if (!boundary) throw new Error("Missing reference strip");
  return { crop, boundary, clean };
}

it("removes lettering across the screen and preserves the original printed dots inside a rectangular selection", () => {
  const { crop, boundary, clean } = printedDots();
  expect(restoreQwenPaleDotPaper(crop, boundary)).toEqual(clean);
});

it("defers when the same shades do not repeat at two independent offsets", () => {
  const { crop, boundary } = printedDots(true);
  expect(restoreQwenPaleDotPaper(crop, boundary)).toBeUndefined();
});

it("defers to the artwork solver when the validation strip contains a pen line", () => {
  const { crop, boundary } = printedDots();
  crop.original.fill(10, 4 * boundary.collar[0], 4 * boundary.collar[0] + 3);
  expect(restoreQwenPaleDotPaper(crop, boundary)).toBeUndefined();
});
