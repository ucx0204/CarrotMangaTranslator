import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const {
  checkOcrRuntimeImport,
  hasExpectedOcrPackages,
  hasOcrInstallMarker,
  writeOcrInstallMarker,
} = require("../src/main/runtime/ocr/runtime-verification.cjs") as {
  checkOcrRuntimeImport: (
    python: string,
    options: Record<string, unknown>,
    layout: Record<string, unknown>,
    purpose?: "reuse",
  ) => Promise<{ ok: boolean; message: string }>;
  hasExpectedOcrPackages: (
    packageDir: string,
    options?: Record<string, unknown>,
  ) => boolean;
  hasOcrInstallMarker: (
    packageDir: string,
    runtimeVariant: string,
    options?: Record<string, unknown>,
  ) => boolean;
  writeOcrInstallMarker: (
    packageDir: string,
    payload: Record<string, unknown>,
  ) => Promise<void>;
};
const { resolveOcrInstallSignature } =
  require("../src/main/runtime/ocr/install-plan.cjs") as {
    resolveOcrInstallSignature: (options?: Record<string, unknown>) => string;
  };

const describeWindows = process.platform === "win32" ? describe : describe.skip;
const tempDirs: string[] = [];

function prepareHayaiProbe() {
  const runtimeDir = mkdtempSync(join(tmpdir(), "ocr-hayai-probe-"));
  tempDirs.push(runtimeDir);
  const packageDir = join(runtimeDir, "python-packages-hayai-cpu");
  const options = {
    ocrPipeline: "hayai",
    ocrDevice: "cpu",
    ocrBboxRegionsPath: "regions.json",
    hfHubCacheDir: join(runtimeDir, "hf"),
  };
  const files: Record<string, string> = {
    "torch.py": "__version__ = '2.15.0+cpu'\nversion = object()",
    "torchvision.py": "raise RuntimeError('legacy vision probe')",
    "transformers.py": "raise RuntimeError('legacy transformer probe')",
    "torchvision-0.29.1+cpu.dist-info/METADATA":
      "Name: torchvision\nVersion: 0.29.1+cpu\n",
    "transformers-5.27.1.dist-info/METADATA":
      "Name: transformers\nVersion: 5.27.1\n",
    "huggingface_hub/__init__.py": "snapshot_download = hf_hub_download = None",
    "huggingface_hub/errors.py":
      "HfHubHTTPError = LocalEntryNotFoundError = OfflineModeIsEnabled = Exception",
    "tokenizers.py": "__version__ = '0.23.3'\nTokenizer = None",
    "safetensors.py": "safe_open = None",
    "numpy.py": "",
    "PIL.py": "Image = None",
  };
  for (const [name, data] of Object.entries(files)) {
    const file = join(packageDir, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  const probe = (purpose?: "reuse", extra: Record<string, unknown> = {}) =>
    checkOcrRuntimeImport(
      process.env.PYTHON ?? "python",
      { ...options, ...extra },
      { runtimeDir, packageDir, includePackageDir: true },
      purpose,
    );
  return { probe, packageDir, options };
}

function createSnapshotPlaceholders(hub: string) {
  const pin = require("../src/main/runtime/runtime-integrity-manifest.json")
    .hayai.supernova as {
    id: string;
    revision: string;
    files: Record<string, [number, string]>;
  };
  const root = join(
    hub,
    `models--${pin.id.replace("/", "--")}`,
    "snapshots",
    pin.revision,
  );
  mkdirSync(root, { recursive: true });
  for (const [name, [size]] of Object.entries(pin.files)) {
    // Only the length is observed before the worker verifies actual bytes.
    const file = join(root, name);
    writeFileSync(file, "");
    truncateSync(file, size);
  }
  return join(root, "tokenizer.json");
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const tempDir of tempDirs.splice(0)) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

describeWindows("OCR runtime package verification", () => {
  it("uses the same isolated default Hub directory for the probe and the worker", async () => {
    for (const key of ["HF_HOME", "HF_HUB_CACHE", "HUGGINGFACE_HUB_CACHE"])
      vi.stubEnv(key, undefined);
    const { options, packageDir, probe } = prepareHayaiProbe();
    const defaultHub = join(dirname(packageDir), "hf-cache", "hub");
    createSnapshotPlaceholders(defaultHub);
    await writeOcrInstallMarker(packageDir, {
      runtimeVariant: "hayai-cpu",
      packageSignature: resolveOcrInstallSignature(options),
    });
    await expect(
      probe("reuse", { hfHubCacheDir: undefined }),
    ).resolves.toMatchObject({ ok: true });
    await expect(probe("reuse")).resolves.toMatchObject({
      ok: false,
      error: { stderrPreview: expect.stringContaining("legacy vision probe") },
    });
  }, 60000);

  it("performs the CUDA tensor probe with legacy imports deferred", () => {
    const { packageDir, options } = prepareHayaiProbe();
    const { buildOcrRuntimeImportCheckScript } =
      require("../src/main/runtime/ocr/runtime-import-check-script.cjs") as {
        buildOcrRuntimeImportCheckScript: (
          options: Record<string, unknown>,
          defer: boolean,
        ) => string;
      };
    const script = buildOcrRuntimeImportCheckScript(
      {
        ...options,
        ocrDevice: "gpu",
        ocrGpuBackend: "cuda",
        ocrGpuCudaTag: "cu126",
      },
      true,
    );
    writeFileSync(
      join(packageDir, "torch.py"),
      [
        "__version__ = '2.14.1+cu126'",
        "class version: cuda = '12.6'",
        "class cuda:",
        "    def is_available(): return True",
        "    def get_device_name(index): return 'fixture'",
        "    def synchronize(): print('synchronized')",
        "def ones(shape, device): print('tensor', shape, device)",
      ].join("\n"),
    );
    writeFileSync(
      join(packageDir, "torchvision-0.29.1+cpu.dist-info", "METADATA"),
      "Name: torchvision\nVersion: 0.29.1+cu126\n",
    );
    // Exclude user packages and site-packages, including any real GPU runtime.
    const result = spawnSync(
      process.env.PYTHON ?? "python",
      [
        "-I",
        "-S",
        "-B",
        "-c",
        `import sys\nsys.path.insert(0, ${JSON.stringify(packageDir)})\n${script}`,
      ],
      { encoding: "utf8", timeout: 30000 },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/tensor \(1,\) cuda\r?\nsynchronized/);
  }, 35000);

  it("only defers v2 imports for installed recognition with a complete pinned snapshot", async () => {
    const { options, packageDir, probe } = prepareHayaiProbe();
    const tokenizer = createSnapshotPlaceholders(options.hfHubCacheDir);
    const legacy = {
      ok: false,
      error: { stderrPreview: expect.stringContaining("legacy vision probe") },
    };
    await expect(probe("reuse")).resolves.toMatchObject(legacy);
    await writeOcrInstallMarker(packageDir, {
      runtimeVariant: "hayai-cpu",
      packageSignature: resolveOcrInstallSignature(options),
    });
    await expect(probe()).resolves.toMatchObject(legacy);
    await expect(
      probe("reuse", { ocrBboxRegionsPath: undefined }),
    ).resolves.toMatchObject(legacy);
    await expect(
      probe("reuse", { ocrBboxCommand: "custom" }),
    ).resolves.toMatchObject(legacy);
    await expect(probe("reuse")).resolves.toMatchObject({ ok: true });
    truncateSync(tokenizer, 1);
    await expect(probe("reuse")).resolves.toMatchObject(legacy);
    rmSync(tokenizer);
    await expect(probe("reuse")).resolves.toMatchObject(legacy);
  }, 60000);

  it("still checks the active APIs and device package identity during reuse", async () => {
    const { options, packageDir, probe } = prepareHayaiProbe();
    createSnapshotPlaceholders(options.hfHubCacheDir);
    await writeOcrInstallMarker(packageDir, {
      runtimeVariant: "hayai-cpu",
      packageSignature: resolveOcrInstallSignature(options),
    });
    writeFileSync(join(packageDir, "safetensors.py"), "");
    await expect(probe("reuse")).resolves.toMatchObject({
      ok: false,
      error: { stderrPreview: expect.stringContaining("safe_open") },
    });
    writeFileSync(
      join(packageDir, "torchvision-0.29.1+cpu.dist-info", "METADATA"),
      "Name: torchvision\nVersion: 0.29.1+cu126\n",
    );
    await expect(probe("reuse")).resolves.toMatchObject({
      ok: false,
      error: {
        stderrPreview: expect.stringContaining(
          "Unexpected CPU TorchVision build",
        ),
      },
    });
  }, 60000);

  it("requires every package used by the AMD Transformers detector", () => {
    const packageDir = mkdtempSync(join(tmpdir(), "ocr-rocm-packages-"));
    tempDirs.push(packageDir);
    const required = [
      "torch",
      "torchvision",
      "transformers",
      "tokenizers",
      "paddlex",
      "paddleocr",
      "safetensors",
    ];
    const options = {
      ocrDevice: "gpu",
      ocrGpuBackend: "rocm-transformers",
    };

    for (const name of required) {
      mkdirSync(join(packageDir, name));
    }
    expect(hasExpectedOcrPackages(packageDir, options)).toBe(true);

    for (const name of required) {
      rmSync(join(packageDir, name), { recursive: true });
      expect(hasExpectedOcrPackages(packageDir, options)).toBe(false);
      mkdirSync(join(packageDir, name));
    }
  });

  it("requires the same Transformers stack for NVIDIA CUDA OCR", () => {
    const packageDir = mkdtempSync(join(tmpdir(), "ocr-cuda-packages-"));
    tempDirs.push(packageDir);
    const required = [
      "torch",
      "torchvision",
      "transformers",
      "tokenizers",
      "paddlex",
      "paddleocr",
      "safetensors",
    ];
    const options = {
      ocrDevice: "gpu",
      ocrGpuBackend: "cuda",
      ocrEngine: "transformers",
    };

    for (const name of required) {
      mkdirSync(join(packageDir, name));
    }
    expect(hasExpectedOcrPackages(packageDir, options)).toBe(true);

    rmSync(join(packageDir, "tokenizers"), { recursive: true });
    expect(hasExpectedOcrPackages(packageDir, options)).toBe(false);
  });

  it("keeps CPU and CUDA legacy package verification unchanged", () => {
    const cpuDir = mkdtempSync(join(tmpdir(), "ocr-cpu-packages-"));
    const cudaDir = mkdtempSync(join(tmpdir(), "ocr-cuda-legacy-packages-"));
    tempDirs.push(cpuDir, cudaDir);
    for (const name of ["paddle", "paddleocr", "paddlex"]) {
      mkdirSync(join(cpuDir, name));
      mkdirSync(join(cudaDir, name));
    }
    mkdirSync(join(cudaDir, "nvidia"));

    expect(hasExpectedOcrPackages(cpuDir, { ocrDevice: "cpu" })).toBe(true);
    expect(
      hasExpectedOcrPackages(cudaDir, {
        ocrDevice: "gpu",
        ocrGpuBackend: "cuda",
      }),
    ).toBe(true);
  });

  it("binds an install marker to both engine variant and package signature", async () => {
    const packageDir = mkdtempSync(join(tmpdir(), "ocr-install-marker-"));
    tempDirs.push(packageDir);
    const options = { ocrPipeline: "hayai", ocrDevice: "cpu" };
    const runtimeVariant = "hayai-cpu";

    await writeOcrInstallMarker(packageDir, {
      runtimeVariant,
      packageSignature: resolveOcrInstallSignature(options),
    });

    expect(hasOcrInstallMarker(packageDir, runtimeVariant, options)).toBe(true);
    expect(hasOcrInstallMarker(packageDir, "cpu", options)).toBe(false);
  });
});
