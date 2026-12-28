import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  link,
  mkdir,
  readFile,
  realpath,
  rename,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { AppActivityGate } from "../src/main/appActivityGate";
import { migrateLegacyPackagedData } from "../src/main/appPaths";
import { ensureRemoteFile } from "../src/main/runtimeSupport/modelDownloads";
import { AppOperationRegistry } from "../src/main/appOperationRegistry";
import { ActiveJobStore } from "../src/main/jobs/activeJob";
import { settingsModelStorage } from "../src/main/ipc/settingsModelStorage";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { loadAppRuntimeModule } from "../src/main/runtimeModuleLoader";
import { buildBaseTranslationOptions } from "../src/main/settings/translationOptions";
import { qwenImageModelAssets } from "../src/main/inpainting/qwenImageAssets";
import { ModelFileIndex } from "../src/main/downloadedModels/modelFiles";
import {
  unlinkModelFile,
  verifyModelFile,
} from "../src/main/downloadedModels/modelDeletion";
import { removeDownloadedModels } from "../src/main/application/downloadedModelRemoval";
import {
  DEFAULT_GEMMA_DRAFT_MODEL_FILE,
  GEMMA_MODEL_PRESETS,
} from "../src/shared/modelPresets";
import { GEMMA_METAL_DOWNLOAD_BYTES } from "../src/shared/gemmaMemoryPolicy";
import { settingsIpcContracts } from "../src/shared/ipcContextSettingsContracts";
import { hayai } from "../src/main/runtime/runtime-integrity-manifest.json";
import { packagedModelPaths, put, temp } from "./fixtures/environmentBackup";

async function fixture() {
  const root = await realpath(await temp());
  const appPaths = packagedModelPaths(root);
  const gate = new AppActivityGate();
  const jobs = new ActiveJobStore(undefined, gate);
  const operations = new AppOperationRegistry(gate);
  const settings = resolveDefaultAppSettings({}, 24000);
  settings.modelProvider = "gemma";
  settings.gemma = {
    ...settings.gemma,
    ...GEMMA_MODEL_PRESETS.qat31b,
    modelSource: "huggingface",
    llamaRuntimeProfile: "cuda12",
  };
  settings.inpainting = { model: "lama-manga" };
  const service = settingsModelStorage(
    { appPaths, jobs, operations },
    async () => settings,
  );
  const cache = loadAppRuntimeModule("modelCachePaths") as {
    resolveManagedHfFilePath(paths: object, repo: string, file: string): string;
    resolveLegacyManagedHfFilePath(
      paths: object,
      repo: string,
      file: string,
    ): string;
  };
  const managed = (repo: string, file: string) =>
    cache.resolveManagedHfFilePath(appPaths, repo, file);
  const legacy = (repo: string, file: string) =>
    cache.resolveLegacyManagedHfFilePath(appPaths, repo, file);
  return {
    root,
    appPaths,
    gate,
    settings,
    operations,
    service,
    managed,
    legacy,
  };
}

const request = (...ids: string[]) => ({ ids, confirmed: true as const });
const payload = "fake-weights";
const sha256 = createHash("sha256").update(payload).digest("hex");

async function seed(path: string, body = payload) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
}

it("rejects paths, duplicate, empty and unconfirmed model deletion requests", () => {
  const id = "0".repeat(64);
  const {
    removeDownloadedModels: remove,
    revealDownloadedModel: reveal,
    listDownloadedModels: list,
  } = settingsIpcContracts;
  expect(list.args.safeParse(["C:/model"]).success).toBe(false);
  expect(reveal.args.safeParse(["../library"]).success).toBe(false);
  expect(remove.args.parse([request(id)])).toEqual([request(id)]);
  for (const invalid of [
    request(),
    request("C:/model"),
    request(id, id),
    { ids: [id] },
    { ...request(id), path: "x" },
    { ids: [id], confirmed: false },
    request(
      ...Array.from({ length: 257 }, (_, n) => String(n).padStart(64, "0")),
    ),
  ]) {
    expect(remove.args.safeParse([invalid]).success).toBe(false);
  }
});

