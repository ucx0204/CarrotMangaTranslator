import { describe, expect, it } from "vitest";
import { compositeFluxOutput } from "../src/main/inpainting/imageRaster";
import type { PixelRect } from "../src/main/inpainting/maskGeometry";

const width = 43;
const height = 29;
const page = { x: 0, y: 0, w: width, h: height };
const bytes = (size: number, seed: number) =>
  Buffer.from(Array.from({ length: size }, (_, i) => (i * 79 + seed) % 256));

function contains(rect: PixelRect, x: number, y: number) {
  return (
    x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h
  );
}

// Enumerate all permitted seeds, including those beyond the crop. The
// slow reference computes every pixel independently of the visit order.
function reference(
  result: Buffer,
  generated: Buffer,
  mask: Uint8Array,
  tile: PixelRect,
  feather: number,
  write: PixelRect,
  allowed: Uint8Array | undefined,
  native: boolean,
) {
  const seeds = [];
  for (let i = 0; i < mask.length; i++)
    if (mask[i] && (!allowed || allowed[i]))
      seeds.push({ x: i % width, y: Math.floor(i / width) });
  for (let i = 0; i < mask.length; i++) {
    if (allowed && !allowed[i]) continue;
    const x = i % width;
    const y = Math.floor(i / width);
    if (!contains(write, x, y) || !contains(tile, x, y)) continue;
    let d = feather ** 2;
    for (const seed of seeds)
      d = Math.min(d, (x - seed.x) ** 2 + (y - seed.y) ** 2);
    const weight = 1 - Math.sqrt(d) / feather;
    const start = ((y - tile.y) * tile.w + x - tile.x) * 4;
    for (let c = 0; c < 4; c++) {
      const value = native || c < 3 ? generated[start + c] : 255;
      result[4 * i + c] = Math.round(
        result[4 * i + c] * (1 - weight) + value * weight,
      );
    }
  }
}

describe("exact Flux and Qwen feather", () => {
  it("preserves the page and crop offsets across overlapping edits and skipped rows", () => {
    const actual = bytes(4 * width * height + 7, 18).subarray(7);
    const expected = Buffer.from(actual);
    const tile = { x: 4, y: 3, w: 31, h: 18 };
    const strip = { x: 6, y: 0, w: 32, h: 24 };
    const writes = [page, strip, { x: -5, y: 9, w: 26, h: 18 }];
    for (const [pass, feather] of [4, 5, 6, 11, 23, 48, 49].entries()) {
      const crop = pass % 2 ? tile : page;
      const write = writes[pass % writes.length];
      const native = pass % 2 === 0;
      const mask = Uint8Array.from({ length: width * height }, (_, i) =>
        (i * 89 + pass) % 67 < 3 ? [1, 5, 255][i % 3] : 0,
      );
      const allowed =
        pass % 3
          ? Uint8Array.from(mask, (_, i) =>
              i % 7 && Math.floor(i / width) % 4 ? (i % 2 ? 255 : 1) : 0,
            )
          : undefined;
      const generated = bytes(4 * crop.w * crop.h, pass + 11);
      const inputs = [generated, mask, allowed].map((a) => a?.slice().join());
      reference(
        expected,
        generated,
        mask,
        crop,
        feather,
        write,
        allowed,
        native,
      );
      compositeFluxOutput(
        actual,
        generated,
        mask,
        width,
        crop,
        feather,
        write,
        allowed,
        native,
      );
      expect(actual.equals(expected)).toBe(true);
      expect([generated, mask, allowed].map((a) => a?.join())).toEqual(inputs);
    }
  });

  it("reaches a tile from external ink but never crosses a disallowed seed", () => {
    const mask = new Uint8Array(width * height);
    mask[width * 5 + 7] = 255;
    mask[width * 6 + 9] = 1;
    const allowed = new Uint8Array(width * height).fill(1);
    allowed[width * 6 + 9] = 0;
    const tile = { x: 9, y: 6, w: 8, h: 6 };
    const output = Buffer.alloc(4 * width * height);
    const generated = Buffer.alloc(4 * tile.w * tile.h, 255);
    compositeFluxOutput(output, generated, mask, width, tile, 8, page, allowed);
    expect(output[4 * (width * 6 + 9)]).toBe(0);
    expect(output[4 * (width * 6 + 10)]).toBe(
      Math.round(255 * (1 - Math.sqrt(10) / 8)),
    );
    const once = Buffer.from(output);
    allowed[width * 5 + 7] = 0;
    compositeFluxOutput(
      output,
      generated,
      mask,
      width,
      tile,
      48,
      page,
      allowed,
    );
    expect(output.equals(once)).toBe(true);
  });
});
