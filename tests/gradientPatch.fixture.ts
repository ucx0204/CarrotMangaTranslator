export function gradientPatch(shift = 12) {
  const width = 112,
    height = 96;
  const original = Buffer.alloc(4 * width * height, 255),
    decoded = Buffer.from(original),
    pixels = Buffer.from(original);
  const stencil = new Uint8Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const inside = x >= 16 && y >= 18 && x < 96 && y < 76;
      stencil[i] = Number(inside);
      const line = y === 45;
      const ink = x >= 38 && x < 76 && y >= 33 && y < 67;
      for (let c = 0; c < 3; c++) {
        const field = 65 + c * 35 + Math.floor((x + y) / 4);
        const p = i * 4 + c;
        original[p] = ink ? 255 : line ? 0 : field;
        decoded[p] = line ? 0 : field + shift;
        pixels[p] = inside ? decoded[p] : original[p];
      }
    }
  return { crop: { original, stencil, width, height }, pixels, decoded };
}