it("reads only recognized directories and identifies the current and legacy Gemma parts", async () => {
  const { service, settings, managed, legacy, appPaths, root } =
    await fixture();
  expect(await service.list()).toEqual({
    busy: false,
    incomplete: false,
    items: [],
  });
  const { modelRepo, modelFile, mmprojRepo, mmprojFile } = settings.gemma;
  const current = managed(modelRepo, modelFile);
  const old = GEMMA_MODEL_PRESETS.minimum12b;
  const previous = legacy(old.modelRepo, old.modelFile);
  if (!mmprojRepo || !mmprojFile) throw new Error("Missing QAT projector");
  const vision = managed(mmprojRepo, mmprojFile);
  const oldVision = managed(
    old.mmprojRepo,
    old.mmprojFile.replace("BF16", "bf16"),
  );
  const draft = managed(modelRepo, "mtp-gemma-4-31B-it.gguf");
  const retired = managed(
    "Anbeeld/gemma-4-31B-it-DFlash-GGUF",
    "gemma4-31b-it-dflash-IQ4_XS.gguf",
  );
  for (const path of [current, previous, vision, oldVision, draft, retired])
    await seed(path);
  const unknown = join(appPaths.hfHubCacheDir, "mgt", "custom.gguf");
  await seed(unknown);
  await put(root, "library/works/w/originals/sample.gguf", payload);
  await put(root, "models/inpainting/qwen-image-runtime/model.gguf", payload);
  await put(root, "runtime/model.gguf", payload);
  const { items } = await service.list();
  expect(items).toHaveLength(7);
  const get = (path: string) => {
    const item = items.find((candidate) => candidate.path === path);
    if (!item) throw new Error("Expected model entry");
    return item;
  };
  expect(get(current)).toMatchObject({ role: "translation", selected: true });
  expect(get(vision)).toMatchObject({ role: "vision", selected: true });
  expect(get(draft)).toMatchObject({
    role: "speed",
    name: expect.stringContaining("MTP"),
    selected: true,
  });
  expect(get(retired)).toMatchObject({
    role: "speed",
    legacy: true,
    availableInPreset: false,
  });
  expect(get(previous)).toMatchObject({
    role: "translation",
    legacy: true,
    availableInPreset: true,
    selected: false,
  });
  expect(get(oldVision)).toMatchObject({
    role: "vision",
    legacy: true,
    availableInPreset: true,
  });
  const priorPreset = GEMMA_MODEL_PRESETS.economy26b;
  const migrated = managed(priorPreset.modelRepo, priorPreset.modelFile);
  await seed(migrated);
  expect(
    (await service.list()).items.find((item) => item.path === migrated),
  ).toMatchObject({ legacy: true, selected: false, availableInPreset: true });
  expect(get(unknown)).toMatchObject({ protection: "unverified" });
  expect(await service.locate(get(current).id)).toBe(current);
  expect(await service.locate("0".repeat(64))).toBeUndefined();
  expect(
    (await service.remove(request(get(current).id))).failures[0].reason,
  ).toBe("changed");
  expect(existsSync(current)).toBe(true);
});

it("protects the independently configured research model and invalidates a prior selection", async () => {
  const { settings, managed, service } = await fixture();
  const preset = GEMMA_MODEL_PRESETS.qat12b;
  const path = managed(preset.modelRepo, preset.modelFile);
  await seed(path);
  const prior = (await service.list()).items[0];
  expect(prior.selected).toBe(false);
  settings.internetResearch.tavilyAnalysisProvider = "gemma";
  settings.internetResearch.gemmaPreset = "qat12b";
  settings.internetResearch.tavilyApiKey = "test-key";
  const projector = managed(preset.mmprojRepo, preset.mmprojFile);
  await seed(projector);
  const items = (await service.list()).items;
  expect(items.find((item) => item.path === projector)).toMatchObject({
    selected: false,
    research: false,
  });
  expect(items.find((item) => item.path === path)).toMatchObject({
    path,
    selected: true,
    research: true,
  });
  expect((await service.remove(request(prior.id))).failures[0].reason).toBe(
    "changed",
  );
  settings.internetResearch.tavilyAnalysisProvider = "api";
  expect((await service.list()).items.some((item) => item.selected)).toBe(
    false,
  );
});

