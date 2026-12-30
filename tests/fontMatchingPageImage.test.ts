import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createFontMatchingRasterReader,
  loadFontMatchingPageRaster,
} from "../src/main/fontMatchingPageImage";
import type { ImageDecodeFallback } from "../src/main/regionCrop";
import { makePage } from "./helpers/automaticFontMatchingV2Fixtures";

const readRuntime = vi.fn<ImageDecodeFallback>();
const page = { ...makePage(), imagePath: __filename };
const bgra = Buffer.from([3, 2, 1, 255]);
const image = {
  isEmpty: () => false,
  getSize: () => ({ width: 1, height: 1 }),
  toBitmap: () => bgra,
};
const empty = { ...image, isEmpty: () => true };
const nativeImage = {
  createFromPath: vi.fn(() => empty),
  createFromBuffer: vi.fn((_bytes: Buffer) => empty),
};
const originalElectron: unknown = require("electron");
const electronModule = require.cache[require.resolve("electron")];
if (!electronModule) throw new Error("Electron module was not loaded.");

beforeEach(() => {
  electronModule.exports = { nativeImage };
});

afterEach(() => {
  electronModule.exports = originalElectron;
  vi.resetAllMocks();
});

it("preserves the native bitmap for a page Electron supports", async () => {
  nativeImage.createFromPath.mockReturnValueOnce(image);
  expect(
    await loadFontMatchingPageRaster(page, undefined, readRuntime),
  ).toEqual({
    width: 1,
    height: 1,
    bgra: Uint8Array.from(bgra),
  });
  expect(nativeImage.createFromBuffer).not.toHaveBeenCalled();
  expect(readRuntime).not.toHaveBeenCalled();
});

it("reuses original pixels within one reader and reads a changed file on retry", async () => {
  const replacement = Buffer.from([96, 12, 34, 255]);
  nativeImage.createFromPath.mockReturnValueOnce(image).mockReturnValueOnce({
    ...image,
    toBitmap: () => replacement,
  });
  const first = createFontMatchingRasterReader(page);
  expect(nativeImage.createFromPath).not.toHaveBeenCalled();
  const classifier = await first(page);
  const cancelled = new AbortController();
  cancelled.abort();
  await expect(first(page, cancelled.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(await first(page)).toBe(classifier);
  expect(nativeImage.createFromPath).toHaveBeenCalledTimes(1);
  expect((await createFontMatchingRasterReader(page)(page)).bgra).toEqual(
    Uint8Array.from(replacement),
  );
  expect(nativeImage.createFromPath).toHaveBeenCalledTimes(2);
});

it("borrows exactly the BGRA pixels from a native bitmap with an offset", async () => {
  const storage = Buffer.alloc(16, 42);
  const view = storage.subarray(5, 9);
  bgra.copy(view);
  nativeImage.createFromPath.mockReturnValueOnce({
    ...image,
    toBitmap: () => view,
  });
  const raster = await loadFontMatchingPageRaster(page, undefined, readRuntime);
  expect(raster.bgra.buffer).toBe(storage.buffer);
  expect(raster.bgra.byteOffset).toBe(view.byteOffset);
  expect(raster.bgra).toEqual(Uint8Array.from(bgra));
  expect(Buffer.isBuffer(raster.bgra)).toBe(false);
  expect(readRuntime).not.toHaveBeenCalled();
});

it("decodes an unsupported original with the bundled runtime", async () => {
  const signal = new AbortController().signal;
  const png = Buffer.from("converted-png");
  nativeImage.createFromBuffer.mockImplementation((bytes) =>
    bytes.equals(png) ? image : empty,
  );
  readRuntime.mockResolvedValueOnce(png);
  expect(
    (await loadFontMatchingPageRaster(page, signal, readRuntime)).bgra,
  ).toEqual(Uint8Array.from(bgra));
  expect(readRuntime).toHaveBeenCalledWith(page.imagePath, signal);
});

it("stops a cancelled conversion before handing the bitmap to inference", async () => {
  const controller = new AbortController();
  readRuntime.mockImplementationOnce(async () => {
    controller.abort();
    return Buffer.from("converted-png");
  });
  await expect(
    loadFontMatchingPageRaster(page, controller.signal, readRuntime),
  ).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(nativeImage.createFromBuffer).toHaveBeenCalledTimes(1);
});

it("rejects the page if both image decoders fail", async () => {
  readRuntime.mockResolvedValueOnce(null);
  await expect(
    loadFontMatchingPageRaster(page, undefined, readRuntime),
  ).rejects.toThrow("decode the original");
});
