import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AppPaths } from "../src/main/appPaths";
import {
  acquireKoharuInpaintingEngine,
  disposeCachedKoharuInpaintingEngine,
  resolveKoharuBackendCandidates,
} from "../src/main/inpainting/koharuEnginePool";
import * as engines from "../src/main/inpainting/koharuEngine";
import { buildKoharuWorkerEnv } from "../src/main/inpainting/koharuWorker";
import type { DetectedGpuInfo } from "../src/main/gpuInfoTypes";
import type { KoharuInpaintingBackend } from "../src/shared/inpaintingSettingsTypes";

const devices: Array<
  [
    string,
    DetectedGpuInfo["vendor"],
    number | null,
    string | null,
    KoharuInpaintingBackend,
  ]
> = [
  ["RTX 2080 Ti", "nvidia", 7.5, null, "cuda-native"],
  ["RTX 3080 Ti", "nvidia", 8.6, null, "cuda-native"],
  ["RTX 4060 Ti", "nvidia", 8.9, null, "cuda-native"],
  ["RTX 5090", "nvidia", 12.0, null, "cuda-native"],
  ["Radeon RX 6700 XT", "amd", null, "gfx1031", "zluda-native"],
  ["Radeon RX 7900 XTX", "amd", null, "gfx1100", "zluda-native"],
  ["Radeon RX 9070 XT", "amd", null, "gfx1201", "zluda-native"],
  ["Intel Arc A770", "unknown", null, null, "cpu"],
  ["Intel Arc B580", "unknown", null, null, "cpu"],
  ["Intel integrated graphics", "unknown", null, null, "cpu"],
];

function testPaths(root: string): AppPaths {
  return {
    isPackaged: false,
    repoRoot: root,
    executableDir: root,
    resourcesDir: root,
    dataRoot: root,
    settingsPath: join(root, "settings.json"),
    libraryDir: join(root, "library"),
    fontsDir: join(root, "fonts"),
    logsDir: join(root, "logs"),
    logFile: join(root, "logs", "app.log"),
    runtimeDir: join(root, "runtime"),
    toolsDir: join(root, "tools"),
    ocrRuntimeDir: join(root, "ocr"),
    llamaRuntimeDir: join(root, "llama"),
    llamaServerPath: join(root, "llama", "server"),
  };
}

