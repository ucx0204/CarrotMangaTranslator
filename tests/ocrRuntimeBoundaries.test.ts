import { describe, expect, it, vi } from "vitest";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import * as yazl from "yazl";

type CommandSpec = {
  executable: string;
  args: string[];
};

const progress = require("../src/main/runtime/simple-page-progress.cjs") as {
  parseOcrBatchProgressLine: (line: unknown) => unknown;
};
const commands =
  require("../src/main/runtime/simple-page-ocr-commands.cjs") as {
    buildOcrBboxBatchCommand: (
      options: Record<string, unknown>,
      batchPath: string,
      runtime: { pythonPath: string },
    ) => CommandSpec;
  };
const config =
  require("../src/main/runtime/simple-page-ocr-runtime-config.cjs") as {
    buildOcrGpuFailureMessage: (
      error: unknown,
      options?: Record<string, unknown>,
    ) => string;
    buildOcrRuntimeImportCheckScript: (
      options?: Record<string, unknown>,
    ) => string;
    resolveOcrRuntimeVariant: (options?: Record<string, unknown>) => string;
    resolveOcrRuntimeDir: (options: Record<string, unknown>) => string;
    resolveOcrPythonPackageDir: (
      root: string,
      options: Record<string, unknown>,
    ) => string;
    resolveOcrVenvDir: (
      root: string,
      variant: string,
      options: Record<string, unknown>,
    ) => string;
    resolveVenvPythonPath: (venvDir: string) => string;
  };
const manager =
  require("../src/main/runtime/simple-page-ocr-runtime-manager.cjs") as {
    ensureOcrRuntime: (
      options?: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
    createOcrRuntimeError: (
      message: string,
      detail?: Record<string, unknown>,
      cause?: unknown,
    ) => Error & Record<string, unknown>;
    resolveOcrInstallBatchProgressRanges: (
      batches: string[][],
      start: number,
      end: number,
    ) => Array<{ start: number; end: number }>;
  };

function replaceCachedExports(modulePath: string, exports: unknown): void {
  const cached = require.cache[modulePath];
  if (!cached) {
    throw new Error(`Expected a cached CommonJS module: ${modulePath}`);
  }
  require.cache[modulePath] = { ...cached, exports } as NodeJS.Module;
}

async function writeManagedPythonFixtureZip(
  destination: string,
): Promise<void> {
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from("python"), "python.exe");
  zip.addBuffer(
    Buffer.from("python312.zip\n.\n#import site\n"),
    "python312._pth",
  );
  zip.end();
  await pipeline(zip.outputStream, createWriteStream(destination));
}

const describeWindows = process.platform === "win32" ? describe : describe.skip;

it.each(["Paddle OCR", "PaddleOCR(레거시)"])(
  "preserves timeout classification for %s runtime logs",
  (label) => {
    const errors = require("../src/main/runtime/ocr/runtime-errors.cjs");
    const message = errors.buildOcrRuntimeImportFailureMessage(
      `${label} runtime verification timed out.`,
      { ocrPipeline: "paddle-legacy", ocrDevice: "cpu" },
    );
    expect(message).toContain("CPU 런타임 검증이 시간 초과");
    expect(message.match(/검증/g)).toHaveLength(1);
  },
);

