import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  resolveDefaultAppSettings,
  parseStoredAppSettings,
} from "../src/main/appSettings";
import { getAppSettings, saveAppSettings } from "../src/main/settingsStore";
import {
  exportPortableSettings,
  importPortableSettings,
} from "../src/main/environmentBackup/settings";
import { AppSettingsSchema } from "../src/shared/ipcSettingsSchemas";
import {
  inpaintCreatedSoundEffectBlocks,
  openReviewedSoundEffectInpainting,
  type SoundEffectInpaintingDependencies,
} from "../src/main/jobs/soundEffectTargetedInpainting";
import { produceMcpImageEdit } from "../src/main/mcp/mcpImageEditExecution";
import {
  makeContext,
  makeChapter,
  makePage,
} from "./inpaintingSelectionJobFixtures";
import { paths, temp } from "./fixtures/environmentBackup";

vi.mock("electron", () => ({
  app: { isPackaged: false },
  nativeImage: {},
  safeStorage: {},
}));
// Portable settings run the normal hardware discovery. Keep its host commands offline.
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: (_file: string, ...args: unknown[]) => {
    const done = args.at(-1) as (
      error: null,
      stdout: string,
      stderr: string,
    ) => void;
    queueMicrotask(() => done(null, "", ""));
    return {};
  },
}));