describe("Koharu backend contracts across GPU vendors and generations", () => {
  it("rejects cancelled acquisition before downloading or starting a worker and leaves no cached engine", async () => {
    const root = await mkdtemp(join(tmpdir(), "koharu-cancelled-acquisition-"));
    const appPaths = testPaths(root);
    vi.stubEnv("MANGA_TRANSLATOR_LOG_PATH", appPaths.logFile);
    const controller = new AbortController();
    controller.abort(new Error("Koharu acquisition cancelled before startup"));
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Unexpected network request"));
    try {
      await expect(
        acquireKoharuInpaintingEngine({
          appPaths,
          model: "lama-manga",
          backend: "cpu",
          signal: controller.signal,
        }),
      ).rejects.toThrow("Koharu acquisition cancelled before startup");
      expect(fetch).not.toHaveBeenCalled();
      await expect(
        readdir(join(root, "models", "inpainting", "lama-manga")),
      ).resolves.toEqual([]);
      await expect(readdir(appPaths.runtimeDir)).rejects.toMatchObject({
        code: "ENOENT",
      });
      await expect(
        disposeCachedKoharuInpaintingEngine("cancelled-acquisition-test"),
      ).resolves.toBe(false);
    } finally {
      fetch.mockRestore();
      vi.unstubAllEnvs();
      await disposeCachedKoharuInpaintingEngine(
        "cancelled-acquisition-cleanup",
      );
      await rm(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "win32" || process.arch !== "x64")(
    "releases unavailable LibTorch before testing and caching CUDA 12 LaMa",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "koharu-cuda-retry-"));
      const paths = testPaths(root);
      vi.stubEnv("MANGA_TRANSLATOR_LOG_PATH", paths.logFile);
      const release = vi.fn(async () => {});
      const prepare = vi
        .spyOn(engines, "prepareKoharuInpaintingEngine")
        .mockImplementation(async (options) => {
          if (options.cuda12Compatibility)
            expect(release).toHaveBeenCalledOnce();
          return {
            model: options.model,
            backend: options.backend,
            runtimePath: root,
            runRootDir: root,
            dispose: release,
            inpaint: async () => {
              if (!options.cuda12Compatibility)
                throw new Error(
                  "requested GPU is unavailable in the installed LibTorch runtime",
                );
            },
          };
        });
      try {
        const options = {
          appPaths: paths,
          model: "lama-manga",
          backend: "cuda-native",
          computeGpuIndex: 1,
        } as const;
        for (let i = 0; i < 2; i++) {
          const lease = await acquireKoharuInpaintingEngine(options);
          expect(lease.engine.backend).toBe("cuda-native");
          lease.release();
        }
        expect(
          prepare.mock.calls.map(([o]) => [
            o.backend,
            o.cuda12Compatibility,
            o.computeGpuIndex,
          ]),
        ).toEqual([
          ["cuda-native", false, 1],
          ["cuda-native", true, 1],
        ]);
      } finally {
        await disposeCachedKoharuInpaintingEngine("test");
        prepare.mockRestore();
        vi.unstubAllEnvs();
        await rm(root, { recursive: true, force: true });
      }
    },
  );
  // These are code-level routing tests, not hardware inference claims.
  it.each(devices)(
    "routes %s without model-name-specific workarounds",
    async (name, vendor, computeCapability, rocmArch, backend) => {
      const detectGpu = vi.fn(async (): Promise<DetectedGpuInfo> => ({
        name,
        vendor,
        computeCapability,
        rocmArch,
        memoryMb: 8192,
        rtxGeneration: null,
      }));
      expect(
        await resolveKoharuBackendCandidates("auto", detectGpu, "win32"),
      ).toEqual(
        backend === "cpu"
          ? ["cpu"]
          : [backend === "zluda-native" ? "rocm-native" : backend, "cpu"],
      );
      expect(detectGpu).toHaveBeenCalledOnce();
    },
  );

  it("does not attempt NVIDIA or AMD runtimes without a detected GPU", async () => {
    expect(
      await resolveKoharuBackendCandidates("auto", async () => null, "win32"),
    ).toEqual(["cpu"]);
  });

  it("keeps Apple Metal separate from CUDA/ZLUDA", async () => {
    const detectGpu = vi.fn(async () => null);
    expect(
      await resolveKoharuBackendCandidates("auto", detectGpu, "darwin"),
    ).toEqual(["metal-native", "cpu"]);
    expect(detectGpu).not.toHaveBeenCalled();
  });

  it.each(["cpu", "cuda-native", "zluda-native", "metal-native"] as const)(
    "honors explicit %s without probing an unrelated GPU",
    async (backend) => {
      const detectGpu = vi.fn(async () => null);
      expect(
        await resolveKoharuBackendCandidates(backend, detectGpu, "win32"),
      ).toEqual(
        backend === "cpu"
          ? ["cpu"]
          : [backend === "zluda-native" ? "rocm-native" : backend, "cpu"],
      );
      expect(detectGpu).not.toHaveBeenCalled();
    },
  );

  it("preserves the managed native DLL path without discovering the old CUDA runtime", () => {
    const env = buildKoharuWorkerEnv({
      backend: "rocm-native",
      executable: process.execPath,
      runtimePath: process.execPath,
      label: "native",
      args: ["--native-runtime", "runtime.json"],
      env: { PATH: "managed-rocm", RUST_LOG: "error", RUST_BACKTRACE: "0" },
    });
    expect(env.PATH?.startsWith("managed-rocm")).toBe(true);
    expect(env.RUST_LOG).toBe("error");
    expect(env.HIP_VISIBLE_DEVICES).toBe(
      process.platform === "win32" ? "0" : undefined,
    );
  });

  it.each(["cuda-native", "zluda-native", "cpu", "metal-native"] as const)(
    "isolates the selected device for %s only in its own API",
    (backend) => {
      const env = buildKoharuWorkerEnv({
        backend,
        executable: process.execPath,
        runtimePath: process.execPath,
        label: "matrix",
        args: [],
        computeGpuIndex: 2,
      });
      if (backend === "cuda-native") {
        expect(env.CUDA_VISIBLE_DEVICES).toBe("2");
        expect(env.HIP_VISIBLE_DEVICES).toBeUndefined();
      } else if (backend === "zluda-native") {
        expect(env.CUDA_VISIBLE_DEVICES).toBeUndefined();
        expect(
          env[
            process.platform === "win32"
              ? "HIP_VISIBLE_DEVICES"
              : "ROCR_VISIBLE_DEVICES"
          ],
        ).toBe("2");
      } else {
        expect(env.CUDA_VISIBLE_DEVICES).toBeUndefined();
        expect(env.HIP_VISIBLE_DEVICES).toBeUndefined();
        expect(env.ROCR_VISIBLE_DEVICES).toBeUndefined();
      }
    },
  );
});
