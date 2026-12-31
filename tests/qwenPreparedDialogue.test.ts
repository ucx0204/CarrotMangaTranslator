import { controlLaunch } from "./qwenControlCrop.fixture";
import { printedBalloon } from "./printedBalloon.fixture";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, expect, it, vi } from "vitest";
import { nativeImage } from "electron";
import { QwenImageWorker } from "../src/main/inpainting/qwenImageWorker";
import { QwenControlCrop } from "../src/main/inpainting/qwenControlCrop";
import {
  prepareQwenDialogue,
  restoreQwenDialogue,
} from "../src/main/inpainting/qwenDialogueCrop";
import {
  readNativeCropInputs,
  withNativeCropStencil,
} from "../src/main/inpainting/fluxCropIO";
import * as checks from "../src/main/runtimeSupport/nativeContour";
import type { InpaintRunOptions } from "../src/main/inpainting/inpaintingEngine";

function dialogue() {
  const { width, height, stencil, original, print } = printedBalloon();
  print(4, 3, 1, 93, false, false);
  for (const x of [27, 52, 76]) print(x, 33, 4, 28, true, true);
  const crop = {
    paddedBounds: { x: 0, y: 0, w: width, h: height },
    processSize: { width, height },
    localMask: stencil,
  };
  const source = nativeImage.createFromBitmap(original, { width, height });
  const inputs = withNativeCropStencil(
    { original, source, width, height },
    stencil,
  );
  return { crop, inputs };
}

function task(folder: string) {
  return {
    input: join(folder, "input.png"),
    mask: join(folder, "stencil.png"),
    output: join(folder, "output.png"),
    speechBubble: true,
    preferBitmap: true as const,
    steps: 40,
    strength: 1,
    maxPixels: 1024 ** 2,
    maskPadding: 0,
  };
}

const speech = { speechBubbleWindows: [false, true] };
it("prepares only opaque ordinary speech and preserves the queued worker, file fallback and pre-abort", async () => {
  const control = controlLaunch();
  const worker = new QwenImageWorker({
    control,
    executable: process.execPath,
    env: {},
    gpuUuid: "cpu-test",
    models: control.models,
  });
  const dir = await mkdtemp(join(tmpdir(), "qwen-opaque-"));
  try {
    const { crop, inputs } = dialogue();
    const source = Buffer.from(inputs.original);
    const prepare = prepareQwenDialogue(worker, speech);
    for (const other of [
      { verifySoundLettering: true },
      { illustratedTitleWindows: [false, "caption"] },
    ] satisfies InpaintRunOptions[])
      expect(
        await prepareQwenDialogue(worker, { ...speech, ...other })(
          crop,
          source,
          1,
        ),
      ).toBeUndefined();
    expect(await prepare(crop, source, 0)).toBeUndefined();
    source[3] = 238;
    expect(await prepare(crop, source, 1)).toBeUndefined();
    source[3] = 255;
    const draft = await prepare(crop, source, 1);
    assert(draft);
    const check = vi.spyOn(checks, "canSkipPenCheck").mockReturnValue(true);
    const inspect = vi
      .spyOn(QwenControlCrop.prototype, "interruptedDialogue")
      .mockImplementation(async (input, mask) => {
        const read = await readNativeCropInputs(input, mask);
        expect(read.original.equals(source)).toBe(true);
        expect(read.stencil).toEqual(crop.localMask.map((v) => (v ? 255 : 0)));
        return undefined;
      });
    const request = task(dir);
    const controller = new AbortController();
    controller.abort();
    await expect(
      draft.inpaint(request, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(await readdir(dir)).toEqual([]);
    const a = await draft.inpaint(request);
    assert(a && typeof a === "object" && a.nativePaper);
    expect(a.bitmap[4 * (40 * inputs.width + 27)]).toBe(255);
    expect(a.bitmap[4 * (40 * inputs.width + 4)]).toBe(25);
    expect(await readdir(dir)).toEqual([]);
    expect(inspect).not.toHaveBeenCalled();
    check.mockReturnValue(false);
    const next = await prepare(crop, source, 1);
    assert(next);
    const b = await next.inpaint(request, new AbortController().signal);
    expect(inspect).toHaveBeenCalledOnce();
    expect((await readdir(dir)).sort()).toEqual(["input.png", "stencil.png"]);
    expect(a).toEqual(b);
    expect(inputs.original.equals(source)).toBe(true);
  } finally {
    vi.restoreAllMocks();
    await worker.dispose();
    await rm(dir, { force: true, recursive: true });
  }
});
it("retains original interruption decisions for disk-backed jobs and observes cancellation during delayed writes", async () => {
  const { inputs } = dialogue();
  const control = new QwenControlCrop(controlLaunch());
  try {
    const inspect = vi
      .spyOn(control, "interruptedDialogue")
      .mockImplementation(async (_i, _m, prior) => ({
        kind: "dialogue",
        prior,
      }));
    const signal = new AbortController().signal;
    const item = task("unused");
    expect(
      await restoreQwenDialogue(item, inputs, control, signal),
    ).toMatchObject({ kind: "dialogue" });
    const aborted = new AbortController();
    const write = vi.fn(async () => aborted.abort());
    vi.spyOn(checks, "canSkipPenCheck").mockReturnValue(false);
    await expect(
      restoreQwenDialogue(item, inputs, control, aborted.signal, write),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(inspect).toHaveBeenCalledOnce();
    const empty = withNativeCropStencil(
      inputs,
      new Uint8Array(inputs.stencil.length),
    );
    await expect(
      restoreQwenDialogue(item, empty, control, signal, write),
    ).resolves.toBeUndefined();
    expect(write).toHaveBeenCalledTimes(2);
  } finally {
    vi.restoreAllMocks();
    await control.dispose();
  }
});