beforeEach(async () => {
  vi.stubEnv("MANGA_TRANSLATOR_LOG_PATH", paths(await temp()).logFile);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

it("requires an explicit boolean for the Q4 option in new, legacy and imported settings", async () => {
  const defaults = resolveDefaultAppSettings({});
  expect(defaults.inpainting?.ideogramQ4LowMemory).toBe(false);
  expect(
    parseStoredAppSettings(
      '{"inpainting":{"model":"ideogram-4.6-q4"}}',
      defaults,
    ).inpainting?.ideogramQ4LowMemory,
  ).toBe(false);
  const legacy = { ...defaults, inpainting: { model: "ideogram-4.6-q4" } };
  expect(AppSettingsSchema.parse(legacy).inpainting).toEqual(legacy.inpainting);
  expect(
    AppSettingsSchema.safeParse({
      ...defaults,
      inpainting: { ...legacy.inpainting, unknownKey: false },
    }).success,
  ).toBe(false);
  for (const value of ["true", 1, null, {}]) {
    const invalid = { ...defaults, inpainting: { ideogramQ4LowMemory: value } };
    expect(AppSettingsSchema.safeParse(invalid).success).toBe(false);
    expect(
      parseStoredAppSettings(JSON.stringify(invalid), defaults).inpainting
        ?.ideogramQ4LowMemory,
    ).toBe(false);
    await expect(
      importPortableSettings(invalid, paths(await temp())),
    ).rejects.toThrow();
  }
});

it("keeps the lettering model independent across legacy settings, saves, restarts and backups", async () => {
  const source = paths(await temp());
  const target = paths(await temp());
  const q4 = { model: "ideogram-4.6-q4", q4LowMemory: false } as const;
  const low = { ...q4, q4LowMemory: true };
  const q8 = { model: "ideogram-4.6-q8", q4LowMemory: false } as const;
  const defaults = resolveDefaultAppSettings({});
  expect(defaults.ideogramLettering).toEqual(q4);
  for (const erase of [low, q8, q4]) {
    const inpainting = {
      model: erase.model,
      ideogramQ4LowMemory: erase.q4LowMemory,
    };
    expect(
      parseStoredAppSettings(JSON.stringify({ inpainting }), defaults)
        .ideogramLettering,
    ).toEqual(q4);
    for (const ideogramLettering of [q8, low, q4]) {
      const next = { ...defaults, inpainting, ideogramLettering };
      expect(AppSettingsSchema.parse(next).ideogramLettering).toEqual(
        ideogramLettering,
      );
      await saveAppSettings(next, source, {});
      const saved = await getAppSettings(source, {});
      expect(saved).toMatchObject({ inpainting, ideogramLettering });
      await importPortableSettings(
        await exportPortableSettings(source),
        target,
      );
      expect(await getAppSettings(target, {})).toMatchObject({
        inpainting,
        ideogramLettering,
      });
    }
  }
});

it("rejects incompatible or foreign lettering presets without changing the eraser", () => {
  const defaults = resolveDefaultAppSettings({});
  const inpainting = { model: "ideogram-4.6-q4", ideogramQ4LowMemory: true };
  for (const ideogramLettering of [
    { model: "ideogram-4.6-q8", q4LowMemory: true },
    { model: "ideogram-4.6-q4", q4LowMemory: "true" },
    { model: "ideogram-4.6-q4", q4LowMemory: false, unexpected: 1 },
    { model: "qwen-image-2.1", q4LowMemory: true },
    { model: "guide", q4LowMemory: false },
    null,
  ]) {
    const next = { ...defaults, inpainting, ideogramLettering };
    expect(AppSettingsSchema.safeParse(next).success).toBe(false);
    const restored = parseStoredAppSettings(JSON.stringify(next), defaults);
    expect(restored.inpainting).toMatchObject(inpainting);
    expect(restored.ideogramLettering?.q4LowMemory).toBe(false);
    expect(restored.ideogramLettering?.model).toBe(
      ideogramLettering?.model === "ideogram-4.6-q8"
        ? "ideogram-4.6-q8"
        : "ideogram-4.6-q4",
    );
  }
});

it("round-trips the opt-in through save, model switches, portable backups and disable", async () => {
  const source = paths(await temp());
  const target = paths(await temp());
  let current = await getAppSettings(source, {});
  current.inpainting = { ...current.inpainting, ideogramQ4LowMemory: true };
  for (const model of [
    "ideogram-4.6-q4",
    "ideogram-4.6-q8",
    "qwen-image-2.1",
    "ideogram-4.6-q4",
  ] as const) {
    await saveAppSettings(
      { ...current, inpainting: { ...current.inpainting, model } },
      source,
      {},
    );
    current = await getAppSettings(source, {});
    expect(current.inpainting).toMatchObject({
      model,
      ideogramQ4LowMemory: true,
    });
  }
  const backup = await exportPortableSettings(source);
  await importPortableSettings(backup, target);
  const restored = await getAppSettings(target, {});
  expect(restored.inpainting).toMatchObject({
    model: "ideogram-4.6-q4",
    ideogramQ4LowMemory: true,
  });
  await saveAppSettings(
    {
      ...restored,
      inpainting: { ...restored.inpainting, ideogramQ4LowMemory: false },
    },
    target,
    {},
  );
  expect(
    (await getAppSettings(target, {})).inpainting?.ideogramQ4LowMemory,
  ).toBe(false);
});

it.each(["qwen-image-2.1", "ideogram-4.6-q4"] as const)(
  "prepares layout before %s once for a whole review and never carries masks across pages",
  async (model) => {
    const pages = Array.from({ length: 12 }, (_, i) =>
      makePage(String(i), i + ".png"),
    );
    const pathsForTest = paths(await temp());
    const sequence: string[] = [];
    const release = vi.fn(async () => {
      sequence.push("release");
    });
    const dispose = vi.fn(async () => {
      sequence.push("dispose");
    });
    const preparePages = vi.fn(async () => {
      sequence.push("prepare");
    });
    const engine = { model };
    const masks: (Uint8Array | undefined)[] = [];
    let wait: Parameters<
      SoundEffectInpaintingDependencies["acquireEngine"]
    >[0]["onProgress"];
    const signal = new AbortController().signal;
    const decode = vi.fn();
    const report = vi.fn();
    const progress = vi.fn();
    const deps: SoundEffectInpaintingDependencies = {
      getAppPaths: () => pathsForTest,
      getAppSettings: vi.fn(async () => ({
        ...resolveDefaultAppSettings({}),
        inpainting: { model },
      })),
      acquireEngine: vi.fn(async ({ onProgress }) => {
        sequence.push("load");
        wait = onProgress;
        return { engine, release } as never;
      }),
      createBubbleLayoutRunner: () => ({
        preparePages,
        dispose,
        runPage: async () => ({ patches: [] }),
      }),
      inpaintPage: async (page, options) => {
        sequence.push(page.id);
        expect(options?.inpaintingEngine).toBe(engine);
        expect(options?.preserveExistingInpainting).toBe(true);
        expect(options?.blockIds).toEqual([page.blocks[0].id]);
        masks.push(options?.protectedMask);
        for (const gpuStatus of ["memory", "ready"] as const)
          wait?.({ progressMode: "log-only", progressText: "", gpuStatus });
        if (page.id === "4") throw new Error("one page failed");
        return { page, blocksErased: 1, erasedBlockIds: [page.blocks[0].id] };
      },
      openChapter: vi.fn(),
      updatePages: vi.fn(),
    };
    const session = await openReviewedSoundEffectInpainting(
      pages,
      decode,
      signal,
      report,
      deps,
    );
    const protect = new Uint8Array(10000);
    protect[100] = 1;
    for (const page of pages) {
      const options =
        page === pages[0]
          ? { protectedMask: protect, onGpuWait: progress }
          : {};
      const out = await session.inpaint(
        page,
        [page.blocks[0].id],
        decode,
        signal,
        options,
      );
      if (page.id === "4") expect(out.warnings[0]).toContain("one page failed");
      else expect(out.erasedBlockIds).toEqual([page.blocks[0].id]);
    }
    expect(masks[0]).toBe(protect);
    expect(masks.slice(1).every((mask) => mask === undefined)).toBe(true);
    expect(preparePages).toHaveBeenCalledExactlyOnceWith(pages, signal);
    expect(deps.getAppSettings).toHaveBeenCalledOnce();
    expect(deps.acquireEngine).toHaveBeenCalledOnce();
    expect(deps.updatePages).not.toHaveBeenCalled();
    expect(progress).toHaveBeenCalledTimes(model === "ideogram-4.6-q4" ? 2 : 0);
    expect(report).toHaveBeenCalledTimes(model === "ideogram-4.6-q4" ? 22 : 0);
    await session.release();
    await session.release();
    expect(sequence).toEqual([
      "prepare",
      "load",
      ...pages.map((page) => page.id),
      "release",
      "dispose",
    ]);
    await expect(
      session.inpaint(pages[0], [], decode, signal, {}),
    ).rejects.toThrow("종료");
  },
);

it("skips repeated model setup on failure and releases layout during cancellation", async () => {
  const page = makePage("p", "p.png");
  const root = paths(await temp());
  const controller = new AbortController();
  const { signal } = controller;
  const decode = vi.fn();
  const dispose = vi.fn();
  const acquireEngine = vi.fn(async () => {
    throw new Error("no GPU");
  });
  const session = await openReviewedSoundEffectInpainting(
    [page],
    decode,
    signal,
    undefined,
    {
      getAppPaths: () => root,
      getAppSettings: async () => ({
        ...resolveDefaultAppSettings({}),
        inpainting: { model: "qwen-image-2.1" },
      }),
      createBubbleLayoutRunner: () => ({ dispose, runPage: vi.fn() }),
      acquireEngine,
      inpaintPage: vi.fn(),
      openChapter: vi.fn(),
      updatePages: vi.fn(),
    },
  );
  for (let i = 0; i < 2; i++) {
    const result = await session.inpaint(
      page,
      [page.blocks[0].id],
      decode,
      signal,
      {},
    );
    expect(result.warnings[0]).toContain("no GPU");
  }
  controller.abort();
  await expect(
    session.inpaint(page, [], decode, signal, {}),
  ).rejects.toMatchObject({ name: "AbortError" });
  await session.release();
  expect(acquireEngine).toHaveBeenCalledOnce();
  expect(dispose).toHaveBeenCalledOnce();
});

it("forwards Q4 paging for sound effects and approved MCP strokes without fallback on failure", async () => {
  const appPaths = paths(await temp());
  const page = makePage("page", "page.png");
  const chapter = makeChapter("chapter", "work", [page]);
  const preference = {
    model: "ideogram-4.6-q4" as const,
    ideogramQ4LowMemory: true,
  };
  const getSettings = async () => ({
    ...resolveDefaultAppSettings({}),
    inpainting: preference,
  });
  const acquireEngine = vi.fn(async () => {
    throw new Error("GPU unavailable");
  });
  const signal = new AbortController().signal;
  const result = await inpaintCreatedSoundEffectBlocks(
    chapter.id,
    [{ pageId: page.id, blockIds: [page.blocks[0].id] }],
    vi.fn(),
    signal,
    {
      getAppPaths: () => appPaths,
      getAppSettings: getSettings,
      acquireEngine,
      openChapter: async () => chapter,
      inpaintPage: vi.fn(),
      updatePages: vi.fn(),
      createBubbleLayoutRunner: () => ({ runPage: vi.fn() }),
    },
  );
  expect(result.warnings[0]).toContain("GPU unavailable");
  expect(acquireEngine).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining(preference),
  );
  acquireEngine.mockClear();
  const app = { ...makeContext(vi.fn()), appPaths };
  await expect(
    produceMcpImageEdit(
      app,
      page,
      {
        kind: "erase-mask",
        strokes: [{ points: [{ x: 5, y: 5 }], radiusPx: 4 }],
        protectedAreas: [],
        allowAssetDownloads: true,
        expectedEngine: preference.model,
      },
      {} as Parameters<typeof produceMcpImageEdit>[3],
      vi.fn(),
      signal,
      { getSettings, acquireEngine },
      vi.fn(),
    ),
  ).rejects.toThrow("GPU unavailable");
  expect(acquireEngine).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining(preference),
  );
});
