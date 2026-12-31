import { matchIdeogramWhiteHalo } from "../src/main/inpainting/ideogramWhiteHalo";
export const width = 448;
const height = 288;
export const at = (x: number, y: number) => 4 * (x + width * y);

export function title() {
  const stencil = new Uint8Array(width * height);
  const inkBounds = { x: 32, y: 48, w: 384, h: 192 };
  const decoded = Buffer.alloc(
    width * height * 4,
    Buffer.from([60, 106, 132, 255]),
  );
  const original = Buffer.from(decoded);
  const pixels = Buffer.from(decoded);
  for (let i = 0; i < stencil.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    if (x >= 32 && x < 416 && y >= 48 && y < 240) {
      stencil[i] = 1;
      original.set(x % 100 < 42 ? [196, 14, 70] : [248, 252, 250], i * 4);
    } else if (x >= 22 && x < 426 && y >= 38 && y < 250) {
      original.set([242, 246, 248], i * 4);
      pixels.set([242, 246, 248], i * 4);
    }
  }
  const crop = { width, height, inkBounds, original, stencil };
  const signal = new AbortController().signal;
  const apply = () => matchIdeogramWhiteHalo(crop, decoded, pixels, signal);
  return { crop, decoded, pixels, apply };
}

export function darkTitle() {
  const { pixels, crop, decoded } = title();
  for (const buffer of [pixels, crop.original, decoded])
    buffer.fill(Buffer.from([18, 22, 25, 255]));
  const edge = (x: number, y: number, color: number[]) => {
    for (const buffer of [crop.original, pixels]) buffer.set(color, at(x, y));
  };
  for (let x = 32; x < 416; x++) edge(x, 240, [90, 89, 87]);
  const apply = () =>
    matchIdeogramWhiteHalo(
      crop,
      decoded,
      pixels,
      new AbortController().signal,
      "dark",
    );
  return { pixels, crop, edge, apply };
}

export function clippedLight() {
  const s = darkTitle();
  for (let x = 100; x < 176; x++) {
    for (let d = -6; d <= 2; d++) {
      const tint = [40, 12, 90 + 7 * d];
      if (d < 0) s.edge(x, 48 + d, tint);
      else s.crop.original.set(tint, at(x, 48 + d));
    }
    for (let y = 56; y < 62; y++)
      s.crop.original.set([220, 220, 220], at(x, y));
  }
  return s;
}
