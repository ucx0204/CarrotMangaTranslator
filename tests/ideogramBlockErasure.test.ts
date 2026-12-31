import { readFile } from "node:fs/promises";
import {
  verifyEditorErasureProofs,
  withPage,
} from "./ideogramBlockProof.fixture";
import { expect, it, vi } from "vitest";
import { prepareIdeogramBlockErasure } from "../src/main/jobs/ideogramBlockErasure";
import { retainedSoundMark } from "../src/main/inpainting/erasedSoundStrokes";
import { maskComponents } from "../src/main/inpainting/rasterMasks";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

verifyEditorErasureProofs();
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

it.each(["left", "right", "top", "bottom"])(
  "retries a thick bent stroke tangent to the %s edge after adjacent marks were removed",
  async (edge) => {
    await withPage(
      async ({ before, block, page, request, prior, save, runtime }) => {
        before.fill(255);
        const after = Buffer.from(before);
        const dot = (image: Buffer, x: number, y: number) => {
          const [a, b] =
            edge === "left"
              ? [x, y]
              : edge === "right"
                ? [41 - x, y]
                : edge === "top"
                  ? [y, x]
                  : [y, 41 - x];
          const i = 4 * ((8 + b) * page.width + 8 + a);
          image.fill(0, i, i + 3);
        };
        for (let k = 0; k < 14; k++) {
          for (let dx = 0; dx < 4; dx++) {
            dot(before, 24 + dx, 6 + k);
            dot(before, 33 + dx, 6 + k);
          }
        }
        for (let y = 3; y <= 38; y++) {
          const offset = Math.round(Math.abs(y - 22) * 0.83);
          for (let x = offset; x < offset + 4; x++) {
            dot(before, x, y);
            dot(after, x, y);
          }
        }
        await save(page.imagePath, before);
        await prior(after, true);
        for (const receipt of [false, true]) {
          if (receipt)
            page.erasedWorkflowRegions = {
              [block.id]: workflowRegionKey(page, block),
            };
          const result = await prepareIdeogramBlockErasure(request, runtime);
          expect(result?.maskProvenance).toBe("actual-mask");
        }
        expect(runtime.inpaint).toHaveBeenCalledTimes(2);
      },
    );
  },
);

it("keeps panel lines, margin fills and drawing that exits a crop", () => {
  const box = { x: 30, y: 12, w: 40, h: 40 };
  const part = (
    start: (y: number) => number,
    width: number,
    first = 4,
    end = 36,
  ) => {
    const grid = new Uint8Array(box.w * box.h);
    for (let y = first; y < end; y++) {
      const a = y * box.w + start(y);
      grid.fill(1, a, a + width);
    }
    const parts = maskComponents(grid, box.w, box.h, 1);
    expect(parts).toHaveLength(1);
    return retainedSoundMark(parts[0], box);
  };
  expect(part(() => 0, 3, 0, 40)).toBe(false);
  expect(part(() => 0, 14)).toBe(false);
  expect(part((y) => y - 4, 2)).toBe(false);
  expect(part((y) => Math.floor((35 - y) / 2), 4)).toBe(false);
  expect(part((y) => Math.abs(y - 20), 1)).toBe(false);
  expect(part((y) => Math.floor(Math.abs(y - 20) / 5), 2)).toBe(false);
  expect(part((y) => Math.max(0, Math.abs(y - 20) - 5), 4)).toBe(false);
  expect(
    part((y) => Math.max(0, Math.abs(y - 20) - Math.max(0, 2 * (y - 28))), 3),
  ).toBe(false);
  expect(part((y) => Math.abs(y - 20), 4, 16, 25)).toBe(false);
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
