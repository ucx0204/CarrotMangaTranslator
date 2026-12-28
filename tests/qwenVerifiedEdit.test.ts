import { controlLaunch } from "./qwenControlCrop.fixture";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeImage } from "electron";
import { expect, it, vi } from "vitest";
import { writeVerifiedQwenEdit } from "../src/main/inpainting/qwenVerifiedEdit";
import { QwenControlCrop } from "../src/main/inpainting/qwenControlCrop";
import { runFluxInpaint } from "../src/main/inpainting/fluxEngineRunner";
import { UnverifiedQwenCropError } from "../src/main/inpainting/fluxCropIO";

function scene(directory: string) {
  const width = 80,
    height = 72;
  const inkBounds = { x: 27, y: 24, w: 25, h: 20 };
  const original = Buffer.alloc(4 * width * height, 255),
    stencil = new Uint8Array(width * height);
  const repair = Buffer.from(original);
  let seed = 1367;
  for (let i = 0; i < stencil.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const level = 130 + ((seed >>> 25) % 44);
    original.set([level + 20, level, level - 20], 4 * i);
    if (x >= 27 && x < 52 && y >= 24 && y < 44) {
      stencil[i] = 255;
      original.fill(12, 4 * i, 4 * i + 3);
      repair.set([173, 153, 133], 4 * i);
    }
  }
  const bitmap = (pixels: Buffer) =>
    nativeImage.createFromBitmap(pixels, { width, height });
  const inputs = {
    width,
    height,
    original,
    stencil,
    inkBounds,
    source: bitmap(original),
  };
  const request = {
    input: join(directory, "input.png"),
    mask: join(directory, "mask.png"),
    output: join(directory, "output.png"),
    steps: 8,
    strength: 1,
    maxPixels: 4096,
    maskPadding: 0,
  };
  const fake = bitmap(Buffer.alloc(original.length, 255));
  return { inputs, request, bitmap, fake, repair };
}