it.each([
  ["minimum12b", 7_556_498_112],
  ["qat12b", 7_556_497_024],
  ["economy26b", 13_028_814_208],
  ["lowVram26b", 17_990_843_296],
  ["qat26b", 17_990_843_296],
  ["full31b", 15_872_947_104],
  ["qat31b", 19_887_788_192],
] as const)(
  "matches the Metal estimate and selected files to the empty-cache %s launch",
  async (id, bytes) => {
    const { settings, root, appPaths, service } = await fixture();
    const preset = GEMMA_MODEL_PRESETS[id];
    settings.gemma = {
      ...settings.gemma,
      ...preset,
      llamaRuntimeProfile: "metal",
    };
    const options = buildBaseTranslationOptions({
      settings,
      paths: appPaths,
      runDir: root,
      jobId: "estimate",
    });
    const runtime = loadAppRuntimeModule("gemmaDownloads") as {
      collectRequiredHfDownloads(
        options: object,
      ): { file: string; destination: string }[];
    };
    const tasks = runtime.collectRequiredHfDownloads(options);
    expect(tasks.map(({ file }) => file)).toEqual([
      preset.modelFile,
      preset.mmprojFile,
      ...(id === "full31b" ? [DEFAULT_GEMMA_DRAFT_MODEL_FILE] : []),
    ]);
    expect(GEMMA_METAL_DOWNLOAD_BYTES[id]).toBe(bytes);
    for (const task of tasks) await seed(task.destination);
    const { items } = await service.list();
    expect(items).toHaveLength(tasks.length);
    for (const item of items) {
      expect(item).toMatchObject({ selected: true, availableInPreset: true });
    }
  },
);

it("keeps the shared encoder locked for both Ideogram variants, Qwen and unfinished downloads", async () => {
  const { settings, root, service } = await fixture();
  const path = join(
    root,
    "models",
    "inpainting",
    "qwen-image-2.1",
    basename(qwenImageModelAssets.text.file),
  );
  await seed(path);
  const prior = (await service.list()).items[0];
  expect(prior).toMatchObject({
    role: "eraseSharedInstructions",
    selected: false,
  });
  for (const model of [
    "ideogram-4.6-q4",
    "ideogram-4.6-q8",
    "qwen-image-2.1",
  ] as const) {
    settings.inpainting = { model };
    expect((await service.list()).items[0].selected).toBe(true);
    expect((await service.remove(request(prior.id))).failures[0].reason).toBe(
      "changed",
    );
  }
  settings.inpainting = { model: "lama-manga" };
  await seed(path + ".part", "pending");
  expect((await service.list()).items[0]).toMatchObject({
    selected: false,
    protection: "download",
  });
  expect((await service.remove(request(prior.id))).failures[0].reason).toBe(
    "changed",
  );
  expect(await readFile(path, "utf8")).toBe(payload);
  expect(await readFile(path + ".part", "utf8")).toBe("pending");
});

it("distinguishes Hayai Supernova from the offline fallback in HF and ROCm cache layouts", async () => {
  const { appPaths, settings, service } = await fixture();
  settings.ocr.pipeline = "hayai";
  const current = join(
    appPaths.hfHubCacheDir,
    "models--" + hayai.supernova.id.replace("/", "--"),
    "blobs",
    String(hayai.supernova.files["model.safetensors"][1]),
  );
  const root =
    process.platform === "win32"
      ? join(appPaths.dataRoot, "or", "h1000", "h", "hub")
      : join(appPaths.ocrRuntimeDir, "hf-cache", "hub");
  const previous = join(
    root,
    "models--" + hayai.legacy.id.replace("/", "--"),
    "snapshots",
    hayai.legacy.revision,
    "model.safetensors",
  );
  await seed(current);
  await seed(previous);
  const { items } = await service.list();
  expect(items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path: current,
        legacy: false,
        selected: true,
        protection: "shared",
        role: "ocr",
      }),
      expect.objectContaining({
        path: previous,
        legacy: true,
        selected: false,
        protection: "shared",
        role: "ocr",
      }),
    ]),
  );
});

it.each(["cuda12", "rtx50", "rocm", "vulkan", "metal"] as const)(
  "uses the actual %s preset for MTP protection",
  async (profile) => {
    const { settings, service, managed } = await fixture();
    settings.gemma.llamaRuntimeProfile = profile;
    const path = managed(settings.gemma.modelRepo, "mtp-gemma-4-31B-it.gguf");
    await seed(path);
    expect((await service.list()).items[0]).toMatchObject({
      role: "speed",
      selected: ["cuda12", "rtx50"].includes(profile),
    });
  },
);

