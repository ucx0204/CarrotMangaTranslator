import { PNG } from "pngjs";
import type { SoundCell } from "../src/main/pipeline/ideogramLetteringSoundLayout";
export function paper(width = 224, height = 416) {
  const img = new PNG({ width, height });
  img.data.fill(255);
  return img;
}
export function shade(img: PNG, x: number, y: number, v: number) {
  const k = (y * img.width + x) * 4;
  img.data.fill(v, k, k + 3);
}
function gapInStroke(gap: string | undefined, f: number) {
  return (
    (gap === "top" && f > 0.04 && f < 0.25) ||
    (gap === "end" && f > 0.74 && f < 0.96)
  );
}
export function screened(
  options: {
    flat?: boolean;
    reverse?: boolean;
    gap?: "top" | "end";
    hatch?: boolean;
  } = {},
) {
  const { flat, gap, reverse, hatch } = options;
  const src = flat ? paper(416, 224) : paper();
  const { width: w, height: h } = src;
  const clean = paper(w, h);
  for (let y = 27; y < h - 27; y++) {
    const f = (y - 27) / (h - 54);
    const interrupted = gapInStroke(gap, f);
    const lean = Math.round(22 * (f - 0.5));
    for (let x = 32 + lean; x < w - 32 + lean; x++) {
      if (interrupted && x >= 39 + lean && y > 34 && y < h - 34) continue;
      const k = Math.PI * 2 * (flat ? 0.16 : 0.054);
      const phase =
        Math.cos((x + y) * k + 0.22) +
        (hatch ? 0 : Math.cos((x + h - y) * k - 0.37));
      const threshold = flat ? -0.94 : (reverse ? -1 : 1) * (f - 0.5) * 2.58;
      const frame =
        x < 39 + lean || x >= w - 39 + lean || y < 34 || y >= h - 34;
      shade(src, x, y, frame || phase < threshold ? 0 : 255);
    }
  }
  return { src, clean };
}

export function strokes(src: PNG, cells: SoundCell[]) {
  const { width, height } = src;
  const layer = new PNG({ width, height });
  for (const { x, y, w, h } of cells)
    for (let j = Math.floor(y); j < y + h; j++)
      for (let i = Math.floor(x); i < x + w; i++)
        layer.data[4 * (j * width + i) + 3] = 255;
  return layer;
}
