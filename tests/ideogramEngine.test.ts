import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { release as osRelease, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { PNG } from "pngjs";
import { makePngChunk } from "./helpers/imageFixtures";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppPaths } from "../src/main/appPaths";
import type { IdeogramEdit } from "../src/main/application/ideogramEdit";
import {
  acquireIdeogramEngine,
  ideogramGpuPolicy,
  withIdeogramImageBatch,
  type IdeogramAssetRequest,
  type PreparedIdeogramAssets,
} from "../src/main/inpainting/ideogramEngine";
import { assertIdeogramPlatform } from "../src/main/runtimeSupport/ideogramRuntime";
import { IdeogramWorker } from "../src/main/inpainting/ideogramWorker";
import {
  QwenGpuBudget,
  qwenBoardStatus,
  type QwenGpuStatus,
} from "../src/main/inpainting/qwenGpuBudget";
import { QwenControlSession } from "../src/main/inpainting/qwenControlSession";
import * as platformGpu from "../src/main/inpainting/qwenPlatformGpu";

const query = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: query,
}));
vi.mock("node:os", async (original) => {
  const os = await original<typeof import("node:os")>();
  return { ...os, release: vi.fn(os.release), totalmem: vi.fn(os.totalmem) };
});

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ideogram-한글-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(osRelease).mockReset();
  vi.mocked(totalmem).mockReset();
  await rm(root, { recursive: true, force: true });
});

function image(value: number, opaque = true) {
  const png = new PNG({ width: 320, height: 256 });
  png.data.fill(value);
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = opaque ? 255 : 0;
  return PNG.sync.write(png);
}
const source = image(10);
const guide = image(170);
const job = (signal = new AbortController().signal): IdeogramEdit => ({
  width: 320,
  height: 256,
  seed: 42,
  steps: 12,
  refs: [source, guide],
  prompt: {
    instruction_caption: {
      high_level_instruction: 'Replace the text with "철컥!"',
      content_change_instructions: [
        { type: "text_reference:text_modify", desc: "철컥!" },
      ],
      content_that_stay_the_same: [],
      style_change_instructions: [],
      style_that_stay_the_same: [],
    },
  },
  signal,
});
function assets(variant: "q8" | "q4" = "q8"): PreparedIdeogramAssets {
  return {
    variant,
    backend: "cuda",
    models: {
      diffusion: join(root, variant + ".gguf"),
      text: join(root, "llm.gguf"),
      vae: join(root, "vae.safetensors"),
    },
    runtime: { executable: join(root, "sd-cli.exe"), env: {} },
  };
}

async function platformFixture(backend: "vulkan" | "metal") {
  const apple = backend === "metal";
  vi.stubGlobal("process", {
    ...process,
    platform: apple ? "darwin" : "win32",
    arch: apple ? "arm64" : "x64",
  });
  query.mockClear();
  vi.mocked(osRelease).mockReturnValue("25.0.0");
  vi.mocked(totalmem).mockReturnValue(16 * 1024 ** 3);
  const local = assets("q4");
  local.backend = backend;
  if (apple) local.runtime.executable = join(root, "sd-cli");
  for (const file of [
    ...Object.values(local.models),
    local.runtime.executable,
    join(root, apple ? "libstable-diffusion.dylib" : "stable-diffusion.dll"),
    join(root, "qwen-native-session.cjs"),
  ])
    await writeFile(file, "fixture");
  const device = apple ? "MTL0" : "Vulkan1";
  const probe = vi
    .spyOn(platformGpu, "prepareQwenPlatformGpu")
    .mockResolvedValue({
      device,
      wait: async () => {},
      monitor: async () => "ready" as const,
    });
  const commands: unknown[] = [];
  vi.spyOn(QwenControlSession.prototype, "run").mockImplementation(
    async ([file]) => {
      const command = JSON.parse(await readFile(file, "utf8"));
      commands.push(command.context);
      await writeFile(command.output, source);
      return "ready";
    },
  );
  const request = {
    appPaths: { dataRoot: root, runtimeDir: root } as AppPaths,
    variant: local.variant,
    backend,
    signal: new AbortController().signal,
    computeGpuIndex: apple ? 0 : 1,
    prepare: vi.fn(async (_options: IdeogramAssetRequest) => local),
  };
  return { request, probe, commands, device };
}
type Run = QwenControlSession["run"];
function worker(run: Run, variant: "q8" | "q4" = "q8", signal?: AbortSignal) {
  const session = { run, dispose: vi.fn(async () => {}) };
  return {
    instance: new IdeogramWorker({
      root,
      device: "cuda0",
      assets: assets(variant),
      session,
      signal,
    }),
    session,
  };
}

