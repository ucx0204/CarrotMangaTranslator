import { expect, it } from "vitest";
import { ideogramGlowReference } from "../src/main/inpainting/ideogramGlow";
import { displayToneBins } from "../src/main/inpainting/ideogramDisplayPalette";
import { compare, useRuntime } from "./nativeRasterCompare.fixture";

function illuminatedTitle() {
  const width = 288,
    height = 156;
  const original = Buffer.alloc(
    width * height * 4,
    Buffer.from([18, 18, 18, 255]),
  );
  const stencil = new Uint8Array(width * height);
  const inkBounds = { x: 20, y: 22, w: 248, h: 108 };
  for (let y = 22; y < 130; y++) {
    for (let x = 20; x < 268; x++) {
      const i = y * width + x;
      stencil[i] = 255;
      for (const [channel, centre] of [64, 144, 224].entries()) {
        const dx = Math.abs(x - centre),
          dy = Math.abs(y - 76);
        if (dx <= 4 && dy <= 18) original.fill(198, 4 * i, 4 * i + 3);
        else if (dx <= 12 && dy <= 26) original[4 * i + channel] = 145;
      }
    }
  }
  return { width, height, original, stencil, inkBounds };
}

// Exercise every blue/green/red bucket and two marks in a partial block.
// The palette deliberately counts marked colour even at zero alpha.
function tones() {
  const width = 13,
    height = 79,
    n = width * height;
  const bitmap = Buffer.alloc(n * 4 + 1, 255).subarray(1);
  const selected = new Uint8Array(n + 3).subarray(3);
  const sourceRect = { x: 0, y: 0, w: width, h: height };
  for (let i = 0; i < 512; i++) {
    bitmap.set(
      [(i >> 6) * 32, ((i >> 3) & 7) * 32 + 31, (i & 7) * 32, i % 2 ? 255 : 0],
      i * 4,
    );
    selected[i] = [1, 128, 255][i % 3];
  }
  selected.fill(255, n - 2);
  const expected = new Uint32Array(512).fill(1);
  expected[511] += 2;
  return { source: { width, bitmap, sourceRect }, selected, expected };
}

export function verifyDisplayPalette() {
  it("checks opacity outside the selected ink before preparing a multicolour glow", () => {
    const crop = illuminatedTitle();
    const before = Buffer.from(crop.original),
      mask = crop.stencil.slice();
    const run = () => ideogramGlowReference(crop);
    const reference = compare(["darkStock"], run);
    expect(reference).toBeDefined();
    expect(reference?.equals(before)).toBe(false);
    expect(crop.original.equals(before)).toBe(true);
    expect(crop.stencil).toEqual(mask);
    crop.original[3] = 254;
    expect(compare(["darkStock"], run)).toBeUndefined();
    crop.original[3] = 255;
    crop.stencil.fill(0);
    expect(compare(["darkStock"], run)).toBeUndefined();
  });
  it("keeps all 512 palette counts over a sparse, unaligned selection", () => {
    const { source, selected, expected } = tones();
    const before = Buffer.from(source.bitmap),
      mask = selected.slice();
    const bins = compare(["displayBins"], () =>
      displayToneBins(source, selected),
    );
    expect(bins).toEqual(expected);
    expect(source.bitmap.equals(before)).toBe(true);
    expect(selected).toEqual(mask);
  });
  it("keeps the original row stride and offsets for page selections", () => {
    const { source, selected, expected } = tones();
    const width = 18,
      sourceRect = { ...source.sourceRect, x: 2, y: 3 };
    const bitmap = Buffer.alloc(4 * width * (sourceRect.h + 4));
    const row = source.width * 4;
    for (let y = 0; y < sourceRect.h; y++)
      source.bitmap.copy(
        bitmap,
        4 * ((y + 3) * width + 2),
        y * row,
        (y + 1) * row,
      );
    const lock = useRuntime({
      displayBins: () => {
        throw new Error("Expected a packed crop");
      },
    });
    try {
      expect(displayToneBins({ bitmap, width, sourceRect }, selected)).toEqual(
        expected,
      );
    } finally {
      lock.mockRestore();
    }
  });
}
