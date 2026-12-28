import { saveCodexTypesettingPreferences } from "../src/main/settings/codexPreferencesStore";
import { saveExportPreferences } from "../src/main/settings/exportPreferencesStore";
import { DEFAULT_EXPORT_PREFERENCES } from "../src/shared/exportPreferences";
import { createCodexTypesettingPreferences } from "../src/shared/codexTypesettingDefaults";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppPaths } from "../src/main/appPaths";
import {
  getAppSettings,
  resetAppSettings,
  getDefaultAppSettings,
  maskAppSettingsSecrets,
  normalizeAppSettingsForRuntime,
  saveAppSettings,
  type SettingsStoreDiagnostics,
} from "../src/main/settingsStore";
import {
  buildBaseTranslationOptions,
  resolveDefaultAppSettings,
} from "../src/main/appSettings";
import { CURRENT_GENERATION_LIMITS_VERSION } from "../src/main/settings/appSettingsGenerationLimitMigration";
import { SETTINGS_SECRET_PRESERVE_SENTINEL } from "../src/shared/settingsSecrets";
import {
  hasSettingsSecretSentinels,
  loadSettingsSecrets,
  settingsSecretVaultPath,
} from "../src/main/settingsSecretStore";
import {
  commitSettingsPairFiles,
  settingsCommitPath,
  settingsPairDirectory,
} from "../src/main/settingsPairStorage";

vi.mock("electron", () => ({
  app: { isPackaged: false },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`encrypted:${value}`),
    decryptString: (value: Buffer) =>
      value.toString("utf8").replace(/^encrypted:/, ""),
  },
}));

const tempDirs: string[] = [];

