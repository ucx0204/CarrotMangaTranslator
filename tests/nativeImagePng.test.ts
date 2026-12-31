import { nativeImage } from "electron";
import { PNG } from "pngjs";
import { afterEach, expect, it, vi } from "vitest";
import {
  nativeBitmapFromPng,
  plainCropColors,
  readNativeImagePng,
  tryReadOpaqueImagePng,
} from "../src/main/runtimeSupport/nativeImagePng";
import { tryWriteGrayPreview } from "../src/main/runtimeSupport/rasterPng";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

afterEach(() => vi.restoreAllMocks());

function fixture(scales = [1], lastAlpha = 255, gamma = 0) {
  const width = 37,
    height = 59;
  const source = new PNG({ width, height });
  source.gamma = gamma;
  for (let i = 0; i < width * height; i++) {
    source.data.set([i % 223, (i * 17) % 251, (i * 13 + 5) % 255, 255], 4 * i);
  }
  source.data[source.data.length - 1] = lastAlpha;
  const bytes = PNG.sync.write(source);
  const image = nativeImage.createFromBuffer(bytes);
  image.getScaleFactors = () => scales;
  return { image, source, bytes };
}

it("decodes opaque BGRA as editable RGBA without encoding the page or changing source pixels", () => {
  const { image, source, bytes } = fixture();
  const before = image.toBitmap();
  const encodePage = vi.spyOn(image, "toPNG");
  const pixels = readNativeImagePng(image);
  expect(encodePage).not.toHaveBeenCalled();
  expect(pixels.data.equals(source.data)).toBe(true);
  // The native path must keep the same metadata and plain cloneable result.
  expect(structuredClone(pixels)).toEqual(
    structuredClone(PNG.sync.read(bytes)),
  );
  expect(PNG.sync.write(pixels).equals(bytes)).toBe(true);

  const crop = new PNG({ width: 4, height: 7 });
  PNG.bitblt(pixels, crop, 11, 31, 4, 7, 0, 0);
  crop.data.fill(51);
  PNG.bitblt(crop, pixels, 0, 0, 4, 7, 11, 31);
  expect(pixels.data.equals(source.data)).toBe(false);
  expect(image.toBitmap().equals(before)).toBe(true);
  expect(image.toPNG().equals(bytes)).toBe(true);
});

it.each([0, 1, 123, 254])(
  "falls back for a single final alpha of %i even after converting earlier pixels",
  (alpha) => {
    const { image, bytes } = fixture([1], alpha);
    const before = image.toBitmap();
    const encodePage = vi.spyOn(image, "toPNG");
    const pixels = readNativeImagePng(image);
    expect(encodePage).toHaveBeenCalledTimes(1);
    expect(PNG.sync.write(pixels).equals(bytes)).toBe(true);
    expect(image.toBitmap().equals(before)).toBe(true);
  },
);

it.each([{ scales: [] }, { scales: [2] }, { scales: [1, 2] }])(
  "uses Electron representation selection for $scales",
  ({ scales }) => {
    const { image, bytes } = fixture(scales);
    const bitmap = vi.spyOn(image, "toBitmap");
    expect(PNG.sync.write(readNativeImagePng(image)).equals(bytes)).toBe(true);
    expect(bitmap).not.toHaveBeenCalled();
  },
);

it("keeps a profiled crop on the PNG path, including its gamma", () => {
  const { image, bytes } = fixture([1], 255, 1);
  const probe = new PNG({ width: 1, height: 1 });
  probe.gamma = 1;
  const tagged = nativeImage.createFromBuffer(PNG.sync.write(probe));
  vi.spyOn(image, "crop").mockReturnValue(tagged);
  const bitmap = vi.spyOn(image, "toBitmap");
  expect(plainCropColors(image)).toBe(false);
  const pixels = readNativeImagePng(image);
  expect(pixels.gamma).toBe(1);
  expect(PNG.sync.write(pixels).equals(bytes)).toBe(true);
  expect(bitmap).not.toHaveBeenCalled();
});

it("keeps PNG fallback when a color probe fails or returns an invalid header", () => {
  const { image, bytes } = fixture();
  const crop = vi.spyOn(image, "crop").mockImplementationOnce(() => {
    throw new Error("crop unavailable");
  });
  const bitmap = vi.spyOn(image, "toBitmap");
  expect(PNG.sync.write(readNativeImagePng(image)).equals(bytes)).toBe(true);
  const probe = nativeImage.createFromBuffer(bytes);
  crop.mockReturnValue(probe);
  for (const invalid of [
    Buffer.alloc(0),
    Buffer.alloc(64),
    Buffer.from(bytes),
  ]) {
    if (invalid.length === bytes.length) invalid.writeUInt32BE(0, 8);
    probe.toPNG = () => invalid;
    expect(PNG.sync.write(readNativeImagePng(image)).equals(bytes)).toBe(true);
  }
  expect(bitmap).not.toHaveBeenCalled();
});

it("rejects partial or padded bitmap buffers and preserves real PNG failures", () => {
  const { image, bytes } = fixture();
  const size = image.toBitmap().length;
  const bitmap = vi.spyOn(image, "toBitmap");
  for (const length of [0, size - 4, size + 4]) {
    bitmap.mockReturnValueOnce(Buffer.alloc(length, 255));
    expect(PNG.sync.write(readNativeImagePng(image)).equals(bytes)).toBe(true);
  }
  bitmap.mockImplementation(() => {
    throw new Error("bitmap unavailable");
  });
  expect(PNG.sync.write(readNativeImagePng(image)).equals(bytes)).toBe(true);
  vi.spyOn(image, "toPNG").mockImplementation(() => {
    throw new Error("failed PNG");
  });
  expect(() => readNativeImagePng(image)).toThrow("failed PNG");
});

