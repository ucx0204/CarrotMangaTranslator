import { PNG } from "pngjs";
export function raster(width = 220, height = 280, tone = 255) {
  const a = new PNG({ width, height });
  if (tone >= 0) a.data.fill(Buffer.from([tone, tone, tone, 255]));
  return a;
}
export function box(a: PNG, x: number, y: number, w: number, h: number, v = 0) {
  for (let i = y; i < y + h; i++)
    a.data.fill(
      Buffer.from([v, v, v, 255]),
      4 * (i * a.width + x),
      4 * (i * a.width + x + w),
    );
}

export function drawing(vertical: boolean, flip: boolean, clear = true) {
  const src = vertical ? raster(192, 382) : raster(382, 192);
  const clean = raster(src.width, src.height);
  const mark = (
    image: PNG,
    x: number,
    y: number,
    w: number,
    h: number,
    v: number,
  ) => {
    if (flip) x = 192 - x - w;
    if (vertical) box(image, x, y, w, h, v);
    else box(image, y, x, h, w, v);
  };
  for (const a of [src, clean]) {
    mark(a, 91, 43, 68, 74, 0);
    mark(a, 98, 50, 54, 60, 255);
  }
  if (clear) mark(src, 24, 28, 28, 266, 0);
  return { src, clean, mark };
}
export function panel(vertical = true, flip = false) {
  const n = 192,
    src = raster(n, n),
    clean = raster(n, n);
  const mark = (p: PNG, x: number, y: number, w: number, h: number, v = 0) => {
    const u = flip ? n - x - w : x;
    if (vertical) box(p, u, y, w, h, v);
    else box(p, y, u, h, w, v);
  };
  for (const p of [src, clean]) {
    mark(p, 5, 30, 26, 126);
    mark(p, 140, 0, 12, n);
  }
  mark(src, 140, 24, 12, 144, 255);
  mark(src, 70, 45, 62, 31);
  return { src, clean, mark, layer: () => raster(n, n, -1) };
}