describeWindows("OCR runtime boundary behavior", () => {
  it("gives HayaiOCR CPU its own PyTorch runtime instead of Paddle CPU", () => {
    const options = { ocrPipeline: "hayai", ocrDevice: "cpu" };
    const script = config.buildOcrRuntimeImportCheckScript(options);

    expect(config.resolveOcrRuntimeVariant(options)).toBe("hayai-cpu");
    expect(script).toContain("Unexpected CPU PyTorch build");
    expect(script).toContain("HayaiOCR CPU package");
    expect(script).not.toContain("from paddleocr import PaddleOCR");
  });

  it("propagates a cancelled runtime check without marking Paddle OCR as broken", async () => {
    const verification =
      require("../src/main/runtime/ocr/runtime-verification.cjs") as {
        checkOcrRuntimeImport: (
          pythonPath: string,
          options: { abortSignal: AbortSignal },
        ) => Promise<unknown>;
      };
    const controller = new AbortController();
    controller.abort();

    await expect(
      verification.checkOcrRuntimeImport("missing-python.exe", {
        abortSignal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects Apple GPU OCR instead of opening the bundled CPU runtime", async () => {
    const platformDescriptor = Object.getOwnPropertyDescriptor(
      process,
      "platform",
    );
    const archDescriptor = Object.getOwnPropertyDescriptor(process, "arch");

    try {
      Object.defineProperty(process, "platform", {
        configurable: true,
        value: "darwin",
      });
      Object.defineProperty(process, "arch", {
        configurable: true,
        value: "arm64",
      });

      await expect(
        manager.ensureOcrRuntime({ ocrDevice: "gpu" }),
      ).rejects.toThrow("OCR 장치를 CPU로 직접 변경");
    } finally {
      if (platformDescriptor) {
        Object.defineProperty(process, "platform", platformDescriptor);
      }
      if (archDescriptor) {
        Object.defineProperty(process, "arch", archDescriptor);
      }
    }
  });

  it("rejects an unsafe explicit Windows ROCm runtime path before installation", async () => {
    const key = "MANGA_TRANSLATOR_OCR_RUNTIME_DIR";
    const previous = process.env[key];
    process.env[key] = join(tmpdir(), `ocr-rocm-${"x".repeat(260)}`);
    try {
      await expect(
        manager.ensureOcrRuntime({
          ocrPipeline: "hayai",
          ocrDevice: "gpu",
          ocrGpuBackend: "rocm-transformers",
        }),
      ).rejects.toThrow("Windows 경로 제한에 비해 너무 깁니다");
    } finally {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  });

  it("rejects malformed batch progress and clamps valid producer values", () => {
    expect(progress.parseOcrBatchProgressLine("{")).toBeNull();
    expect(
      progress.parseOcrBatchProgressLine(
        '{"phase":"done","index":0,"total":3,"count":1}',
      ),
    ).toBeNull();
    expect(
      progress.parseOcrBatchProgressLine(
        '{"phase":"unexpected","index":9,"total":3,"count":-4}',
      ),
    ).toEqual({ phase: "done", index: 3, total: 3, count: 0 });
  });

  it("allocates bounded install progress even for reversed input bounds", () => {
    expect(manager.resolveOcrInstallBatchProgressRanges([], -1, 2)).toEqual([]);
    expect(
      manager.resolveOcrInstallBatchProgressRanges(
        [["paddlepaddle"], ["paddleocr"], ["safetensors"]],
        0.9,
        0.2,
      ),
    ).toEqual([
      { start: 0.9, end: 0.9 },
      { start: 0.9, end: 0.9 },
      { start: 0.9, end: 0.9 },
    ]);
  });

  it("keeps ROCm fallback command defaults while honoring explicit model names", () => {
    const command = commands.buildOcrBboxBatchCommand(
      {
        ocrDevice: "gpu:0",
        ocrGpuBackend: "rocm-transformers",
        ocrTextDetectionModelName: "custom-det",
      },
      "batch.json",
      { pythonPath: "python.exe" },
    );

    expect(command.executable).toBe("python.exe");
    expect(command.args).toContain("--engine");
    expect(command.args).toContain("transformers");
    expect(command.args).toContain("--dtype");
    expect(command.args).toContain("float32");
    expect(command.args).toContain("--bbox-mode");
    expect(command.args).toContain("ocr");
    expect(command.args).toContain("--text-detection-model-name");
    expect(command.args).toContain("custom-det");
  });

  it("classifies nested OOM failures without masking unrelated failures", () => {
    const oomMessage = config.buildOcrGpuFailureMessage(
      {
        message: "OCR subprocess failed",
        cause: new Error("CUDA error: out of memory"),
      },
      { ocrDevice: "gpu:0" },
    );
    const genericMessage = config.buildOcrGpuFailureMessage(
      new Error("unexpected decoder failure"),
      { ocrDevice: "gpu:0" },
    );

    expect(oomMessage).toContain("VRAM");
    expect(oomMessage).toContain("CUDA error: out of memory");
    expect(genericMessage).toContain("Paddle OCR GPU 실행에 실패");
    expect(genericMessage).not.toContain("VRAM");
  });

  it("preserves the cause and non-retriable runtime failure contract", () => {
    const cause = new Error("pip exited with code 1");
    const error = manager.createOcrRuntimeError(
      "OCR installation failed",
      { step: "pip-install" },
      cause,
    );

    expect(error.cause).toBe(cause);
    expect(error.failureCategory).toBe("ocr-runtime");
    expect(error.nonRetriable).toBe(true);
    expect(error.step).toBe("pip-install");
  });

  it.each([
    { options: {}, version: "3.12.10", label: "PaddleOCR(레거시)" },
    {
      options: { ocrPipeline: "hayai", ocrDevice: "cpu" },
      version: "3.14.11",
      label: "HayaiOCR",
    },
    {
      options: {
        ocrPipeline: "hayai",
        ocrDevice: "gpu",
        ocrGpuBackend: "cuda",
      },
      version: "3.14.11",
      label: "HayaiOCR",
    },
    {
      options: {
        ocrPipeline: "hayai",
        ocrDevice: "gpu",
        ocrGpuBackend: "rocm-transformers",
      },
      version: "3.14.11",
      label: "HayaiOCR",
    },
  ])(
    "downloads and reuses the correct bootstrap: $label $version $options",
    async ({ options, version, label }) => {
      const managedPath =
        require.resolve("../src/main/runtime/ocr/managed-python.cjs");
      const hostPath =
        require.resolve("../src/main/runtime/ocr/host-services.cjs");
      const downloadPath =
        require.resolve("../src/main/runtime/simple-page-download-utils.cjs");
      const shellPath =
        require.resolve("../src/main/runtime/simple-page-shell-utils.cjs");
      const affectedPaths = [managedPath, hostPath, downloadPath, shellPath];
      for (const modulePath of affectedPaths) require(modulePath);
      const originalEntries = new Map(
        affectedPaths.map((modulePath) => [
          modulePath,
          require.cache[modulePath],
        ]),
      );
      const actualHost = require(hostPath) as Record<string, unknown>;
      const actualDownload = require(downloadPath) as Record<string, unknown>;
      const actualShell = require(shellPath) as Record<string, unknown>;
      const root = mkdtempSync(join(tmpdir(), "ocr-managed-python-"));
      const pythonDir = join(root, "bootstrap-python", `python-${version}`);
      const downloads: Array<{
        file: string;
        url: string;
        progressTitle?: string;
      }> = [];
      const commands: CommandSpec[] = [];
      const progressEvents: Array<{ title: string; detail: string }> = [];
      const platformDescriptor = Object.getOwnPropertyDescriptor(
        process,
        "platform",
      );

      try {
        Object.defineProperty(process, "platform", {
          configurable: true,
          value: "win32",
        });
        replaceCachedExports(hostPath, {
          ...actualHost,
          runtimeOverrideEnv: () => undefined,
          emitRuntimeProgress(
            _options: unknown,
            _phase: string,
            title: string,
            detail: string,
          ) {
            progressEvents.push({ title, detail });
          },
        });
        replaceCachedExports(downloadPath, {
          ...actualDownload,
          async probeContentLength() {
            return 128;
          },
          async downloadHfFileWithProgress(task: {
            destination: string;
            file: string;
            progressTitle?: string;
            url: string;
          }) {
            downloads.push({
              file: task.file,
              url: task.url,
              progressTitle: task.progressTitle,
            });
            mkdirSync(dirname(task.destination), { recursive: true });
            if (task.file.endsWith(".zip")) {
              await writeManagedPythonFixtureZip(task.destination);
            } else {
              writeFileSync(task.destination, task.file);
            }
          },
        });
        replaceCachedExports(shellPath, {
          ...actualShell,
          async runCommand(command: CommandSpec) {
            commands.push(command);
          },
        });
        delete require.cache[managedPath];
        const managed = require(managedPath) as {
          ensureManagedBootstrapPython: (
            options: Record<string, unknown>,
            runtimeDir: string,
          ) => Promise<string>;
        };

        await expect(
          managed.ensureManagedBootstrapPython(options, root),
        ).resolves.toBe(join(pythonDir, "python.exe"));
        const packageDir = join(root, "python-packages-cpu");
        const preparation =
          require("../src/main/runtime/ocr/runtime-preparation.cjs") as {
            ensureEmbeddedPythonPackagePath: (
              pythonPath: string,
              packageDir: string,
              runtimeDir: string,
            ) => void;
          };
        preparation.ensureEmbeddedPythonPackagePath(
          join(pythonDir, "python.exe"),
          packageDir,
          root,
        );
        expect(
          readFileSync(join(pythonDir, "python312._pth"), "utf8"),
        ).toContain(packageDir);

        await expect(
          managed.ensureManagedBootstrapPython(options, root),
        ).resolves.toBe(join(pythonDir, "python.exe"));
        expect(
          readFileSync(join(pythonDir, "python312._pth"), "utf8"),
        ).not.toContain(packageDir);
        expect(downloads).toEqual([
          {
            file: `python-${version}-embed-amd64.zip`,
            url: `https://www.python.org/ftp/python/${version}/python-${version}-embed-amd64.zip`,
            progressTitle: `${label} 실행 파일 다운로드 중`,
          },
          {
            file: "get-pip.py",
            url: "https://raw.githubusercontent.com/pypa/get-pip/f6f644156f23dfe9acc06e7b9ca75eee311f2e37/public/get-pip.py",
            progressTitle: `${label} 설치 도구 다운로드 중`,
          },
        ]);
        expect(commands).toHaveLength(1);
        expect(commands[0]?.executable).toMatch(
          /[\\/]\.s-[a-f0-9]{16}[\\/]python\.exe$/,
        );
        expect(commands[0]?.args).toEqual([
          join(root, ".downloads", "python", "get-pip.py"),
          "--no-warn-script-location",
          "--no-setuptools",
          "--no-wheel",
        ]);
        expect(progressEvents.map((event) => event.title)).toEqual(
          expect.arrayContaining([
            `${label} Python 준비 중`,
            `${label} 실행 파일 압축 해제 중`,
            `${label} 설치 도구 준비 중`,
            `${label} Python 준비 완료`,
          ]),
        );
      } finally {
        if (platformDescriptor) {
          Object.defineProperty(process, "platform", platformDescriptor);
        }
        for (const [modulePath, entry] of originalEntries) {
          if (entry) require.cache[modulePath] = entry;
          else delete require.cache[modulePath];
        }
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it.each([
    "broken-venv",
    "healthy-venv",
    "absent-venv",
    "changed-signature",
    "broken-target",
  ] as const)(
    "rechecks a successful target fallback independently on the next ensure: %s",
    async (scenario) => {
      const orchestratorPath =
        require.resolve("../src/main/runtime/ocr/runtime-orchestrator.cjs");
      const flowPath =
        require.resolve("../src/main/runtime/ocr/runtime-install-flow.cjs");
      const installerPath =
        require.resolve("../src/main/runtime/ocr/runtime-installer.cjs");
      const verificationPath =
        require.resolve("../src/main/runtime/ocr/runtime-verification.cjs");
      const affectedPaths = [
        orchestratorPath,
        flowPath,
        installerPath,
        verificationPath,
      ];
      for (const modulePath of affectedPaths) require(modulePath);
      const originals = new Map(
        affectedPaths.map((modulePath) => [
          modulePath,
          require.cache[modulePath],
        ]),
      );
      const actualInstaller = require(installerPath) as Record<string, unknown>;
      const actualVerification = require(verificationPath) as Record<
        string,
        unknown
      >;
      const { OCR_INSTALL_MARKER_FILE } =
        require("../src/main/runtime/simple-page-defaults.cjs") as {
          OCR_INSTALL_MARKER_FILE: string;
        };
      const root = mkdtempSync(join(tmpdir(), "ocr-target-reuse-"));
      const runtimeDir = join(root, "runtime");
      const bootstrapPython = join(root, "tools", "python", "python.exe");
      const options = {
        ocrPipeline: "hayai",
        ocrDevice: "cpu",
        ocrRuntimeDir: runtimeDir,
        toolsDir: join(root, "tools"),
      };
      const variant = config.resolveOcrRuntimeVariant(options);
      const packageDir = config.resolveOcrPythonPackageDir(runtimeDir, options);
      const venvDir = config.resolveOcrVenvDir(runtimeDir, variant, options);
      const venvPython = config.resolveVenvPythonPath(venvDir);
      const readyPath = join(packageDir, "fixture-runtime-ready");
      const preservedPath = join(packageDir, "fixture-preserve-on-reuse");
      let venvHealthy = false;
      const installCalls: Array<{
        pythonPath: string;
        targetDir: string | null;
      }> = [];
      const checks: Array<{ pythonPath: string; includePackageDir: boolean }> =
        [];
      try {
        vi.stubEnv("MANGA_TRANSLATOR_OCR_RUNTIME_DIR", runtimeDir);
        vi.stubEnv("MANGA_TRANSLATOR_OCR_PYTHON", bootstrapPython);
        vi.stubEnv("MANGA_TRANSLATOR_OCR_AUTO_INSTALL", "true");
        expect(config.resolveOcrRuntimeDir(options)).toBe(runtimeDir);
        mkdirSync(dirname(venvPython), { recursive: true });
        mkdirSync(dirname(bootstrapPython), { recursive: true });
        writeFileSync(venvPython, "controlled interpreter boundary");
        writeFileSync(bootstrapPython, "controlled interpreter boundary");
        replaceCachedExports(installerPath, {
          ...actualInstaller,
          async installOcrPythonPackages(
            pythonPath: string,
            _batches: string[][],
            targetDir: string | null,
          ) {
            installCalls.push({ pythonPath, targetDir });
            if (pythonPath === venvPython) throw new Error("venv pip failed");
            expect(pythonPath).toBe(bootstrapPython);
            expect(targetDir).toBe(packageDir);
            for (const name of [
              "torch",
              "torchvision",
              "transformers",
              "tokenizers",
              "safetensors",
              "huggingface_hub",
              "PIL",
            ])
              mkdirSync(join(packageDir, name), { recursive: true });
            writeFileSync(readyPath, "ready");
          },
        });
        replaceCachedExports(verificationPath, {
          ...actualVerification,
          async checkOcrRuntimeImport(
            pythonPath: string,
            _options: unknown,
            runtime: { includePackageDir?: boolean },
          ) {
            checks.push({
              pythonPath,
              includePackageDir: runtime.includePackageDir === true,
            });
            if (pythonPath === venvPython)
              return {
                ok: venvHealthy,
                message: venvHealthy ? "" : "missing venv package",
              };
            expect(pythonPath).toBe(bootstrapPython);
            const ok =
              runtime.includePackageDir === true && existsSync(readyPath);
            return { ok, message: ok ? "" : "missing target package" };
          },
        });
        delete require.cache[flowPath];
        delete require.cache[orchestratorPath];
        const orchestrator = require(orchestratorPath) as {
          ensureOcrRuntime: (
            options: Record<string, unknown>,
          ) => Promise<Record<string, unknown>>;
        };
        await expect(
          orchestrator.ensureOcrRuntime(options),
        ).resolves.toMatchObject({
          pythonPath: bootstrapPython,
          usesTargetPackageDir: true,
        });
        expect(installCalls).toEqual([
          { pythonPath: venvPython, targetDir: null },
          { pythonPath: bootstrapPython, targetDir: packageDir },
        ]);
        expect(existsSync(venvPython)).toBe(true);
        writeFileSync(preservedPath, "keep this installation");
        const markerPath = join(packageDir, OCR_INSTALL_MARKER_FILE);
        const markerBefore = readFileSync(markerPath, "utf8");
        if (scenario === "healthy-venv") venvHealthy = true;
        if (scenario === "absent-venv")
          rmSync(venvDir, { recursive: true, force: true });
        if (scenario === "broken-target") rmSync(readyPath);
        if (scenario === "changed-signature") {
          const marker = JSON.parse(markerBefore) as Record<string, unknown>;
          writeFileSync(
            markerPath,
            JSON.stringify({
              ...marker,
              packageSignature: "obsolete fixture signature",
            }),
          );
        }
        const previousCheckCount = checks.length;
        const second = await orchestrator.ensureOcrRuntime(options);
        const mustReinstall =
          scenario === "changed-signature" || scenario === "broken-target";
        expect(installCalls).toHaveLength(mustReinstall ? 4 : 2);
        if (mustReinstall) {
          expect(existsSync(preservedPath)).toBe(false);
          expect(existsSync(readyPath)).toBe(true);
        } else {
          expect(readFileSync(preservedPath, "utf8")).toBe(
            "keep this installation",
          );
          expect(readFileSync(markerPath, "utf8")).toBe(markerBefore);
          if (scenario !== "healthy-venv")
            expect(checks.slice(previousCheckCount)).toContainEqual({
              pythonPath: bootstrapPython,
              includePackageDir: true,
            });
        }
        expect(second).toMatchObject({
          pythonPath: venvHealthy ? venvPython : bootstrapPython,
          usesTargetPackageDir: !venvHealthy,
        });
      } finally {
        for (const [modulePath, entry] of originals) {
          if (entry) require.cache[modulePath] = entry;
          else delete require.cache[modulePath];
        }
        vi.unstubAllEnvs();
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("retries a failed venv package install through managed Python", async () => {
    const flowPath =
      require.resolve("../src/main/runtime/ocr/runtime-install-flow.cjs");
    const installerPath =
      require.resolve("../src/main/runtime/ocr/runtime-installer.cjs");
    const verificationPath =
      require.resolve("../src/main/runtime/ocr/runtime-verification.cjs");
    const preparationPath =
      require.resolve("../src/main/runtime/ocr/runtime-preparation.cjs");
    const affectedPaths = [
      flowPath,
      installerPath,
      verificationPath,
      preparationPath,
    ];
    for (const modulePath of affectedPaths) {
      require(modulePath);
    }
    const originalEntries = new Map(
      affectedPaths.map((modulePath) => [
        modulePath,
        require.cache[modulePath],
      ]),
    );
    const actualInstaller = require(installerPath) as Record<string, unknown>;
    const actualVerification = require(verificationPath) as Record<
      string,
      unknown
    >;
    const actualPreparation = require(preparationPath) as Record<
      string,
      unknown
    >;
    const root = mkdtempSync(join(tmpdir(), "ocr-install-fallback-"));
    const venvPython = join(root, "venv", "python.exe");
    const bootstrapPython = join(root, "bootstrap", "python.exe");
    const packageDir = join(root, "packages");
    mkdirSync(join(root, "venv"), { recursive: true });
    writeFileSync(venvPython, "");
    const installCalls: Array<{
      pythonPath: string;
      targetDir: string | null;
    }> = [];
    const embeddedPathCalls: string[] = [];
    let markerPayload: Record<string, unknown> | null = null;

    try {
      replaceCachedExports(installerPath, {
        ...actualInstaller,
        async installOcrPythonPackages(
          pythonPath: string,
          _batches: string[][],
          targetDir: string | null,
        ) {
          installCalls.push({ pythonPath, targetDir });
          if (installCalls.length === 1) {
            throw new Error("venv pip failed");
          }
        },
      });
      replaceCachedExports(verificationPath, {
        ...actualVerification,
        async checkOcrRuntimeImport() {
          return { ok: true, message: "" };
        },
        async writeOcrInstallMarker(
          _target: string,
          payload: Record<string, unknown>,
        ) {
          markerPayload = payload;
        },
      });
      replaceCachedExports(preparationPath, {
        ...actualPreparation,
        ensureEmbeddedPythonPackagePath(pythonPath: string) {
          embeddedPathCalls.push(pythonPath);
        },
        async finalizeOcrRuntime(
          _options: Record<string, unknown>,
          runtime: Record<string, unknown>,
        ) {
          return runtime;
        },
      });
      delete require.cache[flowPath];
      const flow = require(flowPath) as {
        installAndFinalizeRuntime: (
          options: Record<string, unknown>,
          state: Record<string, unknown>,
        ) => Promise<Record<string, unknown>>;
      };
      const diagnostics: unknown[] = [];
      const runtime = await flow.installAndFinalizeRuntime(
        { ocrDevice: "cpu" },
        {
          runtimeDir: root,
          runtimeVariant: "cpu",
          venvPython,
          packageDir,
          cachePaths: {},
          diagnostics,
          bootstrapPython,
        },
      );

      expect(installCalls).toEqual([
        { pythonPath: venvPython, targetDir: null },
        { pythonPath: bootstrapPython, targetDir: packageDir },
      ]);
      expect(embeddedPathCalls).toEqual([bootstrapPython]);
      expect(diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            step: "venv-pip-install-failed",
            message: "venv pip failed",
          }),
          expect.objectContaining({ step: "pip-installed" }),
        ]),
      );

      expect(markerPayload).toEqual(
        expect.objectContaining({
          targetDir: packageDir,
          runtimeVariant: "cpu",
        }),
      );
      expect(runtime).toEqual(
        expect.objectContaining({
          pythonPath: bootstrapPython,
          usesTargetPackageDir: true,
        }),
      );
    } finally {
      for (const [modulePath, entry] of originalEntries) {
        if (entry) {
          require.cache[modulePath] = entry;
        } else {
          delete require.cache[modulePath];
        }
      }
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("discards a runtime whose installed package backend is wrong", async () => {
    const flowPath =
      require.resolve("../src/main/runtime/ocr/runtime-install-flow.cjs");
    const installerPath =
      require.resolve("../src/main/runtime/ocr/runtime-installer.cjs");
    const verificationPath =
      require.resolve("../src/main/runtime/ocr/runtime-verification.cjs");
    const affectedPaths = [flowPath, installerPath, verificationPath];
    for (const modulePath of affectedPaths) require(modulePath);
    const originalEntries = new Map(
      affectedPaths.map((modulePath) => [
        modulePath,
        require.cache[modulePath],
      ]),
    );
    const actualInstaller = require(installerPath) as Record<string, unknown>;
    const actualVerification = require(verificationPath) as Record<
      string,
      unknown
    >;
    const root = mkdtempSync(join(tmpdir(), "ocr-backend-mismatch-"));
    const venvDir = join(root, "venv");
    const venvPython = join(venvDir, "Scripts", "python.exe");
    const packageDir = join(root, "packages");
    mkdirSync(dirname(venvPython), { recursive: true });
    mkdirSync(join(packageDir, "torch"), { recursive: true });
    writeFileSync(venvPython, "");
    writeFileSync(join(packageDir, "torch", "version.py"), "cuda = None");

    try {
      replaceCachedExports(installerPath, {
        ...actualInstaller,
        async installOcrPythonPackages() {},
      });
      replaceCachedExports(verificationPath, {
        ...actualVerification,
        async checkOcrRuntimeImport() {
          return {
            ok: false,
            message:
              "AssertionError: Unexpected NVIDIA CUDA PyTorch build: expected +cu126, got 2.9.1+cpu",
          };
        },
      });
      delete require.cache[flowPath];
      const flow = require(flowPath) as {
        discardExistingBackendMismatchedVenv: (
          state: Record<string, unknown>,
        ) => Promise<boolean>;
        installAndFinalizeRuntime: (
          options: Record<string, unknown>,
          state: Record<string, unknown>,
        ) => Promise<Record<string, unknown>>;
      };
      const diagnostics: unknown[] = [];

      await expect(
        flow.installAndFinalizeRuntime(
          {
            ocrDevice: "gpu",
            ocrGpuBackend: "cuda",
            ocrGpuCudaTag: "cu126",
            ocrEngine: "transformers",
          },
          {
            runtimeDir: root,
            runtimeVariant: "gpu-cuda-transformers-cu126",
            venvDir,
            venvPython,
            packageDir,
            cachePaths: {},
            diagnostics,
            bootstrapPython: join(root, "bootstrap", "python.exe"),
          },
        ),
      ).rejects.toMatchObject({
        runtimeDiscarded: true,
        failureCategory: "ocr-runtime",
      });

      expect(existsSync(venvDir)).toBe(false);
      expect(existsSync(packageDir)).toBe(false);
      expect(diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            step: "ocr-backend-package-mismatch-discarded",
          }),
        ]),
      );

      mkdirSync(dirname(venvPython), { recursive: true });
      writeFileSync(venvPython, "");
      const recoveryDiagnostics: unknown[] = [];
      await expect(
        flow.discardExistingBackendMismatchedVenv({
          runtimeDir: root,
          runtimeVariant: "gpu-cuda-transformers-cu126",
          venvDir,
          venvPython,
          packageDir,
          cachePaths: {},
          diagnostics: recoveryDiagnostics,
          bootstrapPython: "",
          importCheck: {
            ok: false,
            message:
              "Unexpected NVIDIA CUDA PyTorch build: expected +cu126, got 2.9.1+cpu",
          },
        }),
      ).resolves.toBe(true);
      expect(existsSync(venvDir)).toBe(false);
      expect(recoveryDiagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            step: "broken-venv-backend-mismatch-discarded",
          }),
        ]),
      );
    } finally {
      for (const [modulePath, entry] of originalEntries) {
        if (entry) require.cache[modulePath] = entry;
        else delete require.cache[modulePath];
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
});
