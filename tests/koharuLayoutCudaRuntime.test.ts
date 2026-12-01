import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { loadSimplePageRuntime } from "../src/main/simplePageRuntime";
import { installedQwenControlPython } from "../src/main/inpainting/qwenControlRuntime";
import {
  disposeCudaLayout,
  tryCudaLayout,
} from "../src/main/bubbleLayout/cudaDetector";
import { resolveKoharuCudaRuntime } from "../src/main/bubbleLayout/cudaRuntime";
import { koharuCudaWheel } from "../src/main/bubbleLayout/cudaWheel";
import { layoutDeviceRequest } from "../src/main/runtimeSupport/directMlAdapterPolicy";

const { probe, ensure, query } = vi.hoisted(() => ({
  probe: vi.fn(),
  ensure: vi.fn(),
  query: vi.fn(),
}));
vi.mock("electron", () => ({ app: { isPackaged: false } }));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: Object.assign(vi.fn(), {
    [Symbol.for("nodejs.util.promisify.custom")]: probe,
  }),
}));
const paths = {
  runtimeDir: "runtime",
  ocrRuntimeDir: "managed-ocr",
  toolsDir: "tools",
};
const ports = { queryGpu: query, ensureOcrRuntime: ensure };
afterEach(() => vi.resetAllMocks());

it.each([
  ["cp312-cu12", false, "1.26.0", ""],
  ["cp314-cu13", true, "1.30.0", "target-packages"],
])(
  "uses the managed %s runtime without Qwen",
  async (profile, targetInstall, version, packageArg) => {
    const signal = new AbortController().signal;
    query.mockResolvedValue({
      nvidiaUuid: "GPU-second",
      computeCapability: 8.9,
    });
    ensure.mockResolvedValue({
      pythonPath: "python.exe",
      packageDir: "target-packages",
      usesTargetPackageDir: targetInstall,
    });
    probe.mockResolvedValue({ stdout: profile + "\n" });
    const device = layoutDeviceRequest(
      { computeGpuIndex: 1 },
      { device: "gpu", gpuBackend: "cuda", gpuCudaTag: "cu129" },
    );
    const result = await resolveKoharuCudaRuntime(
      "absent-qwen-fixture",
      device,
      signal,
      paths,
      ports,
    );
    expect(query).toHaveBeenCalledWith(1);
    expect(ensure).toHaveBeenCalledWith(
      expect.objectContaining({
        ocrPipeline: "hayai",
        ocrRuntimePurpose: "cuda-libraries",
        ocrGpuBackend: "cuda",
        ocrGpuCudaTag: "cu129",
        computeGpuIndex: 1,
        abortSignal: signal,
      }),
    );
    expect(probe).toHaveBeenCalledWith(
      "python.exe",
      expect.arrayContaining(["--probe", packageArg]),
      expect.objectContaining({ signal }),
    );
    expect(result).toMatchObject({ gpuUuid: "GPU-second", wheel: { version } });
  },
);

