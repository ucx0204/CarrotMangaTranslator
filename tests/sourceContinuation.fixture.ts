type Colour = [number, number, number];

export function plate(
  background: (x: number, y: number) => Colour,
  edge = false,
) {
  const width = 96,
    height = 82;
  const original = Buffer.alloc(width * height * 4, 255);
  const stencil = new Uint8Array(width * height);
  const inkBounds = { x: edge ? 0 : 37, y: 26, w: 20, h: 23 };
  for (let p = 0; p < stencil.length; p++) {
    const x = p % width,
      y = Math.floor(p / width);
    original.set(background(x, y), 4 * p);
    const u = x - inkBounds.x,
      v = y - inkBounds.y;
    if (
      u >= 0 &&
      u < inkBounds.w &&
      v >= 0 &&
      v < inkBounds.h &&
      (u < 6 || v < 5 || v > 16)
    )
      stencil[p] = 255;
  }
  const clean = Buffer.from(original);
  stencil.forEach((ink, p) => {
    if (ink) original.fill(17, p * 4, p * 4 + 3);
  });
  return { width, height, stencil, original, inkBounds, clean };
}