it("disables bitmap reads for an unrecognized channel order", async () => {
  vi.resetModules();
  const fresh = await import("../src/main/runtimeSupport/nativeImagePng");
  const { image, bytes } = fixture();
  const probe = fixture().image;
  vi.spyOn(probe, "toBitmap").mockReturnValue(Buffer.from([1, 2, 3, 255]));
  const create = vi
    .spyOn(nativeImage, "createFromBuffer")
    .mockReturnValueOnce(probe);
  const bitmap = vi.spyOn(image, "toBitmap");
  for (let retry = 0; retry < 2; retry++) {
    expect(PNG.sync.write(fresh.readNativeImagePng(image)).equals(bytes)).toBe(
      true,
    );
  }
  const shape = { width: 200, height: 128 };
  expect(
    fresh.tryEncodePaddedReference(Buffer.alloc(4 * 200 * 128), shape, {
      ...shape,
      x: 0,
      y: 0,
    }),
  ).toBeUndefined();
  expect(create).toHaveBeenCalledTimes(1);
  expect(bitmap).not.toHaveBeenCalled();
});

it("copies opaque repairs into the probed bitmap order without encoding the page", () => {
  const { image, source, bytes } = fixture();
  const before = Buffer.from(source.data);
  // Establish the channel order separately from measuring full-page conversions.
  expect(readNativeImagePng(image).data.equals(source.data)).toBe(true);
  const create = vi.spyOn(nativeImage, "createFromBuffer");
  const bitmap = nativeBitmapFromPng(source);
  expect(create).not.toHaveBeenCalled();
  expect(bitmap.equals(image.toBitmap())).toBe(true);
  bitmap.fill(0);
  expect(source.data.equals(before)).toBe(true);
  expect(PNG.sync.write(source).equals(bytes)).toBe(true);
});

it.each([
  [0, 0],
  [1, 0],
  [123, 0],
  [254, 0],
  [255, 1],
])(
  "delegates to Electron for a repaired crop with last alpha %i and gamma %i",
  (alpha, gamma) => {
    const { image, source, bytes } = fixture([1], alpha, gamma);
    const before = Buffer.from(source.data);
    const create = vi.spyOn(nativeImage, "createFromBuffer");
    const bitmap = nativeBitmapFromPng(source);
    expect(create).toHaveBeenLastCalledWith(bytes);
    expect(bitmap.equals(image.toBitmap())).toBe(true);
    expect(source.data.equals(before)).toBe(true);
  },
);

it("uses the PNG for a failed bitmap order probe and propagates decoder failures", async () => {
  vi.resetModules();
  const fresh = await import("../src/main/runtimeSupport/nativeImagePng");
  const { image, source, bytes } = fixture();
  const create = vi
    .spyOn(nativeImage, "createFromBuffer")
    .mockImplementationOnce(() => {
      throw new Error("unavailable channel order");
    });
  expect(fresh.nativeBitmapFromPng(source).equals(image.toBitmap())).toBe(true);
  expect(create).toHaveBeenLastCalledWith(bytes);
  create.mockImplementation(() => {
    throw new Error("missing decoder");
  });
  expect(() => fresh.nativeBitmapFromPng(source)).toThrow("missing decoder");
});

it("retains all gray levels and unaligned row ends in an opaque preview", () => {
  const image = new PNG({ width: 257, height: 3 });
  const storage = Buffer.alloc(image.data.length + 8, 17);
  image.data = storage.subarray(3, storage.length - 5);
  for (let i = 0; i < image.data.length; i += 4) {
    const tone = (i / 4) % 256;
    image.data.set([tone, tone, tone, 255], i);
  }
  const unchanged = Buffer.from(storage);
  const source = nativeImage.createFromBuffer(PNG.sync.write(image));
  source.getScaleFactors = () => [1];
  const raw = tryReadOpaqueImagePng(source, "gray");
  expect(raw?.data.equals(image.data)).toBe(true);
  const bytes = tryWriteGrayPreview(image);
  if (!bytes) throw new Error("Expected an opaque grayscale preview");
  expect(bytes[25]).toBe(0);
  const decoded = PNG.sync.read(bytes);
  expect([decoded.width, decoded.height]).toEqual([257, 3]);
  expect(decoded.data.equals(image.data)).toBe(true);
  expect(storage.equals(unchanged)).toBe(true);
});

it("keeps color, alpha and gamma on Electron's preview path, including the last pixel", () => {
  const ramp = new PNG({ width: 31, height: 29 });
  ramp.data.fill(255);
  for (const channel of [0, 1, 2, 3]) {
    const index = ramp.data.length - 4 + channel;
    ramp.data[index] = 254;
    const source = nativeImage.createFromBuffer(PNG.sync.write(ramp));
    source.getScaleFactors = () => [1];
    expect(tryReadOpaqueImagePng(source, "gray")).toBeUndefined();
    expect(tryWriteGrayPreview(ramp)).toBeUndefined();
    expect(readNativeImagePng(source).data.equals(ramp.data)).toBe(true);
    ramp.data[index] = 255;
  }
  ramp.gamma = 1;
  expect(tryWriteGrayPreview(ramp)).toBeUndefined();
  ramp.gamma = 0;
  ramp.data = ramp.data.subarray(1);
  expect(tryWriteGrayPreview(ramp)).toBeUndefined();
});
