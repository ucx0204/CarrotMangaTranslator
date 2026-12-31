import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readRgbaPng } from "../runtimeSupport/rasterPng";
import type { IdeogramVariant } from "../../shared/ideogramModels";
import type { IdeogramEdit } from "../application/ideogramEdit";
import type { QwenControlSession } from "./qwenControlSession";

export type IdeogramWeights = {
  variant: IdeogramVariant;
  models: { diffusion: string; text: string; vae: string };
};

const maxPixels = 1024 ** 2;
const failures = {
  memory: "Ideogram 실행에 필요한 GPU 메모리가 부족합니다.",
  inference: "다른 추론 작업이 GPU를 사용해 Ideogram 실행을 중단했습니다.",
  telemetry: "GPU 상태를 확인할 수 없어 Ideogram 실행을 중단했습니다.",
};

function checkSize(width: number, height: number) {
  const shorter = Math.min(width, height);
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    shorter < 256 ||
    Math.max(width, height) > shorter * 6 ||
    width % 32 ||
    height % 32 ||
    width * height > maxPixels
  )
    throw new Error("Ideogram 이미지 크기가 지원 범위를 벗어났습니다.");
}

function checkImage(bytes: Buffer, expected?: IdeogramEdit) {
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.length < 33 ||
    bytes.length > 8 * maxPixels
  )
    throw new Error("잘못된 Ideogram 이미지입니다.");
  // Limit the decoded size before allocating the PNG raster.
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  checkSize(width, height);
  if (expected && (expected.width !== width || expected.height !== height))
    throw new Error("Ideogram 결과 크기가 요청과 다릅니다.");
  const image = readRgbaPng(bytes);
  for (let i = 3; i < image.data.length; i += 4)
    if (image.data[i] !== 255)
      throw new Error("Ideogram에는 불투명한 PNG 이미지가 필요합니다.");
}

// The sd.cpp session accepts only exact-sized opaque RGB when this
// transport was negotiated. Other references retain full PNG validation.
function checkFrame(job: IdeogramEdit, bytes: Buffer, result: boolean) {
  if (job.transport !== "rgb24")
    return checkImage(bytes, result ? job : undefined);
  if (!Buffer.isBuffer(bytes) || bytes.length !== 3 * job.width * job.height)
    throw new Error("Ideogram 결과 크기가 요청과 다릅니다.");
}

function instruction(input: IdeogramEdit["prompt"]) {
  const text = typeof input === "string" ? input : JSON.stringify(input);
  if (
    !text?.trim() ||
    Buffer.byteLength(text) > 10_000 ||
    /(?:https?|file):\/\/|<\s*(?:image|lora|lyco|embed|embedding)\s*:|<\||\u0000/iu.test(
      text,
    )
  )
    throw new Error("Ideogram 편집 지시문이 올바르지 않습니다.");
  return text;
}

function generation(job: IdeogramEdit) {
  const { width, height, steps, seed, refs } = job;
  checkSize(width, height);
  if (
    !Number.isInteger(steps) ||
    steps < 1 ||
    steps > 32 ||
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed > 0x7fffffff ||
    refs.length < 1 ||
    refs.length > 2
  )
    throw new Error("Ideogram 편집 설정이 올바르지 않습니다.");
  return {
    prompt: instruction(job.prompt),
    width,
    height,
    seed,
    "sample.steps": steps,
    "sample.guidance.txt_cfg": 1,
    "sample.method": "euler",
    "sample.scheduler": "logit_normal",
  };
}

type Launch = {
  session: Pick<QwenControlSession, "run" | "dispose"> &
    Partial<Pick<QwenControlSession, "runFrame">>;
  assets: IdeogramWeights;
  device: string;
  ideogramQ4LowMemory?: boolean;
  root: string;
  signal?: AbortSignal;
};

