import { describe, expect, it } from "vitest";
import { buildPatternTextMask } from "../src/main/inpainting/patternTextMask";

describe("pattern text mask", () => {
  it("uses the full cropped stride and last row for colored ink sampled every second pixel", () => {
    const width = 291,
      height = 63;
    const box = { x: 5, y: 2, w: 281, h: 59 };
    const bitmap = Buffer.alloc(width * height * 4 + 5, 248).subarray(5);
    const mask = new Uint8Array(box.w * box.h);
    for (let y = 0; y < box.h; y++) {
      const start = (box.y + y) * width + box.x;
      bitmap.fill(1, 4 * (start - 3), 4 * start);
      if (y < box.h - 18) continue;
      bitmap.fill(
        Buffer.from([20, 230, 189, 255]),
        4 * (start + box.w - 9),
        4 * (start + box.w),
      );
      mask.fill(1, (y + 1) * box.w - 9, (y + 1) * box.w);
    }
    const before = Buffer.from(bitmap);
    const result = buildPatternTextMask(bitmap, width, height, box, 0);
    expect(result).toEqual({ strategy: "adaptive", count: 9 * 18, mask });
    expect(bitmap.equals(before)).toBe(true);
  });

  it("excludes undersampled crops and paper without significant contrast", () => {
    const background = createBitmap(40, 40, 157);
    for (const n of [2, 40]) {
      expect(
        buildPatternTextMask(background, 40, 40, { x: 0, y: 0, w: n, h: n }, 1),
      ).toEqual({ count: 0, mask: new Uint8Array(n * n), strategy: "none" });
    }
  });
  it("keeps negative lettering clear of the neighboring dark title plate", () => {
    const width = 57,
      height = 44;
    const bitmap = createBitmap(width, height, 11);
    fillRect(bitmap, width, { x: 5, y: 8, w: 8, h: 23 }, 248);
    fillRect(bitmap, width, { x: 39, y: 6, w: 7, h: 19 }, 235);
    const r = buildPatternTextMask(
      bitmap,
      width,
      height,
      { x: 1, y: 1, w: 55, h: 41 },
      1,
      { focusRect: { x: 2, y: 4, w: 16, h: 28 } },
    );
    expect(r.strategy).toBe("adaptive");
    expect(r.mask[14 * 55 + 4]).toBe(1);
    expect(r.mask[14 * 55 + 38]).toBe(0);
  });
  it("uses Otsu retry for low-contrast text that adaptive thresholds miss", () => {
    const width = 40;
    const height = 40;
    const bitmap = createBitmap(width, height, 180);
    fillRect(bitmap, width, { x: 15, y: 13, w: 8, h: 12 }, 165);

    const result = buildPatternTextMask(
      bitmap,
      width,
      height,
      { x: 0, y: 0, w: width, h: height },
      1,
      { focusRect: { x: 12, y: 10, w: 16, h: 18 } },
    );

    expect(result.strategy).toBe("otsu");
    expect(result.count).toBeGreaterThan(80);
    expect(result.mask[18 * width + 18]).toBe(1);
  });

  it("keeps a high-contrast bubble outline outside the source box", () => {
    const width = 48;
    const height = 48;
    const bitmap = createBitmap(width, height, 248);
    drawRectOutline(bitmap, width, { x: 7, y: 7, w: 34, h: 34 }, 10);
    fillRect(bitmap, width, { x: 20, y: 17, w: 7, h: 15 }, 10);

    const result = buildPatternTextMask(
      bitmap,
      width,
      height,
      { x: 0, y: 0, w: width, h: height },
      3,
      { focusRect: { x: 16, y: 14, w: 16, h: 21 } },
    );

    expect(result.strategy).toBe("adaptive");
    expect(result.mask[24 * width + 23]).toBe(1);
    expect(result.mask[7 * width + 24]).toBe(0);
    expect(result.mask[24 * width + 7]).toBe(0);
  });
});

function createBitmap(width: number, height: number, value: number): Buffer {
  const bitmap = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      writePixel(bitmap, width, x, y, value);
    }
  }
  return bitmap;
}

function fillRect(
  bitmap: Buffer,
  width: number,
  rect: { x: number; y: number; w: number; h: number },
  value: number,
): void {
  for (let y = rect.y; y < rect.y + rect.h; y += 1) {
    for (let x = rect.x; x < rect.x + rect.w; x += 1) {
      writePixel(bitmap, width, x, y, value);
    }
  }
}

function drawRectOutline(
  bitmap: Buffer,
  width: number,
  rect: { x: number; y: number; w: number; h: number },
  value: number,
): void {
  for (let x = rect.x; x < rect.x + rect.w; x += 1) {
    writePixel(bitmap, width, x, rect.y, value);
    writePixel(bitmap, width, x, rect.y + rect.h - 1, value);
  }
  for (let y = rect.y; y < rect.y + rect.h; y += 1) {
    writePixel(bitmap, width, rect.x, y, value);
    writePixel(bitmap, width, rect.x + rect.w - 1, y, value);
  }
}

function writePixel(
  bitmap: Buffer,
  width: number,
  x: number,
  y: number,
  value: number,
): void {
  const offset = (y * width + x) * 4;
  bitmap[offset] = value;
  bitmap[offset + 1] = value;
  bitmap[offset + 2] = value;
  bitmap[offset + 3] = 255;
}
