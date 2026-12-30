import { existsSync } from "node:fs";
import {
  copyFile,
  mkdtemp,
  readFile,
  readdir,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, expect, it, vi } from "vitest";
import { nativeImage } from "electron";
import {
  prepareOpaqueCropInputs,
  readNativeCropInputs,
  writeFluxCropInputs,
  writeNativeCrop,
} from "../src/main/inpainting/fluxCropIO";
import type { FluxWorkerRequest } from "../src/main/inpainting/fluxWorkerTypes";
import { runFluxInpaint } from "../src/main/inpainting/fluxEngineRunner";
import { inpaintIdeogramCrop } from "../src/main/inpainting/ideogramCrop";
import { prepareIdeogramFrame } from "../src/main/inpainting/ideogramFrame";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

it("uses the native blue channel with the original 127/128 mask threshold", async () => {
  const dir = await mkdtemp(join(tmpdir(), "native-stencil-"));
  const path = join(dir, "mask.png");
  const colors = Buffer.alloc(6 * 4, 255);
  const tones = [0, 127, 128, 1, 255, 126];
  tones.forEach((value, index) => {
    colors[4 * index] = value;
    colors[4 * index + 2] = 255 - value;
  });
  try {
    await writeFile(
      path,
      nativeImage.createFromBitmap(colors, { width: 3, height: 2 }).toPNG(),
    );
    const result = await readNativeCropInputs(path, path);
    expect([...result.stencil]).toEqual([0, 0, 255, 0, 255, 0]);
    expect(result.inkBounds).toEqual({ x: 1, y: 0, w: 2, h: 2 });
    expect(result.original).toEqual(colors);
  } finally {
    if (existsSync(path)) await unlink(path);
    await rmdir(dir);
  }
});

