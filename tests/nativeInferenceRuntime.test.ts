import {
  mkdtemp,
  readFile,
  writeFile,
  rm,
  mkdir,
  readdir,
  rename,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { dirname, join, toNamespacedPath } from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nativeInferencePlan } from "../src/main/runtimeSupport/nativeInferencePlan";
import { ensureNativeInferenceRuntime } from "../src/main/runtimeSupport/nativeInferenceRuntime";
import pinnedCatalog from "../src/main/runtimeSupport/ideogramRuntimeManifest.json";

const state = vi.hoisted(() => ({
  download: vi.fn(),
  format: "zip",
  only: undefined as string[] | undefined,
  archiveLimits: undefined as
    { bytes: number; sha256: string; maximumEntryBytes: number } | undefined,
}));
vi.mock("../src/main/runtimeSupport/modelDownloads", async (original) => ({
  ...(await original<
    typeof import("../src/main/runtimeSupport/modelDownloads")
  >()),
  ensureRemoteFile: state.download,
}));
vi.mock("../src/main/runtime/native-inference-manifest.json", () => ({
  default: {
    version: "v1",
    packages: new Proxy(
      { "qwen-rocm-device-gfx1101": true },
      {
        get: () => ({
          format: state.format,
          preservePaths: true,
          url: "https://example.invalid/runtime.zip",
          sha256: "a".repeat(64),
          bytes: 123,
          ...state.archiveLimits,
        }),
      },
    ),
  },
}));
const require = createRequire(import.meta.url);
const AdmZip = require("adm-zip");
const tar = require("tar");
let root: string;
let archive: string;
const plan = (backend: "cpu" | "rocm" = "cpu") =>
  nativeInferencePlan({
    engine: "torch",
    backend,
    platform: process.platform,
    arch: process.arch,
    rocmTarget: "gfx1100",
  });
