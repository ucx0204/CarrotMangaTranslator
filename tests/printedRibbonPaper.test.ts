import { describe, expect, it } from "vitest";
import { measurePrintedRibbons } from "../src/main/inpainting/printedRibbonPaper";
import { dilateBinaryMaskDisk } from "../src/main/inpainting/patternMaskMorphology";
import { pasteQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { maskComponents } from "../src/main/inpainting/rasterMasks";
import { drawPrintedRibbons } from "./printedRibbonPaper.fixture";

type Options = NonNullable<Parameters<typeof drawPrintedRibbons>[4]>;
const stride = 304,
  bounds = { x: 7, y: 11, w: 280, h: 192 };
const sheet = (options: Options = {}) => {
  const page = Buffer.alloc(stride * 216 * 4, 255);
  // An opaque rule above the decoration and transparency outside the frame.
  page.fill(35, 4 * (22 * stride + 35), 4 * (22 * stride + 139));
  for (let x = 35; x < 139; x++) page[4 * (22 * stride + x) + 3] = 255;
  page.fill(0, 0, 4 * stride);
  drawPrintedRibbons(page, stride, 25, 39, options);
  return page;
};

function measure(page: Buffer, box = bounds) {
  return measurePrintedRibbons(
    page,
    stride,
    box,
    maskComponents,
    dilateBinaryMaskDisk,
  );
}

function compare(options: Options) {
  const page = sheet(options),
    original = Buffer.from(page);
  const blank = sheet({ ...options, ink: "blank", lowerInk: "blank" });
  const patch = measure(page);
  expect(page.equals(original)).toBe(true);
  expect(patch).toBeDefined();
  if (!patch) throw Error("Expected both lettering rows");
  const { w, h } = bounds;
  expect(patch.bounds).toEqual(bounds);
  expect(patch.data).toHaveLength(w * h);
  expect(patch.pixels).toHaveLength(3 * w * h);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) {
    const k =
      4 * ((bounds.y + Math.floor(i / w)) * stride + bounds.x + (i % w));
    mask[i] = Number(page.readUInt32LE(k) !== blank.readUInt32LE(k));
  }
  expect(mask.some(Boolean)).toBe(true);
  expect(Buffer.from(patch.data).equals(mask)).toBe(true);
  pasteQwenPaperGradient(patch, page, stride);
  expect(page.equals(blank)).toBe(true);
}

describe("printed ribbon paper", () => {
  it.each([
    ["sloping teal", {}],
    ["uphill orange", { color: [44, 97, 213], slope: -0.25 }],
    ["downhill blue", { color: [188, 96, 51], slope: 0.25 }],
    ["horizontal reverse print", { slope: 0, reversed: true }],
    [
      "inverted angle and colour",
      { slope: 0.18, color: [81, 101, 206], reversed: true },
    ],
    ["two close but distinct stocks", { lowerTint: 5 }],
  ] as [string, Options][])(
    "repairs only the letters and soft edges on %s bands",
    (_, options) => compare(options),
  );

  it.each([
    ["no common fold", { shadow: false }],
    ["very wide gap", { gap: 32 }],
    ["narrow gap", { gap: 3 }],
    ["unequal slopes", { lowerSlope: -0.07 }],
    ["unequal heights", { lowerHeight: 24 }],
    ["a thin stripe", { lowerHeight: 13 }],
    ["a thick label", { lowerHeight: 51 }],
    ["mismatched stock", { lowerTint: 13 }],
    ["truncated printing at a deep notch", { notch: 15 }],
    ["an unprinted strip", { lowerInk: "blank" }],
    ["no ink", { ink: "blank" }],
    ["opposite lettering on the second band", { lowerInk: "opposite" }],
    ["mixed signs in one line", { lowerInk: "mixed" }],
    ["crowded solid decorations", { ink: "dense" }],
    ["tall blocks", { ink: "blocks" }],
    ["a long rule", { lowerInk: "bar" }],
    ["short dashes", { ink: "short" }],
    ["a central ornament", { ink: "cluster" }],
  ] as [string, Options][])(
    "keeps both bands unchanged for %s",
    (_, options) => {
      const page = sheet(options),
        original = Buffer.from(page);
      expect(measure(page)).toBeUndefined();
      expect(page.equals(original)).toBe(true);
    },
  );

  it("declines a transparent frame and a page without chromatic stock", () => {
    const page = sheet();
    page[4 * (bounds.y * stride + bounds.x) + 3] = 250;
    expect(measure(page)).toBeUndefined();
    expect(measure(Buffer.alloc(page.length, 255))).toBeUndefined();
  });

  it("declines an incomplete view even when the first band is still intact", () => {
    const page = sheet({ slope: 0 });
    expect(measure(page, { ...bounds, w: 236 })).toBeUndefined();
    expect(measure(page, { ...bounds, h: 114 })).toBeUndefined();
  });

  it("rejects an edge that curves into the printing", () => {
    const page = sheet({ slope: 0 });
    for (let y = 85; y < 92; y++)
      page.fill(255, 4 * (y * stride + 70), 4 * (y * stride + 140));
    expect(measure(page)).toBeUndefined();
  });

  it("rejects a fitted slope that extends beyond the crop at a cut corner", () => {
    const page = sheet({ slope: -0.25 });
    page.fill(255, 4 * 74 * stride, 4 * 77 * stride);
    expect(measure(page, { ...bounds, y: 74, h: 126 })).toBeUndefined();
  });

  it("preserves a small break in the gold rim between two letters", () => {
    const page = sheet({ slope: 0 });
    const blank = sheet({ slope: 0, ink: "blank" });
    for (const image of [page, blank])
      for (let y = 83; y < 92; y++)
        image.fill(255, 4 * (y * stride + 73), 4 * (y * stride + 81));
    const patch = measure(page);
    if (!patch) throw Error("Expected both lettering rows");
    pasteQwenPaperGradient(patch, page, stride);
    expect(page.equals(blank)).toBe(true);
  });

  it("does not sample outside the actual page", () => {
    const page = sheet();
    for (const box of [
      { w: 0 },
      { h: 1 },
      { x: -1 },
      { y: -2 },
      { x: 40 },
      { y: 25 },
      { y: 11.5 },
    ]) {
      expect(measure(page, { ...bounds, ...box })).toBeUndefined();
    }
  });
});
