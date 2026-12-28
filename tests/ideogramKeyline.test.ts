import { mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeImage } from "electron";
import { expect, it, vi } from "vitest";
import { runFluxInpaint } from "../src/main/inpainting/fluxEngineRunner";
import { inpaintIdeogramCrop } from "../src/main/inpainting/ideogramCrop";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

it("corrects only the measured keyline when two equal-mask print rows share a page", async () => {
  const width = 256,
    height = 256;
  const runRootDir = await mkdtemp(join(tmpdir(), "ideogram-keyline-"));
  const windows = [34, 162].map((y) => ({ x: 32, y, w: 192, h: 60 }));
  const windowMasks = windows.map((bounds, i) => ({
    bounds,
    data: new Uint8Array(bounds.w * bounds.h).fill(1),
    ...(i === 1 ? { ideogramPrint: "keyline" as const } : {}),
  }));
  const bitmap = Buffer.alloc(4 * width * height, 255);
  const mask = new Uint8Array(width * height);
  const predicted = Buffer.from(bitmap);
  for (let i = 0; i < mask.length; i++) {
    const x = i % width,
      y = Math.floor(i / width) % 128;
    const inside = x >= 32 && x < 224 && y >= 34 && y < 94;
    const drift = x >= 28 && x < 228 && y >= 30 && y < 98;
    const white = x >= 46 && x < 210 && y >= 46 && y < 82 && x % 34 < 12;
    mask[i] = Number(inside);
    for (let c = 0; c < 3; c++) {
      const level =
        55 + c * 38 + Math.round((x + y) / 6 + 14 * Math.sin(x / 21));
      bitmap[4 * i + c] = white ? 255 : level;
      predicted[4 * i + c] = level + (drift ? 12 : 0);
    }
  }
  const before = Buffer.from(bitmap);
  const edit = vi.fn(async () =>
    nativeImage.createFromBitmap(predicted, { width, height }).toPNG(),
  );
  const inpaint = vi.fn(inpaintIdeogramCrop(edit));
  try {
    await runFluxInpaint({
      bitmap,
      width,
      height,
      windows,
      mask,
      runRootDir,
      getWorker: () => ({ inpaint }),
      isolateWindowMasks: true,
      modelMaskIsTypography: true,
      cropStrategy: "worker-resize",
      runOptions: {
        windowMasks,
        compositeMasks: windowMasks,
        compositeConstraints: windowMasks,
        speechBubbleWindows: [false, false],
        contextPx: 256,
        maskPaddingPx: 0,
        compositeFeatherPx: [0, 0],
      },
    });
    expect(edit).toHaveBeenCalledTimes(2);
    expect(inpaint.mock.calls[0][0]).not.toHaveProperty("ideogramPrint");
    expect(inpaint.mock.calls[1][0].ideogramPrint).toBe("keyline");
    for (const [request] of inpaint.mock.calls)
      expect(request.compositeOwnership).toBeUndefined();
    const upper = 4 * (64 * width + 32),
      lower = upper + 4 * 128 * width;
    expect(bitmap[upper] - before[upper]).toBe(12);
    expect(Math.abs(bitmap[lower] - before[lower])).toBeLessThan(4);
    for (const p of [upper, lower]) {
      expect(bitmap[p + 4 * 38]).toBe(predicted[p + 4 * 38]);
      expect(before[p + 4 * 38]).toBe(255);
    }
    expect(
      mask.some(
        (v, i) =>
          !v && bitmap.readUInt32LE(4 * i) !== before.readUInt32LE(4 * i),
      ),
    ).toBe(false);
  } finally {
    await rmdir(runRootDir);
  }
});