const library = process.platform === "win32" ? "c10.dll" : "libc10.dylib";
const options = () => ({
  runtimeDir: root,
  engine: "torch" as const,
  backend: "cpu" as const,
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "rt-"));
  archive = join(root, "fixture.zip");
  const zip = new AdmZip();
  const allLibraries = new Set([
    ...plan().libraries,
    ...(process.platform === "win32" ? plan("rocm").libraries : []),
  ]);
  for (const name of allLibraries)
    zip.addFile(name, Buffer.from("verified native library"));
  zip.addFile("readme.txt", Buffer.from("not a library"));
  zip.writeZip(archive);
  state.format = "zip";
  state.only = undefined;
  state.archiveLimits = undefined;
  state.download.mockReset().mockResolvedValue(archive);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe.runIf(process.platform === "win32" && process.arch === "x64")(
  "Ideogram native runtime installation",
  () => {
    const executable = "sd-cli.exe";
    const runtime = "ggml-vulkan.dll";
    const notice = "stable-diffusion.cpp.txt";
    const sha256 = (bytes: Buffer) =>
      createHash("sha256").update(bytes).digest("hex");
    const request = () => ({
      engine: "ideogram" as const,
      backend: "vulkan" as const,
      runtimeDir: join(root, "ideogram"),
    });
    let fixture: typeof pinnedCatalog;
    const install = () => ensureNativeInferenceRuntime(request(), fixture);

    beforeEach(async () => {
      const zip = new AdmZip();
      const files = [executable, runtime, notice].map((path) => {
        const bytes = Buffer.from("fixture " + path);
        zip.addFile("bin/" + path, bytes);
        return { path, bytes: bytes.length, sha256: sha256(bytes) };
      });
      zip.addFile("bin/unlisted.dll", Buffer.from("not selected"));
      zip.writeZip(archive);
      const bytes = await readFile(archive);
      fixture = structuredClone(pinnedCatalog);
      fixture.release = "fixture";
      fixture.archives.vulkan = {
        url: "https://example.invalid/ideogram.zip",
        bytes: bytes.length,
        sha256: sha256(bytes),
        files,
      };
    });

    it("pins the transfer size, installs only release files and reuses a verified cache", async () => {
      const [installed, waiter] = await Promise.all([install(), install()]);
      expect(waiter).toEqual(installed);
      const asset = fixture.archives.vulkan;
      expect(state.download).toHaveBeenCalledWith(
        expect.objectContaining({
          label: "Ideogram 4.6 실행 파일",
          fileName: expect.stringContaining("ideogram-vulkan"),
          expectedTotalBytes: asset.bytes,
          minimumBytes: asset.bytes,
          maximumBytes: asset.bytes,
          expectedSha256: asset.sha256,
          url: asset.url,
        }),
      );
      expect(installed.executable).toBe(join(installed.directory, executable));
      expect(JSON.parse(await readFile(installed.manifest, "utf8"))).toEqual({
        schema: 1,
        engine: "ideogram",
        backend: "vulkan",
        libraries: [join(installed.directory, runtime)],
      });
      expect((await readdir(installed.directory)).sort()).toEqual(
        [
          ".native-runtime.json",
          "ideogram-runtime.json",
          executable,
          runtime,
          notice,
        ].sort(),
      );
      expect(await install()).toEqual(installed);
      expect(state.download).toHaveBeenCalledOnce();
    });

    it("uses only the pinned release when options carry an untrusted catalog", async () => {
      const untrusted = { ...request(), ideogramCatalog: fixture };
      await expect(ensureNativeInferenceRuntime(untrusted)).rejects.toThrow(
        /해시/,
      );
      const asset = pinnedCatalog.archives.vulkan;
      expect(state.download).toHaveBeenCalledWith(
        expect.objectContaining({
          url: asset.url,
          expectedTotalBytes: asset.bytes,
          expectedSha256: asset.sha256,
        }),
      );
      expect(await readdir(request().runtimeDir)).toEqual([]);
    });

    it("rejects an altered archive of the pinned length before extraction", async () => {
      const bytes = await readFile(archive);
      bytes[bytes.length - 1] ^= 1;
      await writeFile(archive, bytes);
      await expect(install()).rejects.toThrow(/해시/);
      expect(await readdir(request().runtimeDir)).toEqual([]);
    });

    it("repairs a changed file even when its local receipt matches the new bytes", async () => {
      const installed = await install();
      const path = join(installed.directory, notice);
      const original = await readFile(path);
      const changed = Buffer.from(original);
      changed[0] ^= 1;
      await writeFile(path, changed);
      const receiptPath = join(installed.directory, ".native-runtime.json");
      const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
      receipt.files.find(
        (file: { path: string }) => file.path === notice,
      ).sha256 = sha256(changed);
      await writeFile(receiptPath, JSON.stringify(receipt));
      await install();
      expect(state.download).toHaveBeenCalledTimes(2);
      expect(await readFile(path)).toEqual(original);
    });

    it("keeps the previous install when a verified archive disagrees with the release inventory", async () => {
      const installed = await install();
      const receiptPath = join(installed.directory, ".native-runtime.json");
      const original = await readFile(receiptPath);
      const before = await readdir(request().runtimeDir);
      const file = fixture.archives.vulkan.files[0];
      const expected = file.sha256;
      file.sha256 = "0".repeat(64);
      await expect(install()).rejects.toThrow(/배포 기록/);
      expect(await readdir(request().runtimeDir)).toEqual(before);
      expect(await readFile(receiptPath)).toEqual(original);
      file.sha256 = expected;
      state.download.mockClear();
      expect(await install()).toEqual(installed);
      expect(state.download).not.toHaveBeenCalled();
    });
  },
);

