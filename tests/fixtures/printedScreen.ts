import { distanceToMask } from "../../src/main/inpainting/pageMaskComposite";

export const width = 190,
  height = 220;
const bounds = { x: 0, y: 0, w: width, h: height };
export const frame = { x: 10, y: 12, w: 168, h: 193 };
export const index = (x: number, y: number) => y * width + x;
function printedGlyphs(variant: string) {
  const ink = new Uint8Array(width * height);
  if (variant === "empty") return ink;
  for (const x of [53, 88, 123])
    for (const y of [62, 102, 142])
      for (let dy = 0; dy < 15; dy++) {
        const length = dy < 3 || dy === 9 ? 11 : 3;
        ink.fill(1, index(x, y + dy), index(x + length, y + dy));
      }
  return ink;
}
export function framedPaper(variant = "screen") {
  const ink = printedGlyphs(variant);
  const distance = distanceToMask(ink, width, height);
  const source = Buffer.alloc(ink.length * 4, 255);
  for (let i = 0; i < ink.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    const inside =
      x >= frame.x &&
      x < frame.x + frame.w &&
      y >= frame.y &&
      y < frame.y + frame.h;
    const dot = (x + 2 * y) % 9 === 0 && variant !== "flat";
    const stock = variant === "gray" ? 128 : 252;
    const shoulder = distance[i] < 6.2 && variant !== "unoutlined";
    const tone =
      (x === 103 && y > 53 && y < 173) || ink[i]
        ? 20
        : inside
          ? dot && !shoulder
            ? 211
            : stock
          : variant === "open"
            ? 200
            : 18;
    source.fill(tone, i * 4, i * 4 + 3);
  }
  const owner = {
    bounds: frame,
    data: new Uint8Array(frame.w * frame.h).fill(1),
  };
  const instance = { bounds, data: ink };
  return { source, instance, owner };
}

export function ruledGutter() {
  const size = { width: 150, height: 120 };
  const bitmap = Buffer.alloc(size.width * size.height * 4, 255);
  const ink = (x: number, y: number, level: number) => {
    const offset = (y * size.width + x) * 4;
    bitmap.fill(level, offset, offset + 3);
  };
  const bounds = { x: 62, y: 35, w: 24, h: 44 };
  const instance = { bounds, data: new Uint8Array(24 * 44) };
  for (let x = 0; x < size.width; x++) {
    for (let y = 23; y < 56; y++) ink(x, y, 189);
    for (let y = 56; y < 60; y++) ink(x, y, 8);
  }
  for (let y = 0; y < bounds.h; y++) {
    for (let x = 0; x < bounds.w; x++) {
      if (x > 5 && x < 19) continue;
      instance.data[y * bounds.w + x] = 1;
      ink(bounds.x + x, bounds.y + y, 0);
    }
  }
  ink(60, 70, 166);
  ink(61, 57, 91);
  ink(62, 57, 228);
  ink(60, 45, 166);
  ink(50, 70, 166);
  return { size, bitmap, ink, instance };
}
function captionInk(x: number, y: number, row: boolean, col: number) {
  const letter =
    row &&
    x >= 70 &&
    x < 348 &&
    y >= 44 &&
    y < 60 &&
    col >= 0 &&
    col < 15 &&
    (col < 4 || y < 48 || (y >= 52 && y < 55));
  const dash =
    (y === 52 || y === 53) && ((x >= 54 && x <= 62) || (x >= 357 && x <= 365));
  return { letter, dash };
}
export function captionStrip(inverse: boolean, width: number, height: number) {
  const source = Buffer.alloc(width * height * 4, 255),
    predicted = Buffer.from(source);
  const mask = new Uint8Array(width * height),
    truth = Buffer.from(source);
  for (let i = 0; i < mask.length; i++) {
    const x = i % width,
      y = Math.floor(i / width),
      row = y >= 39 && y < 65;
    const col = (x - 70) % 27;
    const { letter, dash } = captionInk(x, y, row, col);
    const stock = row ? 4 : 133 + (x % 45);
    const level = (v: number) => (inverse ? 255 - v : v);
    source.fill(level(letter || dash ? 248 : stock), 4 * i, 4 * i + 3);
    truth.fill(level(stock), 4 * i, 4 * i + 3);
    predicted.fill(
      level(row && y >= 51 && y < 54 ? 110 : stock),
      4 * i,
      4 * i + 3,
    );
    mask[i] = Number(letter);
  }
  return { source, predicted, mask, truth };
}