it.skipIf(process.platform !== "win32").each([false, true])(
  "reuses CUDA libraries without running an OCR install or import (target=%s)",
  async (usesTargetPackageDir) => {
    const root = await mkdtemp(join(tmpdir(), "koharu-installed-cuda-"));
    try {
      const toolsDir = join(root, "resources", "tools");
      const variant = "hayai-cuda-cu126";
      const packageDir = join(root, `python-packages-${variant}`);
      const venv = join(root, `.venv-${variant}`);
      const pythonPath = usesTargetPackageDir
        ? join(toolsDir, "python", "python.exe")
        : join(venv, "Scripts", "python.exe");
      const torchRoot = usesTargetPackageDir
        ? packageDir
        : join(venv, "Lib", "site-packages");
      const dll = join(torchRoot, "torch", "lib", "torch_cuda.dll");
      for (const file of [pythonPath, dll]) {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, "");
      }
      const { ensureOcrRuntime } = loadSimplePageRuntime(
        join(process.cwd(), "src/main/runtime"),
      );
      const runtime = await ensureOcrRuntime({
        toolsDir,
        ocrRuntimeDir: root,
        ocrPipeline: "hayai",
        ocrDevice: "gpu",
        ocrGpuBackend: "cuda",
        ocrGpuCudaTag: "cu126",
        ocrRuntimePurpose: "cuda-libraries",
      });
      expect(runtime).toMatchObject({
        pythonPath,
        usesTargetPackageDir,
        packageDir,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("does not prepare an OCR installation for an implicit layout pass", async () => {
  expect(
    await resolveKoharuCudaRuntime(
      "absent-qwen-fixture",
      undefined,
      new AbortController().signal,
      paths,
      ports,
    ),
  ).toBeUndefined();
  expect(ensure).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});

it.each([true, false])(
  "uses Qwen when its CUDA runtime probe succeeds (%s)",
  async (compatible) => {
    const root = await mkdtemp(join(tmpdir(), "koharu-qwen-"));
    try {
      const python = installedQwenControlPython(root);
      await mkdir(dirname(python), { recursive: true });
      await writeFile(python, "");
      query.mockResolvedValue({
        nvidiaUuid: "GPU-layout",
        computeCapability: 8.9,
      });
      if (compatible) probe.mockResolvedValueOnce({ stdout: "cp313-cu13" });
      else probe.mockRejectedValueOnce(new Error("Incomplete CUDA libraries"));
      ensure.mockResolvedValue({ pythonPath: "hayai.exe" });
      probe.mockResolvedValue({ stdout: "cp312-cu12" });
      const result = await resolveKoharuCudaRuntime(
        root,
        { computeGpuBackend: "cuda" },
        new AbortController().signal,
        paths,
        ports,
      );
      expect(result?.executable).toBe(compatible ? python : "hayai.exe");
      expect(ensure).toHaveBeenCalledTimes(compatible ? 0 : 1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform !== "win32")(
  "leaves an implicit detector request available for CPU fallback",
  async () => {
    const modelPath = join(
      tmpdir(),
      "absent-koharu-fixture",
      "models",
      "bubble-layout",
      "koharu-layout-rfdetr-highres-1920",
      "model.onnx",
    );
    const request = {
      modelPath,
      width: 1,
      height: 1,
      bitmap: new Uint8Array(4),
    };
    expect(await tryCudaLayout(request)).toBeUndefined();
    expect(
      tryCudaLayout({ ...request, directMl: { computeGpuBackend: "cpu" } }),
    ).toBeUndefined();
    expect(await disposeCudaLayout()).toBe(false);
    expect(probe).not.toHaveBeenCalled();
  },
);

it.skipIf(process.platform !== "win32").each([undefined, "cuda-libraries"])(
  "retains the managed install policy on a cold start (purpose=%s)",
  async (ocrRuntimePurpose) => {
    const root = await mkdtemp(join(tmpdir(), "koharu-cold-cuda-"));
    try {
      const toolsDir = join(root, "tools");
      const pythonDir = join(toolsDir, "python");
      await mkdir(pythonDir, { recursive: true });
      await writeFile(join(pythonDir, "python.exe"), "");
      vi.stubEnv("MANGA_TRANSLATOR_OCR_AUTO_INSTALL", "0");
      const { ensureOcrRuntime } = loadSimplePageRuntime(
        join(process.cwd(), "src/main/runtime"),
      );
      await expect(
        ensureOcrRuntime({
          workingDir: root,
          toolsDir,
          ocrRuntimeDir: root,
          ocrPipeline: "hayai",
          ocrDevice: "gpu",
          ocrGpuBackend: "cuda",
          ocrGpuCudaTag: "cu126",
          ocrRuntimePurpose,
        }),
      ).rejects.toThrow("automatic installation is disabled");
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("respects the CPU selection even when the saved GPU backend is CUDA", () => {
  expect(
    layoutDeviceRequest(undefined, { device: "cpu", gpuBackend: "cuda" })
      .computeGpuBackend,
  ).toBe("cpu");
  expect(
    layoutDeviceRequest(undefined, { device: "gpu" }).computeGpuBackend,
  ).toBe("cuda");
});

it("preserves the Qwen wheel identity and rejects unsupported ABIs", () => {
  expect(koharuCudaWheel("cp313-cu13")).toMatchObject({
    fileName: "onnxruntime_gpu-1.30.0-cp313-cp313-win_amd64.whl",
    expectedSha256:
      "cf494da233f3fc02bbeb2a3178e3ace7361b6b4fef7031b19c1e5aed5e9328ce",
  });
  expect(() => koharuCudaWheel("cp314t-cu13")).toThrow();
});