describe("native runtime installation", () => {
  it("checks the pinned bytes before using a package-specific extraction limit", async () => {
    const bytes = await readFile(archive);
    state.archiveLimits = {
      bytes: bytes.length,
      sha256: "0".repeat(64),
      maximumEntryBytes: 1,
    };
    await expect(ensureNativeInferenceRuntime(options())).rejects.toThrow(
      /해시/,
    );
    state.archiveLimits.sha256 = createHash("sha256")
      .update(bytes)
      .digest("hex");
    await expect(ensureNativeInferenceRuntime(options())).rejects.toThrow(
      /entry is too large/,
    );
    state.archiveLimits.maximumEntryBytes = Buffer.byteLength(
      "verified native library",
    );
    const installed = await ensureNativeInferenceRuntime(options());
    expect(await readFile(join(installed.directory, library), "utf8")).toBe(
      "verified native library",
    );
  });

  it.runIf(process.platform === "win32" && process.arch === "x64")(
    "installs the Qwen CUDA packages under their own model label",
    async () => {
      const qwen = {
        runtimeDir: root,
        engine: "qwen-image" as const,
        backend: "cuda" as const,
      };
      const spec = nativeInferencePlan({
        ...qwen,
        platform: "win32",
        arch: "x64",
      });
      const zip = new AdmZip();
      for (const name of [...spec.libraries, "sd-cli.exe"])
        zip.addFile(name, Buffer.from("Qwen runtime fixture"));
      zip.writeZip(archive);
      const installed = await ensureNativeInferenceRuntime(qwen);
      expect(installed.executable).toBe(
        join(installed.directory, "sd-cli.exe"),
      );
      expect(
        state.download.mock.calls.map(([asset]) => asset.fileName),
      ).toEqual([
        expect.stringContaining("msvc-win32"),
        expect.stringContaining("qwen-image-sdcpp-win32-cuda"),
        expect.stringContaining("qwen-image-cuda12-runtime"),
      ]);
      expect(state.download.mock.calls.map(([asset]) => asset.label)).toEqual([
        "Qwen Image 2.1 실행 파일 (1/3)",
        "Qwen Image 2.1 실행 파일 (2/3)",
        "Qwen Image 2.1 실행 파일 (3/3)",
      ]);
    },
  );
  it.runIf(process.platform === "win32")(
    "verifies and repairs the packaged Vulkan executable as well as its libraries",
    async () => {
      const vulkan = {
        runtimeDir: root,
        engine: "diffusion" as const,
        backend: "vulkan" as const,
      };
      const spec = nativeInferencePlan({
        ...vulkan,
        platform: "win32",
        arch: "x64",
      });
      if (!spec.executable) throw new Error("Missing Vulkan executable");
      const zip = new AdmZip();
      for (const name of [...spec.libraries, spec.executable])
        zip.addFile(name, Buffer.from("verified Vulkan bytes"));
      zip.writeZip(archive);
      const installed = await ensureNativeInferenceRuntime(vulkan);
      if (!installed.executable)
        throw new Error("Missing installed executable");
      expect(installed.executable).toBe(
        join(installed.directory, spec.executable),
      );
      await writeFile(installed.executable, "tampered");
      await ensureNativeInferenceRuntime(vulkan);
      expect(await readFile(installed.executable, "utf8")).toBe(
        "verified Vulkan bytes",
      );
      const receiptPath = join(installed.directory, ".native-runtime.json");
      const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
      receipt.files = receipt.files.filter(
        (file: { path: string }) => file.path !== spec.executable,
      );
      await writeFile(receiptPath, JSON.stringify(receipt));
      await writeFile(installed.executable, "unverified");
      await ensureNativeInferenceRuntime(vulkan);
      expect(await readFile(installed.executable, "utf8")).toBe(
        "verified Vulkan bytes",
      );
    },
  );
  it("installs a real archive, binds absolute library paths, and reuses verified bytes", async () => {
    const installed = await ensureNativeInferenceRuntime(options());
    const spec = JSON.parse(await readFile(installed.manifest, "utf8"));
    expect(spec).toEqual({
      schema: 1,
      engine: "torch",
      backend: "cpu",
      libraries: plan().libraries.map((name) =>
        join(installed.directory, name),
      ),
    });
    expect(await readdir(installed.directory)).not.toContain("readme.txt");
    await ensureNativeInferenceRuntime(options());
    expect(state.download).toHaveBeenCalledTimes(plan().packages.length);
    expect(state.download).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedSha256: "a".repeat(64),
        minimumBytes: 123,
        maximumBytes: 123,
      }),
    );
  });

  it("repairs modified libraries and a receipt that omits a required library", async () => {
    const installed = await ensureNativeInferenceRuntime(options());
    await writeFile(join(installed.directory, library), "corrupt");
    await ensureNativeInferenceRuntime(options());
    expect(await readFile(join(installed.directory, library), "utf8")).toBe(
      "verified native library",
    );
    const receiptPath = join(installed.directory, ".native-runtime.json");
    const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
    receipt.files.find((file: { path: string }) => file.path === library).path =
      "unrelated.dll";
    await writeFile(
      join(installed.directory, "unrelated.dll"),
      "verified native library",
    );
    await writeFile(receiptPath, JSON.stringify(receipt));
    await ensureNativeInferenceRuntime(options());
    expect(state.download).toHaveBeenCalledTimes(3 * plan().packages.length);
  });

  it("rejects same-length corruption at the end of an installed library", async () => {
    const installed = await ensureNativeInferenceRuntime(options());
    const file = join(installed.directory, library);
    const bytes = await readFile(file);
    const altered = Buffer.from(bytes);
    altered[altered.length - 1] ^= 1;
    await writeFile(file, altered);
    state.download.mockClear();
    await ensureNativeInferenceRuntime(options());
    expect(state.download).toHaveBeenCalledTimes(plan().packages.length);
    expect(await readFile(file)).toEqual(bytes);
  });

  it("does not replace a working cache when its verification is cancelled", async () => {
    const installed = await ensureNativeInferenceRuntime(options());
    const file = join(installed.directory, ".native-runtime.json");
    const receipt = await readFile(file);
    state.download.mockClear();
    const controller = new AbortController();
    const check = ensureNativeInferenceRuntime({
      ...options(),
      signal: controller.signal,
    });
    controller.abort(new Error("cancel verification"));
    await expect(check).rejects.toThrow("cancel verification");
    expect(state.download).not.toHaveBeenCalled();
    expect(await readFile(file)).toEqual(receipt);
    await ensureNativeInferenceRuntime(options());
    expect(state.download).not.toHaveBeenCalled();
  });

  it("extracts a tar package through the same validated gateway", async () => {
    const source = join(root, "tar-source");
    await mkdir(source);
    for (const name of plan().libraries) {
      await mkdir(dirname(join(source, name)), { recursive: true });
      await writeFile(join(source, name), "tar library");
    }
    archive = join(root, "fixture.tar.gz");
    await tar.c({ gzip: true, cwd: source, file: archive }, plan().libraries);
    state.format = "tar";
    state.only = [library];
    state.download.mockResolvedValue(archive);
    const installed = await ensureNativeInferenceRuntime(options());
    expect(await readFile(join(installed.directory, library), "utf8")).toBe(
      "tar library",
    );
  });

  it("never publishes incomplete downloads and permits a subsequent retry", async () => {
    state.download.mockRejectedValueOnce(new Error("network interrupted"));
    await expect(ensureNativeInferenceRuntime(options())).rejects.toThrow(
      "network interrupted",
    );
    expect(await readdir(root)).toEqual(["fixture.zip"]);
    await expect(
      ensureNativeInferenceRuntime(options()),
    ).resolves.toHaveProperty("manifest");
  });

  it("rejects a package missing its required native library", async () => {
    const zip = new AdmZip();
    zip.addFile("other.dll", Buffer.from("wrong package"));
    zip.writeZip(archive);
    await expect(ensureNativeInferenceRuntime(options())).rejects.toThrow();
    expect(await readdir(root)).toEqual(["fixture.zip"]);
  });

  it("shares concurrent installs while independently cancelling a waiter", async () => {
    let release!: (path: string) => void;
    state.download.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          release = resolve;
        }),
    );
    const owner = ensureNativeInferenceRuntime(options());
    await vi.waitFor(() => expect(state.download).toHaveBeenCalledTimes(1));
    const abort = new AbortController();
    const waiter = ensureNativeInferenceRuntime({
      ...options(),
      signal: abort.signal,
    });
    const rejected = expect(waiter).rejects.toThrow("cancel waiter");
    abort.abort(new Error("cancel waiter"));
    await rejected;
    release(archive);
    await owner;
    await ensureNativeInferenceRuntime(options());
    expect(state.download).toHaveBeenCalledTimes(plan().packages.length);
  });

  it("a waiting caller retries after the owner fails", async () => {
    let fail!: (error: Error) => void;
    state.download.mockImplementationOnce(
      () =>
        new Promise<string>((_, reject) => {
          fail = reject;
        }),
    );
    const owner = ensureNativeInferenceRuntime(options());
    const rejected = expect(owner).rejects.toThrow("owner failed");
    await vi.waitFor(() => expect(state.download).toHaveBeenCalledTimes(1));
    const waiter = ensureNativeInferenceRuntime(options());
    fail(new Error("owner failed"));
    await rejected;
    await expect(waiter).resolves.toHaveProperty("manifest");
    expect(state.download).toHaveBeenCalledTimes(1 + plan().packages.length);
  });

  it("honors cancellation before touching the filesystem", async () => {
    const abort = new AbortController();
    abort.abort(new Error("cancelled"));
    await expect(
      ensureNativeInferenceRuntime({ ...options(), signal: abort.signal }),
    ).rejects.toThrow("cancelled");
    expect(state.download).not.toHaveBeenCalled();
  });

  it.runIf(process.platform === "win32")(
    "keeps ROCm downloads under a long data path and isolates short installs by data root",
    async () => {
      const longRoot = join(root, "한글-runtime-" + "x".repeat(130), "models");
      vi.stubEnv("LOCALAPPDATA", root);
      const rocm = {
        ...options(),
        runtimeDir: longRoot,
        backend: "rocm" as const,
        rocmTarget: "gfx1100",
      };
      const installed = await ensureNativeInferenceRuntime(rocm);
      expect(installed.directory).toContain(join(root, "MGT", "r-"));
      expect(state.download).toHaveBeenCalledWith(
        expect.objectContaining({
          modelDir: expect.stringContaining(join(longRoot, ".downloads")),
        }),
      );
      expect(await readFile(join(installed.directory, library), "utf8")).toBe(
        "verified native library",
      );
      state.download.mockClear();
      expect(await ensureNativeInferenceRuntime(rocm)).toEqual(installed);
      expect(state.download).not.toHaveBeenCalled();
      const other = await ensureNativeInferenceRuntime({
        ...rocm,
        runtimeDir: longRoot + "-2",
      });
      expect(other.directory).not.toEqual(installed.directory);
    },
  );

  it.runIf(process.platform === "win32" && process.arch === "x64")(
    "keeps gfx1101 lazy Tensile children below MAX_PATH even when only the original index fits",
    async () => {
      const runtimeDir = join(root, "x".repeat(103 - root.length - 1));
      const qwen = {
        runtimeDir,
        engine: "qwen-image" as const,
        backend: "rocm" as const,
        rocmTarget: "gfx1101",
      };
      const spec = nativeInferencePlan({
        ...qwen,
        platform: "win32",
        arch: "x64",
      });
      const prefix = "_rocm_sdk_libraries/bin/rocblas/library/";
      const index = prefix + "TensileLibrary_lazy_gfx1101.dat";
      const child =
        prefix +
        "TensileLibrary_Type_4xi8I_HPA_Contraction_l_Alik_Bljk_Cijk_Dijk_fallback_gfx1101.dat";
      const hip =
        "_rocm_sdk_libraries/bin/hipblaslt/library/gfx1101/TensileLibrary_HH_HH_HA_Bias_Aux_SAV_UA_Type_HH_HPA_Contraction_l_Alik_Bljk_Cijk_Dijk_gfx1101.dat.zlib";
      const original = join(runtimeDir, spec.version);
      expect(join(original, index).length).toBeLessThan(260);
      expect(join(original, child).length).toBeGreaterThanOrEqual(260);
      const zip = new AdmZip();
      for (const name of [...spec.libraries, "sd-cli.exe", index, child, hip])
        zip.addFile(name, Buffer.from("verified AMD bytes"));
      zip.writeZip(archive);
      vi.stubEnv("LOCALAPPDATA", root);
      const installed = await ensureNativeInferenceRuntime(qwen);
      for (const file of [index, child, hip]) {
        const path = join(installed.directory, file);
        expect(Buffer.byteLength(path) + 1).toBeLessThan(260);
        expect(await readFile(path, "utf8")).toBe("verified AMD bytes");
      }
      // Emulate an existing installation from before the path fix, with no archives.
      await mkdir(runtimeDir, { recursive: true });
      await rename(installed.directory, toNamespacedPath(original));
      state.download.mockClear();
      const migrated = await ensureNativeInferenceRuntime(qwen);
      expect(migrated).toEqual(installed);
      expect(state.download).not.toHaveBeenCalled();
      expect(await readFile(join(migrated.directory, child), "utf8")).toBe(
        "verified AMD bytes",
      );
      expect(
        JSON.parse(await readFile(migrated.manifest, "utf8")).libraries,
      ).toEqual(spec.libraries.map((file) => join(migrated.directory, file)));
      const compactRoot = join(
        root,
        "x".repeat(Math.max(0, 63 - Buffer.byteLength(root))),
      );
      const compact = await ensureNativeInferenceRuntime({
        ...qwen,
        runtimeDir: compactRoot,
      });
      expect(compact.directory).toContain(join(compactRoot, "r-"));
      const probe = await ensureNativeInferenceRuntime({
        ...qwen,
        engine: "rocm-probe",
        qwenRocmProbe: true,
      });
      expect(probe.directory).toContain(runtimeDir);
    },
  );

  it.runIf(process.platform === "win32")(
    "keeps the old runtime intact if the short destination cannot be renamed over",
    async () => {
      vi.stubEnv("LOCALAPPDATA", root);
      const rocm = {
        ...options(),
        runtimeDir: join(root, "x".repeat(110)),
        backend: "rocm" as const,
        rocmTarget: "gfx1100",
      };
      const installed = await ensureNativeInferenceRuntime(rocm);
      const previous = toNamespacedPath(
        join(rocm.runtimeDir, plan("rocm").version),
      );
      await mkdir(rocm.runtimeDir, { recursive: true });
      await rename(installed.directory, previous);
      await mkdir(installed.directory, { recursive: true });
      await writeFile(join(installed.directory, library), "corrupt");
      state.download.mockClear();
      const repaired = await ensureNativeInferenceRuntime(rocm);
      expect(state.download).toHaveBeenCalled();
      for (const dir of [previous, repaired.directory])
        expect(await readFile(join(dir, library), "utf8")).toBe(
          "verified native library",
        );
    },
  );
  it.runIf(process.platform === "win32")(
    "preserves a safe version path and stops before downloads if every ROCm path is too long",
    async () => {
      const rocm = {
        ...options(),
        backend: "rocm" as const,
        rocmTarget: "gfx1100",
      };
      const installed = await ensureNativeInferenceRuntime(rocm);
      expect(installed.directory).toBe(
        toNamespacedPath(join(root, plan("rocm").version)),
      );
      state.download.mockClear();
      const runtimeDir = join(root, "x".repeat(120));
      for (const local of [undefined, "relative", runtimeDir]) {
        vi.stubEnv("LOCALAPPDATA", local);
        await expect(
          ensureNativeInferenceRuntime({ ...rocm, runtimeDir }),
        ).rejects.toThrow(/ROCm.*경로/);
      }
      expect(state.download).not.toHaveBeenCalled();
    },
  );
});