it("keeps a verified payload out of the next launch's legacy import without affecting other files or reinstalls", async () => {
  const { appPaths, root } = await fixture();
  const relative = "models/inpainting/example/test.safetensors";
  const path = join(root, relative);
  const legacy = join(appPaths.executableDir, "data");
  await put(legacy, relative, payload);
  await put(legacy, relative + ".mgt-sha256.json", {
    sha256,
    size: payload.length,
    mtimeMs: 0,
  });
  migrateLegacyPackagedData(appPaths, []);
  const index = new ModelFileIndex([]);
  index.add(path, { role: "erase", name: "Demo", sha256 });
  const file = index.entries[0];
  expect(
    await verifyModelFile(file, new AbortController().signal, vi.fn()),
  ).toBeUndefined();
  expect(unlinkModelFile(file, vi.fn(), appPaths)).toBeUndefined();
  expect(existsSync(path)).toBe(false);
  await put(legacy, "library/books/test.safetensors", "user-file");
  await put(legacy, "models/inpainting/example/other.onnx", "other-model");
  migrateLegacyPackagedData(appPaths, []);
  expect(existsSync(path)).toBe(false);
  expect(existsSync(path + ".mgt-sha256.json")).toBe(false);
  expect(await readFile(join(legacy, relative), "utf8")).toBe(payload);
  expect(
    await readFile(join(root, "library/books/test.safetensors"), "utf8"),
  ).toBe("user-file");
  expect(
    await readFile(join(root, "models/inpainting/example/other.onnx"), "utf8"),
  ).toBe("other-model");
  const remote = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(payload, {
      status: 206,
      headers: {
        "content-range":
          "bytes 0-" + (payload.length - 1) + "/" + payload.length,
      },
    }),
  );
  vi.stubGlobal("fetch", remote);
  try {
    const options = {
      modelDir: dirname(path),
      fileName: "test.safetensors",
      label: "Demo",
      url: "https://example.invalid/test.safetensors",
      expectedSha256: sha256,
      minimumBytes: 1,
      maximumBytes: 1024,
      expectedTotalBytes: payload.length,
    };
    await ensureRemoteFile(options);
    migrateLegacyPackagedData(appPaths, []);
    expect(await ensureRemoteFile(options)).toBe(path);
    expect(remote).toHaveBeenCalledTimes(1);
    expect(await readFile(path, "utf8")).toBe(payload);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps app-selected files, aliases and shared snapshots out of reclaimable storage", async () => {
  const { service, root, settings, managed, appPaths } = await fixture();
  const preset = GEMMA_MODEL_PRESETS.qat26b;
  const path = managed(preset.modelRepo, preset.modelFile);
  const shared = join(
    appPaths.hfHubCacheDir,
    "models--" + preset.modelRepo.replace("/", "--"),
    "snapshots",
    "12345",
    preset.modelFile,
  );
  await seed(path);
  await seed(shared);
  await link(path, join(dirname(path), "alias.gguf"));
  await put(
    root,
    "models/inpainting/lama-manga/lama-manga.safetensors",
    payload,
  );
  await put(
    root,
    "models/inpainting/qwen-image-2.1/qwen_image_2.1-Q8_0.gguf",
    payload,
  );
  await put(
    root,
    "models/inpainting/flux-klein-4b/Qwen3-4B-Q4_K_M.gguf",
    payload,
  );
  await put(
    root,
    "models/font-matching/active21-r5-e1-release-v1/encoder.onnx",
    payload,
  );
  await put(
    root,
    "ocr-runtime/paddlex-cache/official_models/PaddleOCR-VL-1.6/model.safetensors",
    payload,
  );
  await put(root, "models/user-supplied.gguf", payload);
  settings.gemma.localModelPath = join(root, "models", "user-supplied.gguf");
  const result = await service.list();
  expect(
    settingsIpcContracts.listDownloadedModels.result.parse(result),
  ).toEqual(result);
  expect(
    result.items.filter((item) => item.protection === "shared"),
  ).toHaveLength(2);
  expect(result.items.reduce((sum, item) => sum + item.bytes, 0)).toBe(
    payload.length * 8,
  );
  expect(result.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ role: "erase", selected: true }),
      expect.objectContaining({ role: "eraseText", selected: false }),
      expect.objectContaining({ role: "font", legacy: true }),
      expect.objectContaining({ role: "ocr", legacy: true }),
      expect.objectContaining({ protection: "custom" }),
    ]),
  );
  for (const item of result.items.filter(
    (item) => item.selected || item.protection,
  )) {
    expect((await service.remove(request(item.id))).removed).toEqual([]);
    expect(existsSync(item.path)).toBe(true);
  }
});

