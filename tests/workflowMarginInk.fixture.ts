import { nativeImage } from "electron";
import type { BBox } from "../src/shared/textTypes";
import { width, height } from "./workflowDialogueLayout.fixture";
export const left = { x: 6, y: 40, w: 68, h: 312 };
export const plain = { ...left, w: 37 };
export const face = 26;
export type Ink =
  | "solid"
  | "plain"
  | "exposed"
  | "open"
  | "one"
  | "blank"
  | "tinted"
  | "clear"
  | "bent"
  | "weak"
  | "shaded"
  | "partial";
function letter(x: number, y: number, ink: Ink) {
  if (ink === "blank") return 255;
  if (ink === "shaded" && Math.abs(x) >= 13) return 123;
  if (ink === "partial" && y >= face * 9) return 255;
  if (ink === "one")
    return Math.abs(x) <= 8 &&
      y >= 3 &&
      y < left.h - 3 &&
      !(Math.abs(x) <= 4 && y >= 8 && y < left.h - 8)
      ? 5
      : 255;
  const j = y % face;
  if (ink === "plain") return j >= 3 && j <= 22 && Math.abs(x) <= 4 ? 5 : 255;
  return enclosed(x, j, ink);
}

function enclosed(x: number, j: number, ink: Ink) {
  if (j === 0 || j === 25 || Math.abs(x) > 8) return 255;
  if (ink === "open" && j === 12 && x > 0) return 255;
  if (ink === "exposed" && x > 5 && j > 3 && j <= 21) return 255;
  if (ink === "weak" && j > 3 && j <= 21 && Math.abs(x) > 5) return 255;
  return Math.abs(x) <= 4 && j >= 4 && j <= 21 ? 245 : 5;
}

export function scan(box: BBox, ink: Ink = "solid", slope = 0.12) {
  const pixels = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < box.h; y++) {
    const wave = ink === "bent" ? Math.round(10 * Math.sin(y / 32)) : 0;
    const center = Math.round(box.w / 2 + slope * (y - box.h / 2)) + wave;
    for (let x = 0; x < box.w; x++) {
      const pos = ((box.y + y) * width + box.x + x) * 4;
      const value = letter(x - center, y, ink);
      pixels.fill(value, pos, pos + 3);
      if (ink === "tinted") pixels[pos] = 160;
      if (ink === "clear") pixels[pos + 3] = 200;
    }
  }
  return nativeImage.createFromBitmap(pixels, { width, height });
}
