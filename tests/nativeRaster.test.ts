import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs";

vi.mock("node:fs", async (original) => ({
  ...(await original<typeof import("node:fs")>()),
  existsSync: vi.fn(),
}));

const load = vi.fn();
const unload = vi.fn();
const version = vi.fn();
const distance = vi.fn();
const change = vi.fn();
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
  version.mockReturnValue(1);
  distance.mockReturnValue(1);
  change.mockReturnValue(1);
  load.mockReturnValue({
    unload,
    func: (name: string) =>
      name.includes("_abi")
        ? version
        : name.includes("distances")
          ? distance
          : change,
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
  version.mockReturnValue(2);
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
