import {
  fullTensor,
  tryScaledReference,
} from "../runtimeSupport/nativeModelResize";
import type { NativeImage, Size } from "electron";
import {
  conditionPlane,
  packControlRgb,
} from "../runtimeSupport/nativeModelFrame";
import type { WorkerPlanes } from "../runtimeSupport/workerPixelStream";
import {
  controlWorkerArgs,
  controlParameters,
  samplingReference,
  type QwenControlLaunch,
  type QwenSamplingCrop,
} from "./qwenControlSampling";

export type QwenControlFrame = {
  args: string[];
  header: Size & {
    settings: object;
    source: number;
    prior: number | "image" | "mask";
  };
  planes: WorkerPlanes;
};

function pixels(image: NativeImage, target: Size) {
  return (
    tryScaledReference(image, fullTensor(target), "control") ??
    packControlRgb(
      image.resize({ ...target, quality: "best" }).toBitmap(),
      target,
    )
  );
}

/** Only app-managed local Python sessions accept planes after the JSON
 * header. Perspective and registered views must keep their file-based
 * references until the print registration worker has finished with them. */
export async function prepareControlFrame(
  launch: QwenControlLaunch,
  crop: QwenSamplingCrop,
  source: NativeImage,
  target: Size,
  signal: AbortSignal,
): Promise<{ control: QwenControlFrame } | undefined> {
  const reference = samplingReference(crop);
  if (
    !launch.pipeFrames ||
    reference.pairedWindow ||
    reference.nativeSourceMask
  )
    return;
  const { width, height } = target;
  const mask = conditionPlane(reference.condition, reference.size, target);
  if (!mask) return;
  const image = reference.titleSource ?? source;
  const first = pixels(image, target);
  if (!first) return;
  const { settings, markedEdit } = await controlParameters(
    launch,
    crop,
    signal,
  );
  signal.throwIfAborted();
  const prior = markedEdit
    ? "mask"
    : reference.prior === image
      ? "image"
      : pixels(reference.prior, target);
  if (!prior) return;
  const input = [first, mask];
  if (typeof prior !== "string") input.push(prior);
  return {
    control: {
      args: controlWorkerArgs(launch.script),
      header: {
        settings,
        width,
        height,
        source: first.length / mask.length,
        prior: typeof prior === "string" ? prior : prior.length / mask.length,
      },
      planes: { input, outputBytes: width * height * 3 },
    },
  };
}
