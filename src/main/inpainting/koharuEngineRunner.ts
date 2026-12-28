import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { safeCleanup } from "../safeCleanup";
import type { KoharuWorker } from "./koharuWorker";
import { readGeneratedBitmap, writePngFromBitmap } from "./imageRaster";
import { encodeInpaintMaskPng } from "./inpaintMaskArtifact";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import type { PixelRect } from "./maskGeometry";
import {
  blendGeneratedPage,
  compositeGeneratedPageWithWindowMasks,
} from "./pageMaskComposite";

type KoharuInpaintRunOptions = {
  signal?: AbortSignal;
  maxPixels?: number;
  bubbleMask?: Uint8Array;
  compositeConstraints?: Array<InpaintingWindowMask | null>;
  compositeFeatherPx?: number[];
  compositeMasks?: InpaintingWindowMask[];
};

type KoharuInpaintRunnerArgs = {
  bitmap: Buffer;
  getWorker: () => Pick<KoharuWorker, "inpaint">;
  height: number;
  mask: Uint8Array;
  runOptions: KoharuInpaintRunOptions;
  runRootDir: string;
  width: number;
  windows: PixelRect[];
};

export async function runKoharuInpaint({
  bitmap,
  getWorker,
  height,
  mask,
  runOptions,
  runRootDir,
  width,
  windows,
}: KoharuInpaintRunnerArgs): Promise<void> {
  runOptions.signal?.throwIfAborted();
  if (
    mask.length !== width * height ||
    bitmap.length < width * height * 4 ||
    (runOptions.bubbleMask && runOptions.bubbleMask.length !== mask.length)
  )
    throw new Error("Koharu input mask size drifted.");
  const runDir = join(
    runRootDir,
    `koharu-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
  );
  await mkdir(runDir, { recursive: true });

  try {
    const input = join(runDir, "input.png");
    const maskPath = join(runDir, "mask.png");
    const bubbleMask = join(runDir, "bubble.png");
    const output = join(runDir, "output.png");
    const processSize = { width, height };
    await writePngFromBitmap(input, bitmap, width, height, processSize);
    await writeFile(maskPath, encodeInpaintMaskPng(mask, width, height, 3));
    await writeFile(
      bubbleMask,
      encodeInpaintMaskPng(
        runOptions.bubbleMask ?? new Uint8Array(width * height),
        width,
        height,
        3,
      ),
    );

    runOptions.signal?.throwIfAborted();
    await getWorker().inpaint(
      {
        input,
        mask: maskPath,
        bubbleMask,
        output,
        windows: windows.map((rect) => [
          rect.x,
          rect.y,
          rect.x + rect.w,
          rect.y + rect.h,
        ]),
        maxPixels: runOptions.maxPixels,
      },
      runOptions.signal,
    );

    runOptions.signal?.throwIfAborted();
    const generated = await readGeneratedBitmap(output, width, height);
    runOptions.signal?.throwIfAborted();
    if (runOptions.compositeMasks) {
      compositeGeneratedPageWithWindowMasks({
        bitmap,
        compositeConstraints: runOptions.compositeConstraints,
        compositeFeatherPx: runOptions.compositeFeatherPx,
        compositeMasks: runOptions.compositeMasks,
        generated,
        height,
        pageMask: mask,
        width,
      });
    } else {
      // AOT can redraw the entire page, including untouched context.
      // The same binary write limit applies to glyphs and manual brushes.
      blendGeneratedPage(bitmap, generated, mask);
    }
  } finally {
    await cleanupKoharuRunDir(runDir);
  }
}

async function cleanupKoharuRunDir(runDir: string): Promise<void> {
  if (process.env.MGT_KEEP_KOHARU_DEBUG === "1") {
    return;
  }
  await safeCleanup("remove Koharu inpainting run directory", () =>
    rm(runDir, { recursive: true, force: true }),
  );
}
