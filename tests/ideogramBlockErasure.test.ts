import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { nativeImage } from "electron";
import { expect, it, vi } from "vitest";
import { prepareIdeogramBlockErasure } from "../src/main/jobs/ideogramBlockErasure";
import { loadPageImage } from "../src/main/inpainting/imageIO";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { backgroundSoundScene } from "./fixtures/backgroundSoundInk";
import { makePage } from "./koharuTypographyMask.fixture";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

type Runtime = NonNullable<Parameters<typeof prepareIdeogramBlockErasure>[1]>;
async function sample() {
  const root = await mkdtemp(join(tmpdir(), "ideogram-erasure-"));
  const directory = join(root, "preview");
  const page = makePage();
  page.imagePath = join(root, "original.png");
  const { width, height } = page;
  const block = page.blocks[0];
  block.textRole = "sound";
  block.bbox = pixelsToBbox({ x: 8, y: 8, w: 42, h: 42 }, width, height);
  block.sourceText = "";
  const before = Buffer.alloc(width * height * 4, 255);
  function pen(data: Buffer, x: number, shade: number) {
    for (let y = 14; y < 44; y++)
      for (let dx = 0; dx < 3; dx++)
        data.fill(
          shade,
          4 * (y * width + x + dx),
          4 * (y * width + x + dx) + 3,
        );
  }
  pen(before, 16, 0);
  pen(before, 35, 0);
  const save = (file: string, data: Buffer) =>
    writeFile(
      file,
      nativeImage.createFromBitmap(data, { width, height }).toPNG(),
    );
  await save(page.imagePath, before);
  async function prior(data: Buffer, record = false) {
    page.inpaintedImagePath = join(root, "prior.png");
    await save(page.inpaintedImagePath, data);
    page.inpaintMaskPath = join(root, "prior-mask.png");
    page.maskProvenance = "actual-mask";
    const mask = Buffer.alloc(before.length);
    if (record)
      for (let i = 0; i < before.length; i += 4) {
        if (before[i] !== data[i]) mask.fill(255, i, i + 4);
        mask[i + 3] = 255;
      }
    await save(page.inpaintMaskPath, mask);
  }
  const controller = new AbortController();
  const request = {
    page,
    blockIds: [block.id],
    directory,
    signal: controller.signal,
  };
  const inpaint = vi.fn<Runtime["inpaint"]>(async (staged, ids) => {
    const dir = dirname(staged.imagePath);
    return {
      page: {
        ...staged,
        inpaintedImagePath: join(dir, "result.png"),
        inpaintMaskPath: join(dir, "mask.png"),
        maskProvenance: "actual-mask",
      },
      erasedBlockIds: ids,
      warnings: [],
    };
  });
  const runtime = { read: loadPageImage, inpaint };
  return {
    root,
    before,
    block,
    page,
    request,
    prior,
    save,
    pen,
    runtime,
    controller,
  };
}
async function withPage(
  run: (s: Awaited<ReturnType<typeof sample>>) => Promise<void>,
) {
  const fixture = await sample();
  try {
    await run(fixture);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
}

it("uses one standard SFX call for pending blocks on an isolated source with all peers and existing files", async () => {
  await withPage(
    async ({ before, block, page, request, prior, pen, runtime }) => {
      const after = Buffer.from(before);
      pen(after, 16, 255);
      await prior(after);
      page.maskProvenance = "retouch-updated";
      const reserved = {
        ...block,
        id: "peer",
        bbox: { x: 825, y: 100, w: 90, h: 150 },
        imageGenerationBlocked: "sexual" as const,
      };
      const blank = {
        ...block,
        id: "empty",
        bbox: { x: 825, y: 600, w: 90, h: 230 },
      };
      page.blocks.push(reserved, blank);
      const source = structuredClone(page);
      const onGpuWait = vi.fn();
      const decode = vi.fn(async () => null);
      const protectedMask = new Uint8Array(page.width * page.height);
      protectedMask[10 * page.width + 10] = 1;
      const supplied = protectedMask.slice();
      const result = await prepareIdeogramBlockErasure(
        {
          ...request,
          protectedMask,
          blockIds: [block.id, blank.id, block.id],
          onGpuWait,
          decode,
        },
        runtime,
      );
      expect(runtime.inpaint).toHaveBeenCalledTimes(1);
      const [staged, ids, decoder, signal, options] =
        runtime.inpaint.mock.calls[0];
      expect(staged.imagePath).not.toBe(page.imagePath);
      expect(staged.imagePath.startsWith(request.directory)).toBe(true);
      expect(await readFile(staged.imagePath)).toEqual(
        await readFile(page.imagePath),
      );
      expect({ ...staged, imagePath: page.imagePath }).toEqual(source);
      expect(page).toEqual(source);
      expect(ids).toEqual([block.id]);
      expect(decoder).toBe(decode);
      expect(signal).toBe(request.signal);
      expect(options.onGpuWait).toBe(onGpuWait);
      const mask = options.protectedMask;
      if (!mask) throw new Error("Missing protected pixels");
      expect(mask[10 * page.width + 10]).toBe(1);
      expect(protectedMask).toEqual(supplied);
      expect([16, 35].map((x) => mask[20 * page.width + x])).toEqual([1, 0]);
      expect(mask[9 * page.width + 55]).toBe(1);
      expect(mask[40 * page.width + 55]).toBe(1);
      expect(result?.inpaintMaskPath.startsWith(request.directory)).toBe(true);
      expect(result?.inpaintedImagePath.startsWith(request.directory)).toBe(
        true,
      );
    },
  );
});

it("retries residual brush strokes despite a stale receipt and an existing empty actual mask", async () => {
  await withPage(
    async ({ before, block, page, request, prior, pen, runtime }) => {
      const after = Buffer.from(before);
      pen(after, 16, 255);
      await prior(after);
      const originalPage = structuredClone(page);
      const original = originalPage.blocks[0];
      original.bbox = { x: 8, y: 8, w: 42, h: 42 };
      original.bboxSpace = "pixels";
      originalPage.erasedWorkflowRegions = {
        [block.id]: workflowRegionKey(originalPage, original),
      };
      const result = await prepareIdeogramBlockErasure(
        { ...request, originalPage },
        runtime,
      );
      expect(result?.maskProvenance).toBe("actual-mask");
      expect(runtime.inpaint.mock.calls[0][4].protectedMask).toBeUndefined();
    },
  );
});

it("keeps an erased or blank frame and leaves the model asleep", async () => {
  await withPage(async ({ before, page, request, prior, pen, runtime }) => {
    const after = Buffer.alloc(before.length, 255);
    await prior(after);
    expect(await prepareIdeogramBlockErasure(request, runtime)).toBeUndefined();
    pen(after, 24, 243);
    await prior(after);
    expect(await prepareIdeogramBlockErasure(request, runtime)).toBeUndefined();
    page.inpaintedImagePath = undefined;
    page.imagePath = join(dirname(page.imagePath), "empty.png");
    await writeFile(
      page.imagePath,
      nativeImage
        .createFromBitmap(Buffer.alloc(before.length, 255), {
          width: 64,
          height: 64,
        })
        .toPNG(),
    );
    expect(await prepareIdeogramBlockErasure(request, runtime)).toBeUndefined();
    expect(runtime.inpaint).not.toHaveBeenCalled();
  });
});

it("reuses a recorded erasure beside a panel line but retries a missed character", async () => {
  await withPage(
    async ({ before, page, request, prior, save, pen, runtime }) => {
      pen(before, 8, 0);
      await save(page.imagePath, before);
      const after = Buffer.from(before);
      pen(after, 16, 255);
      pen(after, 35, 255);
      await prior(after, true);
      expect(
        await prepareIdeogramBlockErasure(request, runtime),
      ).toBeUndefined();
      expect(runtime.inpaint).not.toHaveBeenCalled();
      await prior(after, false);
      await prepareIdeogramBlockErasure(request, runtime);
      expect(runtime.inpaint).toHaveBeenCalledTimes(1);
      pen(before, 26, 0);
      await save(page.imagePath, before);
      pen(after, 26, 0);
      await prior(after, true);
      await prepareIdeogramBlockErasure(request, runtime);
      expect(runtime.inpaint).toHaveBeenCalledTimes(2);
    },
  );
});

it("recognizes an erased background even when the foreground has more edges than the type", async () => {
  await withPage(async ({ page, request, block, runtime }) => {
    const { raw, frame, expected, paper } = backgroundSoundScene({
      dialogue: true,
    });
    const { width, height } = raw;
    const clean = join(dirname(page.imagePath), "clean.png");
    Object.assign(page, {
      width,
      height,
      inpaintedImagePath: clean,
    });
    block.bbox = pixelsToBbox(frame, width, height);
    await writeFile(
      page.imagePath,
      nativeImage.createFromBitmap(raw.data, { width, height }).toPNG(),
    );
    for (let i = 0; i < expected.length; i++)
      if (expected[i]) {
        const p =
          4 *
          ((frame.y + Math.floor(i / frame.w)) * width +
            frame.x +
            (i % frame.w));
        raw.data.fill(paper[i], p, p + 3);
      }
    await writeFile(
      clean,
      nativeImage.createFromBitmap(raw.data, { width, height }).toPNG(),
    );
    expect(await prepareIdeogramBlockErasure(request, runtime)).toBeUndefined();
    expect(runtime.inpaint).not.toHaveBeenCalled();
  });
});

it("rejects protected, stale, mismatched or incomplete work without publishing a preview", async () => {
  await withPage(async ({ block, page, request, runtime, controller }) => {
    const start = () => prepareIdeogramBlockErasure(request, runtime);
    block.imageGenerationBlocked = "sexual";
    await expect(start()).rejects.toThrow("영역");
    delete block.imageGenerationBlocked;
    await expect(
      prepareIdeogramBlockErasure(
        { ...request, protectedMask: new Uint8Array(1) },
        runtime,
      ),
    ).rejects.toThrow("크기");
    await expect(
      prepareIdeogramBlockErasure(
        { ...request, blockIds: ["missing"] },
        runtime,
      ),
    ).rejects.toThrow("영역");
    page.width++;
    await expect(start()).rejects.toThrow("크기");
    page.width--;
    expect(runtime.inpaint).not.toHaveBeenCalled();
    runtime.inpaint.mockResolvedValueOnce({
      page,
      warnings: ["원문 제거를 다시 시도하세요."],
    });
    await expect(start()).rejects.toThrow("원문 제거");
    runtime.inpaint.mockImplementationOnce(async () => {
      controller.abort();
      return { warnings: [] };
    });
    await expect(start()).rejects.toMatchObject({ name: "AbortError" });
    await expect(start()).rejects.toMatchObject({ name: "AbortError" });
    expect(runtime.inpaint).toHaveBeenCalledTimes(2);
  });
});