it("records approved Qwen outline and feather changes without broadening the input or filling a cutout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qwen-composite-mask-"));
  const { inputs } = scene(dir);
  const { original, width, height } = inputs;
  const before = Buffer.from(original);
  const offset = (x: number, y: number) => y * width + x;
  const bounds = { x: 0, y: 0, w: width, h: height };
  const mask = new Uint8Array(width * height);
  mask[offset(33, 31)] = 1;
  const detector = mask.slice();
  const core = mask.slice();
  core.fill(1, offset(31, 31), offset(38, 31));
  const allowed = new Uint8Array(mask.length).fill(1);
  allowed[offset(35, 31)] = 0;
  try {
    await runFluxInpaint({
      bitmap: original,
      width,
      height,
      mask,
      windows: [bounds],
      runRootDir: dir,
      cropStrategy: "worker-resize",
      isolateWindowMasks: true,
      modelMaskIsTypography: true,
      runOptions: {
        recordCompositeChanges: true,
        windowMasks: [{ bounds, data: detector }],
        compositeMasks: [{ bounds, data: core }],
        compositeConstraints: [{ bounds, data: allowed }],
        featherPx: 3,
        maskPaddingPx: 0,
      },
      getWorker: () => ({
        inpaint: async (request) => {
          expect(mask).toEqual(detector);
          const src = nativeImage.createFromBuffer(
            await readFile(request.input),
          );
          const pixels = src.toBitmap();
          const painted = Buffer.alloc(pixels.length, 255);
          painted.set([13, 12, 12], 4 * offset(32, 31));
          painted.set([12, 12, 12], 4 * offset(36, 31));
          await writeFile(
            request.output,
            nativeImage.createFromBitmap(painted, src.getSize()).toPNG(),
          );
          return "native-paper";
        },
      }),
    });
    expect(mask[offset(32, 31)]).toBe(1);
    expect(mask[offset(35, 31)]).toBe(0);
    expect(mask[offset(36, 31)]).toBe(0);
    expect(mask[offset(37, 31)]).toBe(1);
    expect(mask[offset(38, 31)]).toBe(1);
    expect(mask[offset(40, 31)]).toBe(0);
    expect(detector.reduce((n, on) => n + on, 0)).toBe(1);
    const expected = detector.slice();
    for (let i = 0; i < mask.length; i++) {
      if (original.readUInt32LE(4 * i) !== before.readUInt32LE(4 * i))
        expected[i] = 1;
    }
    expect(mask).toEqual(expected);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("preserves a vetoed block and still erases the next block of a page", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qwen-veto-page-"));
  const { inputs } = scene(dir);
  const before = Buffer.from(inputs.original);
  const owners = [18, 53].map((x) => ({
    bounds: { x, y: 27, w: 8, h: 12 },
    data: new Uint8Array(96).fill(1),
  }));
  let calls = 0;
  try {
    await runFluxInpaint(
      {
        bitmap: inputs.original,
        width: inputs.width,
        height: inputs.height,
        mask: new Uint8Array(inputs.stencil.length).fill(1),
        windows: owners.map((m) => m.bounds),
        runRootDir: dir,
        cropStrategy: "worker-resize",
        isolateWindowMasks: true,
        modelMaskIsTypography: true,
        runOptions: {
          windowMasks: owners,
          compositeMasks: owners,
          compositeConstraints: owners,
          featherPx: 0,
          maskPaddingPx: 0,
          requirePixelChange: false,
        },
        getWorker: () => ({
          inpaint: async (request) => {
            if (++calls === 1)
              throw new UnverifiedQwenCropError("no supported reconstruction");
            const src = nativeImage.createFromBuffer(
              await readFile(request.input),
            );
            const pixels = src.toBitmap();
            for (let i = 0; i < pixels.length; i += 4)
              pixels.set([200, 200, 200], i);
            await writeFile(
              request.output,
              nativeImage.createFromBitmap(pixels, src.getSize()).toPNG(),
            );
            return "native-paper";
          },
        }),
      },
      { warn: vi.fn() },
    );
    expect(calls).toBe(2);
    const left = (30 * inputs.width + 21) * 4,
      right = (30 * inputs.width + 56) * 4;
    expect(inputs.original.subarray(left, left + 4)).toEqual(
      before.subarray(left, left + 4),
    );
    expect(inputs.original.subarray(right, right + 3)).toEqual(
      Buffer.from([200, 200, 200]),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each([true, false])(
  "uses the substrate once and takes only masked pixels after an unsupported generated edit (control %s)",
  async (withControl) => {
    const dir = await mkdtemp(join(tmpdir(), "qwen-verified-"));
    const { inputs, request, bitmap, fake, repair } = scene(dir);
    const control = withControl
      ? new QwenControlCrop(controlLaunch())
      : undefined;
    const restore = vi.fn().mockResolvedValue(bitmap(repair));
    if (control)
      vi.spyOn(control.substrate, "restoreStencil").mockImplementation(restore);
    try {
      const result = await writeVerifiedQwenEdit(
        request,
        inputs,
        control,
        { restoreStencil: restore },
        new AbortController().signal,
        async (staged) => {
          await writeFile(staged.output, fake.toPNG());
        },
      );
      expect(result).toBe("native-paper");
      expect(restore).toHaveBeenCalledOnce();
      const wanted = Buffer.from(inputs.original);
      inputs.stencil.forEach((v, i) => {
        if (v) wanted.set(repair.subarray(4 * i, 4 * i + 3), 4 * i);
      });
      expect(
        nativeImage.createFromBuffer(await readFile(request.output)).toBitmap(),
      ).toEqual(wanted);
      expect(await readdir(dir)).toEqual(["output.png"]);
    } finally {
      await control?.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it("uses the masked CPU prediction when it reconstructs withheld original pixels, including their ink edges", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qwen-held-out-pixels-"));
  const { inputs, request, bitmap, repair } = scene(dir);
  try {
    const verified = Buffer.from(inputs.original);
    inputs.stencil.forEach((ink, i) => {
      if (ink) verified.set(repair.subarray(i * 4, i * 4 + 3), i * 4);
    });
    const restore = vi.fn().mockResolvedValue(bitmap(verified));
    const edit = vi.fn();
    expect(
      await writeVerifiedQwenEdit(
        request,
        inputs,
        undefined,
        { restoreStencil: restore },
        new AbortController().signal,
        edit,
      ),
    ).toBe("native-paper");
    expect(edit).not.toHaveBeenCalled();
    expect(restore).toHaveBeenCalledTimes(2);
    expect(
      nativeImage.createFromBuffer(await readFile(request.output)).toBitmap(),
    ).toEqual(verified);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("defers to the reference edit if two plausible continuations disagree under the lettering", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qwen-wider-mask-"));
  const { inputs, request, bitmap, repair } = scene(dir);
  try {
    const narrow = Buffer.from(inputs.original),
      broad = Buffer.from(inputs.original);
    inputs.stencil.forEach((ink, i) => {
      if (!ink) return;
      narrow.set(repair.subarray(i * 4, i * 4 + 3), i * 4);
      broad.set([205, 185, 165], i * 4);
    });
    const restore = vi
      .fn()
      .mockResolvedValueOnce(bitmap(narrow))
      .mockResolvedValueOnce(bitmap(broad));
    const edit = vi.fn(async (stage: typeof request) => {
      await writeFile(stage.output, bitmap(narrow).toPNG());
    });
    await writeVerifiedQwenEdit(
      request,
      inputs,
      undefined,
      { restoreStencil: restore },
      new AbortController().signal,
      edit,
    );
    expect(edit).toHaveBeenCalledOnce();
    expect(restore).toHaveBeenCalledTimes(2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("preserves the last successful crop when the second candidate also disagrees with the source", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qwen-verified-failure-"));
  const { inputs, request, fake } = scene(dir);
  try {
    await writeFile(request.output, "last complete crop");
    const restore = vi.fn().mockResolvedValue(fake);
    await expect(
      writeVerifiedQwenEdit(
        request,
        inputs,
        undefined,
        { restoreStencil: restore },
        new AbortController().signal,
        async (staged) => {
          await writeFile(staged.output, fake.toPNG());
        },
      ),
    ).rejects.toThrow("주변 그림");
    expect(await readFile(request.output, "utf8")).toBe("last complete crop");
    expect(await readdir(dir)).toEqual(["output.png"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each([false, true])(
  "checks the printed outline in the owned region (visible outline %s)",
  async (outline) => {
    const directory = await mkdtemp(join(tmpdir(), "qwen-owned-outline-"));
    const { request, inputs, bitmap } = scene(directory);
    const { width, height, original, stencil } = inputs;
    const ownership = new Uint8Array(width * height);
    const background = Buffer.from(original);
    for (let i = 0; i < ownership.length; i++) {
      const x = i % width,
        y = Math.floor(i / width);
      const level = x % 4 < 2 ? 157 : 151;
      background.set([level + 20, level, level - 20], i * 4);
      const owns = x >= 24 && x < 55 && y >= 21 && y < 47;
      ownership[i] = Number(owns);
      original.set(background.subarray(i * 4, i * 4 + 4), i * 4);
      if (stencil[i]) original.fill(13, i * 4, i * 4 + 3);
      else if (owns && outline) original.fill(249, i * 4, i * 4 + 3);
    }
    const edit = vi.fn(async (staged: typeof request) => {
      await writeFile(staged.output, bitmap(background).toPNG());
    });
    const restore = vi.fn();
    try {
      await writeVerifiedQwenEdit(
        { ...request, compositeOwnership: ownership },
        { ...inputs, source: bitmap(original) },
        undefined,
        { restoreStencil: restore },
        new AbortController().signal,
        edit,
      );
      expect(edit).toHaveBeenCalledTimes(Number(outline));
      expect(restore).not.toHaveBeenCalled();
      expect(
        nativeImage.createFromBuffer(await readFile(request.output)).toBitmap(),
      ).toEqual(background);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it("projects only the composite pixels still owned by the selected page block into the Qwen crop", async () => {
  const directory = await mkdtemp(join(tmpdir(), "qwen-owned-page-"));
  const { inputs } = scene(directory);
  const x = 28,
    y = 24;
  const rectangle = (left: number, width: number) => ({
    bounds: { x: left, y, w: width, h: 12 },
    data: new Uint8Array(width * 12).fill(1),
  });
  const ink = rectangle(x, 6);
  const owner = rectangle(x - 3, 12);
  const allowed = rectangle(x - 1, 8);
  let called = 0;
  try {
    await runFluxInpaint(
      {
        bitmap: inputs.original,
        width: inputs.width,
        height: inputs.height,
        mask: inputs.stencil,
        windows: [owner.bounds],
        runRootDir: directory,
        cropStrategy: "worker-resize",
        isolateWindowMasks: true,
        modelMaskIsTypography: true,
        runOptions: {
          windowMasks: [ink],
          compositeMasks: [owner],
          compositeConstraints: [allowed],
          maskPaddingPx: 0,
          featherPx: 0,
          requirePixelChange: false,
        },
        getWorker: () => ({
          inpaint: async (request) => {
            called++;
            const mask = nativeImage.createFromBuffer(
              await readFile(request.mask),
            );
            const { width, height } = mask.getSize();
            const pixels = mask.toBitmap();
            const inkIndices = Array.from(
              { length: width * height },
              (_, i) => i,
            ).filter((i) => pixels[4 * i] > 127);
            expect(inkIndices).toHaveLength(6 * 12);
            const projected = request.compositeOwnership;
            expect(projected).toHaveLength(width * height);
            expect(projected?.reduce((sum, value) => sum + value, 0)).toBe(
              8 * 12,
            );
            for (const i of inkIndices) expect(projected?.[i]).toBe(1);
            expect(projected?.[inkIndices[0] - 2]).toBe(0);
            expect(projected?.[inkIndices[0] - 1]).toBe(1);
            await writeFile(request.output, await readFile(request.input));
            return "native-paper";
          },
        }),
      },
      { warn: vi.fn() },
    );
    expect(called).toBe(1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
