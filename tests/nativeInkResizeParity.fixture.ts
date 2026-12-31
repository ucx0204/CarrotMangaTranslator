import { createHash } from "node:crypto";
import { nativeImage } from "electron";
import { PNG } from "pngjs";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import {
  canResizeReference,
  createLayerReader,
  fitRgbRows,
  restoreSmallInk,
  tryLayerBitmap,
} from "../src/main/pipeline/ideogramLetteringLayerContrast";
import {
  fitLetteringReference,
  letteringLayerUrl,
} from "../src/main/pipeline/ideogramLetteringRaster";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import {
  compare,
  useRuntime as mockRuntime,
} from "./nativeRasterCompare.fixture";

// Captured from the Windows Electron best-quality filter before ABI 14.
// Only the 17 x 5 compatibility sample gets a host replacement. Larger
// surfaces below use the production kernels and independent byte digests.
const probe = Buffer.from(
  "FyUUTz40Gnw4PCZsREMmiVRMMoU1IzmBZVQ5pys0MmpVRTmcGiUjTDg4PHs8OCFtNDMseWBJKZ1DOkp/Y0hOryUiLVQwK093RTorfiEyJFxLMyaFPis1akowM49eQTuOOzJBhXFYTrYUGy9LPyo9fiQlHkw2Lxp5RjkkeD1ELX1hQzajPSg0blQ5Q55DQit4OTcwf1ZKOJUnNixfQzI3g0Q5NHRTMjOibFtBrUI5Tot9ZFvGFR81TD01Tn4uOzJgQSAmkA==",
  "base64",
);
const target = { width: 107, height: 108 };
function sample() {
  const image = new PNG({ width: 61, height: 53 });
  for (let i = 0; i < image.width * image.height; i++)
    image.data.set([i * 23, i * 13 + (i >> 3), i * 113, 255], 4 * i);
  return image;
}
function rgb(image: PNG) {
  return PNG.sync.write(image, { colorType: 2 });
}
function digest(data: Uint8Array) {
  return createHash("sha256").update(data).digest("hex");
}
function matchingHost() {
  const lib = acquireRaster();
  const resize = lib?.inkResizeLayer;
  assert.isDefined(resize);
  const binding = mockRuntime({
    ...lib,
    inkResizeLayer: (...args) => resize(...args),
  });
  const create = nativeImage.createFromBitmap;
  const decode = nativeImage.createFromBuffer;
  const input = vi
    .spyOn(nativeImage, "createFromBuffer")
    .mockImplementation((bytes, options) => {
      if (bytes.readUInt32BE(16) !== 17 || bytes.readUInt32BE(20) !== 5)
        return decode(bytes, options);
      const image = PNG.sync.read(bytes);
      for (let i = 0; i < image.data.length; i += 4) {
        const [r, g, b, a] = image.data.subarray(i, i + 4);
        const premultiply = (channel: number) =>
          Math.round((channel * a) / 255);
        image.data.set([premultiply(b), premultiply(g), premultiply(r), a], i);
      }
      return Object.assign(create(image.data, { width: 17, height: 5 }), {
        getScaleFactors: () => [1],
      });
    });
  const spy = vi
    .spyOn(nativeImage, "createFromBitmap")
    .mockImplementation((bytes, size) => {
      const image = create(bytes, size);
      if (size.width === 17 && size.height === 5)
        image.resize = () =>
          Object.assign(create(probe, { width: 7, height: 7 }), {
            getScaleFactors: () => [1],
          });
      if (size.width === 257 && size.height === 128) {
        const png = image.toPNG();
        image.toPNG = () => PNG.sync.write(straight(png));
      }
      return image;
    });
  return () => {
    spy.mockRestore();
    input.mockRestore();
    binding.mockRestore();
  };
}

// The test host preserves premultiplied channels in its PNG. Specify
// round-half-up as one of the two valid unpremultiplication conventions.
function straight(bytes: Buffer) {
  const image = PNG.sync.read(bytes);
  const { data } = image;
  for (let k = 0; k < data.length; k += 4) {
    const a = data[k + 3];
    if (a)
      for (let i = 0; i < 3; i++)
        data[k + i] = Math.round((255 * data[k + i]) / a);
  }
  return image;
}

