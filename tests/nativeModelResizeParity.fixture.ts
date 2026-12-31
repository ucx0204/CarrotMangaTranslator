import { createHash } from "node:crypto";
import { nativeImage } from "electron";
import { useRuntime as mockRuntime } from "./nativeRasterCompare.fixture";
import { describe, vi, beforeEach, it, expect, assert } from "vitest";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import { tryFrameTensor } from "../src/main/runtimeSupport/nativeModelFrame";
import {
  fullTensor,
  tryScaledOutput,
  tryScaledReference,
} from "../src/main/runtimeSupport/nativeModelResize";

// Captured with the shipping Windows Electron best-quality resize. A
// nearest-neighbour NativeImage mock cannot characterize the edge phase.
const samples = [
  {
    w: 28,
    h: 209,
    width: 25,
    height: 125,
    mono: true,
    x: 8,
    y: 1,
    right: 1,
    bottom: 1,
    encoded: "d2ee9418fe80a08e30c78abeca8608820d6c00d113ee1768904e23dfd87aa6ee",
    decoded: "c99a9552fd391f659765f0e761d2bfd70f500afd5d29743a564075f694614596",
  },
  {
    w: 40,
    h: 189,
    width: 45,
    height: 214,
    mono: false,
    x: 2,
    y: 5,
    right: 4,
    bottom: 4,
    encoded: "c6e4bab1eeb825fc2d99135a1b815f5dbef1fd383c6fcfa9c98388c2784ad76b",
    decoded: "7252e8b8e9503d3562d09ea6d616b93e0e2ad8f63f44caa9b3a93dc5f703af41",
  },
];

function pixels(w: number, h: number, mono: boolean) {
  const bytes = Buffer.alloc(w * h * 4, 255);
  let value = 17;
  for (let i = 0; i < bytes.length; i += 4) {
    value = (Math.imul(value, 0x45d9f3b) + 11) >>> 0;
    bytes[i] = value;
    bytes[i + 1] = mono ? value : value >>> 9;
    bytes[i + 2] = mono ? value : value >>> 17;
  }
  return bytes;
}
function digest(data: Buffer) {
  return createHash("sha256").update(data).digest("hex");
}