// Keep the board admission margin (MiB) and native paging profile together.
// Neither profile changes the selected assets or generation parameters.
export function ideogramMemoryProfile(
  variant: IdeogramVariant,
  cuda: boolean,
  ideogramQ4LowMemory = false,
) {
  const reserveMiB = cuda ? 768 : 1024;
  if (variant === "q4" && cuda && ideogramQ4LowMemory === true)
    return {
      startMiB: 5_632 + reserveMiB,
      reserveMiB,
      enable_mmap: false,
      budget: { max_vram: "4.0", max_ram: "5.8", params_backend: "te=disk" },
    };
  return {
    startMiB: (variant === "q8" ? 12_800 : 8_320) + reserveMiB,
    reserveMiB,
    enable_mmap: true,
    budget: { max_vram: variant === "q8" ? "11.5" : "7.0" },
  };
}

// A worker and its native conditioning cache belong to a single workload.
// The native context is initialized once and never switched between requests.
export class IdeogramWorker {
  private readonly lifetime = new AbortController();
  private pending?: Promise<Buffer>;
  private readonly context;

  constructor(private readonly launch: Launch) {
    const { models, variant } = launch.assets;
    const memory = ideogramMemoryProfile(
      variant,
      launch.device === "cuda0",
      launch.ideogramQ4LowMemory,
    );
    this.context = {
      diffusion_model_path: models.diffusion,
      llm_path: models.text,
      vae_path: models.vae,
      backend: launch.device,
      attn_type: "flash",
      enable_mmap: memory.enable_mmap,
      n_threads: 8,
      conditioning_cache_size: 4,
      rng_type: "cuda",
      ...memory.budget,
    };
  }

  async edit(job: IdeogramEdit): Promise<Buffer> {
    if (this.pending) throw new Error("Ideogram이 이미 편집 중입니다.");
    const signals = [job.signal, this.lifetime.signal];
    if (this.launch.signal) signals.push(this.launch.signal);
    const signal = AbortSignal.any(signals);
    signal.throwIfAborted();
    this.pending = this.run(job, signal);
    try {
      return await this.pending;
    } finally {
      this.pending = undefined;
    }
  }

  async dispose() {
    this.lifetime.abort();
    if (this.pending) await Promise.allSettled([this.pending]);
    await this.launch.session.dispose();
  }

  private async run(job: IdeogramEdit, signal: AbortSignal) {
    const settings = generation(job);
    const images = job.refs.map((bytes) => {
      checkFrame(job, bytes, false);
      return Buffer.from(bytes);
    });
    if (job.transport === "rgb24") {
      const result = await this.launch.session.runFrame?.(
        {
          context: this.context,
          generation: settings,
          transport: "rgb24",
          references: images,
        },
        signal,
      );
      signal.throwIfAborted();
      if (!result) throw new Error("이미지 실행기가 준비되지 않았습니다.");
      if (result.status !== "ready") throw new Error(failures[result.status]);
      if (!result.pixels) throw new Error("Ideogram 결과를 받지 못했습니다.");
      checkFrame(job, result.pixels, true);
      return result.pixels;
    }
    await mkdir(this.launch.root, { recursive: true });
    const directory = await mkdtemp(join(this.launch.root, "edit-"));
    try {
      const references: string[] = [];
      for (const bytes of images) {
        const path = join(directory, `reference-${references.length}.png`);
        await writeFile(path, bytes, { flag: "wx", signal });
        references.push(path);
      }
      const output = join(directory, "result.png");
      const config = join(directory, "request.json");
      const request = {
        context: this.context,
        generation: settings,
        references,
        output,
      };
      await writeFile(config, JSON.stringify(request), { flag: "wx", signal });
      signal.throwIfAborted();
      const status = await this.launch.session.run([config], signal);
      signal.throwIfAborted();
      if (status !== "ready") throw new Error(failures[status]);
      const result = await readFile(output, { signal });
      checkFrame(job, result, true);
      return result;
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