it.each(["q8", "q4"] as const)(
  "reproduces the %s native request byte contract and isolates consecutive edits",
  async (variant) => {
    const directories = new Set<string>();
    const input = job();
    const run = vi.fn<Run>(async ([file]) => {
      const request = JSON.parse(await readFile(file, "utf8"));
      const { models } = assets(variant);
      expect(request.context).toEqual({
        diffusion_model_path: models.diffusion,
        llm_path: models.text,
        vae_path: models.vae,
        backend: "cuda0",
        attn_type: "flash",
        enable_mmap: true,
        n_threads: 8,
        conditioning_cache_size: 4,
        rng_type: "cuda",
        max_vram: variant === "q8" ? "11.5" : "7.0",
      });
      const first = directories.size === 0;
      expect(request.generation).toEqual({
        prompt: first ? JSON.stringify(input.prompt) : "Remove all lettering.",
        width: 320,
        height: 256,
        seed: first ? 42 : 0,
        "sample.steps": first ? 12 : 6,
        "sample.guidance.txt_cfg": 1,
        "sample.method": "euler",
        "sample.scheduler": "logit_normal",
      });
      expect(request).not.toHaveProperty("lora");
      directories.add(file);
      expect(
        await Promise.all(
          request.references.map((path: string) => readFile(path)),
        ),
      ).toEqual(first ? [source, guide] : [guide]);
      await writeFile(request.output, first ? guide : source);
      return "ready";
    });
    const { instance } = worker(run, variant);
    expect(await instance.edit(input)).toEqual(guide);
    expect(await readdir(root)).toEqual([]);
    expect(
      await instance.edit({
        ...input,
        refs: [guide],
        seed: 0,
        steps: 6,
        prompt: "Remove all lettering.",
      }),
    ).toEqual(source);
    expect(directories.size).toBe(2);
    expect(await readdir(root)).toEqual([]);
    await instance.dispose();
  },
);

it.each([
  ["q4", "cuda0", true, "4.0"],
  ["q4", "cuda0", false, "7.0"],
  ["q4", "vulkan0", true, "7.0"],
  ["q4", "MTL0", true, "7.0"],
  ["q8", "cuda0", true, "11.5"],
] as const)(
  "applies disk paging only to CUDA Q4 (%s, %s, opt-in %s)",
  async (variant, device, ideogramQ4LowMemory, max_vram) => {
    const run = vi.fn<Run>(async ([file]) => {
      const request = JSON.parse(await readFile(file, "utf8"));
      const { models } = assets(variant);
      expect(request.context).toEqual({
        diffusion_model_path: models.diffusion,
        llm_path: models.text,
        vae_path: models.vae,
        backend: device,
        attn_type: "flash",
        enable_mmap: max_vram !== "4.0",
        n_threads: 8,
        conditioning_cache_size: 4,
        rng_type: "cuda",
        max_vram,
        ...(max_vram === "4.0" && {
          max_ram: "5.8",
          params_backend: "te=disk",
        }),
      });
      expect(request.generation).toEqual({
        prompt: JSON.stringify(job().prompt),
        width: 320,
        height: 256,
        seed: 42,
        "sample.steps": run.mock.calls.length === 1 ? 12 : 6,
        "sample.guidance.txt_cfg": 1,
        "sample.method": "euler",
        "sample.scheduler": "logit_normal",
      });
      await writeFile(request.output, source);
      return "ready";
    });
    const instance = new IdeogramWorker({
      root,
      device,
      ideogramQ4LowMemory,
      assets: assets(variant),
      session: { run, dispose: vi.fn() },
    });
    try {
      await instance.edit(job());
      await instance.edit({ ...job(), steps: 6 });
    } finally {
      await instance.dispose();
    }
  },
);

