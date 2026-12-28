import {
  link,
  mkdir,
  readdir,
  realpath,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { expect, it } from "vitest";
import { paths, temp, put } from "./fixtures/environmentBackup";
import {
  IDEOGRAM_MODELS,
  isIdeogramModel,
  ideogramVariant,
} from "../src/shared/ideogramModels";
import type { AppSettings } from "../src/shared/settingsTypes";
import { addInpaintingModels } from "../src/main/downloadedModels/inpaintingInventory";
import { ModelFileIndex } from "../src/main/downloadedModels/modelFiles";
import { inventory } from "../src/shared/downloadedModelContracts";
import {
  ideogramModelAssets,
  ideogramWeightsDirectory,
  prepareIdeogramAssets,
} from "../src/main/inpainting/ideogramAssets";
import { qwenImageModelAssets } from "../src/main/inpainting/qwenImageAssets";
import {
  assertIdeogramDownloadPath,
  matchesPinnedInventory,
  checkInstalledEntries,
} from "../src/main/runtimeSupport/ideogramRuntime";
import { nativeInferencePlan } from "../src/main/runtimeSupport/nativeInferencePlan";
import { prepareNativeInferenceLaunch } from "../src/main/runtimeSupport/nativeInferenceLaunch";

it("leaves a fresh data folder untouched when cancelled before setup", async () => {
  const root = await realpath(await temp());
  const appPaths = paths(root);
  const request = {
    appPaths,
    backend: "cuda" as const,
    variant: "q8" as const,
  };
  await expect(
    prepareIdeogramAssets({ ...request, signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(await readdir(root)).toEqual([]);
});

it("rejects symlinked directories, hard-linked partial files and paths outside the managed root", async () => {
  const root = await realpath(await temp());
  const outside = await realpath(await temp());
  const alias = join(root, "models");
  await symlink(
    outside,
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  try {
    await expect(
      assertIdeogramDownloadPath(root, join(alias, "model")),
    ).rejects.toThrow();
    expect(await readdir(outside)).toEqual([]);
  } finally {
    await unlink(alias);
  }
  await expect(
    assertIdeogramDownloadPath(root, join(outside, "model")),
  ).rejects.toThrow();
  await writeFile(join(outside, "important"), "untouched");
  await link(join(outside, "important"), join(root, "model.part"));
  await expect(
    assertIdeogramDownloadPath(root, join(root, "model")),
  ).rejects.toThrow();
});

it.each([
  ["win32", "x64", "cuda", 28, 1402457280],
  ["win32", "x64", "vulkan", 24, 93365402],
  ["darwin", "arm64", "metal", 7, 135601127],
] as const)(
  "pins every selected %s %s %s runtime file and preserves the Qwen version",
  (platform, arch, backend, count, bytes) => {
    const plan = nativeInferencePlan({
      engine: "ideogram",
      platform,
      arch,
      backend,
    });
    const qwen = nativeInferencePlan({
      engine: "qwen-image",
      platform,
      arch,
      backend,
    });
    expect(qwen.version).toContain("8dfbec8");
    expect(qwen.expectedFiles).toBeUndefined();
    expect(plan.version).toContain("master-1307-0a45f1e");
    expect(plan.expectedFiles).toHaveLength(count);
    const files = plan.expectedFiles ?? [];
    expect(files.reduce((total, file) => total + file.bytes, 0)).toBe(bytes);
    expect(files.map((file) => file.path)).toEqual(
      plan.packages.flatMap((asset) => asset.only),
    );
    expect(files.some((file) => /server|\.bat$|\.sh$/.test(file.path))).toBe(
      false,
    );
    expect(files.some((file) => file.path === "stable-diffusion.cpp.txt")).toBe(
      true,
    );
    for (const archive of plan.packages) {
      expect(archive.url).toContain("/releases/download/master-1307-0a45f1e/");
      expect(archive.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(archive.only).toContain(
        archive.id.includes("cudart") ? "cudart64_12.dll" : plan.executable,
      );
    }
    expect(matchesPinnedInventory([...files].reverse(), files)).toBe(true);
    expect(
      matchesPinnedInventory(
        [{ ...files[0], sha256: "0".repeat(64) }, ...files.slice(1)],
        files,
      ),
    ).toBe(false);
    expect(matchesPinnedInventory([files[1], ...files.slice(1)], files)).toBe(
      false,
    );
  },
);

it("blocks unsupported targets before probing drivers and refuses unexpected native siblings", async () => {
  const root = await realpath(await temp());
  const opts = { engine: "ideogram" as const, runtimeDir: root };
  await expect(
    prepareNativeInferenceLaunch({ ...opts, backend: "rocm" }),
  ).rejects.toThrow();
  await expect(
    prepareNativeInferenceLaunch({
      ...opts,
      backend: "cuda",
      executable: join(root, "other.exe"),
    }),
  ).rejects.toThrow();
  expect(await readdir(root)).toEqual([]);
  await writeFile(join(root, "extra.dll"), "unexpected");
  expect(await checkInstalledEntries(root, [], [])).toBe(false);
  expect(() =>
    nativeInferencePlan({
      ...opts,
      platform: "win32",
      arch: "arm64",
      backend: "cuda",
    }),
  ).toThrow();
});

it("lists one shared encoder, protects only the selected weights and detects active downloads", async () => {
  const root = await realpath(await temp());
  const base = join(root, "models", "inpainting");
  const directory = ideogramWeightsDirectory(base);
  await mkdir(directory, { recursive: true });
  const { q8, q4, vae, text } = ideogramModelAssets;
  expect(text).toBe(qwenImageModelAssets.text);
  for (const asset of [q8, q4, vae])
    await put(directory, basename(asset.file), "weight");
  await put(base, join("qwen-image-2.1", text.file), "shared");
  async function list(model: string) {
    const index = new ModelFileIndex([]);
    await addInpaintingModels(index, join(root, "models"), {
      inpainting: { model },
    } as AppSettings);
    const items = index.entries.map((entry) => entry.item);
    expect(index.incomplete).toBe(false);
    expect(items).toHaveLength(4);
    expect(
      inventory.parse({ items, incomplete: false, busy: false }).items,
    ).toEqual(items);
    return items;
  }
  expect(isIdeogramModel("guide")).toBe(false);
  expect(isIdeogramModel("qwen-image-2.1")).toBe(false);
  for (const model of IDEOGRAM_MODELS) {
    expect(isIdeogramModel(model)).toBe(true);
    const selected = ideogramModelAssets[ideogramVariant(model)];
    const files = await list(model);
    const names = files.filter((f) => f.selected).map((f) => basename(f.path));
    expect(names.sort()).toEqual(
      [text.file, selected.file, basename(vae.file)].sort(),
    );
    expect(
      files.filter((f) => f.role === "eraseSharedInstructions"),
    ).toHaveLength(1);
  }
  expect(
    (await list("qwen-image-2.1"))
      .filter((f) => f.selected)
      .map((f) => basename(f.path)),
  ).toEqual([text.file]);
  await put(directory, q8.file + ".part", "partial");
  const unselected = await list("flux-klein");
  expect(unselected.every((f) => !f.selected)).toBe(true);
  const weights = unselected.filter((f) => f.role === "eraseLettering");
  expect(weights).toHaveLength(2);
  expect(weights.find((f) => basename(f.path) === q4.file)?.name).toBe(
    "Ideogram 4.6 Dev · Q4(12GB) / Q4(8GB)",
  );
  expect(weights.find((f) => basename(f.path) === q8.file)).toMatchObject({
    name: "Ideogram 4.6 Dev · Q8(16GB)",
    protection: "download",
  });
});
