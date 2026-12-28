import { mkdtemp, readdir, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { loadMaskArtifact } from "../src/main/inpainting/inpaintMaskArtifact";
import { runKoharuInpaint } from "../src/main/inpainting/koharuEngineRunner";
import type { KoharuWorkerRequest } from "../src/main/inpainting/koharuWorkerTypes";
import { imageNativeBoundary } from "./mcpImageNative.fixture";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

async function request() {
  const width = 9,
    height = 3;
  const bounds = { x: 0, y: 0, w: width, h: height };
  const bitmap = Buffer.alloc(width * height * 4);
  const generated = Buffer.alloc(bitmap.length);
  for (let p = 0; p < bitmap.length; p += 4) {
    bitmap.set([20, 40, 60, 96], p);
    generated.set([150, 170, 190, 220], p);
  }
  const mask = new Uint8Array(width * height);
  const bubble = new Uint8Array(mask.length);
  const inpaint = vi.fn(async (job: KoharuWorkerRequest) => {
    const input = imageNativeBoundary.createFromPath(job.input);
    expect(input.getSize()).toEqual({ width, height });
    expect(input.toBitmap()).toEqual(bitmap);
    expect(job.windows).toEqual([[0, 0, width, height]]);
    expect(await loadMaskArtifact(job.mask, width, height)).toEqual(
      mask.map((v) => Number(Boolean(v))),
    );
    expect(await loadMaskArtifact(job.bubbleMask, width, height)).toEqual(
      bubble,
    );
    const output = imageNativeBoundary.createFromBitmap(generated, {
      width,
      height,
    });
    await writeFile(job.output, output.toPNG());
  });
  const runRootDir = await mkdtemp(join(tmpdir(), "koharu-composite-"));
  return {
    generated,
    mask,
    bubble,
    bitmap,
    bounds,
    inpaint,
    async run(
      runOptions: Parameters<typeof runKoharuInpaint>[0]["runOptions"] = {},
    ) {
      try {
        await runKoharuInpaint({
          width,
          height,
          bitmap,
          mask,
          windows: [bounds],
          runRootDir,
          runOptions,
          getWorker: () => ({ inpaint }),
        });
      } finally {
        expect(await readdir(runRootDir)).toEqual([]);
        await rmdir(runRootDir);
      }
    },
  };
}

it("takes the native generated BGRA only where the glyph or brush selected a pixel", async () => {
  const { run, mask, bitmap, generated, inpaint } = await request();
  const before = Buffer.from(bitmap);
  mask[0] = 1;
  mask[3] = 255;
  mask[4] = 1;
  mask[26] = 1;
  generated.fill(0, 12, 16);
  bitmap.fill(0, 40, 44);
  before.fill(0, 40, 44);
  await run();
  expect(inpaint).toHaveBeenCalledOnce();
  for (let i = 0; i < mask.length; i++)
    expect(bitmap.readUInt32LE(i * 4)).toBe(
      (mask[i] ? generated : before).readUInt32LE(i * 4),
    );
});

it("keeps premultiplied feathering inside both the page mask and the print envelope", async () => {
  const { run, mask, bubble, bitmap, bounds } = await request();
  const stencil = mask.slice(),
    envelope = mask.slice();
  stencil[13] = 1;
  envelope.fill(1, 10, 15);
  mask.fill(1, 12, 17);
  mask[4] = 1;
  envelope[22] = 1;
  bubble.fill(1, 11, 16);
  await run({
    bubbleMask: bubble,
    compositeMasks: [{ bounds, data: stencil }],
    compositeConstraints: [{ bounds, data: envelope }],
    compositeFeatherPx: [2],
  });
  const pixel = (i: number) => Array.from(bitmap.subarray(i * 4, i * 4 + 4));
  expect(pixel(13)).toEqual([150, 170, 190, 220]);
  expect(pixel(12)).toEqual([85, 105, 125, 158]);
  expect(pixel(14)).toEqual(pixel(12));
  expect(pixel(11)).toEqual([20, 40, 60, 96]);
  expect(pixel(15)).toEqual(pixel(11));
  expect(pixel(4)).toEqual(pixel(11));
  expect(pixel(22)).toEqual(pixel(11));
});

it("does not paste results when the worker finishes after cancellation", async () => {
  const { run, mask, bitmap, inpaint } = await request();
  const signal = new AbortController();
  const before = Buffer.from(bitmap);
  mask.fill(1);
  inpaint.mockImplementationOnce(async () => signal.abort());
  await expect(run({ signal: signal.signal })).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(bitmap.equals(before)).toBe(true);
});

it("rejects a mismatched bubble plane before calling the native worker", async () => {
  const { run, mask, inpaint } = await request();
  await expect(run({ bubbleMask: mask.subarray(1) })).rejects.toThrow(
    "mask size",
  );
  expect(inpaint).not.toHaveBeenCalled();
});

it("leaves the input unchanged if the worker writes a truncated PNG", async () => {
  const { run, mask, bitmap, inpaint } = await request();
  const before = Buffer.from(bitmap);
  mask.fill(1);
  inpaint.mockImplementationOnce(async ({ input, output }) => {
    const png = imageNativeBoundary.createFromPath(input).toPNG();
    await writeFile(output, png.subarray(0, 16));
  });
  await expect(run()).rejects.toThrow("읽지 못했습니다");
  expect(bitmap).toEqual(before);
});

it("leaves the input unchanged if Electron returns a short bitmap", async () => {
  const { run, mask, bitmap, generated } = await request();
  const before = Buffer.from(bitmap);
  mask.fill(1);
  const decode = imageNativeBoundary.createFromBuffer;
  const native = vi.spyOn(imageNativeBoundary, "createFromBuffer");
  native.mockImplementationOnce((bytes) => {
    const image = decode(bytes);
    image.toBitmap = () => generated.subarray(1);
    return image;
  });
  try {
    await expect(run()).rejects.toThrow("bitmap size");
    expect(bitmap).toEqual(before);
  } finally {
    native.mockRestore();
  }
});