it("reduces only the opt-in CUDA Q4 start margin while retaining live telemetry and emergency reserve", () => {
  const { checkBoard } = ideogramGpuPolicy("q4", "cuda", true);
  expect(checkBoard(6400, 0, false)).toBe("ready");
  expect(() => checkBoard(6399, 0, false)).toThrow(
    /^선택한 GPU의 메모리 용량으로는 이 Ideogram 모델을 실행할 수 없습니다\.$/,
  );
  expect(checkBoard(8192, 1792, false)).toBe("ready");
  expect(checkBoard(8192, 1793, false)).toBe("memory");
  expect(checkBoard(8192, 7424, true)).toBe("ready");
  expect(checkBoard(8192, 7425, true)).toBe("memory");
  expect(() => checkBoard(6144, 0, false)).toThrow(/용량/);
  expect(() => checkBoard(8192, NaN, true)).toThrow(/정보/);
  for (const backend of ["metal", "vulkan"] as const) {
    const original = ideogramGpuPolicy("q4", backend, true);
    expect(() => original.checkBoard(8192, 0, false)).toThrow(/용량/);
    expect(original.checkBoard(9344, 0, false)).toBe("ready");
    expect(original.checkBoard(9344, 1, false)).toBe("memory");
  }
  expect(() =>
    ideogramGpuPolicy("q8", "cuda", true).checkBoard(12288, 0, false),
  ).toThrow(/용량/);
});

