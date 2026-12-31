import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import { PNG } from "pngjs";
import { letteringEdits } from "../src/main/pipeline/ideogramLetteringSoundRetouch";
import type { IdeogramEdit } from "../src/main/application/ideogramEdit";
import {
  opaqueRgb,
  readLetterPixels,
  tryTensorSwatch,
} from "../src/main/runtimeSupport/nativeModelPng";
import { prepareOpaqueCropInputs } from "../src/main/inpainting/fluxCropIO";
import { nativeImage } from "electron";
import { expect, it } from "vitest";
import {
  compare,
  useRuntime,
  ink,
  raster,
  width,
  height,
  size,
  n,
} from "./nativeRasterCompare.fixture";
import {
  tryFrameTensor,
  decodeFrameTensor,
  tryFrameSwap,
  tryFramePad,
  tryFrameStencil,
  tryFrameMask,
  tryFrameOpacity,
  tryFrameGlow,
} from "../src/main/runtimeSupport/nativeModelFrame";
import {
  prepareIdeogramFrame,
  prepareIdeogramGlowFrame,
} from "../src/main/inpainting/ideogramFrame";
import { suppressInventedFluxBalloon } from "../src/main/inpainting/fluxInventedBalloon";
import { nativeImageFromMask } from "../src/main/inpainting/imageRaster";
import { nativeBitmapFromPng } from "../src/main/runtimeSupport/nativeImagePng";
function coloredGuide(w = 257, h = 259, seed = 23) {
  const image = new PNG({ width: w, height: h });
  for (let i = 0; i < image.data.length; i += 4)
    image.data.set(
      [(i * 7 + seed) % 256, (i >> 5) % 256, (i + seed) % 213, 255],
      i,
    );
  return image;
}
export function verifyFrameStages() {
  it("retains independent sketch alpha and rejects the wrong image shape on PNG fallback", async () => {
    const guide = coloredGuide(57, 61),
      source = coloredGuide(57, 61),
      sketch = coloredGuide(57, 61);
    sketch.data[3] = 108;
    const ask = letteringEdits(
      {
        transport: "rgb24",
        async edit(job) {
          expect(job.transport).toBeUndefined();
          expect(PNG.sync.read(job.refs[0]).data.equals(sketch.data)).toBe(
            true,
          );
          return PNG.sync.write(coloredGuide(61, 57));
        },
      },
      { guide, source, prompt: "반짝" },
      false,
      new AbortController().signal,
    );
    await expect(ask(5, sketch)).rejects.toThrow(/크기/);
  });
  it("preserves RGB order on letter retries and declines malformed tensors", () => {
    const input = Buffer.from([30, 50, 70, 6, 5, 10]);
    const result = compare(["tensorLetters"], () => {
      const pixels = Buffer.alloc(8);
      readLetterPixels(input, 2, pixels);
      return pixels;
    });
    expect(result).toEqual(Buffer.from([30, 50, 70, 255, 6, 5, 10, 255]));
    expect(() => readLetterPixels(input, 2, Buffer.alloc(7))).toThrow(/크기/);
    expect(tryTensorSwatch(input, 2)).toBeUndefined();
  });
  it("reuses unencoded references across attempts with the same nine pen patches on uneven tile boundaries", async () => {
    const guide = coloredGuide(),
      source = coloredGuide(257, 259, 78),
      sketch = coloredGuide(257, 259, 115);
    const session = async (transport?: IdeogramEdit["transport"]) => {
      const refs: Buffer[] = [];
      const ask = letteringEdits(
        {
          transport,
          async edit(job) {
            expect(job.transport).toBe(transport);
            for (const image of job.refs) {
              if (!job.transport) refs.push(PNG.sync.read(image).data);
              else {
                const pixels = Buffer.alloc(guide.data.length);
                readLetterPixels(image, job.width, pixels);
                refs.push(pixels);
              }
            }
            return job.refs[0];
          },
        },
        { guide, source, prompt: "번쩍" },
        false,
        new AbortController().signal,
      );
      refs.push(
        (await ask(4)).data,
        (await ask(5, sketch, undefined, "swatch")).data,
        (await ask(6, sketch, undefined, "letters")).data,
      );
      return refs;
    };
    const png = await session();
    const direct = await session("rgb24");
    expect(direct).toHaveLength(9);
    expect(direct.every((pixels, i) => pixels.equals(png[i]))).toBe(true);
    expect(direct[3].equals(source.data)).toBe(false);
  });
  it("keeps source dimensions and alpha when a second reference cannot use RGB", async () => {
    const guide = coloredGuide(53, 61),
      source = coloredGuide(53, 61);
    source.data[3] = 50;
    for (const image of [source, coloredGuide(52, 61)]) {
      const ask = letteringEdits(
        {
          transport: "rgb24",
          async edit(job) {
            expect(job.transport).toBeUndefined();
            const decoded = PNG.sync.read(job.refs[1]);
            expect(decoded.width).toBe(image.width);
            expect(decoded.data.equals(image.data)).toBe(true);
            return job.refs[0];
          },
        },
        { guide, source: image, prompt: "반짝" },
        false,
        new AbortController().signal,
      );
      expect((await ask(12)).data.equals(guide.data)).toBe(true);
    }
  });
  it("feeds identical RGB to the model with and without padding, and reverses the crop at both scales", () => {
    for (const [w, h] of [
      [128, 128],
      [256, 256],
      [313, 497],
    ]) {
      const size = { width: w, height: h };
      const original = Buffer.alloc(w * h * 4, 255);
      const stencil = new Uint8Array(w * h);
      for (let i = 0; i < stencil.length; i++) {
        original[i * 4] = i % 233;
        original[i * 4 + 1] = (i * 13) % 245;
        original[i * 4 + 2] = (i * 7) % 207;
        stencil[i] = Number(i % 17 < 5);
      }
      const input = {
        ...size,
        original,
        source: nativeImage.createFromBitmap(original, size),
        stencil,
        inkBounds: null,
      };
      const restored = compare(["frameToTensor", "tensorToFrame"], () => {
        const frame = prepareIdeogramFrame(input, 256 ** 2, true, "rgb24");
        return frame.refs.map((bytes) => frame.decode(bytes));
      });
      expect(restored[0]).toHaveLength(original.length);
      if (w <= 256) expect(restored[0].equals(original)).toBe(true);
    }
  });
  it("does not strip alpha from a translucent output and keeps model RGB order when unpacking", () => {
    const data = Buffer.from([3, 4, 5, 255, 110, 111, 112, 255]);
    const original = Buffer.from(data);
    const result = compare(["opaqueTensor"], () => {
      const ok = opaqueRgb(data, 2, 1);
      const transparent = Buffer.from(data);
      transparent[7] = 217;
      return [ok, opaqueRgb(transparent, 2, 1)];
    });
    expect(result).toEqual([Buffer.from([3, 4, 5, 110, 111, 112]), undefined]);
    expect(opaqueRgb(data, 1, 1)).toBeUndefined();
    expect(data).toEqual(original);
  });
  it("refuses clipped or translucent direct frames before touching the source", () => {
    const frame = { width: 3, height: 1 },
      crop = { x: 1, y: 0, width: 2, height: 1 };
    const pixels = Buffer.from([99, 70, 21, 255, 81, 121, 42, 0]);
    expect(tryFrameTensor(pixels, { frame, crop })).toBeUndefined();
    for (const width of [-1, 1.5, 0, 3])
      expect(
        tryFrameTensor(pixels, { frame, crop: { ...crop, width } }),
      ).toBeUndefined();
    expect(() => decodeFrameTensor(Buffer.alloc(8), { frame, crop })).toThrow(
      /크기/,
    );
    expect(() =>
      decodeFrameTensor(Buffer.alloc(9), { frame, crop: { ...crop, y: -2 } }),
    ).toThrow(/크기/);
    compare(["tensorToFrame"], () =>
      decodeFrameTensor(Buffer.alloc(9, 23), { frame, crop }),
    );
  });
  it("matches both padded references and flattens only unselected translucent pixels", () => {
    const original = raster(),
      source = nativeImage.createFromBitmap(original, size);
    const input = {
      ...size,
      source,
      original,
      stencil: ink.slice(),
      inkBounds: null,
    };
    for (const alpha of [255, 0, 127]) {
      original[3] = alpha;
      const refs = compare(
        ["frameGuide", "referenceRows", "frameInspect"],
        () =>
          prepareIdeogramFrame(input, 256 ** 2, true).refs.map((bytes) =>
            nativeImage.createFromBuffer(bytes).toBitmap(),
          ),
      );
      expect(refs).toHaveLength(2);
    }
    const stretched = Buffer.alloc(256 * 256 * 4);
    expect(
      tryFramePad(original, stretched, 256, { x: 64, y: 64, width, height }),
    ).toBe(true);
    expect(stretched.subarray(0, 4)).toEqual(original.subarray(0, 4));
    expect(stretched.subarray(-4)).toEqual(original.subarray(-4));
    original[4 * ink.indexOf(1) + 3] = 254;
    const run = () => {
      try {
        prepareIdeogramFrame(input, 256 ** 2, false);
        return "ok";
      } catch (error) {
        return String(error);
      }
    };
    const invalid = compare(["frameInspect"], run);
    expect(invalid).not.toBe("ok");
    original.fill(255);
    input.stencil.fill(0);
    const missing = compare(["frameInspect"], run);
    expect(missing).not.toBe(invalid);
    expect(missing).not.toBe("ok");
  });

  it("trims only a confirmed two-colour glow margin", () => {
    const width = 320,
      height = 272,
      original = Buffer.alloc(width * height * 4, 255);
    const stencil = new Uint8Array(width * height);
    for (let y = 106; y < 166; y++) {
      for (let x = 120; x < 200; x++) {
        const p = y * width + x;
        stencil[p] = 1;
        if (x < 160) original.set([55, 4, 255], p * 4);
      }
    }
    const input = {
      width,
      height,
      original,
      stencil,
      source: nativeImage.createFromBitmap(original, { width, height }),
      inkBounds: { x: 120, y: 106, w: 80, h: 60 },
    };
    const got = compare(["frameGlow"], () =>
      prepareIdeogramGlowFrame(input, 1024 * 768).refs.map((bytes) =>
        nativeImage.createFromBuffer(bytes).toBitmap(),
      ),
    );
    expect(got[0]).toHaveLength(320 * 256 * 4);
    original.fill(255);
    expect(tryFrameGlow(input, 60)).toBeNull();
    expect(tryFrameGlow(input, 0)).toBeUndefined();
  });

  it("keeps byte order, opacity checks and the native blue threshold independent of RGB luminance", () => {
    const bytes = raster();
    for (let i = 0; i < n; i++) bytes[4 * i] = i % 256;
    const original = Buffer.from(bytes);
    expect(tryFrameOpacity(bytes)).toBe(true);
    const mask = new Uint8Array(n);
    expect(tryFrameStencil(bytes, width, mask)).toBe(true);
    expect([...mask.slice(126, 130)]).toEqual([0, 0, 255, 255]);
    expect(tryFrameSwap(bytes, true)).toBe(false);
    expect(bytes.equals(original)).toBe(true);
    compare(["frameSwap"], () =>
      nativeBitmapFromPng({ width, height, data: bytes }),
    );
    bytes[3] = 0;
    expect(tryFrameOpacity(bytes)).toBe(false);
    expect(tryFrameSwap(bytes, false)).toBe(false);
    expect(tryFrameOpacity(bytes.subarray(0, 4))).toBeUndefined();
    expect(tryFrameSwap(bytes.subarray(0, 4), false)).toBeUndefined();
  });

  it("renders fractional image and mask ratios with nearest centre sampling", async () => {
    for (const target of [
      size,
      { width: 113, height: 79 },
      { width: 321, height: 189 },
    ]) {
      const bitmap = Buffer.alloc(4 * target.width * target.height);
      expect(tryFrameMask(ink, width, height, target, bitmap)).toBe(true);
      const result = await nativeImageFromMask(ink, width, height, target);
      expect(result.toBitmap().equals(bitmap)).toBe(true);
      for (let y = 0; y < target.height; y++) {
        const row = width * Math.floor(((y + 0.5) * height) / target.height);
        for (let x = 0; x < target.width; x++) {
          const i = row + Math.floor(((x + 0.5) * width) / target.width);
          if (
            bitmap.readUInt32LE(4 * (y * target.width + x)) !==
            (ink[i] ? 0xffffffff : 0xff000000)
          )
            throw Error("mask shifted");
        }
      }
    }
  });

  it("removes a new outline, preserves a connected stroke and never edits a real frame", () => {
    const source = Buffer.alloc(width * height * 4, 255);
    const crop = { x: 6, y: 8, w: 112, h: 114 };
    const core = {
      bounds: { x: 21, y: 23, w: 78, h: 84 },
      data: new Uint8Array(78 * 84).fill(1),
    };
    const generated = Buffer.alloc(4 * crop.w * crop.h, 255);
    const off = (x: number, y: number) =>
      4 * ((y - crop.y) * crop.w + x - crop.x);
    const ink = (x: number, y: number) =>
      source.fill(11, 4 * (width * y + x), 4 * (width * y + x) + 3);
    for (let y = 8; y < 53; y++) ink(60, y);
    for (let y = 48; y < 77; y++) for (let x = 38; x < 49; x++) ink(x, y);
    for (let n = 0; n < 2; n++) {
      for (let y = 34; y <= 92; y++)
        for (let x = 31; x <= 88; x++) {
          if (x > 32 && x < 87 && y > 35 && y < 91) continue;
          generated.fill(20, off(x, y), off(x, y) + 3);
          if (n) ink(x, y);
        }
      const snapshot = Buffer.from(generated);
      const { pixels, same } = compare(["outlineGuard"], () => {
        const pixels = suppressInventedFluxBalloon({
          source,
          width,
          crop,
          generated,
          core,
        });
        return { pixels, same: pixels === generated };
      });
      expect(generated.equals(snapshot)).toBe(true);
      expect(same).toBe(Boolean(n));
      if (!n) {
        expect(pixels[off(60, 40)]).toBe(11);
        expect(pixels[off(32, 58)]).toBe(255);
      }
    }
  });
  it("preserves the Opaque crop boundary when the original has a single translucent sample", async () => {
    const crop = {
      paddedBounds: { x: 0, y: 0, w: width, h: height },
      processSize: size,
      localMask: ink.slice(),
    };
    const image = raster();
    const frame = await prepareOpaqueCropInputs(crop, image);
    expect(frame?.original).toEqual(image);
    expect(frame?.stencil).toEqual(ink.map((v) => (v ? 255 : 0)));
    const legacy = acquireRaster();
    if (!legacy?.frameStencil) throw new Error("Missing ABI 10 stencil");
    const compatibility = useRuntime({ ...legacy, frameSolidMask: undefined });
    try {
      const prior = await prepareOpaqueCropInputs(crop, image);
      expect(prior?.original).toEqual(image);
      expect(prior?.inkBounds).toEqual(frame?.inkBounds);
      expect(prior?.stencil).toEqual(frame?.stencil);
    } finally {
      compatibility.mockRestore();
    }
    image[image.length - 1] = 254;
    expect(await prepareOpaqueCropInputs(crop, image)).toBeUndefined();
  });
}