it("keeps the exclusive lease through hashing, reports cancellation and commits only verified IDs", async () => {
  const { service, managed, operations, gate } = await fixture();
  const repo = "local-fixture/test",
    file = "gemma-4-12B-it-Q4_K_M.gguf";
  const runtime = loadAppRuntimeModule("gemmaDownloads") as {
    listPinnedGemmaAssets: () => {
      repo: string;
      file: string;
      expectedSha256: string;
    }[];
  };
  const pins = vi
    .spyOn(runtime, "listPinnedGemmaAssets")
    .mockImplementation(() => [{ repo, file, expectedSha256: sha256 }]);
  const statuses: string[] = [];
  let abort = true;
  let blocked = false;
  const unsubscribe = operations.subscribeActivity((event) => {
    statuses.push(event.status);
    if (event.status !== "running" || event.progressTotal === undefined) return;
    try {
      gate.assertAvailable([
        { kind: "model-runtime", scope: "*", access: "read" },
      ]);
    } catch (_error) {
      blocked = true;
    }
    if (abort) operations.requestCancel(event.id);
  });
  try {
    const path = managed(repo, file);
    await seed(path);
    const { id } = (await service.list()).items[0];
    const cancelled = await service.remove(request(id));
    expect(cancelled.failures[0].reason).toBe("cancelled");
    expect(statuses.at(-1)).toBe("cancelled");
    expect(blocked).toBe(true);
    expect(await readFile(path, "utf8")).toBe(payload);
    abort = false;
    expect(await service.remove(request(id))).toEqual({
      removed: [id],
      failures: [],
    });
    expect(statuses.at(-1)).toBe("completed");
    expect((await service.list()).items).toHaveLength(0);
    expect((await service.remove(request(id))).failures[0].reason).toBe(
      "changed",
    );
    expect(statuses.at(-1)).toBe("failed");
    expect((await service.list()).busy).toBe(false);
  } finally {
    unsubscribe();
    pins.mockRestore();
  }
});

it("blocks active model leases, changed settings, partial downloads and wrong packaged roots", async () => {
  const { service, gate, root, appPaths, settings } = await fixture();
  const file = "models/inpainting/qwen-image-2.1/qwen_image_2.1-Q8_0.gguf";
  await put(root, file, payload);
  const { id } = (await service.list()).items[0];
  const lease = gate.acquire({
    id: "translation",
    kind: "job",
    category: "job",
    resources: [{ kind: "model-runtime", access: "read", scope: "*" }],
    mutatesLibrary: false,
    blocksQuit: true,
  });
  try {
    expect((await service.list()).busy).toBe(true);
    expect(await service.remove(request(id))).toEqual({
      removed: [],
      failures: [{ id, reason: "busy" }],
    });
  } finally {
    lease.release();
  }
  expect((await service.remove(request(id))).failures).toEqual([
    { id, reason: "verification" },
  ]);
  expect(gate.current).toBeNull();
  settings.inpainting = { model: "qwen-image-2.1" };
  expect((await service.remove(request(id))).failures[0].reason).toBe(
    "changed",
  );
  await put(root, file + ".part", "busy");
  const selected = (await service.list()).items[0];
  expect(selected.protection).toBe("download");
  appPaths.hfHubCacheDir = join(root, "library");
  expect((await service.list()).incomplete).toBe(true);
  expect(await readFile(join(root, file), "utf8")).toBe(payload);
});

function removalFixture(files: string[]) {
  const controller = new AbortController();
  const report = vi.fn();
  const inspect = async () => {
    const index = new ModelFileIndex([]);
    for (const path of files)
      index.add(path, { name: "Test", role: "erase", sha256 });
    return index.entries;
  };
  const ports = {
    inspect,
    verify: verifyModelFile,
    remove: (entry: Awaited<ReturnType<typeof inspect>>[number]) =>
      unlinkModelFile(entry, report),
    releaseIdle: async () => {},
    progress: vi.fn(),
    report,
  };
  const run = (ids: string[]) =>
    removeDownloadedModels(ids, controller.signal, ports);
  return { run, ports, controller, inspect };
}

