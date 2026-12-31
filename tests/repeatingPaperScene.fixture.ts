import { pixelsToBbox } from "../src/shared/geometry";
import { makePage } from "./koharuTypographyMask.fixture";

export const width = 152,
  height = 96;
export const box = { x: 20, y: 18, w: 111, h: 57 };
export const at = (x: number, y: number) => 4 * (y * width + x);

export function sample(paper: (x: number, y: number) => number[], ink = 242) {
  const page = { ...makePage(), width, height };
  const block = page.blocks[0];
  block.bbox = pixelsToBbox(box, width, height);
  block.textRole = "ordinary";
  const clean = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) clean.set(paper(x, y), at(x, y));
  const bitmap = Buffer.from(clean);
  for (const left of [28, 49, 70, 91, 112])
    for (let y = 28; y < 61; y++)
      for (let x = left; x < left + 13; x++) {
        if (x >= left + 4 && y > 32 && y < 56) continue;
        const p = at(x, y);
        bitmap.fill(ink, p, p + 3);
      }
  return {
    bitmap,
    clean,
    width,
    height,
    page,
    blockIds: [block.id],
    mode: "glyph" as const,
  };
}

export const mono = (v: number) => [v, v, v];
export const striped = (x: number) => mono(x % 9 < 2 ? 62 : 79);

export function framed(x: number, y: number) {
  const gap = Math.max(
    box.x - x,
    x - (box.x + box.w - 1),
    box.y - y,
    y - (box.y + box.h - 1),
  );
  if (gap === 7) return mono(18);
  return mono(x % 12 < 3 && y % 12 < 4 ? 132 : 173);
}
export const softPaper = (x: number, y: number) => {
  const step = Math.round(7 * Math.cos(0.07 * x) + 9 * Math.sin(0.06 * y));
  return [91 + step, 122 + step, 149 + step];
};
