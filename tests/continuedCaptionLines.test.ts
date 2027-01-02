import { expect, it } from "vitest";
import { continuedCaptionLines } from "../src/main/inpainting/continuedCaptionLines";
import { readingEvidence } from "../src/main/inpainting/ideogramReadingProof";
import type { FluxWorkerRequest } from "../src/main/inpainting/fluxWorkerTypes";

function speedLines() {
  const width = 160,
    height = 112,
    n = width * height;
  const owner = new Uint8Array(n).fill(1);
  const stencil = owner.slice();
  const pixels = Buffer.alloc(n * 4, 255);
  const original = Buffer.from(pixels);
  function dot(buffer: Buffer, x: number, y: number, g = 0) {
    const k = 4 * (y * width + x);
    buffer.fill(g, k, k + 3);
  }
  for (let y = 34; y < 84; y += 11)
    for (let x = 9; x < 150; x++) {
      for (let i = 0; i < 2; i++) {
        const v = y + i - Math.floor(x / 6);
        dot(pixels, x, v);
        if (x < 58 || x > 91) dot(original, x, v);
      }
    }
  for (let i = 0; i < 7; i++)
    for (let j = 0; j < 10; j++)
      for (let a = 0; a < 10; a++) {
        dot(original, 60 + 11 * (i % 3) + a, 10 + 29 * Math.floor(i / 3) + j);
      }
  const crop = { width, height, stencil, original };
  const req: FluxWorkerRequest = {
    input: "in",
    mask: "mask",
    output: "out",
    steps: 8,
    strength: 1,
    maxPixels: n,
    maskPadding: 0,
    compositeOwnership: owner,
    verifyDialogue: true,
    illustratedTitle: "caption",
  };
  return { crop, owner, pixels, dot, req };
}
it("accepts continued background lines, but never a copy or a surviving character", () => {
  const { crop, owner, pixels, dot, req } = speedLines();
  expect(continuedCaptionLines(crop, owner, pixels)).toBe(true);
  expect(readingEvidence(req, crop, pixels)).toBeUndefined();
  expect(continuedCaptionLines(crop, owner, crop.original)).toBe(false);
  expect(readingEvidence(req, crop, crop.original)).toBe("copy");
  for (let y = 89; y < 100; y++)
    for (let x = 50; x < 59; x++) dot(pixels, x, y);
  expect(continuedCaptionLines(crop, owner, pixels)).toBe(false);
});
it("requires support from the original at both ends, not only a clean middle", () => {
  const { crop, owner, pixels, dot } = speedLines();
  // The erased caption is large enough to pass the ink reduction check
  // even when all of the left-hand line endings have been invented.
  for (let y = 87; y < 107; y++)
    for (let x = 68; x < 138; x++) dot(crop.original, x, y);
  for (let y = 0; y < crop.height; y++)
    for (let x = 0; x < 55; x++) dot(crop.original, x, y, 255);
  expect(continuedCaptionLines(crop, owner, pixels)).toBe(false);
});

it("does not excuse a remaining stem attached to a long diagonal", () => {
  const { crop, owner, pixels, dot, req } = speedLines();
  for (let i = 0; i < 7; i++) dot(pixels, 35, 29 + i);
  expect(continuedCaptionLines(crop, owner, pixels)).toBe(false);
  expect(readingEvidence(req, crop, pixels)).toBe("cluster");
});

it("accepts vertical rulings and refuses crossing marks, colour changes and a field of ink specks", () => {
  const { crop, owner, pixels, dot } = speedLines();
  pixels.fill(255);
  crop.original.fill(255);
  for (let y = 5; y < 108; y++)
    for (const x of [17, 45, 73, 101, 129]) {
      dot(pixels, x, y);
      dot(crop.original, x, y);
    }
  for (let y = 50; y < 83; y++)
    for (let x = 23; x < 43; x++) dot(crop.original, x, y);
  owner[0] = 0;
  crop.stencil[1] = 0;
  expect(continuedCaptionLines(crop, owner, pixels)).toBe(true);
  pixels[8] = 0;
  expect(continuedCaptionLines(crop, owner, pixels)).toBe(false);
  pixels[8] = 255;
  for (let x = 20; x < 37; x++) {
    dot(pixels, x, 7);
    dot(crop.original, x, 7);
  }
  expect(continuedCaptionLines(crop, owner, pixels)).toBe(false);
  for (let x = 20; x < 37; x++) dot(pixels, x, 7, 255);
  for (let y = 3; y < 100; y += 5) dot(pixels, 12, y);
  expect(continuedCaptionLines(crop, owner, pixels)).toBe(false);
  expect(
    continuedCaptionLines(crop, new Uint8Array(1024 ** 2 + 1), pixels),
  ).toBe(false);
});
