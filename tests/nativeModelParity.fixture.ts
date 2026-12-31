import { PNG } from "pngjs";
import { it, expect } from "vitest";
import { deepStrictEqual } from "node:assert/strict";
import {
  readReference,
  writeResult,
} from "../src/main/runtimeSupport/nativeModelPng";
import {
  composeExternalLetteringRaster,
  composeExternalBackgroundRaster,
} from "../src/main/mcp/mcpExternalImageRaster";
import { invertLetteringRgb } from "../src/main/pipeline/codexLetteringColorInversion";
import {
  restoreHiddenPixels,
  flattenImageRedaction,
  projectImageRedactionCrop,
} from "../src/main/imageRedactionPixels";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import {
  compare,
  ink,
  n,
  width,
  height,
  size,
  word,
  raster,
} from "./nativeRasterCompare.fixture";
import { createLayoutCacheCodec } from "../src/main/bubbleLayout/layoutCacheCodec";
import { zstdCompress, zstdDecompressSync } from "node:zlib";

function asset(pixel: (i: number) => number[]) {
  const image = new PNG({ width, height });
  for (let i = 0; i < n; i++) image.data.set(pixel(i), 4 * i);
  return PNG.sync.write(image);
}

export function verifyModelStages() {
  it("keeps RGB and RGBA tensors byte-identical when converting PNG rows for diffusion", () => {
    for (const channels of [3, 4]) {
      const rgba = channels === 4;
      const buffer = Buffer.from(
        Array.from(
          { length: n * channels },
          (_, i) => (i * 37 + (i >> 5)) % 256,
        ),
      );
      const image = new PNG({ width, height });
      image.data = buffer;
      const packed = PNG.sync.write(image, {
        colorType: rgba ? 6 : 2,
        inputColorType: rgba ? 6 : 2,
        inputHasAlpha: rgba,
      });
      const output = writeResult(buffer, width, height, channels);
      deepStrictEqual(output, packed);
      const expected = rgba ? buffer.filter((_, i) => i % 4 !== 3) : buffer;
      deepStrictEqual(readReference(packed), { width, height, rgb: expected });
    }
    const image = new PNG({ width, height });
    image.data.fill(255);
    image.gamma = 0.45;
    expect(readReference(PNG.sync.write(image))).toBeUndefined();
    expect(writeResult(image.data, width, height - 1, 4)).toBeUndefined();
    expect(writeResult(Buffer.alloc(n), width, height, 1)).toBeUndefined();
  });

  it("keeps every out-of-patch pixel and both mask counts, even for hidden colours", () => {
    const image = asset((i) => [i, 255 - i, i % 18, i % 7 ? 255 : 0]);
    const mask = asset((i) => (ink[i] ? [255, 255, 255, 255] : [0, 0, 0, 255]));
    const protectedMask = asset((i) =>
      i % 7 ? [0, 0, 0, 255] : [255, 255, 255, 255],
    );
    const base = asset((i) => [2, i, 22, 69]);
    const inputs = { ...size, image, mask, protectedMask };
    const rect = { x: 0, y: 0, w: width, h: height };
    const result = compare(
      [
        "binarySelection",
        "selectionMask",
        "pasteLetters",
        "pasteBackground",
        "clearLetters",
        "invertLetters",
      ],
      () => {
        const letters = composeExternalLetteringRaster(inputs);
        const layer = composeExternalLetteringRaster({
          ...inputs,
          letteringPatch: { rect, base },
        });
        const page = composeExternalBackgroundRaster({
          ...inputs,
          rect,
          pageWidth: width,
          pageHeight: height,
          before: raster(),
          pixels: PNG.sync.read(image).data,
        });
        const inverted = PNG.sync.read(image);
        invertLetteringRgb(inverted);
        return { letters, layer, page, inverted: inverted.data };
      },
    );
    expect(result.page.selectedPixels).toBeGreaterThan(1);
    expect(result.layer.protectedPixels).toBe(Math.ceil(n / 7));
    expect(result.inverted[1]).toBe(255);
    expect(result.inverted[4]).toBe(254);
    const run = () => {
      const capture = (fn: () => unknown) => {
        try {
          fn();
          return "accepted";
        } catch (e) {
          return String(e);
        }
      };
      return [
        capture(() =>
          composeExternalLetteringRaster({ ...inputs, mask: image }),
        ),
        capture(() =>
          composeExternalBackgroundRaster({
            ...size,
            image,
            rect,
            pageWidth: width,
            pageHeight: height,
            before: raster(),
            pixels: raster(),
          }),
        ),
      ];
    };
    expect(compare(["binarySelection", "pasteBackground"], run)).not.toContain(
      "accepted",
    );
  });

  it("includes every hidden source footprint and restores alpha in either selection mode", () => {
    const mask = Uint8Array.from(ink, (bit, i) =>
      bit && i % 27 ? (i % 3 ? 255 : 17) : 0,
    );
    mask[(word.y - 3) * width + word.x - 3] = 1;
    const pixels = raster();
    for (let i = 0; i < n; i += 3) pixels[4 * i + 3] = i % 256;
    const result = compare(
      [
        "redactionStart",
        "redactionCrop",
        "restoreHidden",
        "redactWhite",
        "protectCrop",
      ],
      () => {
        const preview = flattenImageRedaction(pixels, mask);
        const restored = Buffer.alloc(n * 4, 22);
        const editable = Buffer.from(restored);
        restoreHiddenPixels(pixels, restored, mask);
        restoreHiddenPixels(pixels, editable, mask, "editable");
        const project = (bits: Uint8Array, w: number, h: number) =>
          projectImageRedactionCrop(bits, size, word, { width: w, height: h });
        return {
          preview,
          restored,
          editable,
          up: project(mask, 723, 563),
          down: project(mask, 17, 23),
          empty: project(new Uint8Array(n), 611, 611),
          blank: project(new Uint8Array(n), 55, 55),
        };
      },
    );
    expect(result.empty).toBeNull();
    expect(result.up?.[0]).toBe(255);
  });

  it("preserves odd cache tails and bytes before and after a complete cooperative slice", async () => {
    if (typeof zstdCompress !== "function") return;
    const raw = Buffer.alloc(2 * 1024 * 1024 + 513);
    for (let i = 0; i < raw.length; i++)
      raw[i] = (i * 131 + Math.floor(i / 13)) % 251;
    const source = Buffer.alloc(raw.length + 2, 71);
    raw.copy(source, 1);
    const slice = source.subarray(1, 1 + raw.length);
    const codec = createLayoutCacheCodec();
    const packed = await codec.pack(slice);
    deepStrictEqual(zstdDecompressSync(packed), slice);
    deepStrictEqual(await codec.unpack(packed), raw);
    deepStrictEqual(await codec.unpack(Buffer.from(packed)), raw);
    expect([source[0], source.at(-1)]).toEqual([71, 71]);
    const baseline = Buffer.from(slice);
    expect(
      acquireRaster()?.cacheTiles?.(
        84,
        Uint8Array.of(1),
        slice,
        new Uint8Array(84),
      ),
    ).toBeUndefined();
    deepStrictEqual(slice, baseline);
  });
}