describe("settings store", () => {
  it.each([true, false])(
    "preserves export defaults across stale general settings saves (export first=%s)",
    async (exportFirst) => {
      const paths = makeAppPaths(await createTempDir());
      const initial = await saveAppSettings(
        resolveDefaultAppSettings({}),
        paths,
        {},
        async () => null,
      );
      const preferences = {
        ...DEFAULT_EXPORT_PREFERENCES,
        outputFormat: "webp" as const,
        webpQuality: 71,
      };
      const exportWrite = () =>
        saveExportPreferences(preferences, paths, {}, async () => null);
      const generalWrite = () =>
        saveAppSettings(
          {
            ...initial,
            ui: {
              ...initial.ui,
              locale: "ja",
              showPagePickerThumbnails: false,
            },
          },
          paths,
          {},
          async () => null,
        );
      await Promise.all(
        exportFirst
          ? [exportWrite(), generalWrite()]
          : [generalWrite(), exportWrite()],
      );
      const reopened = await getAppSettings(paths, {}, async () => null);
      expect(reopened.ui?.locale).toBe("ja");
      expect(reopened.ui?.showPagePickerThumbnails).toBe(false);
      expect(reopened.ui?.exportPreferences).toEqual(preferences);
    },
  );

  it("serializes export choices, rejects unsafe fields, and allows an explicit reset", async () => {
    const paths = makeAppPaths(await createTempDir());
    const save = (outputFormat: "jpeg" | "webp" | "png") =>
      saveExportPreferences(
        { ...DEFAULT_EXPORT_PREFERENCES, outputFormat },
        paths,
        {},
        async () => null,
      );
    await Promise.all([save("jpeg"), save("webp"), save("png")]);
    await expect(
      saveExportPreferences(
        { ...DEFAULT_EXPORT_PREFERENCES, collisionPolicy: "replace" } as never,
        paths,
        {},
        async () => null,
      ),
    ).rejects.toThrow();
    expect(
      (await getAppSettings(paths, {}, async () => null)).ui?.exportPreferences
        ?.outputFormat,
    ).toBe("png");
    await resetAppSettings(paths, {}, async () => null);
    expect(
      (await getAppSettings(paths, {}, async () => null)).ui?.exportPreferences,
    ).toEqual(DEFAULT_EXPORT_PREFERENCES);
  });
  it("round-trips separate custom credentials through encrypted restart and deletion", async () => {
    const paths = makeAppPaths(await createTempDir());
    const settings = resolveDefaultAppSettings({});
    settings.api = {
      ...settings.api,
      provider: "custom",
      apiKey: "first-secret",
    };
    const first = await saveAppSettings(settings, paths, {}, async () => null);
    const customProfiles = first.api.customProfiles ?? {};
    customProfiles["opencode-go"] = {
      ...customProfiles["opencode-go"],
      apiKey: "second-secret",
    };
    const {
      name: _name,
      generationLimits: _limits,
      ...connection
    } = customProfiles["opencode-go"];
    const switched = {
      ...first,
      api: {
        ...connection,
        provider: "custom" as const,
        activeCustomProfileId: "opencode-go",
        customProfiles,
        profiles: { ...first.api.profiles, custom: connection },
      },
    };
    await saveAppSettings(switched, paths, {}, async () => null);
    const restarted = await getAppSettings(paths, {}, async () => null);
    expect(restarted.api.apiKey).toBe("second-secret");
    expect(restarted.api.customProfiles?.default.apiKey).toBe("first-secret");
    expect(await readFile(paths.settingsPath, "utf8")).not.toMatch(
      /first-secret|second-secret/,
    );
    const masked = maskAppSettingsSecrets(restarted);
    delete masked.api.customProfiles?.default;
    await saveAppSettings(masked, paths, {}, async () => null);
    const secrets = await loadSettingsSecrets(paths);
    expect(secrets.apiProfiles?.["custom:default"]).toBeUndefined();
    expect(secrets.apiProfiles?.custom).toBeUndefined();
    expect(secrets.apiProfiles?.["custom:opencode-go"].apiKey).toBe(
      "second-secret",
    );
  });

  it.each(["flux-klein", "lama-manga"] as const)(
    "starts fresh CPU installations with Hayai and AOT without rewriting saved %s",
    async (savedModel) => {
      const paths = makeAppPaths(await createTempDir());
      const detectGpu = async () => null;
      const fresh = await getAppSettings(paths, {}, detectGpu);
      expect(fresh.ocr).toMatchObject({
        pipeline: "hayai",
        device: "cpu",
        qualityMode: "economy",
      });
      expect(fresh.inpainting).toMatchObject({
        model: "aot-inpainting",
        fluxBackend: "cpu-native",
      });
      const explicit = {
        ...fresh,
        ocr: { ...fresh.ocr, pipeline: "paddle-legacy" as const },
        inpainting: {
          ...fresh.inpainting,
          model: savedModel,
          fluxBackend: "cpu-native" as const,
        },
      };
      await saveAppSettings(explicit, paths, {}, detectGpu);
      const storedBefore = await readFile(paths.settingsPath, "utf8");
      const restored = await getAppSettings(paths, {}, detectGpu);
      expect(restored.ocr.pipeline).toBe("paddle-legacy");
      expect(restored.inpainting?.model).toBe(savedModel);
      expect(await readFile(paths.settingsPath, "utf8")).toBe(storedBefore);
      const recommended = await getDefaultAppSettings({}, detectGpu);
      expect(recommended.ocr.pipeline).toBe("hayai");
      expect(recommended.inpainting?.model).toBe("aot-inpainting");
      expect(await readFile(paths.settingsPath, "utf8")).toBe(storedBefore);
    },
  );

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("treats absent public settings or an absent secret vault as empty secrets", async () => {
    const emptyRoot = await createTempDir();
    const emptyPaths = makeAppPaths(emptyRoot);
    await expect(loadSettingsSecrets(emptyPaths)).resolves.toEqual({});

    const publicOnlyRoot = await createTempDir();
    const publicOnlyPaths = makeAppPaths(publicOnlyRoot);
    await writeFile(publicOnlyPaths.settingsPath, "{}\n", "utf8");
    await expect(loadSettingsSecrets(publicOnlyPaths)).resolves.toEqual({});
  });

  it("surfaces malformed public settings and malformed secret vaults", async () => {
    const malformedPublicRoot = await createTempDir();
    const malformedPublicPaths = makeAppPaths(malformedPublicRoot);
    await writeFile(malformedPublicPaths.settingsPath, "{broken", "utf8");
    await expect(loadSettingsSecrets(malformedPublicPaths)).rejects.toThrow();

    const malformedVaultRoot = await createTempDir();
    const malformedVaultPaths = makeAppPaths(malformedVaultRoot);
    await writeFile(malformedVaultPaths.settingsPath, "{}\n", "utf8");
    await writeFile(
      settingsSecretVaultPath(malformedVaultPaths),
      "{broken",
      "utf8",
    );
    await expect(loadSettingsSecrets(malformedVaultPaths)).rejects.toThrow(
      "Encrypted settings secret vault is unreadable",
    );
  });

  it("backs up malformed settings and returns defaults", async () => {
    const rootDir = await createTempDir();
    const settingsPath = join(rootDir, "settings.json");
    await writeFile(
      settingsPath,
      '{"apiKey":"must-not-survive", malformed',
      "utf8",
    );

    const diagnostics: SettingsStoreDiagnostics = {
      error: vi.fn(),
      warn: vi.fn(),
    };
    const settings = await getAppSettings(
      makeAppPaths(rootDir),
      {},
      async () => null,
      diagnostics,
    );

    expect(settings.modelProvider).toBe("openai-codex");
    const files = await readdir(rootDir);
    expect(
      files.some((name) => /^settings\.json\.corrupt-.*\.bak$/.test(name)),
    ).toBe(true);
    expect(existsSync(settingsPath)).toBe(true);
    const backupName = files.find((name) =>
      /^settings\.json\.corrupt-.*\.bak$/.test(name),
    );
    expect(backupName).toBeTruthy();
    if (!backupName) throw new Error("Expected corrupt settings backup");
    expect(await readFile(join(rootDir, backupName), "utf8")).not.toContain(
      "must-not-survive",
    );
    expect(diagnostics.warn).toHaveBeenCalledOnce();
    expect(diagnostics.error).not.toHaveBeenCalled();
  });

  it("exposes CUDA capability at runtime without persisting it", async () => {
    const rootDir = await createTempDir();
    const paths = makeAppPaths(rootDir);
    const defaults = resolveDefaultAppSettings();
    const saved = await saveAppSettings(defaults, paths, {}, async () => ({
      name: "NVIDIA GeForce RTX 2070 SUPER",
      memoryMb: 8192,
      rtxGeneration: 20,
      computeCapability: 7.5,
      vendor: "nvidia",
    }));

    expect(saved.runtimeHardware?.computeCapability).toBe(7.5);
    expect(saved.runtimeHardware?.rtxGeneration).toBe(20);
    expect(saved.runtimeHardware?.gpuMemoryMb).toBe(8192);
    const persisted = JSON.parse(
      await readFile(paths.settingsPath, "utf8"),
    ) as {
      runtimeHardware?: unknown;
    };
    expect(persisted.runtimeHardware).toBeUndefined();
  });

  it("recomputes the settings-dialog restore defaults from the detected VRAM", async () => {
    const lowMemoryDefaults = await getDefaultAppSettings({}, async () => ({
      name: "NVIDIA GeForce RTX 2070 SUPER",
      memoryMb: 8192,
      rtxGeneration: 20,
      computeCapability: 7.5,
      vendor: "nvidia",
    }));
    const largerMemoryDefaults = await getDefaultAppSettings({}, async () => ({
      name: "NVIDIA GeForce RTX 5070 Ti",
      memoryMb: 16384,
      rtxGeneration: 50,
      computeCapability: 12,
      vendor: "nvidia",
    }));
    const fullMemoryDefaults = await getDefaultAppSettings({}, async () => ({
      name: "NVIDIA GeForce RTX 4090",
      memoryMb: 24564,
      rtxGeneration: 40,
      computeCapability: 8.9,
      vendor: "nvidia",
    }));

    expect(lowMemoryDefaults.gemma).toMatchObject({
      vramMode: "minimum12b",
      fitTargetMb: 512,
      mmprojOffload: false,
    });
    expect(largerMemoryDefaults.gemma).toMatchObject({
      vramMode: "economy26b",
      fitTargetMb: 1024,
      mmprojOffload: true,
    });
    expect(fullMemoryDefaults.gemma).toMatchObject({
      vramMode: "economy26b",
      fitTargetMb: 1024,
      mmprojOffload: true,
    });
  });

  it.each([
    {
      gpu: {
        name: "AMD Radeon RX 6700 XT",
        memoryMb: 12288,
        rtxGeneration: null,
        computeCapability: null,
        vendor: "amd" as const,
        rocmArch: "gfx1031",
        supportsVulkan: true,
        supportsRocm: false,
      },
      expectedOcr: {
        device: "gpu",
        gpuBackend: "rocm-transformers",
        qualityMode: "full",
      },
      expectedSupportsOcrRocm: false,
      expectedSupportsFluxZluda: true,
    },
    {
      gpu: {
        name: "AMD Radeon RX 7900 XTX",
        memoryMb: 24576,
        rtxGeneration: null,
        computeCapability: null,
        vendor: "amd" as const,
        rocmArch: "gfx1100",
        supportsVulkan: true,
        supportsRocm: true,
      },
      expectedOcr: {
        device: "gpu",
        gpuBackend: "rocm-transformers",
        qualityMode: "full",
      },
      expectedSupportsOcrRocm: true,
      expectedSupportsFluxZluda: true,
    },
  ])(
    "preserves explicit OCR routing while refreshing authoritative $gpu.name capability",
    async ({
      gpu,
      expectedOcr,
      expectedSupportsOcrRocm,
      expectedSupportsFluxZluda,
    }) => {
      const rootDir = await createTempDir();
      const paths = makeAppPaths(rootDir);
      const draft = {
        ...resolveDefaultAppSettings({}, gpu),
        ocr: {
          device: "gpu" as const,
          gpuBackend: "rocm-transformers" as const,
          qualityMode: "full" as const,
          gpuCudaTag: "cu126",
        },
        runtimeHardware: {
          gpuVendor: "amd" as const,
          supportsOcrRocm: true,
        },
      };
      const detectGpu = async () => gpu;

      const effective = await normalizeAppSettingsForRuntime(
        draft,
        {},
        detectGpu,
      );
      const saved = await saveAppSettings(draft, paths, {}, detectGpu);

      expect(effective.ocr).toMatchObject(expectedOcr);
      expect(saved.ocr).toEqual(effective.ocr);
      expect(saved.runtimeHardware?.supportsOcrRocm).toBe(
        expectedSupportsOcrRocm,
      );
      expect(saved.runtimeHardware?.supportsFluxZluda).toBe(
        expectedSupportsFluxZluda,
      );
      const persisted = JSON.parse(
        await readFile(paths.settingsPath, "utf8"),
      ) as { runtimeHardware?: unknown };
      expect(persisted.runtimeHardware).toBeUndefined();
    },
  );

  it("keeps manual OCR routing when hardware detection is unavailable", async () => {
    const rootDir = await createTempDir();
    const paths = makeAppPaths(rootDir);
    const draft = {
      ...resolveDefaultAppSettings(),
      ocr: {
        device: "gpu" as const,
        gpuBackend: "rocm-transformers" as const,
        qualityMode: "full" as const,
        gpuCudaTag: "cu126",
      },
    };

    const saved = await saveAppSettings(draft, paths, {}, async () => null);

    expect(saved.ocr).toMatchObject({
      device: "gpu",
      gpuBackend: "rocm-transformers",
      qualityMode: "full",
    });
    expect(saved.runtimeHardware).toMatchObject({ gpuVendor: "unknown" });
    expect(saved.runtimeHardware?.supportsOcrRocm).toBeUndefined();
  });

  it.each([
    {
      detected: {
        name: "AMD Radeon RX 6700 XT",
        memoryMb: 12288,
        rtxGeneration: null,
        computeCapability: null,
        vendor: "amd" as const,
        rocmArch: "gfx1031",
        supportsVulkan: true,
        supportsRocm: false,
      },
      expectedOcr: {
        device: "gpu",
        gpuBackend: "rocm-transformers",
        qualityMode: "full",
      },
      expectedSupport: false,
      expectedFluxSupport: true,
      env: { MANGA_TRANSLATOR_LLAMA_RUNTIME_PROFILE: "cuda12" },
    },
    {
      detected: null,
      expectedOcr: {
        device: "gpu",
        gpuBackend: "rocm-transformers",
        qualityMode: "full",
      },
      expectedSupport: undefined,
      expectedFluxSupport: undefined,
      env: { MANGA_TRANSLATOR_LLAMA_RUNTIME_PROFILE: "rocm" },
    },
    {
      detected: null,
      expectedOcr: {
        device: "gpu",
        gpuBackend: "rocm-transformers",
        qualityMode: "full",
      },
      expectedSupport: undefined,
      expectedFluxSupport: undefined,
      env: { MANGA_TRANSLATOR_AMD_ROCM_TARGET: "gfx103X" },
    },
  ])(
    "loads explicit OCR settings without hardware-driven rerouting ($expectedSupport)",
    async ({
      detected,
      expectedOcr,
      expectedSupport,
      expectedFluxSupport,
      env,
    }) => {
      const rootDir = await createTempDir();
      const paths = makeAppPaths(rootDir);
      const stale = {
        ...resolveDefaultAppSettings(
          {},
          {
            name: "AMD Radeon RX 6700 XT",
            memoryMb: 12288,
            rtxGeneration: null,
            computeCapability: null,
            vendor: "amd" as const,
            rocmArch: "gfx1031",
            supportsVulkan: true,
            supportsRocm: false,
          },
        ),
        ocr: {
          device: "gpu" as const,
          gpuBackend: "rocm-transformers" as const,
          qualityMode: "full" as const,
          gpuCudaTag: "cu126",
        },
      };
      await writeFile(paths.settingsPath, `${JSON.stringify(stale)}\n`, "utf8");

      const loaded = await getAppSettings(paths, env, async () => detected);

      expect(loaded.ocr).toMatchObject(expectedOcr);
      expect(loaded.runtimeHardware?.supportsOcrRocm).toBe(expectedSupport);
      expect(loaded.runtimeHardware?.supportsFluxZluda).toBe(
        expectedFluxSupport,
      );
    },
  );

  it.each([
    ["AMD Radeon RX 7600", null],
    ["AMD Radeon Graphics", "gfx1102:xnack-"],
    ["PCI\\VEN_1002&DEV_7480&SUBSYS_0000", null],
  ])(
    "routes %s through the RX 7600 Hayai lock after saving",
    async (name, rocmArch) => {
      const paths = makeAppPaths(await createTempDir());
      const detectGpu = async () => ({
        vendor: "amd" as const,
        name,
        rocmArch,
        memoryMb: 8192,
        rtxGeneration: null,
        computeCapability: null,
      });
      const defaults = await getDefaultAppSettings({}, detectGpu);
      expect(defaults.runtimeHardware).toMatchObject({
        supportsHayaiOcrRocm: true,
        supportsOcrRocm: false,
      });
      const legacy = await getDefaultAppSettings(
        {
          MANGA_TRANSLATOR_OCR_PIPELINE: "paddle-legacy",
        },
        detectGpu,
      );
      expect(legacy.ocr).toMatchObject({
        pipeline: "paddle-legacy",
        device: "cpu",
      });
      await saveAppSettings(defaults, paths, {}, detectGpu);
      const settings = await getAppSettings(paths, {}, detectGpu);
      const options = buildBaseTranslationOptions({
        jobId: "rx7600",
        runDir: paths.dataRoot,
        paths,
        settings,
        env: {},
      });
      expect(options).toMatchObject({
        ocrPipeline: "hayai",
        ocrDevice: "gpu",
        ocrGpuBackend: "rocm-transformers",
      });
      if (process.platform === "win32") {
        const {
          resolveIntegrityPinnedOcrInstallBatches,
        } = require("../src/main/runtime/ocr/requirements-integrity.cjs");
        expect(
          resolveIntegrityPinnedOcrInstallBatches([], options)[0],
        ).toContainEqual(
          expect.stringMatching(/requirements-hayai-rocm-win\.lock$/),
        );
      }
    },
  );

  it("preserves explicit OCR GPU selection on unsupported AMD", async () => {
    const rootDir = await createTempDir();
    const paths = makeAppPaths(rootDir);
    const rx6700 = {
      name: "AMD Radeon RX 6700 XT",
      memoryMb: 12288,
      rtxGeneration: null,
      computeCapability: null,
      vendor: "amd" as const,
      rocmArch: "gfx1031",
      supportsVulkan: true,
      supportsRocm: false,
    };
    const draft = {
      ...resolveDefaultAppSettings({}, rx6700),
      ocr: {
        device: "gpu" as const,
        gpuBackend: "rocm-transformers" as const,
        qualityMode: "full" as const,
        gpuCudaTag: "cu126",
      },
    };

    const saved = await saveAppSettings(
      draft,
      paths,
      {
        MANGA_TRANSLATOR_PADDLEOCR_DEVICE: "gpu",
        MANGA_TRANSLATOR_OCR_GPU_BACKEND: "rocm-transformers",
      },
      async () => rx6700,
    );

    expect(saved.ocr).toMatchObject({
      device: "gpu",
      gpuBackend: "rocm-transformers",
      qualityMode: "full",
    });
    expect(saved.runtimeHardware?.supportsOcrRocm).toBe(false);
  });

  it("migrates API credentials out of plaintext settings and preserves masked saves", async () => {
    const rootDir = await createTempDir();
    const paths = makeAppPaths(rootDir);
    const apiKeys = "sk-private-value\nsk-second-value\nsk-third-value";
    const defaults = resolveDefaultAppSettings({
      MANGA_TRANSLATOR_MODEL_PROVIDER: "openai-api",
    });
    await writeFile(
      paths.settingsPath,
      `${JSON.stringify({
        ...defaults,
        api: {
          ...defaults.api,
          apiKey: apiKeys,
          customHeadersJson: JSON.stringify({
            Authorization: "Bearer private-header",
            "X-Trace": "public-value",
          }),
        },
        internetResearch: {
          ...defaults.internetResearch,
          tavilyApiKey: "tvly-private-value",
        },
      })}\n`,
      "utf8",
    );

    const loaded = await getAppSettings(paths, {}, async () => null);
    expect(loaded.api.apiKey).toBe(apiKeys);
    expect(loaded.api.customHeadersJson).toContain("private-header");
    expect(loaded.internetResearch.tavilyApiKey).toBe("tvly-private-value");

    const persisted = await readFile(paths.settingsPath, "utf8");
    const vault = await readFile(settingsSecretVaultPath(paths), "utf8");
    const publicPayload = JSON.parse(persisted) as {
      secretGeneration?: string;
    };
    const vaultPayload = JSON.parse(vault) as {
      generation?: string;
      version?: number;
    };
    const commit = JSON.parse(
      await readFile(settingsCommitPath(paths), "utf8"),
    ) as { generation?: string };
    expect(persisted).not.toContain("sk-private-value");
    expect(persisted).not.toContain("private-header");
    expect(persisted).not.toContain("tvly-private-value");
    expect(persisted).toContain("public-value");
    expect(vault).not.toContain("sk-private-value");
    expect(vault).not.toContain("private-header");
    expect(vault).not.toContain("tvly-private-value");
    expect(vaultPayload.version).toBe(2);
    expect(publicPayload.secretGeneration).toBe(vaultPayload.generation);
    expect(commit.generation).toBe(vaultPayload.generation);

    const masked = maskAppSettingsSecrets(loaded);
    expect(masked.api.apiKey).toBe(SETTINGS_SECRET_PRESERVE_SENTINEL);
    expect(masked.internetResearch.tavilyApiKey).toBe(
      SETTINGS_SECRET_PRESERVE_SENTINEL,
    );
    expect(masked.api.apiKeyCount).toBe(3);
    expect(masked.api.customHeadersJson).not.toContain("private-header");
    const saved = await saveAppSettings(masked, paths, {}, async () => null);
    expect(saved.api.apiKey).toBe(apiKeys);
    expect(saved.api.apiKeyCount).toBeUndefined();
    expect(saved.api.customHeadersJson).toContain("private-header");
    expect(saved.internetResearch.tavilyApiKey).toBe("tvly-private-value");

    const caseChanged = await saveAppSettings(
      {
        ...masked,
        api: {
          ...masked.api,
          customHeadersJson: (masked.api.customHeadersJson ?? "").replace(
            "Authorization",
            "authorization",
          ),
        },
      },
      paths,
      {},
      async () => null,
    );
    expect(caseChanged.api.customHeadersJson).toContain("private-header");
  });

  it("encrypts and restores credentials independently for every API provider", async () => {
    const rootDir = await createTempDir();
    const paths = makeAppPaths(rootDir);
    const defaults = resolveDefaultAppSettings({
      MANGA_TRANSLATOR_MODEL_PROVIDER: "openai-api",
    });
    const {
      provider: _provider,
      profiles: _profiles,
      ...baseProfile
    } = defaults.api;
    const googleProfile = {
      ...baseProfile,
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      model: "gemini-3.5-flash-lite",
      apiKey: "google-private-key",
      customHeadersJson: JSON.stringify({
        Authorization: "Bearer google-private-header",
        "X-Google-Public": "google-public",
      }),
    };
    const openRouterProfile = {
      ...baseProfile,
      baseUrl: "https://openrouter.ai/api/v1",
      model: "openrouter/vision-model",
      apiKey: "router-private-key-one\nrouter-private-key-two",
      customHeadersJson: JSON.stringify({
        "Proxy-Authorization": "Bearer router-private-header",
        "X-Router-Public": "router-public",
      }),
    };
    if (!defaults.generationLimits) {
      throw new Error("Resolved defaults must include generation limits");
    }
    const configured = {
      ...defaults,
      api: {
        ...googleProfile,
        provider: "google-ai-studio" as const,
        profiles: {
          "google-ai-studio": googleProfile,
          openrouter: openRouterProfile,
        },
      },
      generationLimits: {
        ...defaults.generationLimits,
        api: {
          "google-ai-studio": {
            maxTokens: 55000,
            contextTokens: 500000,
          },
          openrouter: { maxTokens: 33000, contextTokens: 120000 },
        },
      },
      internetResearch: {
        ...defaults.internetResearch,
        apiModel: "google-research-model",
        apiMaxOutputTokens: 21000,
        apiContextTokens: 81000,
        apiProfiles: {
          "google-ai-studio": {
            model: "google-research-model",
            maxOutputTokens: 21000,
            contextTokens: 81000,
          },
          openrouter: {
            model: "router-research-model",
            maxOutputTokens: 22000,
            contextTokens: 82000,
          },
        },
      },
      maxTokens: 55000,
      ctx: 500000,
    };

    await saveAppSettings(configured, paths, {}, async () => null);
    const publicText = await readFile(paths.settingsPath, "utf8");
    const vaultText = await readFile(settingsSecretVaultPath(paths), "utf8");
    for (const secret of [
      "google-private-key",
      "google-private-header",
      "router-private-key-one",
      "router-private-header",
    ]) {
      expect(publicText).not.toContain(secret);
      expect(vaultText).not.toContain(secret);
    }

    const loaded = await getAppSettings(paths, {}, async () => null);
    expect(loaded.api.profiles?.["google-ai-studio"]?.apiKey).toBe(
      "google-private-key",
    );
    expect(loaded.api.profiles?.openrouter?.apiKey).toBe(
      "router-private-key-one\nrouter-private-key-two",
    );
    expect(
      loaded.api.profiles?.["google-ai-studio"]?.customHeadersJson,
    ).toContain("google-private-header");
    expect(loaded.api.profiles?.openrouter?.customHeadersJson).toContain(
      "router-private-header",
    );
    expect(loaded.generationLimits?.api.openrouter).toEqual({
      maxTokens: 33000,
      contextTokens: 120000,
    });
    expect(loaded.internetResearch.apiProfiles?.openrouter).toEqual({
      model: "router-research-model",
      maxOutputTokens: 22000,
      contextTokens: 82000,
    });

    const masked = maskAppSettingsSecrets(loaded);
    expect(masked.api.profiles?.["google-ai-studio"]).toMatchObject({
      apiKey: SETTINGS_SECRET_PRESERVE_SENTINEL,
      apiKeyCount: 1,
    });
    expect(masked.api.profiles?.openrouter).toMatchObject({
      apiKey: SETTINGS_SECRET_PRESERVE_SENTINEL,
      apiKeyCount: 2,
    });
    const router = masked.api.profiles?.openrouter;
    if (!router) throw new Error("Expected masked OpenRouter profile");
    const savedAfterSwitch = await saveAppSettings(
      {
        ...masked,
        api: {
          ...router,
          provider: "openrouter",
          profiles: masked.api.profiles,
        },
      },
      paths,
      {},
      async () => null,
    );
    expect(savedAfterSwitch.api.apiKey).toBe(
      "router-private-key-one\nrouter-private-key-two",
    );
    expect(savedAfterSwitch.api.profiles?.["google-ai-studio"]?.apiKey).toBe(
      "google-private-key",
    );
  });

  it("detects every supported masked secret without flagging ordinary settings", () => {
    const settings = resolveDefaultAppSettings();
    expect(hasSettingsSecretSentinels(settings)).toBe(false);

    settings.api.apiKey = SETTINGS_SECRET_PRESERVE_SENTINEL;
    expect(hasSettingsSecretSentinels(settings)).toBe(true);
    settings.api.apiKey = "";

    settings.internetResearch.tavilyApiKey = SETTINGS_SECRET_PRESERVE_SENTINEL;
    expect(hasSettingsSecretSentinels(settings)).toBe(true);
    settings.internetResearch.tavilyApiKey = "";

    settings.api.customHeadersJson = JSON.stringify({
      Authorization: SETTINGS_SECRET_PRESERVE_SENTINEL,
    });
    expect(hasSettingsSecretSentinels(settings)).toBe(true);
  });

  it("never combines canonical mirrors from different credential generations", async () => {
    const rootDir = await createTempDir();
    const paths = makeAppPaths(rootDir);
    const defaults = resolveDefaultAppSettings({
      MANGA_TRANSLATOR_MODEL_PROVIDER: "openai-api",
    });
    await saveAppSettings(
      {
        ...defaults,
        api: {
          ...defaults.api,
          baseUrl: "https://old.example.test/v1",
          apiKey: "OLD_KEY",
        },
      },
      paths,
      {},
      async () => null,
    );

    const mismatchedPublic = JSON.parse(
      await readFile(paths.settingsPath, "utf8"),
    ) as { api: { baseUrl: string } };
    mismatchedPublic.api.baseUrl = "https://new.example.test/v1";
    await writeFile(
      paths.settingsPath,
      `${JSON.stringify(mismatchedPublic, null, 2)}\n`,
      "utf8",
    );

    const loaded = await getAppSettings(paths, {}, async () => null);
    expect(loaded.api.baseUrl).toBe("https://old.example.test/v1");
    expect(loaded.api.apiKey).toBe("OLD_KEY");
  });

  it("fails closed for legacy vaults that cannot be bound to an endpoint generation", async () => {
    const rootDir = await createTempDir();
    const paths = makeAppPaths(rootDir);
    const defaults = resolveDefaultAppSettings({
      MANGA_TRANSLATOR_MODEL_PROVIDER: "openai-api",
    });
    await writeFile(
      paths.settingsPath,
      `${JSON.stringify({
        ...defaults,
        api: {
          ...defaults.api,
          baseUrl: "https://legacy.example.test/v1",
        },
      })}\n`,
      "utf8",
    );
    await writeFile(
      settingsSecretVaultPath(paths),
      `${JSON.stringify({
        version: 1,
        apiKey: Buffer.from("encrypted:UNBOUND_LEGACY_KEY").toString("base64"),
      })}\n`,
      "utf8",
    );

    const loaded = await getAppSettings(paths, {}, async () => null);
    expect(loaded.api.baseUrl).toBe("https://legacy.example.test/v1");
    expect(loaded.api.apiKey).toBeUndefined();
    expect(await readFile(paths.settingsPath, "utf8")).not.toContain(
      "UNBOUND_LEGACY_KEY",
    );
    const migratedVault = JSON.parse(
      await readFile(settingsSecretVaultPath(paths), "utf8"),
    ) as { version: number; generation: string; apiKey?: string };
    expect(migratedVault).toMatchObject({ version: 2 });
    expect(migratedVault.apiKey).toBeUndefined();
  });

  it("serializes concurrent saves so the endpoint and key always share one generation", async () => {
    const rootDir = await createTempDir();
    const paths = makeAppPaths(rootDir);
    const defaults = resolveDefaultAppSettings({
      MANGA_TRANSLATOR_MODEL_PROVIDER: "openai-api",
    });
    const pairs = [
      ["https://first.example.test/v1", "FIRST_KEY"],
      ["https://second.example.test/v1", "SECOND_KEY"],
      ["https://third.example.test/v1", "THIRD_KEY"],
    ] as const;

    await Promise.all(
      pairs.map(([baseUrl, apiKey]) =>
        saveAppSettings(
          { ...defaults, api: { ...defaults.api, baseUrl, apiKey } },
          paths,
          {},
          async () => null,
        ),
      ),
    );

    const loaded = await getAppSettings(paths, {}, async () => null);
    expect(pairs).toContainEqual([loaded.api.baseUrl, loaded.api.apiKey]);
    const pointer = JSON.parse(
      await readFile(settingsCommitPath(paths), "utf8"),
    ) as { generation: string; previous?: { generation: string } };
    const pairDirectories = await readdir(join(rootDir, ".settings-pairs"));
    expect(pairDirectories.sort()).toEqual(
      [pointer.generation, pointer.previous?.generation]
        .filter((value): value is string => Boolean(value))
        .sort(),
    );
  });

  it("cleans an unpublished pair when runtime input violates the text contract", async () => {
    const rootDir = await createTempDir();
    const paths = makeAppPaths(rootDir);
    const generation = "12345678-1234-4123-8123-123456789abc";

    await expect(
      Reflect.apply(commitSettingsPairFiles, undefined, [
        paths,
        { generation, rawSettingsText: undefined, vaultText: "{}\n" },
      ]),
    ).rejects.toThrow("Could not durably stage both settings pair files");

    expect(existsSync(settingsCommitPath(paths))).toBe(false);
    expect(existsSync(settingsPairDirectory(paths, generation))).toBe(false);
  });

  it("restores the previous complete pair when the current pair is corrupted", async () => {
    const rootDir = await createTempDir();
    const paths = makeAppPaths(rootDir);
    const defaults = resolveDefaultAppSettings({
      MANGA_TRANSLATOR_MODEL_PROVIDER: "openai-api",
    });
    const makeSettings = (baseUrl: string, apiKey: string) => ({
      ...defaults,
      api: { ...defaults.api, baseUrl, apiKey },
    });
    await saveAppSettings(
      makeSettings("https://old.example.test/v1", "OLD_KEY"),
      paths,
      {},
      async () => null,
    );
    await saveAppSettings(
      makeSettings("https://new.example.test/v1", "NEW_KEY"),
      paths,
      {},
      async () => null,
    );
    const pointer = JSON.parse(
      await readFile(settingsCommitPath(paths), "utf8"),
    ) as { generation: string; previous?: { generation: string } };
    expect(pointer.previous?.generation).toBeTruthy();
    await writeFile(
      join(settingsPairDirectory(paths, pointer.generation), "settings.json"),
      "corrupted",
      "utf8",
    );

    const recovered = await getAppSettings(paths, {}, async () => null);
    expect(recovered.api.baseUrl).toBe("https://old.example.test/v1");
    expect(recovered.api.apiKey).toBe("OLD_KEY");
    const repairedPointer = JSON.parse(
      await readFile(settingsCommitPath(paths), "utf8"),
    ) as { generation: string };
    expect(repairedPointer.generation).toBe(pointer.previous?.generation);
  });

  it("marks newly saved limits so an intentional legacy-sized pair is preserved", async () => {
    const rootDir = await createTempDir();
    const paths = makeAppPaths(rootDir);
    const custom = {
      ...resolveDefaultAppSettings({
        MANGA_TRANSLATOR_MODEL_PROVIDER: "openai-api",
        MANGA_TRANSLATOR_API_MODEL: "gemini-3.5-flash-lite",
      }),
      generationLimits: {
        gemma: { maxTokens: 24576, contextTokens: 32768 },
        codex: { maxTokens: 32768, contextTokens: 65536 },
        api: { custom: { maxTokens: 12000, contextTokens: 16384 } },
      },
      maxTokens: 12000,
      ctx: 16384,
    };

    await saveAppSettings(custom, paths, {}, async () => null);
    const persisted = JSON.parse(
      await readFile(paths.settingsPath, "utf8"),
    ) as {
      generationLimitsVersion?: number;
    };
    const restored = await getAppSettings(paths, {}, async () => null);

    expect(persisted.generationLimitsVersion).toBe(
      CURRENT_GENERATION_LIMITS_VERSION,
    );
    expect(restored).toMatchObject({ maxTokens: 12000, ctx: 16384 });
  });
  it.each([true, false])(
    "serializes narrow font saves with stale settings writes (font first=%s)",
    async (fontFirst) => {
      const paths = makeAppPaths(await createTempDir());
      const initial = await saveAppSettings(
        {
          ...resolveDefaultAppSettings({}),
          api: {
            ...resolveDefaultAppSettings({}).api,
            apiKey: "private-fixture-key",
          },
        },
        paths,
        {},
        async () => null,
      );
      const preferences = createCodexTypesettingPreferences("ko");
      preferences.presets[0].fonts[0].purpose = "대사는 이 서체";
      const fontWrite = () =>
        saveCodexTypesettingPreferences(
          preferences,
          paths,
          {},
          async () => null,
        );
      const otherWrite = () =>
        saveAppSettings(
          {
            ...initial,
            translation: {
              sourceLanguage: "ja",
              ...initial.translation,
              targetLanguage: "ja",
            },
          },
          paths,
          {},
          async () => null,
        );
      await Promise.all(
        fontFirst ? [fontWrite(), otherWrite()] : [otherWrite(), fontWrite()],
      );
      const reopened = await getAppSettings(paths, {}, async () => null);
      expect(reopened.translation?.targetLanguage).toBe("ja");
      expect(reopened.ui?.codexTypesettingPreferences).toEqual(preferences);
      expect(reopened.api.apiKey).toBe("private-fixture-key");
      expect(await readFile(paths.settingsPath, "utf8")).not.toContain(
        "private-fixture-key",
      );
    },
  );
  it("preserves saved font data on invalid updates and allows a later valid retry", async () => {
    const paths = makeAppPaths(await createTempDir());
    const preferences = createCodexTypesettingPreferences("ko");
    await saveCodexTypesettingPreferences(
      preferences,
      paths,
      {},
      async () => null,
    );
    const invalid = structuredClone(preferences);
    invalid.presets[0].name = "";
    await expect(
      saveCodexTypesettingPreferences(invalid, paths, {}, async () => null),
    ).rejects.toThrow();
    expect(
      (await getAppSettings(paths, {}, async () => null)).ui
        ?.codexTypesettingPreferences,
    ).toEqual(preferences);
    preferences.presets[0].name = "새 이름";
    await saveCodexTypesettingPreferences(
      preferences,
      paths,
      {},
      async () => null,
    );
    expect(
      (await getAppSettings(paths, {}, async () => null)).ui
        ?.codexTypesettingPreferences,
    ).toEqual(preferences);
  });
  it.each(["win32", "darwin"])(
    "keeps an explicit reset consistent with reload after preference writes on %s",
    async (platform) => {
      const paths = makeAppPaths(await createTempDir());
      const originalPlatform = process.platform;
      Object.defineProperty(process, "platform", { value: platform });
      try {
        const preferences = createCodexTypesettingPreferences("ko");
        await saveCodexTypesettingPreferences(
          preferences,
          paths,
          {},
          async () => null,
        );
        const reset = await resetAppSettings(paths, {}, async () => null);
        expect(reset.inpainting?.fluxBackend).toBe(
          platform === "darwin" ? "metal-native" : "cpu-native",
        );
        expect(reset.ui?.codexTypesettingPreferences).toBeUndefined();
        expect(await getAppSettings(paths, {}, async () => null)).toEqual(
          reset,
        );
      } finally {
        Object.defineProperty(process, "platform", { value: originalPlatform });
      }
    },
  );
});

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "manga-settings-store-"));
  tempDirs.push(dir);
  return dir;
}

function makeAppPaths(rootDir: string): AppPaths {
  return {
    isPackaged: false,
    repoRoot: rootDir,
    executableDir: rootDir,
    resourcesDir: rootDir,
    dataRoot: rootDir,
    settingsPath: join(rootDir, "settings.json"),
    libraryDir: join(rootDir, "library"),
    fontsDir: join(rootDir, "fonts"),
    logsDir: join(rootDir, "logs"),
    logFile: join(rootDir, "logs", "app.log"),
    runtimeDir: join(rootDir, "runtime"),
    toolsDir: join(rootDir, "tools"),
    ocrRuntimeDir: join(rootDir, "ocr-runtime"),
    llamaRuntimeDir: join(rootDir, "tools", "llama"),
    llamaServerPath: join(rootDir, "tools", "llama", "llama-server.exe"),
  };
}
