import { letteringLayerUrl } from "../src/main/pipeline/ideogramLetteringRaster";
import { nativeImage } from "electron";
import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";
import {
  createLayerReader,
  paddedReference,
} from "../src/main/pipeline/ideogramLetteringLayerContrast";
import { compare, useRuntime } from "./nativeRasterCompare.fixture";

function hostImage(data: Buffer, width: number) {
  const image = nativeImage.createFromBitmap(data, {
    width,
    height: data.length / (width * 4),
  });
  return Object.assign(image, { getScaleFactors: () => [1] });
}

// The test host swaps channels but leaves them premultiplied. Exercise
// both valid conventions for a half-step on the way back to PNG.
function decode(bytes: Buffer, up: boolean) {
  const pixels = PNG.sync.read(bytes);
  const { data } = pixels;
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    for (let c = 0; c < 3; c++) {
      const value = a ? (data[i + c] * 255) / a : 0;
      data[i + c] = up ? Math.round(value) : Math.ceil(value - 0.5);
    }
  }
  return pixels;
}

export function verifyInkBitmaps() {
  it("disables an incompatible straight-colour probe without changing subsequent bitmap reads", () => {
    const img = hostImage(Buffer.alloc(16, 255), 2);
    for (const issue of ["gamma", "fault", "transparent red"]) {
      const decodeProbe = vi.fn((bytes: Buffer) => {
        if (issue === "fault") throw Error("unsupported encoder");
        const data = decode(bytes, true);
        if (issue === "gamma") data.gamma = 0.45;
        else data.data.fill(9, 0, 3);
        return data;
      });
      const read = createLayerReader(decodeProbe);
      expect(read(img)).toBeUndefined();
      expect(read(img)).toBeUndefined();
      expect(decodeProbe).toHaveBeenCalledOnce();
    }
    const multiscale = Object.assign(img, { getScaleFactors: () => [1, 2] });
    const read = createLayerReader(PNG.sync.read);
    expect(read(multiscale)).toBeUndefined();
  });
  it("resizes an opaque layer identically when the host accepts directly premultiplied input", () => {
    const layer = new PNG({ width: 48, height: 56 });
    for (let i = 0; i < layer.data.length; i += 4)
      layer.data.set([23, i % 211, 54, 255], i);
    const target = { width: 24, height: 26 };
    const direct = hostImage(
      Buffer.from([19, 11, 7, 255, 32, 64, 127, 127]),
      2,
    );
    const fromBuffer = vi.spyOn(nativeImage, "createFromBuffer");
    try {
      // The portable pass consumes its own PNG. Only the byte-order probe
      // receives the simulated premultiplied host response.
      const portable = () =>
        PNG.sync.read(
          Buffer.from(letteringLayerUrl(layer, target).split(",")[1], "base64"),
        ).data;
      const without = useRuntime({}).mockReturnValue(null);
      const expected = portable();
      without.mockRestore();
      fromBuffer.mockReturnValueOnce(direct);
      const result = portable();
      expect(result.equals(expected)).toBe(true);
      expect(fromBuffer).toHaveBeenCalledTimes(2);
      const img = vi
        .spyOn(nativeImage, "createFromBitmap")
        .mockImplementationOnce(() => {
          throw Error("unavailable bitmap");
        });
      try {
        expect(portable().equals(expected)).toBe(true);
        expect(portable().equals(expected)).toBe(true);
        expect(img).toHaveBeenCalledOnce();
      } finally {
        img.mockRestore();
      }
    } finally {
      fromBuffer.mockRestore();
    }
  });

  it("reads every channel and alpha value with the host's actual half-step rounding", () => {
    const bitmap = Buffer.alloc(256 * 256 * 4);
    for (let a = 0; a < 256; a++) {
      for (let c = 0; c < 256; c++) {
        const i = (a * 256 + c) * 4;
        bitmap[i] = Math.min(c, a);
        bitmap[i + 1] = Math.min(255 - c, a);
        bitmap[i + 2] = Math.floor((c * a) / 255);
        bitmap[i + 3] = a;
      }
    }
    const image = hostImage(bitmap, 256);
    const encoded = image.toPNG();
    for (const up of [true, false]) {
      let probes = 0;
      const read = createLayerReader((bytes) => {
        probes++;
        return decode(bytes, up);
      });
      const expected = decode(encoded, up).data;
      compare(["layerStraight"], () => read(image)?.data ?? expected);
      expect(read(image)?.data.equals(expected)).toBe(true);
      expect(probes).toBe(1);
    }
    expect(image.toBitmap().equals(bitmap)).toBe(true);
    const unsupported = createLayerReader(PNG.sync.read);
    expect(unsupported(image)).toBeUndefined();
    expect(unsupported(image)).toBeUndefined();
  });

  it("keeps the same paper for an opaque crop and its erasure, and flattens translucent input", () => {
    const data = Buffer.alloc(68 * 42 * 4);
    for (let i = 0; i < data.length; i += 4)
      data.set([i % 53, 87, 183 + (i % 67), 255], i);
    const frame = { x: 10, y: 11, w: 68, h: 42 },
      size = { width: 93, height: 69 };
    const fit = (pixel?: Buffer) =>
      paddedReference(hostImage(data, 68), size, frame, pixel);
    const read = (pixel?: Buffer) => {
      const { padded, pixel: paper } = fit(pixel);
      return { data: padded.data, paper };
    };
    const { paper } = compare(["referencePad"], () => read());
    expect(paper[0]).toBeGreaterThan(180);
    data.fill(255);
    const clean = compare(["referencePad"], () => read(paper));
    expect(clean.data.subarray(0, 4)).toEqual(paper);
    data.set([16, 63, 81, 123]);
    const alpha = compare([], () => read());
    const k = 4 * (frame.y * size.width + frame.x);
    expect(alpha.data[k + 3]).toBe(255);
    expect(alpha.data[k]).toBeGreaterThan(81);
  });
}
