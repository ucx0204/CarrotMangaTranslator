import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";
import {
  fitLetteringReference,
  letteringLayerUrl,
  originalLetteringCrops,
} from "../src/main/pipeline/ideogramLetteringRaster";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

it("crops source boxes in request order while blanking blocked neighbors, even outside the batch", async () => {
  const root = await mkdtemp(join(tmpdir(), "lettering-reference-"));
  try {
    const imagePath = join(root, "page.png");
    const original = new PNG({ width: 40, height: 20 });
    for (let i = 0; i < 800; i++)
      original.data.set([i % 40, Math.floor(i / 40), 17, 255], i * 4);
    const bytes = PNG.sync.write(original);
    await writeFile(imagePath, bytes);
    const first = {
      ...makeBlock(),
      bbox: { x: 4, y: 2, w: 12, h: 8 },
      bboxSpace: "pixels" as const,
      renderBbox: { x: 8, y: 9, w: 10, h: 9 },
      renderBboxSpace: "pixels" as const,
    };
    const second = {
      ...makeBlock(),
      id: "second",
      bbox: { x: 500, y: 500, w: 250, h: 250 },
      bboxSpace: "normalized_1000" as const,
      textRole: "sound" as const,
    };
    const protectedBlock = {
      ...first,
      id: "blocked",
      bbox: { x: 12, y: 0, w: 8, h: 12 },
      imageGenerationBlocked: "sexual" as const,
    };
    const page = {
      ...makePage(),
      width: 40,
      height: 20,
      imagePath,
      inpaintedImagePath: join(root, "unavailable.png"),
      blocks: [first, second, protectedBlock],
    };
    const crops = await originalLetteringCrops(page, [second, first]);
    const [sound, dialogue] = crops.map((bytes) => PNG.sync.read(bytes));
    expect(sound).toMatchObject({ width: 10, height: 5 });
    expect(sound.data.subarray(0, 4)).toEqual(Buffer.from([20, 10, 17, 255]));
    expect(dialogue).toMatchObject({ width: 12, height: 8 });
    const expected = new PNG({ width: 12, height: 8 });
    PNG.bitblt(original, expected, 4, 2, 12, 8, 0, 0);
    for (let y = 0; y < 8; y++)
      expected.data.fill(255, (y * 12 + 8) * 4, (y + 1) * 12 * 4);
    expect(dialogue.data).toEqual(expected.data);
    const mask = new PNG({ width: 40, height: 20 });
    mask.data.fill(255);
    mask.data[4 * (5 + 3 * 40)] = 0;
    const [reviewed] = await originalLetteringCrops(page, [first], {
      summary: "",
      editProtection: {
        strokes: [],
        maskDataUrl:
          "data:image/png;base64," + PNG.sync.write(mask).toString("base64"),
      },
      regions: [
        {
          id: "excluded",
          action: "keep",
          role: "sound",
          sourceText: "protected",
          translatedText: "",
          direction: "horizontal",
          background: "artwork",
          reason: "",
          sourceBbox: { x: 200, y: 0, w: 50, h: 500 },
          renderBbox: first.renderBbox,
        },
      ],
    });
    expected.data.fill(255, 13 * 4, 14 * 4);
    for (let y = 0; y < 8; y++)
      expected.data.fill(255, (y * 12 + 4) * 4, (y * 12 + 6) * 4);
    expect(PNG.sync.read(reviewed).data).toEqual(expected.data);
    await expect(
      originalLetteringCrops(page, [protectedBlock]),
    ).rejects.toThrow("영역 개수");
    await expect(
      originalLetteringCrops({ ...page, width: 41 }, [first]),
    ).rejects.toThrow("해상도");
    expect(await readFile(imagePath)).toEqual(bytes);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects undecodable originals and flattens transparent source pixels against white", () => {
  const size = { width: 3, height: 1 };
  expect(() => fitLetteringReference(Buffer.from("invalid"), size)).toThrow(
    "읽을 수 없습니다",
  );
  const source = new PNG({ ...size });
  source.data.set([2, 4, 6, 0, 0, 255, 0, 128, 9, 10, 11, 255]);
  const result = fitLetteringReference(PNG.sync.write(source), size);
  expect(Array.from(result.data)).toEqual([
    255, 255, 255, 255, 127, 255, 127, 255, 9, 10, 11, 255,
  ]);
});

it("centers the unwarped original on its own border color without adding another panel", () => {
  const source = new PNG({ width: 10, height: 20 });
  const paper = Buffer.from([225, 219, 200, 255]);
  source.data.fill(paper);
  for (let y = 2; y < 18; y++)
    source.data.fill(0, (y * 10 + 2) * 4, (y * 10 + 8) * 4);
  source.data.set([1, 2, 3, 255], 4 * (3 * 10 + 2));
  const size = { width: 36, height: 23 };
  const result = fitLetteringReference(PNG.sync.write(source), size);
  expect(result).toMatchObject(size);
  const pixel = (x: number, y: number) =>
    result.data.subarray((y * 36 + x) * 4, (y * 36 + x) * 4 + 4);
  expect(pixel(0, 0)).toEqual(paper);
  expect(pixel(35, 22)).toEqual(paper);
  expect(pixel(15, 4)).toEqual(Buffer.from([1, 2, 3, 255]));
  expect(pixel(17, 5)).toEqual(Buffer.from([255, 255, 255, 255]));
});

it("keeps fitted paper outside a paired edit identical even when the erased border changes colour", () => {
  const size = { width: 36, height: 23 };
  const swatch = (w: number, r: number, g: number, b: number) => {
    const src = new PNG({ width: w, height: 20 });
    src.data.fill(Buffer.from([r, g, b, 255]));
    return PNG.sync.write(src);
  };
  const pair = {};
  const art = swatch(10, 106, 103, 90),
    paper = swatch(10, 69, 69, 69);
  const original = fitLetteringReference(art, size, pair);
  const clean = fitLetteringReference(paper, size, pair);
  const unpaired = fitLetteringReference(paper, size);
  expect(original.data.equals(fitLetteringReference(art, size).data)).toBe(
    true,
  );
  const rgba = (im: PNG, x: number, y: number) =>
    Array.from(im.data.subarray((y * 36 + x) * 4, (y * 36 + x + 1) * 4));
  for (const [x, y] of [
    [3, 3],
    [17, 0],
    [35, 22],
    [17, 22],
  ]) {
    expect(rgba(clean, x, y)).toEqual(rgba(original, x, y));
    expect(rgba(clean, x, y)).not.toEqual(rgba(unpaired, x, y));
  }
  expect(rgba(clean, 18, 12)).toEqual([69, 69, 69, 255]);
  expect(rgba(original, 18, 12)).toEqual([106, 103, 90, 255]);
  const unrelated = fitLetteringReference(swatch(8, 2, 3, 4), size, pair);
  expect(rgba(unrelated, 0, 0)).toEqual([2, 3, 4, 255]);
});

it("restores contrast only after two-axis reduction, clearing RGB where opacity became zero", () => {
  const source = new PNG({ width: 8, height: 2 });
  const original = Buffer.from(source.data);
  for (const [index, opacity] of [18, 100, 160, 241].entries())
    original.set([54, 44, 14, opacity], index * 8);
  source.data.set(original);
  function decode(width: number, height: number) {
    const data = letteringLayerUrl(source, { width, height });
    expect(data.startsWith("data:image/png;base64,")).toBe(true);
    return PNG.sync.read(Buffer.from(data.split(",")[1], "base64"));
  }
  expect(decode(4, 2).data).toEqual(original);
  expect(decode(8, 1).data).toEqual(original);
  const reduced = decode(4, 1);
  expect(reduced).toMatchObject({ width: 4, height: 1 });
  expect(Array.from(reduced.data)).toEqual([
    0, 0, 0, 0, 54, 44, 14, 92, 54, 44, 14, 170, 54, 44, 14, 255,
  ]);
  expect(source.data).toEqual(original);
});

function shortPrint(layer: PNG, density?: number) {
  const target = { width: 52, height: 36 };
  const url = letteringLayerUrl(layer, target, density);
  const output = PNG.sync.read(Buffer.from(url.split(",")[1], "base64"));
  expect(output).toMatchObject(target);
  return output;
}

function patch(
  image: PNG,
  x: number,
  y: number,
  width: number,
  height: number,
  tone: number,
) {
  for (let j = y; j < y + height; j++)
    for (let i = x; i < x + width; i++)
      image.data.set([tone, tone, tone, 255], (j * image.width + i) * 4);
}

function rowAt(image: PNG, y: number) {
  return Array.from({ length: image.width }, (_, i) => {
    const k = (image.width * y + i) * 4;
    return [image.data[k], image.data[k + 3]];
  });
}

it("recovers opaque gray strokes and a white rim on tiny hand lettering without closing the space between stems", () => {
  const layer = new PNG({ width: 208, height: 144 });
  patch(layer, 60, 52, 24, 40, 131);
  patch(layer, 84, 52, 5, 40, 216);
  patch(layer, 89, 52, 24, 40, 131);
  patch(layer, 128, 52, 12, 40, 131);
  const before = Buffer.from(layer.data);
  const standard = rowAt(shortPrint(layer), 18);
  const current = rowAt(shortPrint(layer, 0.06), 18);
  const dark = current.filter(([tone, alpha]) => alpha === 255 && tone < 100);
  expect(standard[16]).toEqual([131, 255]);
  expect(dark.length).toBeGreaterThan(15);
  expect(current.some(([tone, a]) => tone === 255 && a > 200)).toBe(true);
  expect(
    current
      .slice(17, 24)
      .some(([tone, a]) => tone >= 200 && tone <= 216 && a === 255),
  ).toBe(true);
  expect(current[0]).toEqual([0, 0]);
  expect(current.at(-1)).toEqual([0, 0]);
  expect(layer.data).toEqual(before);
});

it("leaves an edge-aligned, empty or already full-height hand on the standard fit", () => {
  const layer = new PNG({ width: 208, height: 144 });
  const same = () =>
    expect(shortPrint(layer, 0.18).data).toEqual(shortPrint(layer).data);
  same();
  patch(layer, 72, 18, 64, 110, 160);
  same();
  layer.data.fill(0);
  patch(layer, 0, 54, 68, 34, 161);
  same();
});

it("preserves solid ink, white paper and colored pixels in small prints", () => {
  for (const color of [
    [0, 0, 0, 255],
    [255, 255, 255, 255],
    [153, 156, 172, 255],
  ]) {
    const layer = new PNG({ width: 208, height: 144 });
    for (let y = 52; y < 92; y++)
      for (let x = 60; x < 148; x++)
        layer.data.set(color, 4 * (y * layer.width + x));
    const result = shortPrint(layer, 0.1);
    expect(rowAt(result, 18)[26]).toEqual([color[0], 255]);
    for (let k = 0; k < result.data.length; k += 4)
      if (result.data[k + 3])
        expect(Array.from(result.data.subarray(k, k + 4))).toEqual(color);
  }
});