export function verifyInkSurfaceParity() {
  it("retains the host on unavailable kernels and a changed or unreadable resize filter", () => {
    const bytes = rgb(sample());
    const check = () => canResizeReference(bytes, target);
    const lib = acquireRaster();
    const resize = lib?.inkResizeLayer;
    assert.isDefined(resize);
    expect(check()).toBe(false);
    for (const inkResizeLayer of [undefined, () => 0, () => 1]) {
      const binding = mockRuntime({ inkFitReference: () => 0, inkResizeLayer });
      try {
        expect(check()).toBe(false);
        expect(check()).toBe(false);
      } finally {
        binding.mockRestore();
      }
    }
    const binding = mockRuntime({
      ...lib,
      inkResizeLayer: (...args) => resize(...args),
    });
    const create = vi
      .spyOn(nativeImage, "createFromBitmap")
      .mockImplementationOnce(() => {
        throw Error("no bitmap");
      });
    try {
      expect(check()).toBe(false);
    } finally {
      create.mockRestore();
      binding.mockRestore();
    }
  });

  it("leaves transparent rows and fully opaque strokes unchanged outside the restored rim", () => {
    const binding = mockRuntime({ layerBitmap: () => 0 });
    try {
      expect(tryLayerBitmap(sample())).toBeUndefined();
    } finally {
      binding.mockRestore();
    }
    for (const value of [255, 0, 138]) {
      const pixels = compare(["tinyStrokes"], () => {
        const layer = new PNG({ width: 32, height: 35 });
        layer.data.set([value, value, value, 255], 4 * 511);
        restoreSmallInk(layer, 0.64);
        return layer.data;
      });
      expect(pixels[3]).toBe(0);
    }
  });

  describe("compatible lettering filter", () => {
    beforeEach(matchingHost);
    it("keeps the original inset paper when erasure changes every border pixel", () => {
      const image = sample();
      const bytes = rgb(image);
      const copy = Buffer.from(bytes);
      const pair: {
        margin?: { width: number; height: number; pixel: Buffer };
      } = {};
      const fit = acquireRaster()?.inkFitReference;
      assert.isDefined(fit);
      const out = Buffer.alloc(4 * 8 * 5, 91);
      const status = fit(
        8,
        Buffer.alloc((8 * 3 + 1) * 5),
        Uint32Array.of(0, 0, 8, 5, 8, 0),
        Buffer.alloc(4),
        out,
      );
      if (status === 0) {
        expect(out.every((v) => v === 91)).toBe(true);
        expect(canResizeReference(bytes, target)).toBe(false);
        return;
      }
      expect(status).toBe(1);
      const original = fitLetteringReference(bytes, target, pair);
      expect(digest(original.data)).toBe(
        "e925038acd44903ca8d3582487a99644e8221fa6f41a7e4d17da340922d6fe17",
      );
      expect(pair.margin).toEqual({
        width: 61,
        height: 53,
        pixel: Buffer.from([122, 125, 129, 255]),
      });
      image.data.fill(255);
      expect(digest(fitLetteringReference(rgb(image), target, pair).data)).toBe(
        "f28e67bb5787603d30ece095733600dbfab7049dfdbb0265da3be77d74b1a80b",
      );
      expect(bytes.equals(copy)).toBe(true);
    });

    it("checks image metadata and leaves rejected RGB scanlines on the host path", () => {
      const image = sample();
      const bytes = rgb(image);
      for (const size of [
        image,
        { width: 3, height: 9 },
        { width: 8193, height: 4 },
        { width: 8192, height: 8192 },
      ])
        expect(canResizeReference(bytes, size)).toBe(false);
      expect(canResizeReference(PNG.sync.write(image), target)).toBe(false);
      const tiny = rgb(new PNG({ width: 5, height: 5 }));
      expect(canResizeReference(tiny, target)).toBe(false);
      expect(canResizeReference(bytes, { width: 8, height: 53 })).toBe(false);
      expect(canResizeReference(bytes, { width: 61, height: 7 })).toBe(false);
      expect(
        fitLetteringReference(bytes, { width: 11, height: 10 }).width,
      ).toBe(11);
      image.gamma = 0.45;
      expect(fitLetteringReference(rgb(image), target).height).toBe(
        target.height,
      );
      expect(
        fitRgbRows({ rows: Buffer.alloc(31), width: 61 }, target, {
          x: 0,
          y: 0,
          w: 44,
          h: 57,
        }),
      ).toBeUndefined();
      const corrupt = Buffer.from(bytes);
      corrupt[41] ^= 255;
      expect(() => fitLetteringReference(corrupt, target)).toThrow();
    });

    it("keeps the alpha clamp, channel order and exact eightfold reduction", () => {
      const layer = new PNG({ width: 88, height: 72 });
      for (let i = 0; i < layer.data.length; i++)
        layer.data[i] = (i * 47 + (i >> 3) * 13) & 255;
      const input = Buffer.from(layer.data);
      const read = createLayerReader(PNG.sync.read);
      const size = { width: 11, height: 9 };
      const resize = acquireRaster()?.inkResizeLayer;
      assert.isDefined(resize);
      const out = Buffer.alloc(11 * 9 * 4, 59);
      const status = resize(88, layer.data, Uint32Array.of(11), out);
      if (status === 0) {
        expect(out.every((v) => v === 59)).toBe(true);
        expect(read(layer, size)).toBeUndefined();
        return;
      }
      expect(status).toBe(1);
      expect(digest(out)).toBe(
        "90c823bbebb6afeb765e61e8cb9afe76dd7479839de565a0f7baa30ff5b6aa9c",
      );
      const result = read(layer, size);
      assert.isDefined(result);
      expect(digest(result.data)).toBe(
        "492a01c2a8867281808f1c8a2d34a69ae9b37dffb5c913393588f2b8a03a8953",
      );
      expect(layer.data.equals(input)).toBe(true);
      expect(read(layer, { width: 10, height: 9 })).toBeUndefined();
      expect(read(layer, { width: 11, height: 8 })).toBeUndefined();
      expect(read(layer, { width: 3, height: 4 })).toBeUndefined();
      expect(
        read(new PNG({ width: 9, height: 7 }), { width: 4, height: 3 }),
      ).toBeUndefined();
      layer.gamma = 0.45;
      expect(read(layer, size)).toBeUndefined();
      layer.gamma = 0;
      layer.data = layer.data.subarray(1);
      expect(read(layer, size)).toBeUndefined();
    });

    it("exports a verified layer directly at its displayed size", () => {
      const image = sample();
      if (!canResizeReference(rgb(image), target)) return;
      image.data.fill(Buffer.from([17, 49, 81, 255]));
      const url = letteringLayerUrl(image, { width: 21, height: 17 });
      const shown = PNG.sync.read(Buffer.from(url.split(",")[1], "base64"));
      expect([shown.width, shown.height]).toEqual([21, 17]);
      expect(shown.data.equals(image.data.subarray(0, shown.data.length))).toBe(
        true,
      );
    });
  });
}