function opaqueCrop() {
  const width = 64,
    height = 64;
  const bitmap = Buffer.alloc(4 * width * height, 255);
  const localMask = new Uint8Array(width * height);
  for (let i = 0; i < localMask.length; i++) {
    bitmap[4 * i] = (i * 19) % 256;
    bitmap[4 * i + 1] = (i * 67) % 256;
    const x = i % width,
      y = Math.floor(i / width);
    if (x >= 16 && x < 48 && y >= 16 && y < 48)
      localMask[i] = [1, 127, 254, 255][i % 4];
  }
  return {
    bitmap,
    crop: {
      paddedBounds: { x: 0, y: 0, w: width, h: height },
      processSize: { width, height },
      localMask,
    },
  };
}
it("keeps the PNG round trip's source, stencil, bounds and both Ideogram references independent", async () => {
  const { bitmap, crop } = opaqueCrop();
  const before = Buffer.from(bitmap),
    mask = crop.localMask.slice();
  const dir = await mkdtemp(join(tmpdir(), "ideogram-opaque-"));
  const inputPath = join(dir, "crop.png"),
    maskPath = join(dir, "mask.png");
  try {
    await writeFluxCropInputs({ inputPath, maskPath }, crop, bitmap);
    const old = await readNativeCropInputs(inputPath, maskPath);
    const next = await prepareOpaqueCropInputs(crop, bitmap);
    assert.isDefined(next);
    expect(next.stencil).toEqual(old.stencil);
    expect(next.inkBounds).toEqual(old.inkBounds);
    expect(next.original.equals(old.original)).toBe(true);
    expect(next.source.toPNG().equals(old.source.toPNG())).toBe(true);
    const refs = prepareIdeogramFrame(old, 256 * 256, true).refs;
    const direct = prepareIdeogramFrame(next, 256 * 256, true).refs;
    expect(direct).toHaveLength(2);
    expect(direct.every((b, i) => b.equals(refs[i]))).toBe(true);
    await expect(
      readNativeCropInputs(inputPath, join(dir, "missing.png")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(crop.processSize).toEqual({ width: 64, height: 64 });
    expect(bitmap.equals(before)).toBe(true);
    expect(crop.localMask).toEqual(mask);
    bitmap.fill(0);
    crop.localMask.fill(0);
    expect(next.original.equals(before)).toBe(true);
    expect(next.source.toBitmap().equals(before)).toBe(true);
    expect(next.stencil).toEqual(old.stencil);
  } finally {
    for (const path of [inputPath, maskPath])
      if (existsSync(path)) await unlink(path);
    await rmdir(dir);
  }
});

it("falls back for empty source images and rejects a mismatched native mask", async () => {
  const { bitmap, crop } = opaqueCrop();
  const empty = nativeImage.createFromBuffer(Buffer.from("invalid image"));
  const badMask = nativeImage.createFromBitmap(Buffer.alloc(4, 255), {
    width: 1,
    height: 1,
  });
  const source = nativeImage.createFromBitmap(bitmap, { ...crop.processSize });
  const create = vi.spyOn(nativeImage, "createFromBitmap");
  try {
    create.mockReturnValueOnce(empty);
    expect(await prepareOpaqueCropInputs(crop, bitmap)).toBeUndefined();
    create.mockReturnValueOnce(source).mockReturnValueOnce(badMask);
    await expect(prepareOpaqueCropInputs(crop, bitmap)).rejects.toThrow(
      /크기가 일치하지/,
    );
  } finally {
    create.mockRestore();
  }
});

it("keeps the finished monochrome PNG byte-for-byte when its print is already valid", async () => {
  const bitmap = Buffer.alloc(4 * 32 * 32, 255);
  const image = nativeImage.createFromBitmap(bitmap, { width: 32, height: 32 });
  const dir = await mkdtemp(join(tmpdir(), "ideogram-finish-"));
  const output = join(dir, "result.png");
  try {
    const expected = image.toPNG();
    await writeNativeCrop(
      output,
      image,
      bitmap,
      new AbortController().signal,
      async (staged) => {
        expect((await readFile(staged)).equals(expected)).toBe(true);
      },
    );
    expect((await readFile(output)).equals(expected)).toBe(true);
  } finally {
    if (existsSync(output)) await unlink(output);
    await rmdir(dir);
  }
});

it("keeps the file path when illustrated selections share one prediction", async () => {
  const width = 128,
    height = 80;
  const bitmap = Buffer.alloc(4 * width * height, 255);
  const windows = [20, 90].map((x) => ({ x, y: 32, w: 12, h: 12 }));
  const windowMasks = windows.map((bounds) => ({
    bounds,
    data: new Uint8Array(144).fill(1),
  }));
  const mask = new Uint8Array(width * height);
  for (const { x, y, w, h } of windows) {
    for (let row = y; row < y + h; row++) {
      mask.fill(1, row * width + x, row * width + x + w);
    }
  }
  const before = Buffer.from(bitmap);
  const runRootDir = await mkdtemp(join(tmpdir(), "ideogram-shared-"));
  const prepareOpaqueCrop = vi.fn(async () => undefined);
  const inpaint = vi.fn(async (request: FluxWorkerRequest) => {
    expect(existsSync(request.mask)).toBe(true);
    await copyFile(request.input, request.output);
  });
  try {
    await runFluxInpaint(
      {
        bitmap,
        width,
        height,
        mask,
        windows,
        runRootDir,
        getWorker: () => ({ inpaint }),
        prepareOpaqueCrop,
        packLightWindows: true,
        cropStrategy: "worker-resize",
        isolateWindowMasks: true,
        modelMaskIsTypography: true,
        runOptions: {
          illustratedTitleWindows: [true, "lettering"],
          speechBubbleWindows: [true, true],
          contextPx: 16,
          maskPaddingPx: 0,
          windowMasks,
          compositeMasks: windowMasks,
          compositeConstraints: windowMasks,
          compositeFeatherPx: [0, 0],
        },
      },
      { warn: vi.fn() },
    );
    expect(inpaint).toHaveBeenCalledTimes(1);
    expect(prepareOpaqueCrop).not.toHaveBeenCalled();
    expect(bitmap.equals(before)).toBe(true);
  } finally {
    await rmdir(runRootDir);
  }
});

it("uses files for transparency, resizing and invalid source or mask shape", async () => {
  const { bitmap, crop } = opaqueCrop();
  for (const alpha of [0, 254]) {
    bitmap[3] = alpha;
    expect(await prepareOpaqueCropInputs(crop, bitmap)).toBeUndefined();
  }
  bitmap[3] = 255;
  for (const [w, h] of [
    [0, 12],
    [-8, -512],
    [0.5, 8192],
  ]) {
    const size = {
      paddedBounds: { x: 0, y: 0, w, h },
      processSize: { width: w, height: h },
      localMask: crop.localMask.subarray(0, w * h),
    };
    expect(
      await prepareOpaqueCropInputs(size, bitmap.subarray(0, 4 * w * h)),
    ).toBeUndefined();
  }
  expect(
    await prepareOpaqueCropInputs(
      { ...crop, processSize: { width: 32, height: 64 } },
      bitmap,
    ),
  ).toBeUndefined();
  expect(
    await prepareOpaqueCropInputs(crop, bitmap.subarray(1)),
  ).toBeUndefined();
  expect(
    await prepareOpaqueCropInputs(
      { ...crop, localMask: crop.localMask.subarray(1) },
      bitmap,
    ),
  ).toBeUndefined();
});

it.each([false, true])(
  "preserves cancellation and diagnostic input files when debug is %s",
  async (debug) => {
    const { bitmap, crop } = opaqueCrop();
    const { width, height } = crop.processSize;
    const runRootDir = await mkdtemp(join(tmpdir(), "ideogram-abort-"));
    const controller = new AbortController(),
      signal = controller.signal;
    const before = Buffer.from(bitmap),
      mask = crop.localMask.slice();
    const edit = vi.fn(async (): Promise<Buffer> => {
      throw new Error("unexpected edit");
    });
    let prepared = 0,
      calls = 0;
    const makeWorker = (
      inputs?: Awaited<ReturnType<typeof prepareOpaqueCropInputs>>,
    ) => ({
      async inpaint(request: FluxWorkerRequest, received?: AbortSignal) {
        calls++;
        expect(existsSync(request.input)).toBe(debug);
        expect(existsSync(request.mask)).toBe(debug);
        expect(received).toBe(signal);
        controller.abort();
        return inpaintIdeogramCrop(edit, inputs)(request, received);
      },
    });
    vi.stubEnv("MGT_KEEP_FLUX_DEBUG", debug ? "1" : "0");
    try {
      const bounds = crop.paddedBounds,
        windowMasks = [{ bounds, data: mask.slice() }];
      await expect(
        runFluxInpaint({
          bitmap,
          width,
          height,
          windows: [bounds],
          mask,
          runRootDir,
          getWorker: () => makeWorker(),
          async prepareOpaqueCrop(input, pixels) {
            prepared++;
            const inputs = await prepareOpaqueCropInputs(input, pixels);
            return inputs ? makeWorker(inputs) : undefined;
          },
          cropStrategy: "worker-resize",
          isolateWindowMasks: true,
          modelMaskIsTypography: true,
          runOptions: { signal, maskPaddingPx: 0, windowMasks },
        }),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(calls).toBe(1);
      expect(prepared).toBe(debug ? 0 : 1);
      expect(edit).not.toHaveBeenCalled();
      expect(bitmap.equals(before)).toBe(true);
      expect(mask).toEqual(crop.localMask);
      expect(await readdir(runRootDir)).toHaveLength(debug ? 1 : 0);
    } finally {
      vi.unstubAllEnvs();
      for (const name of await readdir(runRootDir)) {
        const dir = join(runRootDir, name);
        for (const file of await readdir(dir)) await unlink(join(dir, file));
        await rmdir(dir);
      }
      await rmdir(runRootDir);
    }
  },
);
