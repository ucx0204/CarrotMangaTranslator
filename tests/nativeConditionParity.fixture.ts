import type { QwenSamplingCrop } from "../src/main/inpainting/qwenControlSampling";
import { prepareControlFrame } from "../src/main/inpainting/qwenControlFrame";
import { expect, it, assert, vi } from "vitest";
import { nativeImage } from "electron";
import { controlConditionMask } from "../src/main/inpainting/qwenControlReferences";
import { QwenNativeReference } from "../src/main/inpainting/qwenNativeReference";
import {
  qwenSampler,
  nativeSettings,
} from "../src/main/inpainting/qwenNativeFrame";
import { conditionReferences } from "../src/main/runtimeSupport/nativeModelFrame";
import {
  compare,
  ink,
  width,
  height,
  raster,
} from "./nativeRasterCompare.fixture";
import { PNG } from "pngjs";

export function verifyConditionStages() {
  it("preserves page edges, chamfer corners and every selected stroke under both Qwen dilations", () => {
    for (const [w, h] of [
      [1, 1145],
      [49, 63],
      [77, 105],
      [148, 142],
      [261, 247],
    ]) {
      const bits = Uint8Array.from({ length: w * h }, (_, i) => {
        const x = i % w,
          y = Math.floor(i / w);
        return x === y ||
          (x === 0 && y === h - 1) ||
          (x === w - 1 && y === 0) ||
          ((x * 31 + y * 3) % 97 === 0 && y % 17 < 6)
          ? 127
          : 0;
      });
      const result = compare(["conditionInk"], () =>
        controlConditionMask(bits, { width: w, height: h }, false),
      );
      expect(result[0]).toBe(1);
    }
  });

  it("feeds the same RGB and nearest-neighbor stencil to the model on an odd resize", async () => {
    const original = raster();
    for (let i = 0; i < ink.length; i++) original[4 * i + 2] = i % 255;
    const size = { width, height },
      target = { width: 96, height: 160 };
    expect(() =>
      nativeSettings(
        { text: "t", diffusion: "d", vae: "v" },
        undefined,
        "source",
        "control",
        size,
        "cpu",
      ),
    ).toThrow("참조 인코더");
    const reference = new QwenNativeReference(
      { text: "t", diffusion: "d", vision: "v", vae: "a", prior: "l" },
      { directory: "base", name: "ink", strength: 0.65 },
      "Vulkan0",
    );
    const prior = nativeImage.createFromBitmap(original, size);
    const crop = { prior, size, condition: ink, material: undefined };
    const rgb = PNG.sync
      .read(prior.resize({ ...target, quality: "best" }).toPNG())
      .data.filter((_, i) => i % 4 !== 3);
    const pair = reference.prepareFrame(crop, target);
    assert.isDefined(pair);
    const config = pair.frame();
    expect(config.lora?.multiplier).toBe(0.65);
    expect(config.context.backend).toBe(
      "clip=Vulkan0,vae=Vulkan0,diffusion=Vulkan0",
    );
    expect(config.references[0].equals(rgb)).toBe(true);
    const mask = Buffer.alloc(target.width * target.height * 3);
    for (let y = 0; y < target.height; y++)
      for (let x = 0; x < target.width; x++) {
        const a = Math.floor(((x + 0.5) * width) / target.width),
          b = Math.floor(((y + 0.5) * height) / target.height);
        const start = 3 * (y * target.width + x);
        if (ink[b * width + a]) mask.fill(255, start, start + 3);
      }
    expect(config.references[1].equals(mask)).toBe(true);
    reference.offloadEncodersAfterPressure();
    expect(pair.frame().context.backend).toBe(
      "clip=cpu,vae=cpu,diffusion=Vulkan0",
    );
    expect(pair.frame().references[0]).toBe(config.references[0]);
    const session = {
      run: vi.fn(),
      runControl: vi.fn(),
      runFrame: vi.fn().mockResolvedValue({ status: "ready", pixels: rgb }),
    };
    const sample = qwenSampler({
      session,
      offload: () => false,
      report: undefined,
    });
    const signal = new AbortController().signal;
    const decoded = await sample(pair, "unused", target, target, signal);
    expect(
      decoded?.equals(prior.resize({ ...target, quality: "best" }).toBitmap()),
    ).toBe(true);
    expect((await sample(pair, "unused", target, size, signal))?.length).toBe(
      4 * width * height,
    );
    expect(session.run).not.toHaveBeenCalled();
    session.runFrame.mockResolvedValueOnce({
      status: "ready",
      pixels: rgb.subarray(0, -1),
    });
    await expect(sample(pair, "unused", target, size, signal)).rejects.toThrow(
      "크기",
    );
    session.runFrame.mockResolvedValueOnce({ status: "memory" });
    expect(await sample(pair, "unused", target, size, signal)).toBeUndefined();
    session.run.mockResolvedValueOnce("memory");
    expect(
      await sample(async () => ["file"], "unused", target, size, signal),
    ).toBeUndefined();
    const transparent = Buffer.from(original);
    transparent[3] = 128;
    expect(conditionReferences(transparent, ink, size, size)).toBeUndefined();
    expect(
      reference.prepareFrame({ ...crop, condition: ink.subarray(1) }, target),
    ).toBeUndefined();
    await reference.dispose();
  });
  it("keeps exact RGB, gray, masked and jacket references on the Qwen control pipe", async () => {
    const launch = {
      script: "worker.py",
      executable: "python",
      pipeFrames: true,
      comfy: "comfy",
      nodeDirectory: "gguf",
      packageDirectory: "packs",
      models: {
        diffusion: "Q8",
        text: "Q4",
        vision: "mmproj",
        vae: "vae",
        control: "union",
        prior: "lama",
      },
    };
    const size = { width, height },
      target = { width: 96, height: 160 };
    const gray = nativeImage.createFromBitmap(raster(), size);
    const bytes = raster();
    for (let i = 0; i < ink.length; i++) bytes[4 * i + 1] = i % 251;
    const image = nativeImage.createFromBitmap(bytes, size);
    const alpha = nativeImage.createFromBitmap(
      Buffer.alloc(bytes.length),
      size,
    );
    const crop = {
      size,
      prior: gray,
      condition: ink,
      prefix: "never-written",
      sourceReference: false,
      registered: true,
    };
    const signal = new AbortController().signal;
    const prepare = (patch: Partial<QwenSamplingCrop>, source = image) =>
      prepareControlFrame(
        launch,
        { ...crop, ...patch },
        source,
        target,
        signal,
      );
    const result = await prepare({});
    assert.isDefined(result);
    const { header, planes } = result.control;
    expect(header).toMatchObject({
      ...target,
      source: 3,
      prior: 1,
      settings: { seed: 417, referencePrior: true },
    });
    const rgb = PNG.sync
      .read(image.resize({ ...target, quality: "best" }).toPNG())
      .data.filter((_, i) => i % 4 !== 3);
    expect(planes.input[0].equals(rgb)).toBe(true);
    expect(
      planes.input[2].equals(
        gray
          .resize({ ...target, quality: "best" })
          .toBitmap()
          .filter((_, i) => i % 4 === 0),
      ),
    ).toBe(true);
    const pair = conditionReferences(
      image.resize({ ...target, quality: "best" }).toBitmap(),
      ink,
      size,
      target,
    );
    assert.isDefined(pair);
    expect(planes.input[1].equals(pair[1].filter((_, i) => i % 3 === 0))).toBe(
      true,
    );
    expect(planes.outputBytes).toBe(rgb.length);
    const session = {
      run: vi.fn(),
      runFrame: vi.fn(),
      runControl: vi.fn().mockResolvedValue({ status: "ready", pixels: rgb }),
    };
    const sample = qwenSampler({
      session,
      offload: () => false,
      report: undefined,
    });
    expect(await sample(result, "unused", target, target, signal)).toEqual(
      image.resize({ ...target, quality: "best" }).toBitmap(),
    );
    expect(session.runControl).toHaveBeenCalledWith(result.control, signal);
    expect(
      (await prepare({ referenceEdit: "drawnCloth" }))?.control.header.prior,
    ).toBe("mask");
    expect(
      (await prepare({ referenceEdit: "uprightJacket" }))?.control.header,
    ).toMatchObject({ source: 1, prior: "image" });
    expect(
      (await prepare({ titleSource: gray, prior: image }))?.control.header,
    ).toMatchObject({ source: 1, prior: 3 });
    expect(await prepare({ nativeSourceMask: "ink" })).toBeUndefined();
    expect(await prepare({ condition: ink.slice(1) })).toBeUndefined();
    expect(await prepare({}, alpha)).toBeUndefined();
    expect(await prepare({ prior: alpha })).toBeUndefined();
    expect(
      await prepareControlFrame(
        { ...launch, pipeFrames: false },
        crop,
        image,
        target,
        signal,
      ),
    ).toBeUndefined();
  });
}
