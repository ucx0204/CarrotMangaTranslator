import { afterEach, expect, it, vi } from "vitest";
import { useRuntime as stubRaster } from "./nativeRasterCompare.fixture";
import { qwenSubstrateAsset } from "../src/main/inpainting/qwenImageAssets";
import { openQwenFloatSession } from "../src/main/inpainting/qwenSingleCropModel";

// Only the ends of a zero-filled, fixed-length export are touched. Use
// the production descriptor parser and the real optional CPU adapter.
const f = vi.hoisted(() => ({
  read: vi.fn(),
  digest: vi.fn(),
  pack: vi.fn(),
}));
vi.mock("node:fs/promises", () => ({ readFile: f.read }));
vi.mock("node:crypto", () => ({
  createHash: () => ({ update: () => ({ digest: f.digest }) }),
}));

const declared =
  "e000ed643d84593d28432c63f04b1d1a91123f3450c8ba65b1e8b4f009ccaea4";
const compact =
  "7e2f6c06b48946e1ed1a7a42c640a7604ddb46af33063d6eb8c9b1262b6e24a4";
const path = "work/" + qwenSubstrateAsset.file;
const pinned = qwenSubstrateAsset.sha256;
const packedSize = 686454;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function fixture() {
  vi.stubGlobal("process", { ...process, platform: "win32", arch: "x64" });
  stubRaster({
    priorGraph: (size, source, destination) => {
      expect(size).toBeGreaterThan(200_000_000);
      expect(source.length).toBe(3489071);
      const byte = f.pack();
      if (byte === undefined) return 0;
      destination.fill(byte, 0, packedSize);
      return packedSize;
    },
  });
  f.read.mockReset().mockImplementation(async () => {
    const file = Buffer.alloc(qwenSubstrateAsset.bytes);
    file.set([58, 128, 128, 128, 1]);
    file.set([90, 38, 10, 5, ...Buffer.from("image")], file.length - 160);
    file.set([66, 2, 16, 17], file.length - 4);
    return file;
  });
  f.digest.mockReset();
  f.pack.mockReset();
  const create = vi.fn().mockResolvedValue({});
  const open = () => openQwenFloatSession({ create }, path, {}, true);
  return { create, open };
}

it("leaves different exports and unverified single-crop descriptors on the provider's file path", async () => {
  const { create, open } = fixture();
  f.read.mockResolvedValueOnce(Buffer.from("other"));
  await open();
  f.digest.mockReturnValueOnce("different");
  await open();
  f.digest.mockReturnValueOnce(pinned).mockReturnValueOnce("changed");
  await open();
  expect(f.pack).not.toHaveBeenCalled();
  expect(create.mock.calls.map((x) => x[0])).toEqual([path, path, path]);
});

it("keeps the original fixed batch when a native graph is absent or fails verification", async () => {
  const { create, open } = fixture();
  f.digest.mockReturnValueOnce(pinned).mockReturnValueOnce(declared);
  await open();
  f.pack.mockReturnValueOnce(123);
  f.digest
    .mockReturnValueOnce(pinned)
    .mockReturnValueOnce(declared)
    .mockReturnValueOnce("invalid");
  create.mockRejectedValueOnce(new Error("provider stopped"));
  await expect(open()).rejects.toThrow("provider stopped");
  expect(f.pack).toHaveBeenCalledTimes(2);
  expect(create).toHaveBeenCalledTimes(2);
  expect(create.mock.calls[0][0].length).toBeGreaterThan(3000000);
  expect(create.mock.calls[1][0].length).toBe(create.mock.calls[0][0].length);
  expect(create.mock.calls[1][0].subarray(0, 32)).toEqual(
    create.mock.calls[0][0].subarray(0, 32),
  );
});

it("retains the tensor suffix and retries the installed file if a provider rejects the packed graph", async () => {
  const { create, open } = fixture();
  const packed = Buffer.alloc(packedSize, 93);
  f.pack.mockReturnValueOnce(93);
  f.digest
    .mockReturnValueOnce(pinned)
    .mockReturnValueOnce(declared)
    .mockReturnValueOnce(compact);
  create.mockRejectedValueOnce(new Error("unsupported"));
  await open();
  expect(create).toHaveBeenCalledTimes(2);
  const model = create.mock.calls[0][0];
  expect(model.subarray(0, packed.length).equals(packed)).toBe(true);
  expect(model.subarray(-4).toString("hex")).toBe("42021011");
  expect(create).toHaveBeenLastCalledWith(path, {});
});
