import { maskBoundsInRect } from "../src/main/inpainting/imageRaster";
export function uniformPrint() {
  const width = 152,
    height = 192;
  const original = Buffer.alloc(width * height * 4, 255),
    stencil = new Uint8Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const tone = [58, 168, 244, 252][(x + 2 * y) % 4];
      original.fill(tone, 4 * i, 4 * i + 3);
      if (y >= 48 && y < 140 && x >= 52 && x < 91 && (x - 52) % 16 < 6)
        stencil[i] = 1;
    }
  const guide = Buffer.from(original);
  stencil.forEach((v, i) => {
    if (v) original.fill(i % 3 ? 255 : 0, 4 * i, 4 * i + 3);
  });
  return {
    width,
    height,
    original,
    stencil,
    guide,
    inkBounds: maskBoundsInRect(stencil, width, {
      x: 0,
      y: 0,
      w: width,
      h: height,
    }),
  };
}
