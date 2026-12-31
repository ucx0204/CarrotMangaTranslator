import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs";

vi.mock("node:path", async (original) => {
  const path = await original<typeof import("node:path")>();
  return { ...path, basename: vi.fn(path.basename) };
});

vi.mock("node:fs", async (original) => ({
  ...(await original<typeof import("node:fs")>()),
  existsSync: vi.fn(),
}));

const load = vi.fn();
const unload = vi.fn();
const version = vi.fn();
const chapterBlocks = vi.fn();
const planes = vi.fn(),
  gray = vi.fn();
const samples = vi.fn(),
  classify = vi.fn();
const distance = vi.fn(),
  grid = vi.fn(),
  disk = vi.fn();
const change = vi.fn(),
  scan = vi.fn(),
  rgba = vi.fn(),
  color = vi.fn();
const runtimeDir = join(__dirname, "../src/app-runtime");
const native = () => import("../src/main/runtimeSupport/nativeRaster");
const dll = "carrot_raster.dll";
beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.spyOn(process, "platform", "get").mockReturnValue("win32");
  vi.spyOn(process, "arch", "get").mockReturnValue("x64");
  vi.mocked(fs.existsSync).mockReturnValue(true);
  const loader = await import("../src/main/runtimeModuleLoader");
  vi.spyOn(loader, "loadRuntimeModuleFromDirectory").mockReturnValue({ load });
  version.mockReturnValue(8);
  planes.mockReturnValue(1);
  gray.mockReturnValue(1);
  samples.mockReturnValue(1);
  classify.mockReturnValue(0);
  color.mockReturnValue(1);
  rgba.mockReturnValue(1);
  scan.mockReturnValue(1);
  grid.mockReturnValue(1);
  disk.mockReturnValue(1);
  distance.mockReturnValue(1);
  change.mockReturnValue(1);
  load.mockReturnValue({
    unload,
    func: (name: string) => {
      if (name.includes("chapter_blocks")) return chapterBlocks;
      if (name.includes("byte_planes")) return planes;
      if (name.includes("lettering_gray")) return gray;
      if (name.includes("pattern_samples")) return samples;
      if (name.includes("pattern_ink")) return classify;
      return name.includes("color_scanlines")
        ? color
        : name.includes("rgba_scanlines")
          ? rgba
          : name.includes("mask_scanlines")
            ? scan
            : name.includes("_abi")
              ? version
              : name.includes("mask_distances")
                ? grid
                : name.includes("dilate")
                  ? disk
                  : name.includes("distances")
                    ? distance
                    : change;
    },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

it("shares a single ABI-checked native module and passes slices without copying", async () => {
  const { tryInkDistances, tryBitmapDifference } = await native();
  const a = new Uint8Array(1026).subarray(2),
    b = new Uint16Array(1025).subarray(1);
  expect(tryInkDistances(a, 32, b, true)).toBe(true);
  expect(distance).toHaveBeenCalledWith(a, b, 1024, 32, 1);
  expect(distance.mock.calls[0][0]).toBe(a);
  expect(distance.mock.calls[0][1]).toBe(b);
  const image = Buffer.alloc(65541).subarray(5),
    mask = new Uint8Array(16384);
  expect(tryBitmapDifference(image, image, mask)).toBe(true);
  expect(change).toHaveBeenCalledWith(image, image, mask, mask.length);
  expect(load).toHaveBeenCalledWith(join(runtimeDir, dll));
  expect(
    (await import("../src/main/runtimeModuleLoader"))
      .loadRuntimeModuleFromDirectory,
  ).toHaveBeenCalledWith(runtimeDir, "nativeFfi");
  expect(version).toHaveBeenCalledTimes(1);
  distance.mockReturnValueOnce(0);
  expect(tryInkDistances(a, 32, b, false)).toBe(false);
});

it("keeps small images, bad dimensions and potentially aliased or shared writes in JS", async () => {
  const { tryInkDistances, tryBitmapDifference } = await native();
  const a = new Uint8Array(1024),
    b = new Uint16Array(1024);
  for (const width of [2.25, 31, 0, -1, Infinity])
    expect(tryInkDistances(a, width, b, true)).toBe(false);
  expect(tryInkDistances(a, 32, b.subarray(1), true)).toBe(false);
  expect(tryInkDistances(a.subarray(0, 32), 4, b.subarray(0, 32), true)).toBe(
    false,
  );
  expect(tryInkDistances(new Uint8Array(b.buffer, 0, 1024), 32, b, true)).toBe(
    false,
  );
  expect(
    tryInkDistances(new Uint8Array(new SharedArrayBuffer(1024)), 32, b, true),
  ).toBe(false);
  expect(
    tryInkDistances(a, 32, new Uint16Array(new SharedArrayBuffer(2048)), true),
  ).toBe(false);
  const large = Buffer.alloc(65536),
    mask = new Uint8Array(16384);
  expect(tryBitmapDifference(large, large.subarray(1), mask)).toBe(false);
  expect(tryBitmapDifference(large, large, large.subarray(0, 16384))).toBe(
    false,
  );
  expect(tryBitmapDifference(large, large, mask.subarray(2))).toBe(false);
  expect(load).not.toHaveBeenCalled();
});

it("disables a mismatched library before calling any kernel", async () => {
  version.mockReturnValue(1);
  const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  const { tryInkDistances } = await native();
  for (let i = 0; i < 2; i++)
    expect(
      tryInkDistances(new Uint8Array(1024), 32, new Uint16Array(1024), true),
    ).toBe(false);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(unload).toHaveBeenCalledOnce();
  expect(distance).not.toHaveBeenCalled();
});

it("continues to work if the Apple Silicon binary was not built", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  vi.spyOn(process, "arch", "get").mockReturnValue("arm64");
  vi.mocked(fs.existsSync).mockReturnValue(false);
  const { tryBitmapDifference } = await native();
  const bytes = Buffer.alloc(65536);
  expect(tryBitmapDifference(bytes, bytes, new Uint8Array(16384))).toBe(false);
  expect(fs.existsSync).toHaveBeenCalledWith(
    join(runtimeDir, "libcarrot_raster.dylib"),
  );
  expect(load).not.toHaveBeenCalled();
});
it("passes the true extent and seed view to both native page mask kernels", async () => {
  const { tryMaskDistances, tryDilateDisk } = await native();
  const mask = new Uint8Array(2055).subarray(7);
  const distanceGrid = new Float32Array(2049).subarray(1);
  const result = new Uint8Array(2052).subarray(4);
  expect(tryMaskDistances(mask, 32, distanceGrid)).toBe(true);
  expect(grid).toHaveBeenCalledWith(mask, distanceGrid, 2048, 32);
  expect(tryDilateDisk(mask, 64, 3, result)).toBe(true);
  expect(disk).toHaveBeenCalledWith(mask, result, 2048, 64, 3);
  for (const radius of [-1, 0, 1.5, 65, Infinity])
    expect(tryDilateDisk(mask, 32, radius, result)).toBe(false);
  expect(tryDilateDisk(mask, 32, 1, mask)).toBe(false);
  expect(tryMaskDistances(mask, 11, distanceGrid)).toBe(false);
  expect(
    tryMaskDistances(
      new Uint8Array(distanceGrid.buffer, 0, 2048),
      32,
      distanceGrid,
    ),
  ).toBe(false);
  expect(
    tryMaskDistances(
      mask,
      32,
      new Float32Array(new SharedArrayBuffer(mask.length * 4)),
    ),
  ).toBe(false);
  expect(grid).toHaveBeenCalledTimes(1);
  expect(disk).toHaveBeenCalledTimes(1);
});
it.each(["disk", "maskDistance"])(
  "falls back once when %s raises an ABI exception",
  async (name) => {
    const { tryMaskDistances, tryDilateDisk } = await native();
    const mask = new Uint8Array(4096),
      out = new Uint8Array(mask.length);
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    (name === "disk" ? disk : grid).mockImplementation(() => {
      throw new Error("loader");
    });
    if (name === "disk") expect(tryDilateDisk(mask, 64, 1, out)).toBe(false);
    else
      expect(tryMaskDistances(mask, 64, new Float32Array(mask.length))).toBe(
        false,
      );
    expect(tryDilateDisk(mask, 64, 1, out)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  },
);
it("lends bounded, nonoverlapping grayscale scanlines in both directions", async () => {
  const { transformMaskScanlines } = await native();
  const pixels = 128 * 128;
  const input = new Uint8Array(pixels + 8).subarray(8);
  const rows = transformMaskScanlines(pixels, 128, input, "filter");
  expect(rows).toHaveLength(pixels + 128);
  expect(scan).toHaveBeenCalledWith(input, pixels, rows, pixels + 128, 128, 0);
  expect(scan.mock.calls[0][0]).toBe(input);
  expect(rows?.buffer).not.toBe(input.buffer);
  if (!rows) throw new Error("expected rows");
  const output = transformMaskScanlines(pixels, 128, () => rows, "unfilter");
  expect(output).toHaveLength(pixels);
  expect(scan).toHaveBeenLastCalledWith(
    rows,
    pixels + 128,
    output,
    pixels,
    128,
    1,
  );
  expect(output?.buffer).not.toBe(rows.buffer);
  expect(load).toHaveBeenCalledTimes(1);
});

it("skips invalid mask shapes and avoids inflation without a native reader", async () => {
  const { transformMaskScanlines: run } = await native();
  const input = vi.fn(() => new Uint8Array(16384));
  for (const [pixels, width] of [
    [16384, 4.5],
    [16383, 1],
    [16384, 0],
    [16384, 127],
    [Infinity, 1],
  ])
    expect(run(pixels, width, input, "filter")).toBeUndefined();
  expect(load).not.toHaveBeenCalled();
  vi.mocked(fs.existsSync).mockReturnValue(false);
  expect(run(16384, 128, input, "unfilter")).toBeUndefined();
  expect(run(16384, 128, input, "filter")).toBeUndefined();
  expect(input).not.toHaveBeenCalled();
});

it("never passes a shared view or truncated scanline across the ABI", async () => {
  const { transformMaskScanlines: run } = await native();
  expect(
    run(16384, 128, new Uint8Array(new SharedArrayBuffer(16384)), "filter"),
  ).toBeUndefined();
  expect(run(16384, 128, new Uint8Array(16384), "unfilter")).toBeUndefined();
  expect(scan).not.toHaveBeenCalled();
  const input = new Uint8Array(16384);
  scan.mockReturnValueOnce(0);
  expect(run(16384, 128, input, "filter")).toBeUndefined();
  const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  scan.mockImplementation(() => {
    throw Error("fault");
  });
  expect(run(16384, 128, input, "filter")).toBeUndefined();
  expect(run(16384, 128, input, "filter")).toBeUndefined();
  expect(warn).toHaveBeenCalledOnce();
  expect(scan).toHaveBeenCalledTimes(2);
});

it("leaves ordinary data errors visible and unloads an older library at entry", async () => {
  const { transformMaskScanlines: run } = await native();
  version.mockReturnValue(2);
  const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  const read = vi.fn(() => new Uint8Array(16512));
  expect(run(16384, 128, read, "unfilter")).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledOnce();
  expect(unload).toHaveBeenCalledOnce();
  expect(scan).not.toHaveBeenCalled();
});

it("passes exact straight RGBA slices, rejecting invalid or shared views before loading", async () => {
  const { filterRgbaScanlines } = await native();
  const size = 128 * 128 * 4;
  const input = Buffer.alloc(size + 7).subarray(7);
  for (const w of [0, 127, 128.5, Infinity])
    expect(filterRgbaScanlines(input, w)).toBeUndefined();
  expect(filterRgbaScanlines(input.subarray(1), 128)).toBeUndefined();
  expect(filterRgbaScanlines(input.subarray(4), 1)).toBeUndefined();
  expect(
    filterRgbaScanlines(new Uint8Array(new SharedArrayBuffer(size)), 128),
  ).toBeUndefined();
  expect(load).not.toHaveBeenCalled();
  const output = filterRgbaScanlines(input, 128);
  expect(output).toHaveLength(size + 128);
  expect(output?.buffer).not.toBe(input.buffer);
  expect(rgba).toHaveBeenCalledWith(input, size, output, size + 128, 128);
  expect(rgba.mock.calls[0][0]).toBe(input);
  expect(scan).not.toHaveBeenCalled();
  rgba.mockReturnValueOnce(0);
  expect(filterRgbaScanlines(input, 128)).toBeUndefined();
  const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  rgba.mockImplementationOnce(() => {
    throw Error("bad filter");
  });
  expect(filterRgbaScanlines(input, 128)).toBeUndefined();
  expect(filterRgbaScanlines(input, 128)).toBeUndefined();
  expect(warn).toHaveBeenCalledOnce();
  expect(rgba).toHaveBeenCalledTimes(3);
});

it.each(["old", "incomplete"])(
  "unloads an %s ABI once even on the worker path",
  async (kind) => {
    const { filterRgbaScanlines } = await native();
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    if (kind === "old") version.mockReturnValueOnce(3);
    else
      load.mockReturnValueOnce({
        unload,
        func: (name: string) => {
          if (name.includes("_abi")) return version;
          throw Error("missing export");
        },
      });
    const input = Buffer.alloc(128 * 128 * 4);
    for (let i = 0; i < 2; i++)
      expect(filterRgbaScanlines(input, 128)).toBeUndefined();
    expect(load).toHaveBeenCalledOnce();
    expect(unload).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
    expect(rgba).not.toHaveBeenCalled();
  },
);

it.each([3, 4] as const)(
  "decodes complete %i-channel rows into an independent RGBA buffer",
  async (bpp) => {
    const { unfilterColorScanlines: decode } = await native();
    const bytes = 128 * (128 * bpp + 1);
    const rows = Buffer.alloc(bytes + 3).subarray(3);
    const inflate = vi.fn(() => rows);
    const data = decode(128, 128, bpp, inflate);
    expect(inflate).toHaveBeenCalledWith(bytes);
    expect(Buffer.isBuffer(data)).toBe(true);
    expect(data).toHaveLength(65536);
    expect(data?.buffer).not.toBe(rows.buffer);
    expect(color).toHaveBeenCalledWith(rows, bytes, data, 65536, 128, bpp);
    expect(color.mock.calls[0][0]).toBe(rows);
    expect(rgba).not.toHaveBeenCalled();
  },
);

it("rejects invalid dimensions and unsafe color rows before a native call", async () => {
  const { unfilterColorScanlines: decode } = await native();
  const inflate = vi.fn();
  for (const args of [
    [16, 16],
    [128, 0],
    [128, 128.5],
    [0, 128],
    [1, 536870911],
    [128, 4194304],
  ]) {
    expect(decode(args[0], args[1], 4, inflate)).toBeUndefined();
  }
  expect(decode(128, 128, 2 as 3, inflate)).toBeUndefined();
  expect(inflate).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
  const bytes = 128 * 513;
  expect(decode(128, 128, 4, () => undefined)).toBeUndefined();
  expect(decode(128, 128, 4, () => Buffer.alloc(bytes - 1))).toBeUndefined();
  expect(
    decode(128, 128, 4, () => new Uint8Array(new SharedArrayBuffer(bytes))),
  ).toBeUndefined();
  expect(color).not.toHaveBeenCalled();
});

it("keeps bad color data separate from unavailable or failing native code", async () => {
  const { unfilterColorScanlines: decode } = await native();
  const read = vi.fn((bytes: number) => Buffer.alloc(bytes));
  const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  color.mockReturnValueOnce(0);
  expect(decode(128, 128, 3, read)).toBeUndefined();
  expect(warn).not.toHaveBeenCalled();
  color.mockImplementationOnce(() => {
    throw Error("unavailable");
  });
  expect(decode(128, 128, 3, read)).toBeUndefined();
  expect(decode(128, 128, 3, read)).toBeUndefined();
  expect(warn).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledTimes(2);
  expect(color).toHaveBeenCalledTimes(2);
});

it("declines ABI 4 before inflating pixels or touching partial results", async () => {
  const { unfilterColorScanlines: decode } = await native();
  version.mockReturnValueOnce(4);
  const read = vi.fn();
  const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  expect(decode(128, 128, 4, read)).toBeUndefined();
  expect(unload).toHaveBeenCalledOnce();
  expect(warn).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
  expect(color).not.toHaveBeenCalled();
});

const crop = { x: 4, y: 3, w: 32, h: 32 };
const limits = {
  darkCutoff: 89.5,
  brightCutoff: 145.75,
  edgeThreshold: 18.5,
  medianColor: { r: 110, g: 119, b: 115 },
  minimumColorDistance: 34,
};
const page = () => Buffer.alloc(40 * 40 * 4 + 3, 171).subarray(3);

it("passes strided source views, exact sample dimensions and the same ordered tone grid", async () => {
  const { tryPatternSamples, tryPatternInk } = await native();
  const image = page(),
    before = Buffer.from(image);
  const sample = tryPatternSamples(image, 40, crop, 3);
  if (!sample) throw new Error("expected a strided sample");
  expect(sample.pixelCount).toBe(1024);
  expect(sample.luminanceSamples).toHaveLength(121);
  const [
    input,
    bytes,
    stride,
    width,
    step,
    grid,
    n,
    ordered,
    size,
    channels,
    bins,
  ] = samples.mock.calls[0];
  expect([bytes, stride, width, step, n, size, bins]).toEqual([
    (31 * 40 + 32) * 4,
    40,
    32,
    3,
    1024,
    121,
    768,
  ]);
  expect(input.buffer).toBe(image.buffer);
  expect(input.byteOffset).toBe(image.byteOffset + 4 * (40 * 3 + 4));
  expect(grid).toBe(sample.luminances);
  expect(ordered).toBe(sample.luminanceSamples);
  channels[17] = 7;
  channels[256 + 15] = 8;
  channels[512 + 13] = 9;
  expect([
    sample.redSamples[17],
    sample.greenSamples[15],
    sample.blueSamples[13],
  ]).toEqual([7, 8, 9]);
  const result = tryPatternInk(image, 40, crop, grid, limits);
  if (!result) throw new Error("zero pixels is a valid native classification");
  expect(result.count).toBe(0);
  const [pixels, length, pitch, w, tones, mask, count, cutoffs, fields] =
    classify.mock.calls[0];
  expect(pixels.buffer).toBe(image.buffer);
  expect(pixels.byteOffset).toBe(input.byteOffset);
  expect([length, pitch, w, count, fields]).toEqual([bytes, 40, 32, 1024, 7]);
  expect(tones).toBe(grid);
  expect(mask).toBe(result.mask);
  expect(mask.buffer).not.toBe(grid.buffer);
  expect(cutoffs).toEqual(
    Float64Array.of(89.5, 145.75, 18.5, 110, 119, 115, 34),
  );
  expect(image).toEqual(before);
});

it("keeps invalid crops, overlapping, shared and inconsistent grids out of the native path", async () => {
  const { tryPatternSamples, tryPatternInk } = await native();
  const image = page(),
    grid = new Float32Array(1024);
  for (const box of [
    { ...crop, x: -1 },
    { ...crop, y: 4.5 },
    { ...crop, w: 0 },
    { ...crop, h: -1 },
    { ...crop, x: 9 },
    { ...crop, y: 9 },
    { ...crop, h: 31 },
  ]) {
    expect(tryPatternSamples(image, 40, box, 1)).toBeUndefined();
    expect(tryPatternInk(image, 40, box, grid, limits)).toBeUndefined();
  }
  for (const step of [0, -1, 1.1, NaN])
    expect(tryPatternSamples(image, 40, crop, step)).toBeUndefined();
  expect(
    tryPatternSamples(
      Buffer.from(new SharedArrayBuffer(image.length)),
      40,
      crop,
      1,
    ),
  ).toBeUndefined();
  for (const field of [
    grid.subarray(1),
    new Float32Array(image.buffer, 0, 1024),
    new Float32Array(new SharedArrayBuffer(4096)),
  ]) {
    expect(tryPatternInk(image, 40, crop, field, limits)).toBeUndefined();
  }
  for (const minimumColorDistance of [NaN, -1, Infinity])
    expect(
      tryPatternInk(image, 40, crop, grid, { ...limits, minimumColorDistance }),
    ).toBeUndefined();
  expect(load).not.toHaveBeenCalled();
});

it("discards partial native results and retries cleanly after rejected inputs", async () => {
  const { tryPatternSamples, tryPatternInk } = await native();
  const image = page(),
    grid = new Float32Array(1024);
  samples.mockImplementationOnce((...args) => {
    args[5].fill(122);
    return 0;
  });
  expect(tryPatternSamples(image, 40, crop, 1)).toBeUndefined();
  expect(tryPatternSamples(image, 40, crop, 1)?.luminances[0]).toBe(0);
  for (const bad of [-1, 0.5, 1025]) {
    classify.mockImplementationOnce((...args) => {
      args[5].fill(1);
      return bad;
    });
    expect(tryPatternInk(image, 40, crop, grid, limits)).toBeUndefined();
  }
  expect(tryPatternInk(image, 40, crop, grid, limits)?.mask[0]).toBe(0);
});

it.each(["old ABI", "missing", "sample error", "ink error"] as const)(
  "retains portable low-contrast text after %s",
  async (kind) => {
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    if (kind === "old ABI") version.mockReturnValueOnce(5);
    if (kind === "missing") vi.mocked(fs.existsSync).mockReturnValue(false);
    const fail = () => {
      throw new Error("unavailable kernel");
    };
    if (kind === "sample error") samples.mockImplementationOnce(fail);
    if (kind === "ink error") {
      samples.mockReturnValueOnce(0);
      classify.mockImplementationOnce(fail);
    }
    const { buildPatternTextMask } =
      await import("../src/main/inpainting/patternTextMask");
    const image = page();
    for (let y = 13; y < 25; y++)
      image.fill(156, 4 * (y * 40 + 15), 4 * (y * 40 + 23));
    const original = Buffer.from(image);
    const run = () =>
      buildPatternTextMask(image, 40, 40, { x: 0, y: 0, w: 40, h: 40 }, 0);
    const result = run();
    expect(result.strategy).toBe("otsu");
    expect(result.count).toBe(8 * 12);
    expect(result.mask[13 * 40 + 15]).toBe(1);
    expect(run()).toEqual(result);
    expect(image).toEqual(original);
    expect(warn).toHaveBeenCalledTimes(kind === "missing" ? 0 : 1);
    expect(unload).toHaveBeenCalledTimes(kind === "old ABI" ? 1 : 0);
    expect(samples).toHaveBeenCalledTimes(kind.endsWith("error") ? 1 : 0);
    expect(classify).toHaveBeenCalledTimes(kind === "ink error" ? 1 : 0);
  },
);

it("leaves unsupported hosts on the portable path without probing a library", async () => {
  vi.spyOn(process, "platform", "get").mockReturnValue("linux");
  const { tryPatternSamples } = await native();
  expect(tryPatternSamples(page(), 40, crop, 2)).toBeUndefined();
  expect(load).not.toHaveBeenCalled();
  expect(fs.existsSync).not.toHaveBeenCalled();
});

it.each(["app.asar", "app.asar.unpacked"])(
  "loads only the adjacent packaged binary from %s",
  async (name) => {
    const loader = await import("../src/main/runtimeModuleLoader");
    const { tryPatternSamples } = await native();
    vi.mocked(basename).mockReturnValueOnce(name);
    const runtime = join(__dirname, "../../app-runtime");
    expect(tryPatternSamples(page(), 40, crop, 2)?.pixelCount).toBe(1024);
    expect(loader.loadRuntimeModuleFromDirectory).toHaveBeenCalledWith(
      runtime,
      "nativeFfi",
    );
    expect(load).toHaveBeenCalledWith(join(runtime, dll));
    expect(fs.existsSync).toHaveBeenCalledOnce();
  },
);

it("rejects narrow and oversized effect windows before native conversion", async () => {
  const { recoverOutlinedBrushEffect } =
    await import("../src/main/inpainting/qwenOutlinedLettering");
  for (const [w, h] of [
    [89, 100],
    [1000, 851],
  ]) {
    const image = Buffer.alloc(w * h * 4, 131);
    const data = new Uint8Array(w * h).fill(1);
    expect(
      recoverOutlinedBrushEffect(
        image,
        { width: w, height: h },
        { bounds: { x: 0, y: 0, w, h }, data },
      ),
    ).toBeUndefined();
    expect(image.equals(Buffer.alloc(w * h * 4, 131))).toBe(true);
    expect(data.every((value) => value === 1)).toBe(true);
  }
  expect(gray).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
});

it("keeps the original strided BGRA span and an independent grayscale result", async () => {
  const { tryLetteringGray } = await native();
  const image = page();
  expect(tryLetteringGray(image, 40, { ...crop, x: -1 })).toBeUndefined();
  expect(tryLetteringGray(image, 40, { ...crop, w: 31 })).toBeUndefined();
  expect(gray).not.toHaveBeenCalled();
  gray.mockImplementationOnce(
    (_bytes, _n, _stride, _width, out: Uint8Array) => {
      out[0] = 15;
      out[out.length - 1] = 230;
      return 1;
    },
  );
  const { nativeLuminance } =
    await import("../src/main/inpainting/qwenOutlinedLettering");
  const result = nativeLuminance(image, 40, crop);
  const [view, bytes, stride, width, target, pixels] = gray.mock.calls[0];
  expect(view.buffer).toBe(image.buffer);
  expect(view.byteOffset).toBe(image.byteOffset + 4 * (40 * crop.y + crop.x));
  expect(view.length).toBe(4 * (40 * (crop.h - 1) + crop.w));
  expect(bytes).toBe(view.length);
  expect([stride, width, pixels]).toEqual([40, 32, 1024]);
  expect(result).toBe(target);
  expect(target.buffer).not.toBe(image.buffer);
  expect(result?.[0]).toBe(15);
  expect(result?.[1023]).toBe(230);
});

it("rejects shared, overlapping, short and incomplete layout words before touching the scratch tile", async () => {
  const { tryBytePlanes } = await native();
  const src = Buffer.alloc(4101, 13).subarray(5);
  const out = Buffer.alloc(8192, 37);
  const shared = new Uint8Array(new SharedArrayBuffer(4096));
  expect(tryBytePlanes(src, src, false)).toBe(false);
  expect(tryBytePlanes(src, out.subarray(0, 4095), true)).toBe(false);
  expect(tryBytePlanes(src.subarray(1), out, false)).toBe(false);
  expect(tryBytePlanes(Buffer.alloc(4097), out, false)).toBe(false);
  expect(tryBytePlanes(shared, out, false)).toBe(false);
  expect(tryBytePlanes(src, shared, true)).toBe(false);
  expect(planes).not.toHaveBeenCalled();
  expect(tryBytePlanes(src, out, false)).toBe(true);
  expect(planes.mock.calls[0][0]).toBe(src);
  expect(planes.mock.calls[0][1]).toBe(out);
  expect(planes.mock.calls[0].slice(2)).toEqual([4096, 0]);
  planes.mockReturnValueOnce(0);
  expect(tryBytePlanes(src, out, true)).toBe(false);
  expect(planes.mock.calls[1].slice(2)).toEqual([4096, 1]);
  expect(out.every((v) => v === 37)).toBe(true);
});

it.each(["ABI 6", "missing", "rejected", "failed"] as const)(
  "preserves all portable lettering pixels after a %s native grayscale call",
  async (kind) => {
    const warning = vi
      .spyOn(process, "emitWarning")
      .mockImplementation(() => {});
    if (kind === "ABI 6") version.mockReturnValueOnce(6);
    if (kind === "missing") vi.mocked(fs.existsSync).mockReturnValue(false);
    gray.mockImplementationOnce(
      (_input, _bytes, _stride, _width, out: Uint8Array) => {
        out.fill(99);
        if (kind === "failed") throw new Error("kernel stopped");
        return 0;
      },
    );
    const { nativeLuminance } =
      await import("../src/main/inpainting/qwenOutlinedLettering");
    const image = page();
    const expected = new Uint8Array(1024);
    for (let i = 0; i < 1024; i++) {
      const p = 4 * (40 * (crop.y + Math.floor(i / 32)) + crop.x + (i % 32));
      for (let c = 0; c < 4; c++) image[p + c] = (37 * i + 71 * c) % 256;
      expected[i] =
        (29 * image[p] + 150 * image[p + 1] + 77 * image[p + 2] + 128) >> 8;
    }
    const before = Buffer.from(image);
    expect(nativeLuminance(image, 40, crop)).toEqual(expected);
    expect(image.equals(before)).toBe(true);
    expect(gray).toHaveBeenCalledTimes(
      kind === "ABI 6" || kind === "missing" ? 0 : 1,
    );
    expect(unload).toHaveBeenCalledTimes(kind === "ABI 6" ? 1 : 0);
    expect(warning).toHaveBeenCalledTimes(
      kind === "ABI 6" || kind === "failed" ? 1 : 0,
    );
    if (kind !== "rejected")
      expect(nativeLuminance(image, 40, crop)).toEqual(expected);
  },
);

it("keeps every cache byte if the native transform writes a partial tile then fails", async () => {
  const { zstdCompress } = await import("node:zlib");
  const warning = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  planes.mockImplementationOnce(
    (bytes: Uint8Array, out: Uint8Array, n: number) => {
      for (let i = 0; i < n; i++)
        out[(i % 4) * (n / 4) + Math.floor(i / 4)] = bytes[i];
      return 1;
    },
  );
  planes.mockImplementationOnce((_bytes, out: Uint8Array) => {
    out.fill(127);
    throw new Error("partial tile");
  });
  const { createLayoutCacheCodec } =
    await import("../src/main/bubbleLayout/layoutCacheCodec");
  const codec = createLayoutCacheCodec();
  const bytes = Buffer.alloc(65545);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = (i * 13 + Math.floor(i / 257)) % 251;
  const packed = await codec.pack(Buffer.from(bytes));
  expect((await codec.unpack(packed)).equals(bytes)).toBe(true);
  const attempted = typeof zstdCompress === "function" ? 1 : 0;
  expect(planes).toHaveBeenCalledTimes(2 * attempted);
  expect(warning).toHaveBeenCalledTimes(attempted);
});

it("loads both the old and new raster entry points from a single ABI 9 binary", async () => {
  version.mockReturnValue(9);
  const { acquireRaster } =
    await import("../src/main/runtimeSupport/nativeRasterBinding");
  const raster = acquireRaster();
  expect(raster).toMatchObject({
    chapterBlocks,
    patternInk: classify,
    maskComponents: expect.any(Function),
    fontView: expect.any(Function),
    detectionMask: expect.any(Function),
    poissonStep: expect.any(Function),
  });
  expect(acquireRaster()).toBe(raster);
  expect(load).toHaveBeenCalledOnce();
});

it("keeps ABI 7 pixel operations when the chapter range export is unavailable", async () => {
  version.mockReturnValue(7);
  const { tryBytePlanes, tryChapterBlockRanges } = await native();
  const bytes = Buffer.alloc(128 * 1024);
  expect(tryChapterBlockRanges(bytes)).toBeUndefined();
  expect(chapterBlocks).not.toHaveBeenCalled();
  expect(tryBytePlanes(bytes, Buffer.alloc(bytes.length), false)).toBe(true);
  expect(planes).toHaveBeenCalledOnce();
  expect(unload).not.toHaveBeenCalled();
});

it("accepts only complete chapter offset pairs from private source ranges", async () => {
  const { tryChapterBlockRanges } = await native();
  const bytes = Buffer.alloc(128 * 1024 + 7, 32).subarray(7);
  expect(tryChapterBlockRanges(bytes.subarray(1))).toBeUndefined();
  expect(
    tryChapterBlockRanges(Buffer.from(new SharedArrayBuffer(bytes.length))),
  ).toBeUndefined();
  expect(
    tryChapterBlockRanges(new Uint8Array(bytes) as Buffer),
  ).toBeUndefined();
  expect(
    tryChapterBlockRanges(Buffer.allocUnsafe(96 * 1024 * 1024 + 1)),
  ).toBeUndefined();
  expect(load).not.toHaveBeenCalled();
  const before = Buffer.from(bytes);
  for (const count of [0, -2, NaN, 3, 2.5, 4002, 4]) {
    chapterBlocks.mockImplementationOnce(
      (input: Buffer, size: number, output: Uint32Array, capacity: number) => {
        expect(input).toBe(bytes);
        expect(size).toBe(bytes.length);
        expect(output.buffer).not.toBe(bytes.buffer);
        expect(capacity).toBe(output.length);
        output.set([12, 900, 1008, bytes.length - 2]);
        return count;
      },
    );
    const result = tryChapterBlockRanges(bytes);
    if (count === 4)
      expect(result).toEqual(Uint32Array.of(12, 900, 1008, bytes.length - 2));
    else expect(result).toBeUndefined();
  }
  expect(bytes.equals(before)).toBe(true);
  expect(load).toHaveBeenCalledOnce();
  expect(chapterBlocks).toHaveBeenCalledTimes(7);
});

it.each(["scan", "unexpected", "loader"] as const)(
  "falls back after a %s error without consuming partial chapter offsets",
  async (kind) => {
    const warning = vi
      .spyOn(process, "emitWarning")
      .mockImplementation(() => {});
    const { tryChapterBlockRanges, tryBytePlanes } = await native();
    const source = Buffer.alloc(128 * 1024);
    if (kind === "loader")
      load.mockImplementationOnce(() => {
        throw new Error("missing runtime");
      });
    else
      chapterBlocks.mockImplementationOnce(
        (_input, _bytes, out: Uint32Array) => {
          out.set([11, 801]);
          if (kind === "unexpected") throw "interrupted";
          throw new Error("partial scan");
        },
      );
    for (let i = 0; i < 2; i++)
      expect(tryChapterBlockRanges(source)).toBeUndefined();
    expect(chapterBlocks).toHaveBeenCalledTimes(kind !== "loader" ? 1 : 0);
    expect(load).toHaveBeenCalledOnce();
    expect(warning).toHaveBeenCalledOnce();
    expect(tryBytePlanes(source, Buffer.alloc(source.length), false)).toBe(
      kind !== "loader",
    );
  },
);

it("uses the portable stage when loading the earlier raster library", async () => {
  version.mockReturnValue(9);
  const { tryPrintTone } =
    await import("../src/main/runtimeSupport/nativePrint");
  expect(
    tryPrintTone(Buffer.alloc(64 * 64 * 4), 64, { x: 0, y: 0, w: 64, h: 64 }),
  ).toBeUndefined();
  expect(load).toHaveBeenCalledOnce();
  expect(change).not.toHaveBeenCalled();
});

it("rejects malformed or shared stage planes and passes typed subarray extents", async () => {
  version.mockReturnValue(10);
  const { acquireRaster } =
    await import("../src/main/runtimeSupport/nativeRasterBinding");
  const run = acquireRaster()?.smoothTone;
  expect(run).toBeTypeOf("function");
  const source = new Float32Array(132).subarray(4);
  const weights = Float64Array.of(0),
    result = new Float32Array(128);
  for (const w of [0, 0.5, 0x80000000])
    expect(run?.(w, source, weights, result)).toBeUndefined();
  expect(run?.(16, new Float32Array(), weights, result)).toBeUndefined();
  expect(
    run?.(16, source, weights, new Float32Array(new SharedArrayBuffer(512))),
  ).toBeUndefined();
  expect(
    run?.(
      16,
      source,
      weights,
      new Float32Array(
        Reflect.construct(ArrayBuffer, [
          512,
          { maxByteLength: 1024 },
        ]) as ArrayBuffer,
      ),
    ),
  ).toBeUndefined();
  expect(change).not.toHaveBeenCalled();
  change.mockReturnValueOnce(-1).mockReturnValueOnce(128);
  expect(run?.(16, source, weights, result)).toBeUndefined();
  expect(run?.(16, source, weights, result)).toBe(128);
  expect(change).toHaveBeenLastCalledWith(
    16,
    source,
    128,
    weights,
    1,
    result,
    128,
  );
});

it("discards an incomplete print result and stops invoking a failing module", async () => {
  version.mockReturnValue(10);
  const warn = vi
    .spyOn(process, "emitWarning")
    .mockImplementation(() => undefined);
  const { trySmoothTone } =
    await import("../src/main/runtimeSupport/nativePrint");
  const tone = new Float32Array(1024);
  const filter = () => trySmoothTone(tone, { x: 0, y: 0, w: 32, h: 32 });
  change.mockReturnValueOnce(1023).mockImplementationOnce(() => {
    throw new Error("stage failed");
  });
  expect(filter()).toBeUndefined();
  expect(filter()).toBeUndefined();
  expect(filter()).toBeUndefined();
  expect(change).toHaveBeenCalledTimes(2);
  expect(warn).toHaveBeenCalledOnce();
});

it.each([10, 11, 12, 13, 14, 15, 16, 17, 18])(
  "registers only the stages supported by ABI %s",
  async (abi) => {
    version.mockReturnValue(abi);
    const { acquireRaster } =
      await import("../src/main/runtimeSupport/nativeRasterBinding");
    const api = acquireRaster();
    expect(api?.smoothTone).toBeTypeOf("function");
    expect(!!api?.brushLayers).toBe(abi >= 11);
    expect(!!api?.readingProof).toBe(abi >= 12);
    expect(!!api?.captionResidue).toBe(abi >= 12);
    expect(!!api?.balloonAside).toBe(abi >= 12);
    expect(!!api?.previewGray).toBe(abi >= 13);
    expect(!!api?.controlColor).toBe(abi >= 13);
    expect(!!api?.packLayoutMask).toBe(abi >= 13);
    expect(!!api?.whiteEdges).toBe(abi >= 13);
    expect(!!api?.inkGuide).toBe(abi >= 13);
    expect(!!api?.repairTone).toBe(abi >= 13);
    expect(!!api?.registrationReport).toBe(abi >= 13);
    expect(!!api?.markReading).toBe(abi >= 14);
    expect(!!api?.inkResizeLayer).toBe(abi >= 14);
    expect(!!api?.sourceCandidate).toBe(abi >= 14);
    expect(!!api?.naturalLines).toBe(abi >= 17);
    expect(unload).not.toHaveBeenCalled();
  },
);