it("rejects a missing board or insufficient capacity before asset preparation and applies the next workload's profile without changing asset identity", async () => {
  vi.stubGlobal("process", { ...process, platform: "win32", arch: "x64" });
  const local = assets("q4");
  const prepare = vi.fn(async () => local);
  const request = {
    appPaths: { dataRoot: root, runtimeDir: root } as AppPaths,
    variant: local.variant,
    backend: local.backend,
    prepare,
  };
  let memory = 8192;
  const uuid = "GPU-01234567-89ab-cdef-0123-456789abcdef";
  query.mockImplementation((_file, _args, _options, done) =>
    done(null, ["fixture", memory, "8.9", uuid].join(", ")),
  );
  const profiles: string[] = [];
  vi.spyOn(QwenControlSession.prototype, "run").mockImplementation(
    async ([file]) => {
      const command = JSON.parse(await readFile(file, "utf8"));
      profiles.push(command.context.max_vram);
      await writeFile(command.output, source);
      return "ready";
    },
  );
  try {
    await expect(acquireIdeogramEngine(request)).rejects.toThrow(/용량/);
    memory = 0;
    await expect(
      acquireIdeogramEngine({ ...request, ideogramQ4LowMemory: true }),
    ).rejects.toThrow(/NVIDIA/);
    expect(prepare).not.toHaveBeenCalled();
    for (const file of [
      ...Object.values(local.models),
      local.runtime.executable,
      join(root, "stable-diffusion.dll"),
      join(root, "qwen-native-session.cjs"),
    ])
      await writeFile(file, "fixture");
    for (const ideogramQ4LowMemory of [true, false, true]) {
      memory = ideogramQ4LowMemory ? 8192 : 12288;
      const lease = await acquireIdeogramEngine({
        ...request,
        ideogramQ4LowMemory,
      });
      try {
        await expect(acquireIdeogramEngine(request)).rejects.toThrow(/진행/);
        await lease.engine.edit(job());
      } finally {
        await lease.release();
      }
    }
    expect(profiles).toEqual(["4.0", "7.0", "4.0"]);
    expect(prepare).toHaveBeenCalledTimes(3);
    for (const call of prepare.mock.calls)
      expect(call).toEqual([
        {
          appPaths: request.appPaths,
          variant: "q4",
          backend: "cuda",
        },
      ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["vulkan", "metal"] as const)(
  "uses the selected %s device without the CUDA low-memory profile",
  async (backend) => {
    const { request, probe, commands, device } = await platformFixture(backend);
    const lease = await acquireIdeogramEngine({
      ...request,
      ideogramQ4LowMemory: true,
    });
    try {
      expect(probe).toHaveBeenCalledExactlyOnceWith(
        expect.any(String),
        {},
        backend,
        request.computeGpuIndex,
        request.signal,
        expect.any(Object),
      );
      await expect(lease.engine.edit(job(request.signal))).resolves.toEqual(
        source,
      );
      expect(commands).toEqual([
        expect.objectContaining({
          backend: device,
          enable_mmap: true,
          max_vram: "7.0",
        }),
      ]);
      expect(query).not.toHaveBeenCalled();
    } finally {
      await lease.release();
    }
  },
);

it("refuses an unknown model and insufficient unified memory before opening any assets", async () => {
  const { request, probe } = await platformFixture("metal");
  await expect(
    acquireIdeogramEngine({ ...request, variant: "q5" as never }),
  ).rejects.toThrow(/지원하지 않는/);
  vi.mocked(totalmem).mockReturnValueOnce(4 * 1024 ** 3);
  await expect(acquireIdeogramEngine(request)).rejects.toThrow(/메모리 용량/);
  expect(request.prepare).not.toHaveBeenCalled();
  expect(probe).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});

it("fences new acquisitions after a failed worker shutdown until the owner retries release", async () => {
  const { request } = await platformFixture("vulkan");
  const dispose = vi
    .spyOn(QwenControlSession.prototype, "dispose")
    .mockRejectedValueOnce(new Error("shutdown failed"));
  const lease = await acquireIdeogramEngine(request);
  try {
    const first = lease.release();
    expect(lease.release()).toBe(first);
    await expect(first).rejects.toMatchObject({
      code: "MODEL_CLEANUP_INCOMPLETE",
      cause: { message: "shutdown failed" },
    });
    await expect(acquireIdeogramEngine(request)).rejects.toMatchObject({
      code: "MODEL_CLEANUP_INCOMPLETE",
    });
    expect(request.prepare).toHaveBeenCalledOnce();
  } finally {
    await lease.release();
  }
  expect(dispose).toHaveBeenCalledTimes(2);
  const next = await acquireIdeogramEngine(request);
  await next.release();
  expect(request.prepare).toHaveBeenCalledTimes(2);
});

it("routes native progress only to the current batch owner and drops events between phases", async () => {
  const { request } = await platformFixture("vulkan");
  const erase = vi.fn();
  const letter = vi.fn();
  const event = {
    progressText: "GPU",
    gpuStatus: "memory" as const,
    progressMode: "log-only" as const,
  };
  await withIdeogramImageBatch(request.signal, async () => {
    const first = await acquireIdeogramEngine({
      ...request,
      onProgress: erase,
    });
    const relay = request.prepare.mock.calls[0][0].onProgress;
    relay?.(event);
    await first.release();
    relay?.(event);
    const next = await acquireIdeogramEngine({
      ...request,
      onProgress: letter,
    });
    relay?.(event);
    await next.release();
    relay?.(event);
  });
  expect(request.prepare).toHaveBeenCalledOnce();
  expect(erase).toHaveBeenCalledExactlyOnceWith(event);
  expect(letter).toHaveBeenCalledExactlyOnceWith(event);
});

it("shares a native model across erasure and lettering only inside one matching batch", async () => {
  vi.stubGlobal("process", { ...process, platform: "win32", arch: "x64" });
  const first = assets("q4");
  const second = assets("q8");
  const controller = new AbortController();
  const signal = controller.signal;
  const prepare = vi.fn(async ({ variant }: { variant: "q4" | "q8" }) =>
    variant === "q4" ? first : second,
  );
  const request = {
    appPaths: { dataRoot: root, runtimeDir: root } as AppPaths,
    variant: first.variant,
    backend: first.backend,
    prepare,
    signal,
  };
  query.mockImplementation((_file, _args, _options, done) =>
    done(null, "fixture, 16384, 8.9, GPU-01234567-89ab-cdef-0123-456789abcdef"),
  );
  const release = vi.spyOn(IdeogramWorker.prototype, "dispose");
  const execute = vi
    .spyOn(IdeogramWorker.prototype, "edit")
    .mockResolvedValue(source);
  try {
    for (const file of [
      ...Object.values(first.models),
      second.models.diffusion,
      first.runtime.executable,
      join(root, "stable-diffusion.dll"),
      join(root, "qwen-native-session.cjs"),
    ])
      await writeFile(file, "fixture");
    let stale!: () => Promise<unknown>;
    await withIdeogramImageBatch(signal, async () => {
      stale = () => acquireIdeogramEngine(request);
      const erase = await acquireIdeogramEngine(request);
      await expect(acquireIdeogramEngine(request)).rejects.toThrow("작업 상태");
      await erase.engine.edit({ ...job(), refs: [source] });
      await erase.release();
      await erase.release();
      await expect(erase.engine.edit(job())).rejects.toThrow("종료");
      await expect(
        acquireIdeogramEngine({
          ...request,
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow("작업 상태");
      const letter = await acquireIdeogramEngine({
        ...request,
        ideogramQ4LowMemory: false,
      });
      await letter.engine.edit(job());
      expect(execute.mock.instances[0]).toBe(execute.mock.instances[1]);
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(release).not.toHaveBeenCalled();
      await letter.release();
      const low = await acquireIdeogramEngine({
        ...request,
        ideogramQ4LowMemory: true,
      });
      expect(release).toHaveBeenCalledTimes(1);
      await low.release();
      const high = await acquireIdeogramEngine({ ...request, variant: "q8" });
      expect(release).toHaveBeenCalledTimes(2);
      await high.release();
      const newDevice = await acquireIdeogramEngine({
        ...request,
        variant: "q8",
        computeGpuIndex: 1,
      });
      expect(release).toHaveBeenCalledTimes(3);
      await newDevice.release();
    });
    expect(release).toHaveBeenCalledTimes(4);
    expect(prepare).toHaveBeenCalledTimes(4);
    await withIdeogramImageBatch(signal, async () => {
      prepare.mockRejectedValueOnce(new Error("load failed"));
      await expect(acquireIdeogramEngine(request)).rejects.toThrow(
        "load failed",
      );
      const next = await acquireIdeogramEngine(request);
      await next.release();
      const changed = await acquireIdeogramEngine({
        ...request,
        prepare: async () => first,
      });
      await changed.release();
      controller.abort();
      await expect(stale()).rejects.toMatchObject({ name: "AbortError" });
    });
    expect(release).toHaveBeenCalledTimes(6);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("rejects unsupported edits and non-opaque references before opening a worker", async () => {
  const run = vi.fn<Run>();
  const { instance } = worker(run);
  const invalid: Partial<IdeogramEdit>[] = [
    { refs: [] },
    { refs: [guide, guide, source] },
    { refs: [Buffer.alloc(3)] },
    { refs: [image(40, false)] },
    { steps: 0 },
    { steps: 33 },
    { seed: -1 },
    { seed: 2 ** 31 },
    { width: 224 },
    { height: 257 },
    { height: 4096 },
    { width: 2048, height: 2048 },
    { prompt: "" },
    { prompt: "<|image|>" },
    { prompt: "<lora:abc>" },
    { prompt: { test: "https://example.org/picture" } },
  ];
  for (const change of invalid)
    await expect(instance.edit({ ...job(), ...change })).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  expect(await readdir(root)).toEqual([]);
});

it("rejects damaged or partially transparent PNGs and reuses the worker for an opaque RGB edit", async () => {
  const corrupt = Buffer.from(source);
  corrupt[corrupt.length - 13] ^= 1;
  const short = Buffer.concat([
    source.subarray(0, 33),
    makePngChunk("IDAT", deflateSync(Buffer.alloc(3))),
    source.subarray(-12),
  ]);
  const pixels = PNG.sync.read(source);
  const rgb = PNG.sync.write(pixels, { colorType: 2 });
  const transparentColor = Buffer.concat([
    rgb.subarray(0, 33),
    makePngChunk("tRNS", Buffer.from([0, 10, 0, 10, 0, 10])),
    rgb.subarray(33),
  ]);
  pixels.data[pixels.data.length - 1] = 254;
  const partial = PNG.sync.write(pixels, { filterType: 4 });
  const outputs = [short, partial, rgb];
  let index = 0;
  const run = vi.fn<Run>(async ([file]) => {
    const request = JSON.parse(await readFile(file, "utf8"));
    await writeFile(request.output, outputs[index++]);
    return "ready";
  });
  const { instance, session } = worker(run);
  for (const invalid of [corrupt, short, partial, transparentColor]) {
    await expect(
      instance.edit({ ...job(), refs: [source, invalid] }),
    ).rejects.toThrow();
  }
  expect(run).not.toHaveBeenCalled();
  expect(await readdir(root)).toEqual([]);
  await expect(instance.edit(job())).rejects.toThrow(/Incomplete/);
  expect(await readdir(root)).toEqual([]);
  await expect(instance.edit(job())).rejects.toThrow(/불투명/);
  expect(await readdir(root)).toEqual([]);
  expect(await instance.edit({ ...job(), refs: [rgb] })).toEqual(rgb);
  expect(run).toHaveBeenCalledTimes(3);
  expect(await readdir(root)).toEqual([]);
  await instance.dispose();
  expect(session.dispose).toHaveBeenCalledOnce();
});

it.each([
  [352, 256],
  [320, 288],
])(
  "rejects a valid PNG from a different target (%i x %i) and cleans up",
  async (width, height) => {
    const wrong = new PNG({ width, height });
    wrong.data.fill(255);
    const run = vi.fn<Run>(async ([file]) => {
      const request = JSON.parse(await readFile(file, "utf8"));
      await writeFile(request.output, PNG.sync.write(wrong));
      return "ready";
    });
    const { instance } = worker(run);
    await expect(instance.edit(job())).rejects.toThrow(/크기가 요청과/);
    expect(run).toHaveBeenCalledOnce();
    expect(await readdir(root)).toEqual([]);
    await instance.dispose();
  },
);

it.each(["batch cancellation", "worker shutdown"])(
  "rejects overlap and removes pending inputs before session release on %s",
  async (reason) => {
    const controller = new AbortController();
    const run = vi.fn<Run>(
      async (_, signal) =>
        new Promise<QwenGpuStatus>((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        }),
    );
    const { instance, session } = worker(run, "q4", controller.signal);
    session.dispose.mockImplementation(async () => {
      expect(await readdir(root)).toEqual([]);
    });
    const pending = instance.edit(job());
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    await expect(instance.edit(job())).rejects.toThrow(/이미/);
    const release =
      reason === "worker shutdown" ? instance.dispose() : undefined;
    if (!release) controller.abort();
    expect(session.dispose).not.toHaveBeenCalled();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(await readdir(root)).toEqual([]);
    await (release ?? instance.dispose());
    expect(session.dispose).toHaveBeenCalledOnce();
    await expect(instance.edit(job())).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(run).toHaveBeenCalledOnce();
  },
);

it("propagates memory pressure, competing jobs, lost telemetry and malformed output without retry", async () => {
  const run = vi
    .fn<Run>()
    .mockResolvedValueOnce("memory")
    .mockResolvedValueOnce("inference")
    .mockResolvedValueOnce("telemetry")
    .mockImplementationOnce(async ([file]) => {
      const request = JSON.parse(await readFile(file, "utf8"));
      await writeFile(request.output, Buffer.from("bad"));
      return "ready";
    });
  const { instance } = worker(run);
  for (const message of [/메모리/, /다른/, /상태/, /이미지/]) {
    await expect(instance.edit(job())).rejects.toThrow(message);
    expect(await readdir(root)).toEqual([]);
  }
  expect(run).toHaveBeenCalledTimes(4);
});

it.each([
  ["q8", 16384, 2816],
  ["q4", 12288, 3200],
] as const)(
  "separates the %s launch reservation from ongoing board pressure",
  (variant, total, limit) => {
    const { checkBoard } = ideogramGpuPolicy(variant, "cuda");
    expect(checkBoard(total, 2600, false)).toBe("ready");
    expect(checkBoard(total, limit, false)).toBe("ready");
    expect(checkBoard(total, limit + 1, false)).toBe("memory");
    expect(checkBoard(total, total - 768, true)).toBe("ready");
    expect(checkBoard(total, total - 767, true)).toBe("memory");
    expect(() => checkBoard(total, NaN, true)).toThrow();
    expect(() => checkBoard(8192, 0, false)).toThrow();
    expect(qwenBoardStatus(total, 10500, 768)).toBe("memory");
    expect(qwenBoardStatus(total, 2000, 5000)).toBe("ready");
  },
);

it("checks the selected native backend and the minimum Metal OS before provisioning", () => {
  expect(() =>
    assertIdeogramPlatform("metal", "darwin", "arm64", "24.6.0"),
  ).toThrow(/26/);
  expect(() =>
    assertIdeogramPlatform("metal", "darwin", "x64", "25.2.0"),
  ).toThrow();
  expect(() =>
    assertIdeogramPlatform("metal", "darwin", "arm64", "25.0.0"),
  ).not.toThrow();
  expect(() => assertIdeogramPlatform("cuda", "linux", "x64")).toThrow();
  expect(() => assertIdeogramPlatform("vulkan", "win32", "x64")).not.toThrow();
  const vulkan = ideogramGpuPolicy("q8", "vulkan");
  expect(() => vulkan.checkDevice?.("Intel Arc")).toThrow(/Radeon/);
  expect(() => vulkan.checkDevice?.("AMD Radeon RX 7900 XTX")).not.toThrow();
  expect(vulkan.checkBoard(16384, 15361, true)).toBe("memory");
});

// Run the real launcher, native IPC, lease and termination, replacing
// only GPU discovery/polling and the final native binding with a local echo.
it.runIf(process.platform === "win32" && process.arch === "x64")(
  "uses one selected CUDA child and releases it before permitting the next workload",
  async () => {
    const uuid = "GPU-01234567-89ab-cdef-0123-456789abcdef";
    query.mockImplementation((_file, _args, _options, done) =>
      done(null, `fixture, 16384, 8.9, ${uuid}`),
    );
    const statuses = ["memory", "inference", "telemetry", "ready"] as const;
    const wait = vi
      .spyOn(QwenGpuBudget.prototype, "wait")
      .mockImplementation(async (_signal, onChange) => {
        for (const status of statuses) onChange?.(status);
      });
    const pids: number[] = [];
    vi.spyOn(QwenGpuBudget.prototype, "monitor").mockImplementation(
      async (pid, closed) => {
        pids.push(pid);
        await closed;
        return "ready";
      },
    );
    const local = assets();
    const options = {
      appPaths: { dataRoot: root, runtimeDir: root } as AppPaths,
      variant: local.variant,
      backend: local.backend,
      computeGpuIndex: 2,
      prepare: vi.fn(async () => local),
      onProgress: vi.fn(),
    };
    await expect(
      acquireIdeogramEngine({ ...options, computeGpuIndex: 99 }),
    ).rejects.toThrow(/GPU/);
    expect(options.prepare).not.toHaveBeenCalled();
    await expect(
      acquireIdeogramEngine({ ...options, variant: "q4" }),
    ).rejects.toThrow(/일치/);
    await expect(acquireIdeogramEngine(options)).rejects.toThrow(/파일/);
    for (const path of [
      ...Object.values(local.models),
      local.runtime.executable,
      join(root, "stable-diffusion.dll"),
    ])
      await writeFile(path, "fixture");
    await writeFile(
      join(root, "qwen-native-session.cjs"),
      `
      const fs=require('node:fs');
      if(process.env.CUDA_VISIBLE_DEVICES!=="${uuid}" || process.env.ELECTRON_RUN_AS_NODE!=="1") process.exit(3);
      process.on("message",request=>{
        if(request.type==="shutdown") return process.disconnect();
        if(request.frame)return process.send({id:request.id,ok:true,pixels:request.frame.references[0]});
        const command=JSON.parse(fs.readFileSync(request.config,"utf8"));
        fs.copyFileSync(command.references[0],command.output);
        process.send({id:request.id,ok:true});
      });
    `,
    );
    const lease = await acquireIdeogramEngine(options);
    try {
      await expect(acquireIdeogramEngine(options)).rejects.toThrow(/진행/);
      expect(query).toHaveBeenCalledWith(
        "nvidia-smi",
        expect.arrayContaining(["--id=2"]),
        expect.anything(),
        expect.any(Function),
      );
      expect(await lease.engine.edit(job())).toEqual(source);
      const rgb = Buffer.alloc(job().width * job().height * 3, 147);
      const result = await lease.engine.edit({
        ...job(),
        transport: "rgb24",
        refs: [rgb],
      });
      expect(result.equals(rgb)).toBe(true);
      expect(await lease.engine.edit({ ...job(), refs: [guide] })).toEqual(
        guide,
      );
      expect(pids).toHaveLength(1);
      expect(wait).toHaveBeenCalledOnce();
      expect(options.onProgress.mock.calls).toEqual(
        statuses.map((gpuStatus) => [
          {
            progressText: "Ideogram 4.6",
            detail: expect.any(String),
            progressMode: "log-only",
            gpuStatus,
          },
        ]),
      );
    } finally {
      await Promise.all([lease.release(), lease.release()]);
    }
    expect(() => process.kill(pids[0], 0)).toThrow();
    await expect(lease.engine.edit(job())).rejects.toThrow();
    const next = await acquireIdeogramEngine(options);
    await next.release();
  },
);

it("passes explicit local RGB frames without PNG conversions and rejects truncation on both sides", async () => {
  const input = job();
  const bytes = Buffer.alloc(input.width * input.height * 3, 91);
  const edit = { ...input, transport: "rgb24" as const, refs: [bytes] };
  let sent = 0;
  const run = vi.fn<QwenControlSession["runFrame"]>(async (request) => {
    expect(request.transport).toBe("rgb24");
    const source = request.references[0];
    expect(source.length).toBe(bytes.length);
    expect(source[0]).toBe(91);
    expect(await readdir(root)).toEqual([]);
    return {
      status: "ready",
      pixels: ++sent === 1 ? source.subarray(1) : source,
    };
  });
  const { instance, session } = worker(vi.fn());
  await expect(instance.edit(edit)).rejects.toThrow(/준비/);
  Object.assign(session, { runFrame: run });
  await expect(
    instance.edit({ ...edit, refs: [bytes.subarray(1)] }),
  ).rejects.toThrow(/크기/);
  expect(run).not.toHaveBeenCalled();
  await expect(instance.edit(edit)).rejects.toThrow(/크기/);
  const pending = instance.edit(edit);
  bytes[0] = 71;
  expect((await pending)[0]).toBe(91);
  run.mockResolvedValueOnce({ status: "memory" });
  await expect(instance.edit(edit)).rejects.toThrow(/GPU/);
  run.mockResolvedValueOnce({ status: "ready" });
  await expect(instance.edit(edit)).rejects.toThrow(/결과/);
  expect(session.run).not.toHaveBeenCalled();
  expect(await readdir(root)).toEqual([]);
  await instance.dispose();
});
