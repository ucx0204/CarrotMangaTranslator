import { createHash } from "node:crypto";
import { link, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { paths, put, temp } from "./fixtures/environmentBackup";
import { prepareIdeogramAssets } from "../src/main/inpainting/ideogramAssets";
import type { IdeogramAssetRequest } from "../src/main/inpainting/ideogramEngine";
import { qwenImageModelAssets } from "../src/main/inpainting/qwenImageAssets";
import * as downloads from "../src/main/runtimeSupport/modelDownloads";
import * as native from "../src/main/runtimeSupport/nativeInferenceLaunch";
import * as runtimeFiles from "../src/main/runtimeSupport/ideogramRuntime";

const weights = {
  q8: {
    file: "ideogram_4.6-Q8_0.gguf",
    bytes: 10_140_666_976,
    sha256: "84dd83b70bbec8537c59dfc98017f4137f75344d1d36ee6898023182319e6c24",
  },
  q4: {
    file: "ideogram_4.6-Q4_K_M.gguf",
    bytes: 5_808_999_520,
    sha256: "9eab2ae11245f83db74bae76af1a6fae24d68f5de6fdcfb90ff8bd84a4323f0e",
  },
};
const text = qwenImageModelAssets.text;
const vae = {
  file: "flux2-vae.safetensors",
  bytes: 336_211_292,
  sha256: "868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3",
};
const hf = "https://huggingface.co/";
const downloadFile = downloads.ensureRemoteFile;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function fixture() {
  const root = await realpath(await temp());
  const base = join(root, "models", "inpainting");
  const runtimeDir = join(base, "ideogram-runtime");
  const runtime = {
    executable: join(runtimeDir, "sd-cli.exe"),
    manifest: join(runtimeDir, "ideogram-runtime.json"),
    env: {},
  };
  // Exercise the supported platform gate on every host. No real user profile,
  // native installation or network access is involved.
  vi.stubGlobal("process", { ...process, platform: "win32", arch: "x64" });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  const launch = vi
    .spyOn(native, "prepareNativeInferenceLaunch")
    .mockResolvedValue(runtime);
  const ensure = vi
    .spyOn(downloads, "ensureRemoteFile")
    .mockImplementation(
      async ({ modelDir, fileName, maximumBytes, onProgress, label }) => {
        for (const progressBytes of [0, maximumBytes]) {
          onProgress?.({
            progressText: label,
            progressMode: "determinate",
            progressBytes,
            progressTotalBytes: maximumBytes,
          });
        }
        return join(modelDir, fileName);
      },
    );
  const controller = new AbortController();
  const onProgress = vi.fn<(event: downloads.RuntimeAssetProgress) => void>();
  const request: IdeogramAssetRequest = {
    appPaths: paths(root),
    variant: "q4",
    backend: "vulkan",
    signal: controller.signal,
    computeGpuIndex: 2,
    onProgress,
  };
  return {
    request,
    launch,
    ensure,
    base,
    runtime,
    runtimeDir,
    controller,
    onProgress,
  };
}

it.each([
  ["q8", "cuda"],
  ["q4", "vulkan"],
] as const)(
  "prepares the pinned %s weights on a fresh %s installation",
  async (variant, backend) => {
    const { request, launch, ensure, base, runtime, runtimeDir } =
      await fixture();
    const result = await prepareIdeogramAssets({
      ...request,
      variant,
      backend,
    });
    expect(launch).toHaveBeenCalledExactlyOnceWith({
      engine: "ideogram",
      backend,
      runtimeDir,
      computeGpuIndex: 2,
      signal: request.signal,
      onProgress: request.onProgress,
    });
    expect(launch).toHaveBeenCalledBefore(ensure);
    const diffusion = weights[variant];
    const models = {
      diffusion: join(base, "ideogram-4.6", diffusion.file),
      text: join(base, "qwen-image-2.1", text.file),
      vae: join(base, "ideogram-4.6", vae.file),
    };
    expect(result).toEqual({ variant, backend, models, runtime });
    const urls = {
      diffusion:
        hf +
        "leejet/Ideogram-4.6-dev-GGUF/resolve/b04f25e3dbe125cfbcd83d4eeea372eef9ebd70b/" +
        diffusion.file,
      text:
        hf +
        "Qwen/Qwen3-VL-8B-Instruct-GGUF/resolve/f982a07559d4a2f6c8744d840bf6fccab30eea96/" +
        text.file,
      vae:
        hf +
        "Comfy-Org/Flux-2-Klein-4B/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/vae/" +
        vae.file,
    };
    const assets = { diffusion, text, vae };
    expect(ensure).toHaveBeenCalledTimes(3);
    for (const key of ["diffusion", "text", "vae"] as const) {
      const asset = assets[key];
      expect(ensure).toHaveBeenCalledWith({
        modelDir: dirname(models[key]),
        fileName: basename(models[key]),
        label: "Ideogram 4.6 " + key,
        url: urls[key],
        expectedSha256: asset.sha256,
        minimumBytes: asset.bytes,
        maximumBytes: asset.bytes,
        expectedTotalBytes: asset.bytes,
        signal: request.signal,
        onProgress: expect.any(Function),
      });
    }
  },
);

it("reports a single download total across the three sequential transfers", async () => {
  const { request, onProgress } = await fixture();
  await prepareIdeogramAssets(request);
  const total = weights.q4.bytes + text.bytes + vae.bytes;
  const events = onProgress.mock.calls.map(([event]) => event);
  expect(events.map((event) => event.progressBytes)).toEqual([
    0,
    weights.q4.bytes,
    weights.q4.bytes,
    total - vae.bytes,
    total - vae.bytes,
    total,
  ]);
  for (const event of events) {
    expect(event.progressTotalBytes).toBe(total);
    expect(event.progressPercent).toBe(Number(event.progressBytes) / total);
  }
});

it("excludes verified cache hits without pretending cached bytes were downloaded", async () => {
  const { request, ensure, onProgress } = await fixture();
  ensure.mockImplementationOnce(
    async ({ modelDir, fileName, maximumBytes, onProgress }) => {
      onProgress?.({
        progressText: "downloaded",
        progressMode: "determinate",
        progressBytes: maximumBytes,
        progressTotalBytes: maximumBytes,
      });
      return join(modelDir, fileName);
    },
  );
  ensure.mockImplementation(async ({ modelDir, fileName, onProgress }) => {
    onProgress?.({ progressText: "cached", progressMode: "log-only" });
    return join(modelDir, fileName);
  });
  await prepareIdeogramAssets(request);
  const updates = onProgress.mock.calls
    .map(([event]) => event)
    .filter((event) => event.progressMode === "determinate");
  const { bytes } = weights.q4;
  expect(updates.map((event) => event.progressTotalBytes)).toEqual([
    bytes + text.bytes + vae.bytes,
    bytes + vae.bytes,
    bytes,
  ]);
  expect(updates.map((event) => event.progressBytes)).toEqual([
    bytes,
    bytes,
    bytes,
  ]);
  expect(updates.at(-1)?.progressPercent).toBe(1);
});

it("reuses a verified Qwen encoder and VAE across variants, and refetches only damaged bytes", async () => {
  const { request, ensure, onProgress } = await fixture();
  const payload = "fixture";
  const fetch = vi.fn(
    async () =>
      new Response(payload, {
        status: 206,
        headers: { "content-range": "bytes 0-6/7" },
      }),
  );
  vi.stubGlobal("fetch", fetch);
  // Keep the production downloader, filesystem, receipt verification and cache.
  // Substitute only the payload sizes and digests at the download boundary.
  ensure.mockImplementation((options) =>
    downloadFile({
      ...options,
      expectedSha256: createHash("sha256").update(payload).digest("hex"),
      minimumBytes: payload.length,
      maximumBytes: payload.length,
      expectedTotalBytes: payload.length,
    }),
  );
  const first = await prepareIdeogramAssets(request);
  expect(fetch).toHaveBeenCalledTimes(3);
  const second = await prepareIdeogramAssets({ ...request, variant: "q8" });
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(second.models).toMatchObject({
    text: first.models.text,
    vae: first.models.vae,
  });
  onProgress.mockClear();
  expect(await prepareIdeogramAssets(request)).toEqual(first);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(onProgress.mock.calls.map(([event]) => event.progressMode)).toEqual([
    "log-only",
    "log-only",
    "log-only",
  ]);
  await writeFile(first.models.text, "bad");
  await prepareIdeogramAssets(request);
  expect(fetch).toHaveBeenCalledTimes(5);
  expect(await readFile(first.models.text, "utf8")).toBe(payload);
});

it("accepts an exact installed runtime and both receipts, but rejects altered inventory and extra files", async () => {
  const root = await realpath(await temp());
  const payload = "fixture";
  const pin = {
    path: "sd-cli.exe",
    bytes: payload.length,
    sha256: createHash("sha256").update(payload).digest("hex"),
  };
  await writeFile(join(root, pin.path), payload);
  await writeFile(join(root, "ideogram-runtime.json"), "{}");
  await writeFile(join(root, ".native-runtime.json"), "{}");
  const installed = (actual = [pin]) =>
    runtimeFiles.checkInstalledEntries(root, [pin], actual);
  await expect(installed()).resolves.toBe(true);
  await expect(installed([])).resolves.toBe(false);
  await expect(installed([{ ...pin, bytes: pin.bytes + 1 }])).resolves.toBe(
    false,
  );
  await writeFile(join(root, "extra.dll"), payload);
  await expect(installed()).resolves.toBe(false);
});

it.each(["directory", "hard link"] as const)(
  "rejects a %s under an otherwise expected native runtime filename",
  async (kind) => {
    const root = await realpath(await temp());
    const directory = join(root, "runtime");
    await mkdir(directory);
    const [pin] = runtimeFiles.ideogramRuntimePlan(
      "win32",
      "x64",
      "cuda",
    ).expectedFiles;
    const target = join(directory, pin.path);
    if (kind === "directory") await mkdir(target);
    else {
      const source = join(root, "shared");
      await writeFile(source, "fixture");
      await link(source, target);
    }
    await expect(
      runtimeFiles.checkInstalledEntries(directory, [pin], [pin]),
    ).resolves.toBe(false);
  },
);

it("propagates invalid shared-weight paths instead of treating them as missing downloads", async () => {
  const root = await realpath(await temp());
  const directory = join(root, "weights");
  await mkdir(directory);
  await expect(
    runtimeFiles.isVerifiedSharedIdeogramWeight(
      root,
      join(directory, "invalid\0name.gguf"),
      weights.q4,
    ),
  ).rejects.toMatchObject({ code: "ERR_INVALID_ARG_VALUE" });
});

it("reuses a hard-linked Qwen encoder read-only, with its own digest check before and after preparation", async () => {
  const { request, ensure, base, launch, onProgress } = await fixture();
  const input = "shared model bytes";
  const asset = {
    bytes: input.length,
    sha256: createHash("sha256").update(input).digest("hex"),
  };
  const shared = join(base, "qwen-image-2.1", text.file);
  const source = join(base, "private-encoder.gguf");
  await mkdir(dirname(shared), { recursive: true });
  await writeFile(source, input);
  await link(source, shared);
  const verify = runtimeFiles.isVerifiedSharedIdeogramWeight;
  vi.spyOn(runtimeFiles, "isVerifiedSharedIdeogramWeight").mockImplementation(
    (root, file, pin, signal) =>
      verify(root, file, file === shared ? asset : pin, signal),
  );
  const result = await prepareIdeogramAssets(request);
  expect(result.models.text).toBe(shared);
  expect(ensure.mock.calls.map(([o]) => o.fileName)).toEqual([
    weights.q4.file,
    vae.file,
  ]);
  expect(onProgress.mock.calls.at(-1)?.[0].progressPercent).toBe(1);
  expect(await readFile(source, "utf8")).toBe(input);
  await expect(readFile(shared + ".mgtmeta.json")).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(
    runtimeFiles.assertIdeogramDownloadPath(request.appPaths.dataRoot, shared),
  ).rejects.toThrow();
  const corrupted = input.replace("shared", "broken");
  await writeFile(source, corrupted);
  await expect(prepareIdeogramAssets(request)).rejects.toThrow(/변경/);
  expect(launch).toHaveBeenCalledOnce();
  await writeFile(source, "incomplete");
  await expect(prepareIdeogramAssets(request)).rejects.toThrow(/모델 파일/);
  expect(ensure).toHaveBeenCalledTimes(2);
  expect(await readFile(source, "utf8")).toBe("incomplete");
});

it("rejects a linked encoder if runtime installation replaced its contents and keeps partial files untouched", async () => {
  const { request, base, launch, runtime } = await fixture();
  const file = join(base, "qwen-image-2.1", text.file);
  const source = join(base, "original");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(source, "valid");
  await link(source, file);
  const validate = runtimeFiles.isVerifiedSharedIdeogramWeight;
  const pin = {
    bytes: 5,
    sha256: createHash("sha256").update("valid").digest("hex"),
  };
  vi.spyOn(runtimeFiles, "isVerifiedSharedIdeogramWeight").mockImplementation(
    (root, path, asset, signal) =>
      validate(root, path, path === file ? pin : asset, signal),
  );
  launch.mockImplementationOnce(async () => {
    await writeFile(source, "other");
    return runtime;
  });
  await expect(prepareIdeogramAssets(request)).rejects.toThrow(/변경/);
  await link(source, file + ".part");
  await expect(validate(request.appPaths.dataRoot, file, pin)).rejects.toThrow(
    /경로/,
  );
  expect(await readFile(source, "utf8")).toBe("other");
  await expect(
    validate(request.appPaths.dataRoot, file, pin, AbortSignal.abort()),
  ).rejects.toMatchObject({ name: "AbortError" });
});

it("rejects an unsupported model before installation", async () => {
  const { request, launch, ensure } = await fixture();
  await expect(
    prepareIdeogramAssets({ ...request, variant: "q5" as never }),
  ).rejects.toThrow(/모델/);
  expect(launch).not.toHaveBeenCalled();
  expect(ensure).not.toHaveBeenCalled();
});

it("ignores a stale local record without modifying it", async () => {
  const { request, launch, ensure } = await fixture();
  const root = request.appPaths.dataRoot;
  const old = "permissions/ideogram-4.6.json";
  await put(root, old, "{");
  await prepareIdeogramAssets(request);
  expect(launch).toHaveBeenCalledOnce();
  expect(ensure).toHaveBeenCalledTimes(3);
  expect(await readFile(join(root, old), "utf8")).toBe("{");
});

it("rechecks the shared encoder sidecar after runtime preparation before passing it to the downloader", async () => {
  const { request, launch, ensure, base, runtime } = await fixture();
  const original = join(base, "keep");
  launch.mockImplementationOnce(async () => {
    const directory = join(base, "qwen-image-2.1");
    await mkdir(directory, { recursive: true });
    await writeFile(original, "untouched");
    await link(original, join(directory, text.file + ".mgtmeta.json"));
    return runtime;
  });
  await expect(prepareIdeogramAssets(request)).rejects.toThrow(/경로/);
  expect(ensure).toHaveBeenCalledTimes(1);
  expect(await readFile(original, "utf8")).toBe("untouched");
});

it.each([0, 1, 2, 3])(
  "stops after cancellation at transfer boundary %i",
  async (count) => {
    const { request, launch, runtime, controller, ensure } = await fixture();
    if (count === 0) {
      launch.mockImplementationOnce(async () => {
        controller.abort();
        return runtime;
      });
    } else {
      ensure.mockImplementation(async ({ modelDir, fileName }) => {
        if (ensure.mock.calls.length === count) controller.abort();
        return join(modelDir, fileName);
      });
    }
    await expect(prepareIdeogramAssets(request)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(ensure).toHaveBeenCalledTimes(count);
  },
);

it("stops at the first failed asset and preserves the original error", async () => {
  const { request, ensure } = await fixture();
  const failure = new Error("invalid checksum");
  ensure.mockRejectedValueOnce(failure);
  await expect(prepareIdeogramAssets(request)).rejects.toBe(failure);
  expect(ensure).toHaveBeenCalledTimes(1);
});