// A captured 7x3 BGRA probe gives only this suite the host resizer.
// Use a fresh binding identity to keep the compatibility check scoped.
function host() {
  const native = acquireRaster();
  const resize = native?.resizeModelFrame;
  assert.isDefined(resize);
  const binding = mockRuntime({
    ...native,
    resizeModelFrame: (...args) => resize(...args),
  });
  const create = nativeImage.createFromBitmap;
  const probe = Buffer.from(
    "ezUH//+wbP9Fj1L/Zuqc/4gdt//KjrX/mmsK/1CWW//Be2n/YWib/5ioWv9FZI7/oJGA/2wxa/8k9q7/gkZl/3xA4//JZRf/Aqtl/3aUS/89AMv/",
    "base64",
  );
  const spy = vi
    .spyOn(nativeImage, "createFromBitmap")
    .mockImplementation((bytes, size) => {
      const image = create(bytes, size);
      if (size.width === 8 && size.height === 2)
        image.resize = () => create(probe, { width: 7, height: 3 });
      return image;
    });
  return () => {
    spy.mockRestore();
    binding.mockRestore();
  };
}
export function verifyModelResizeStages() {
  it("declines a different host resize filter", () => {
    const src = fullTensor({ width: 24, height: 17 });
    expect(
      tryScaledOutput(Buffer.alloc(24 * 17 * 3), src, {
        width: 26,
        height: 22,
      }),
    ).toBeUndefined();
  });
  it("retains the host resizer when the native kernel declines the filter probe", () => {
    const binding = mockRuntime({ resizeModelFrame: () => 0 });
    try {
      expect(
        tryScaledOutput(
          Buffer.alloc(16 * 20 * 3),
          fullTensor({ width: 16, height: 20 }),
          { width: 18, height: 24 },
        ),
      ).toBeUndefined();
    } finally {
      binding.mockRestore();
    }
  });
  describe("compatible host resize filter", () => {
    beforeEach(host);
    referenceTests();
  });
}
function referenceTests() {
  it.each(samples)(
    "preserves encoded and decoded model pixels across a $w by $h crop",
    (s) => {
      const apply = acquireRaster()?.resizeModelFrame;
      assert.isDefined(apply);
      const { w, h, x, y, width, height, right, bottom } = s;
      const padded = (a: number, b: number) => ({
        frame: { width: a + x + right, height: b + y + bottom },
        crop: { x, y, width: a, height: b },
      });
      const original = pixels(w, h, s.mono);
      const image = Object.assign(
        nativeImage.createFromBitmap(original, { width: w, height: h }),
        { getScaleFactors: () => [1] },
      );
      const model = padded(width, height),
        source = padded(w, h);
      const rgb = tryFrameTensor(original, source);
      assert.isDefined(rgb);
      const target = { width, height };
      const out = tryScaledOutput(rgb, source, target);
      const encoded = tryScaledReference(image, model, 3);
      const gray = tryScaledReference(image, model, 1);
      const auto = tryScaledReference(image, model, "control");
      const buf = Buffer.alloc(width * height * 4, 59);
      const ready = apply(
        source.frame.width,
        rgb,
        Uint32Array.of(x, y, w, h, width, 4),
        buf,
      );
      if (ready === 0) {
        expect([out, encoded, gray, auto]).toEqual([
          undefined,
          undefined,
          undefined,
          undefined,
        ]);
        expect(buf.every((v) => v === 59)).toBe(true);
        return;
      }
      expect(ready).toBe(1);
      assert.isDefined(encoded);
      assert.isDefined(out);
      expect(buf.equals(out)).toBe(true);
      expect(digest(buf)).toBe(s.decoded);
      expect(digest(encoded)).toBe(s.encoded);
      expect(auto).toEqual(s.mono ? gray : encoded);
      if (s.mono)
        expect(gray?.equals(encoded.filter((_, i) => i % 3 === 0))).toBe(true);
      else expect(gray).toBeUndefined();
      expect(image.toBitmap().equals(original)).toBe(true);
    },
  );
  it("keeps colour control frames on the host with a legacy binding", () => {
    const size = { width: 32, height: 24 };
    const image = Object.assign(
      nativeImage.createFromBitmap(pixels(32, 24, false), size),
      { getScaleFactors: () => [1] },
    );
    const model = fullTensor({ width: 40, height: 32 });
    const binding = mockRuntime({
      ...acquireRaster(),
      controlColor: undefined,
    });
    try {
      expect(tryScaledReference(image, model, "control")).toBeUndefined();
    } finally {
      binding.mockRestore();
    }
  });
  it("leaves multi-scale, translucent, clipped or malformed reference images on the host", () => {
    const src = { width: 24, height: 27 };
    const target = { width: 30, height: 32 };
    const input = pixels(24, 27, true);
    const model = fullTensor(target);
    const image = Object.assign(nativeImage.createFromBitmap(input, src), {
      getScaleFactors: () => [1, 2],
    });
    expect(tryScaledReference(image, model, 3)).toBeUndefined();
    image.getScaleFactors = () => [1];
    expect(tryScaledReference(image, fullTensor(src), 3)).toBeUndefined();
    expect(
      tryScaledReference(image, fullTensor({ width: 15, height: 30 }), 3),
    ).toBeUndefined();
    expect(
      tryScaledReference(
        image,
        { ...model, crop: { ...model.crop, x: -1 } },
        3,
      ),
    ).toBeUndefined();
    expect(tryScaledOutput(input, model, src)).toBeUndefined();
    expect(
      tryScaledOutput(input, model, { ...src, width: Number.NaN }),
    ).toBeUndefined();
    input[input.length - 1] = 254;
    image.toBitmap = () => input;
    expect(tryScaledReference(image, model, 1)).toBeUndefined();
    expect(tryScaledReference(image, model, "control")).toBeUndefined();
    image.toBitmap = () => input.subarray(4);
    expect(tryScaledReference(image, model, 3)).toBeUndefined();
  });
}
