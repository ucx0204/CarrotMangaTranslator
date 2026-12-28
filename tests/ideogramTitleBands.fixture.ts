import { PNG } from "pngjs";
import type { BBox } from "../src/shared/textTypes";

export function putInk(src: PNG, { x, y, w, h }: BBox, rgb: number[]) {
  for (let row = y; row < y + h; row++)
    for (let col = x; col < x + w; col++) {
      src.data.set([...rgb, 255], 4 * (row * src.width + col));
    }
}

export const titleText = "第二幕 夜空\n星の河\n旅立ちの時";
export const translated = "제2막 밤하늘\n은하수\n여행을 떠날 때";
export const frame = { x: 0, y: 0, w: 610, h: 400 };
export function cover(paper = true, thin = true) {
  const src = new PNG({ width: frame.w, height: frame.h });
  src.data.fill(255);
  if (paper) {
    putInk(src, { x: 20, y: 8, w: 246, h: 39 }, [250, 202, 64]);
    for (let i = 0; i < 7; i++)
      putInk(src, { x: 42 + 30 * i, y: 15, w: 7, h: 24 }, [128, 57, 20]);
  }
  for (let i = 0; i < 5; i++) {
    const tone = [221 - 33 * i, 69 + i * 20, 100 + i * 30],
      x = 40 + 110 * i;
    putInk(src, { x: x + 31, y: 65, w: 5, h: 11 }, tone);
    for (const dx of [8, 70])
      putInk(src, { x: x + dx, y: 94, w: 12, h: 166 }, tone);
    for (const dy of [24, 89, 140])
      putInk(src, { x, y: 94 + dy, w: 92, h: thin ? 3 : 12 }, tone);
  }
  for (let i = 0; i < 10; i++) {
    const ink = [60, 102, 168],
      x = 62 + i * 50;
    putInk(src, { x, y: 309, w: 5, h: 34 }, ink);
    putInk(src, { x: x + 5, y: 320, w: 33, h: 6 }, ink);
  }
  return src;
}