it("deletes only selected verified payloads and their bound sidecars, including after a rescan", async () => {
  const root = await realpath(await temp());
  const files = ["a", "b", "c"].map((id) => join(root, id + ".gguf"));
  for (const path of files) await seed(path);
  const { mtimeMs, size } = await stat(files[0]);
  const first = files[0] + ".mgt-sha256.json";
  const second = files[0] + ".mgtmeta.json";
  await seed(first, JSON.stringify({ size, sha256, mtimeMs }));
  await seed(
    second,
    JSON.stringify({
      url: "https://example.org/asset",
      bytes: size,
      sha256,
      mtimeMs,
      downloadedAt: new Date().toISOString(),
    }),
  );
  await seed(files[1] + ".notes", "preserve");
  const { run, inspect, ports } = removalFixture(files);
  const entries = await inspect();
  const ids = entries.slice(0, 2).map(({ item }) => item.id);
  expect(await run(ids)).toEqual({ removed: ids, failures: [] });
  expect(ports.progress).toHaveBeenLastCalledWith(size * 2, size * 2, false);
  expect([first, second, files[0], files[1]].some(existsSync)).toBe(false);
  expect(existsSync(files[1] + ".notes")).toBe(true);
  expect((await inspect()).map(({ item }) => item.id)).toEqual([
    entries[2].item.id,
  ]);
  expect((await run(ids)).removed).toEqual([]);
});

it("rejects same-path replacement, corrupt metadata and a forged marker on modified bytes", async () => {
  const root = await realpath(await temp());
  const file = join(root, "model.gguf");
  await seed(file);
  const { inspect, run, ports } = removalFixture([file]);
  const first = (await inspect())[0];
  await rename(file, join(root, "old"));
  await seed(file);
  expect((await run([first.item.id])).failures[0].reason).toBe("changed");
  await seed(file, "fake-payload");
  const marker = file + ".mgt-sha256.json";
  const { size, mtimeMs } = await stat(file);
  await seed(marker, JSON.stringify({ size, mtimeMs, sha256 }));
  expect((await run([(await inspect())[0].item.id])).failures[0].reason).toBe(
    "verification",
  );
  await writeFile(marker, "wrong");
  expect((await inspect())[0].item.protection).toBe("unverified");
  await unlink(marker);
  await seed(file);
  ports.releaseIdle = async () => {
    await writeFile(file, "new");
  };
  expect((await run([(await inspect())[0].item.id])).failures[0].reason).toBe(
    "changed",
  );
  expect(await readFile(file, "utf8")).toBe("new");
});

it("does not traverse a switched directory or remove an external target", async () => {
  const root = await realpath(await temp());
  const inside = join(root, "models");
  const outside = join(root, "elsewhere");
  const file = join(inside, "model.gguf");
  const external = join(outside, "model.gguf");
  await seed(file);
  await seed(external);
  const { inspect, run } = removalFixture([file]);
  const before = (await inspect())[0];
  await rename(inside, join(root, "old"));
  await symlink(
    outside,
    inside,
    process.platform === "win32" ? "junction" : "dir",
  );
  try {
    expect((await inspect()).length).toBe(0);
    expect((await run([before.item.id])).removed).toEqual([]);
    expect(() => unlinkModelFile(before, vi.fn())).toThrow();
    expect(await readFile(external, "utf8")).toBe(payload);
  } finally {
    await unlink(inside);
  }
});

it("cancels verification before any deletion and returns per-file failures", async () => {
  const root = await realpath(await temp());
  const files = [join(root, "a.gguf"), join(root, "b.gguf")];
  for (const path of files) await seed(path);
  const { inspect, run, ports, controller } = removalFixture(files);
  const ids = (await inspect()).map(({ item }) => item.id);
  ports.progress.mockImplementationOnce(() => controller.abort());
  expect((await run(ids)).failures.map((f) => f.reason)).toEqual([
    "cancelled",
    "cancelled",
  ]);
  expect(files.every(existsSync)).toBe(true);
  await writeFile(files[1], "mismatch");
  const next = removalFixture(files);
  const [good, bad] = await next.inspect();
  expect(await next.run([good.item.id, bad.item.id])).toEqual({
    removed: [good.item.id],
    failures: [{ id: bad.item.id, reason: "verification" }],
  });
  expect(existsSync(files[1])).toBe(true);
});
