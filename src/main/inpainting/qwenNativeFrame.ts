import {
  fullTensor,
  tryScaledOutput,
} from "../runtimeSupport/nativeModelResize";
import { prepareControlFrame, type QwenControlFrame } from "./qwenControlFrame";
import type {
  QwenControlLaunch,
  QwenSamplingCrop,
} from "./qwenControlSampling";
import type { FluxWorkerRequest } from "./fluxWorkerTypes";
import { writeReviewedSound } from "./qwenVerifiedEdit";
import { join } from "node:path";
import { nativeImage, type NativeImage, type Size } from "electron";
import type { QwenImageModelPaths } from "./qwenImageAssets";
import type { nativePrintedStock } from "./qwenPrintedStock";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { readGeneratedBitmap } from "./imageRaster";
import {
  QwenControlSession,
  type QwenSessionLaunch,
  type InpaintFrame,
} from "./qwenControlSession";
import { referenceInstructions } from "./qwenPrintedReference";
import { measuredPrintNegative } from "./qwenPrintedStock";
import { decodeFrameTensor } from "../runtimeSupport/nativeModelFrame";

type SamplingArguments =
  | ((output: string) => Promise<string[]>)
  | { frame: () => InpaintFrame }
  | { control: QwenControlFrame };
function decodeQwenFrame(
  pixels: Buffer | undefined,
  frame: Size,
  target: Size,
) {
  if (!pixels || pixels.length !== 3 * frame.width * frame.height)
    throw new Error("Qwen 출력 이미지 크기가 요청한 영역과 다릅니다.");
  const geometry = fullTensor(frame);
  const scaled = tryScaledOutput(pixels, geometry, target);
  if (scaled) return scaled;
  const bytes = decodeFrameTensor(pixels, geometry);
  if (frame.width === target.width && frame.height === target.height)
    return bytes;
  return nativeImage
    .createFromBitmap(bytes, frame)
    .resize({ width: target.width, height: target.height, quality: "best" })
    .toBitmap();
}

const instruction =
  "Restore the first manga illustration. The lettering has been cleared from the area shown in white in the second image. Finish the underlying artwork using the visible ends of the original pen lines, shading, paper grain and screentone. Preserve the original framing, objects and empty paper. Keep the repaired illustration completely free of text or lettering.";
export function nativeSettings<T extends string | Buffer>(
  models: Omit<QwenImageModelPaths, "vision"> & { vision?: string },
  adapter: { directory: string; name: string; strength: number } | undefined,
  imagePath: T,
  stencilPath: T,
  size: { width: number; height: number },
  encoderDevice: string,
  device?: string,
  material?: ReturnType<typeof nativePrintedStock>,
) {
  if (!models.vision) throw new Error("Qwen 이미지 참조 인코더가 없습니다.");
  return {
    context: {
      diffusion_model_path: models.diffusion,
      llm_path: models.text,
      llm_vision_path: models.vision,
      vae_path: models.vae,
      backend: device
        ? `clip=${encoderDevice},vae=${encoderDevice},diffusion=${device}`
        : "clip=cpu,vae=cpu",
      params_backend: "*=cpu",
      max_vram: "3.5",
      flash_attn_mode: "off,diffusion=on",
      enable_mmap: true,
      n_threads: 8,
    },
    generation: {
      prompt: material ? referenceInstructions[material] : instruction,
      negative_prompt:
        (material === "drawnCloth" && measuredPrintNegative(material)) ||
        "letters, Japanese writing, watermark, ghost strokes, residual text, altered pose, duplicated arms, extra fingers",
      width: size.width,
      height: size.height,
      seed: material ? 20 : 42,
      "sample.steps": material ? 28 : 40,
      "sample.guidance.txt_cfg": material ? 2.5 : 3.1,
      "sample.method": "euler",
      ...(material === "drawnCloth" ? { "sample.scheduler": "simple" } : {}),
      "vae_tiling.enabled": true,
      "vae_tiling.tile_size_w": 512,
      "vae_tiling.tile_size_h": 512,
    },
    references: [imagePath, stencilPath],
    ...(adapter
      ? {
          lora: {
            path: join(adapter.directory, adapter.name + ".safetensors"),
            multiplier: adapter.strength,
            is_high_noise: false,
          },
        }
      : {}),
  };
}

type Session = Pick<QwenControlSession, "run" | "runFrame" | "runControl">;
type SampleContext = {
  session: Session;
  report: QwenSessionLaunch["status"];
  offload: () => boolean;
};

async function sampleOnce(
  session: Session,
  argumentsFor: SamplingArguments,
  output: string,
  size: Size,
  native: Size,
  signal: AbortSignal,
) {
  if (typeof argumentsFor !== "function") {
    const { status, pixels } =
      "frame" in argumentsFor
        ? await session.runFrame(argumentsFor.frame(), signal)
        : await session.runControl(argumentsFor.control, signal);
    signal.throwIfAborted();
    return status === "ready" ? decodeQwenFrame(pixels, size, native) : status;
  }
  const file = output + "." + randomUUID() + ".png";
  try {
    const args = await argumentsFor(file);
    signal.throwIfAborted();
    const status = await session.run(args, signal);
    signal.throwIfAborted();
    if (status !== "ready") return status;
    return await readGeneratedBitmap(file, native.width, native.height, size);
  } finally {
    await rm(file, { force: true });
  }
}

/** Both transports share preemption, encoder offload and resolution retries.
 * A retry rebuilds settings without re-running LaMa or re-encoding inputs. */
export function qwenSampler({ session, report, offload }: SampleContext) {
  return async (
    argumentsFor: SamplingArguments,
    output: string,
    size: Size,
    native: Size,
    signal: AbortSignal,
  ): Promise<Buffer | undefined> => {
    for (;;) {
      signal.throwIfAborted();
      const result = await sampleOnce(
        session,
        argumentsFor,
        output,
        size,
        native,
        signal,
      );
      if (typeof result !== "string") return result;
      report?.(result);
      if (result === "memory" && !offload()) return;
      await delay(1400, undefined, { signal });
    }
  };
}

/** One sampling session owns both file and in-memory requests. The native
 * frame is rebuilt after encoder pressure, while a prepared control input
 * can be replayed without resizing the source again. */
export function openQwenSampler(
  launch: QwenSessionLaunch & { control?: QwenControlLaunch },
  offload: SampleContext["offload"],
) {
  const session = new QwenControlSession(launch);
  const sample = qwenSampler({ session, report: launch.status, offload });
  return {
    sample,
    dispose: () => session.dispose(),
    frameTransfers: launch.frameTransfers,
    controlFrame(
      crop: QwenSamplingCrop | undefined,
      image: NativeImage,
      size: Size,
      signal: AbortSignal,
    ) {
      if (launch.control && crop)
        return prepareControlFrame(launch.control, crop, image, size, signal);
    },
    review(
      request: FluxWorkerRequest,
      inputs: Parameters<typeof writeReviewedSound>[1],
      signal: AbortSignal,
      edit: Parameters<typeof writeReviewedSound>[3],
    ) {
      return writeReviewedSound(request, inputs, signal, edit, (path) =>
        readGeneratedBitmap(path, inputs.width, inputs.height),
      );
    },
  };
}
