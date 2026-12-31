import { prepareOpaqueCropInputs } from "../src/main/inpainting/fluxCropIO";
import { nativeImage } from "electron";
import { expect, it } from "vitest";
import {
  compare,
  ink,
  raster,
  width,
  height,
  size,
  n,
} from "./nativeRasterCompare.fixture";
import {
  tryFrameSwap,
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
export function verifyFrameStages() {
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
        ["frameGuide", "framePad", "frameInspect"],
        () => prepareIdeogramFrame(input, 256 ** 2, true).refs,
      );
      expect(refs).toHaveLength(2);
    }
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
    const got = compare(
      ["frameGlow"],
      () => prepareIdeogramGlowFrame(input, 1024 * 768).refs,
    );
    expect(nativeImage.createFromBuffer(got[0]).getSize()).toEqual({
      width: 320,
      height: 256,
    });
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
    image[image.length - 1] = 254;
    expect(await prepareOpaqueCropInputs(crop, image)).toBeUndefined();
  });
}
