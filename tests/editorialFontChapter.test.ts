import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppPaths } from "../src/main/appPaths";
import type { FontChapterC18Page } from "../src/main/pipeline/fontChapterC18Types";
import { fontChapterItemIdentity } from "../src/main/pipeline/fontChapterC18Input";
import { createTranslationChapterFontPort } from "../src/main/pipeline/editorialFontChapter";
import {
  EditorialDeviceError,
  prepareEditorialFontRuntime,
  resolveEditorialFontRuntime,
} from "../src/main/pipeline/editorialFontRuntime";
import * as fontAssets from "../src/main/pipeline/fontChapterAssetInstaller";
import {
  makeBlock,
  makeItem,
  makePage,
} from "./helpers/automaticFontMatchingV2Fixtures";
import { makeChapter } from "./helpers/workspacePointerFixtures";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn,
}));
const native =
  await vi.importActual<typeof import("node:child_process")>(
    "node:child_process",
  );
const existing = { prepare: vi.fn() };
const workerScript = `
const { createInterface } = require("node:readline");
const { deepStrictEqual } = require("node:assert");
const input = createInterface({input: process.stdin});
const observed = [];
input.on("line", (line) => {
  const req = JSON.parse(line);
  if (req.type === "shutdown") return input.close();
  let result = JSON.parse(process.argv[1]);
  try {
    const pages = JSON.parse(process.argv[2]);
    if (req.type === "probe") {
      if (result.cacheHit) observed.push(...req.pages);
      console.log(JSON.stringify({ok: true, hit: Boolean(result.cacheHit), id: req.id}));
      return;
    }
    if (req.type === "observe") {
      if (result.cacheHit) throw Error("Analyzed an already cached chapter.");
      deepStrictEqual(req.pages.length, 1);
      observed.push(req.pages[0]);
      if (result.exitOnPage === req.pages[0].id) process.exit(result.exitCode);
      if (result.failOnPage === req.pages[0].id) {
        console.log(JSON.stringify({ok: false, error: "page read failed", id: req.id}));
        return;
      }
      console.log(JSON.stringify({ok: true, id: req.id}));
      return;
    }
    deepStrictEqual(req.type, "choose");
    if (pages) deepStrictEqual(observed, pages);
    else if (result.ok && result.choices?.length) {
      for (const choice of result.choices)
        if (!observed.some(page => page.id === choice.page)) throw Error("Unread page");
    }
    const scope = JSON.parse(process.argv[3]);
    if (scope) deepStrictEqual([req.workId ?? null, req.chapterId ?? null], scope);
    if (result.referencePages) {
      deepStrictEqual(req.preceding, undefined);
      deepStrictEqual(req.reference.pages.map(p => p.id), result.referencePages);
      deepStrictEqual(req.targets, observed.map(({id,imagePath}) => ({id,imagePath})));
    }
    if (result.priorPrint) {
      deepStrictEqual(req.preceding, result.priorPrint);
      deepStrictEqual(req.reference, undefined);
    }
    if (result.noEarlierPrint) {
      deepStrictEqual(req.preceding, undefined);
      deepStrictEqual(req.reference, undefined);
      deepStrictEqual(req.targets, undefined);
    }
  } catch (error) {
    result = {ok: false, error: error.message};
  }
  console.log(JSON.stringify({...result, id: req.id}));
});
`;

const paths = {
  isPackaged: false,
  repoRoot: resolve("."),
  resourcesDir: resolve("tests/fixtures/no-editorial-edition"),
  dataRoot: resolve("tests/fixtures/no-editorial-edition"),
} as AppPaths;
const ordinary = makeItem(undefined, 1);
const entry: FontChapterC18Page = {
  page: makePage(),
  items: [ordinary],
  pageOptions: {
    sourceLanguage: "ja",
    targetLanguage: "ko",
    autoFontMatching: true,
  } as FontChapterC18Page["pageOptions"],
};
const signal = new AbortController().signal;
const choice = {
  page: entry.page.id,
  id: fontChapterItemIdentity(ordinary),
  font: "jua",
  weight: 400,
};
function respond(result: object, expectedPages?: unknown, scope?: unknown) {
  spawn.mockImplementation(() =>
    native.spawn(
      process.execPath,
      [
        "-e",
        workerScript,
        JSON.stringify(result),
        JSON.stringify(expectedPages ?? null),
        JSON.stringify(scope ?? null),
      ],
      { stdio: "pipe", windowsHide: true },
    ),
  );
}

async function checkInstalledChoices(appPaths: AppPaths) {
  const reader = createTranslationChapterFontPort(appPaths, existing);
  for (const runtimeVersion of [
    "editorial-reletter-v9",
    "editorial-archived-print-v1",
  ]) {
    respond({ ok: true, choices: [{ ...choice, runtimeVersion }] });
    const chosen = await reader.prepare([entry], signal);
    expect(chosen?.(entry.page.id, ordinary)?.runtimeVersion).toBe(
      runtimeVersion,
    );
  }
  expect(existing.prepare).not.toHaveBeenCalled();
}

async function checkEarlierTypesetting(appPaths: AppPaths) {
  const prior = {
    ...entry.page,
    id: "prior-page",
    typesettingMethod: "codex" as const,
    blocks: [makeBlock({ fontFamily: "jua" })],
  };
  const earlier = vi.fn().mockResolvedValue([
    {
      ...makeChapter(prior),
      workId: "work",
      id: "prior",
      pages: [prior, { ...prior, id: "second" }],
    },
  ]);
  const scoped = {
    ...entry,
    pageOptions: {
      ...entry.pageOptions,
      fontMatchingWorkId: "work",
      fontMatchingChapterId: "later",
    },
  };
  const reader = createTranslationChapterFontPort(appPaths, existing, earlier);
  for (const runtimeVersion of [
    "editorial-rehearsed-types-v1",
    "editorial-series-palette-v1",
  ]) {
    respond({
      ok: true,
      cacheHit: runtimeVersion === "editorial-series-palette-v1",
      referencePages: ["prior-page", "second"],
      choices: [{ ...choice, runtimeVersion }],
    });
    const informed = await reader.prepare([scoped], signal);
    expect(informed?.(entry.page.id, ordinary)?.runtimeVersion).toBe(
      runtimeVersion,
    );
  }
  expect(earlier).toHaveBeenCalledWith("work", "later");
  earlier.mockResolvedValueOnce([
    {
      ...makeChapter(prior),
      workId: "work",
      id: "prior",
      pages: [{ ...prior, typesettingMethod: undefined }],
    },
  ]);
  respond({
    ok: true,
    cacheHit: true,
    priorPrint: {
      workId: "work",
      chapterId: "prior",
      pages: [{ id: prior.id, imagePath: prior.imagePath }],
      blockCount: 1,
    },
    choices: [choice],
  });
  const automatic = await reader.prepare([scoped], signal);
  expect(automatic?.(entry.page.id, ordinary)?.fontId).toBe(choice.font);
  const sameWork = { ...makeChapter(prior), workId: "work" };
  for (const unrelated of [
    [],
    [{ ...sameWork, workId: "another-work" }],
    [{ ...sameWork, id: "later" }],
  ]) {
    earlier.mockResolvedValueOnce(unrelated);
    respond({
      ok: true,
      cacheHit: true,
      noEarlierPrint: true,
      choices: [choice],
    });
    const result = await reader.prepare([scoped], signal);
    expect(result?.(entry.page.id, ordinary)?.fontId).toBe(choice.font);
  }
  earlier.mockRejectedValueOnce(new Error("Earlier chapter unavailable"));
  respond({ ok: true, choices: [choice] });
  const independent = await reader.prepare([scoped], signal);
  expect(independent?.(entry.page.id, ordinary)?.fontId).toBe(choice.font);
}

describe("ordinary translation chapter font selection", () => {
  beforeEach(() => {
    vi.stubEnv("MGT_EDITORIAL_FONT_PYTHON", resolve("python"));
    vi.stubEnv("MGT_EDITORIAL_FONT_ASSETS", resolve("assets"));
    vi.stubEnv("MANGA_TRANSLATOR_FONT_MATCHING_BACKEND", undefined);
    vi.clearAllMocks();
    existing.prepare.mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("recognizes signed and unsigned native access violations only", () => {
    for (const code of [0xc0000005, -1073741819]) {
      const error = EditorialDeviceError.fromExit(code, "worker detail");
      expect(error).toBeInstanceOf(EditorialDeviceError);
      expect(error.message).toContain(`(${code}): worker detail`);
    }
    for (const code of [null, 0, 1, 5, 0xc0000006]) {
      expect(
        EditorialDeviceError.fromExit(code, "0xC0000005"),
      ).not.toBeInstanceOf(EditorialDeviceError);
    }
  });

  describe("installed chapter device recovery", () => {
    let appPaths: AppPaths;
    beforeEach(() => {
      const resourcesDir = mkdtempSync(join(tmpdir(), "editorial-device-"));
      const model = join(resourcesDir, "font-editorial", "v9-r2");
      mkdirSync(join(model, "model"), { recursive: true });
      writeFileSync(join(model, "edition.json"), "{}");
      writeFileSync(join(model, "model", "reletter-manifest.json"), "{}");
      appPaths = {
        ...paths,
        resourcesDir,
        dataRoot: resourcesDir,
        isPackaged: true,
      };
    });
    afterEach(() =>
      rmSync(appPaths.resourcesDir, { recursive: true, force: true }),
    );

    it.each([
      ["cpu", "cpu"],
      [" WASM ", "cpu"],
      ["dml", "auto"],
      ["webgpu", "auto"],
      ["unknown", "auto"],
    ])(
      "honors %s for installed Windows while preserving experiment overrides",
      (backend, device) => {
        vi.stubEnv("MANGA_TRANSLATOR_FONT_MATCHING_BACKEND", backend);
        vi.stubEnv("MGT_EDITORIAL_FONT_VISION_DEVICE", "directml");
        const win = { platform: "win32", arch: "x64" } as const;
        expect(
          resolveEditorialFontRuntime(appPaths, win)?.env
            .MGT_EDITORIAL_FONT_VISION_DEVICE,
        ).toBe(device);
        expect(
          resolveEditorialFontRuntime(paths, win)?.env
            .MGT_EDITORIAL_FONT_VISION_DEVICE,
        ).toBe("directml");
      },
    );

    const windows = it.runIf(
      process.platform === "win32" && process.arch === "x64",
    );
    const exit = (code: number, page = entry.page.id) =>
      respond({ exitOnPage: page, exitCode: code });
    const devices = () =>
      spawn.mock.calls.map(
        (call) => call[2].env.MGT_EDITORIAL_FONT_VISION_DEVICE,
      );

    windows(
      "replays the complete chapter after a native exit and confines CPU recovery to this job",
      async () => {
        const next = { ...entry, page: { ...entry.page, id: "second" } };
        const recovered = vi.fn(async () => {
          expect(spawn.mock.results[0].value.exitCode).toBe(0xc0000005);
        });
        const job = createTranslationChapterFontPort(
          appPaths,
          existing,
          undefined,
          recovered,
        );
        const other = createTranslationChapterFontPort(appPaths, existing);
        exit(-1073741819, next.page.id);
        const crash = spawn.getMockImplementation();
        if (!crash) throw new Error("Missing worker");
        spawn.mockImplementationOnce(crash);
        const original = { ...choice, runtimeVersion: "editorial-reletter-v9" };
        respond({
          ok: true,
          choices: [original, { ...original, page: next.page.id }],
        });
        const result = await job.prepare([entry, next], signal);
        for (const page of [entry.page, next.page]) {
          expect(result?.(page.id, ordinary)).toMatchObject({
            fontId: original.font,
            fontWeight: original.weight,
            runtimeVersion: original.runtimeVersion,
          });
        }
        respond({ ok: true, choices: [original] });
        await job.prepare([entry], signal);
        await other.prepare([entry], signal);
        expect(recovered).toHaveBeenCalledOnce();
        expect(existing.prepare).not.toHaveBeenCalled();
        expect(devices()).toEqual(["auto", "cpu", "cpu", "auto"]);
      },
    );

    windows.each([0, 1, 0xffff7003, 0xc0000005])(
      "does not loop on repeated exit %i",
      async (code) => {
        exit(code);
        const recovered = vi.fn(async () => undefined);
        const job = createTranslationChapterFontPort(
          appPaths,
          existing,
          undefined,
          recovered,
        );
        const classic = vi.fn();
        existing.prepare.mockResolvedValueOnce(classic);
        expect(await job.prepare([entry], signal)).toBe(classic);
        expect(existing.prepare).toHaveBeenCalledOnce();
        expect(recovered).toHaveBeenCalledTimes(code === 0xc0000005 ? 1 : 0);
        expect(devices()).toEqual(
          code === 0xc0000005 ? ["auto", "cpu"] : ["auto"],
        );
      },
    );

    windows(
      "reuses a previously prepared mixed chapter if both native attempts exit",
      async () => {
        const incomplete = {
          ...ordinary,
          id: 2,
          textRole: "sound" as const,
          bbox: { ...ordinary.bbox, w: 0 },
        };
        const mixed = { ...entry, items: [ordinary, incomplete] };
        const classic = vi.fn();
        existing.prepare.mockResolvedValueOnce(classic);
        exit(0xc0000005);
        const job = createTranslationChapterFontPort(appPaths, existing);
        expect(await job.prepare([mixed], signal)).toBe(classic);
        expect(existing.prepare).toHaveBeenCalledOnce();
        expect(devices()).toEqual(["auto", "cpu"]);
      },
    );

    windows.each(["cpu", "wasm"])(
      "does not retry an already portable %s run",
      async (backend) => {
        vi.stubEnv("MANGA_TRANSLATOR_FONT_MATCHING_BACKEND", backend);
        exit(0xc0000005);
        const recovered = vi.fn(async () => undefined);
        const job = createTranslationChapterFontPort(
          appPaths,
          existing,
          undefined,
          recovered,
        );
        await job.prepare([entry], signal);
        expect(recovered).not.toHaveBeenCalled();
        expect(devices()).toEqual(["cpu"]);
      },
    );

    windows(
      "honors cancellation during cleanup before a CPU retry",
      async () => {
        const controller = new AbortController();
        respond({ ok: false, retryOnCpu: true });
        const job = createTranslationChapterFontPort(
          appPaths,
          existing,
          undefined,
          async () => controller.abort(),
        );
        await expect(
          job.prepare([entry], controller.signal),
        ).rejects.toMatchObject({ name: "AbortError" });
        expect(existing.prepare).not.toHaveBeenCalled();
        expect(devices()).toEqual(["auto"]);
      },
    );
  });

  it("prepares the release only for eligible pages and forwards installation progress and errors", async () => {
    const local = resolveEditorialFontRuntime(paths);
    if (!local) throw new Error("Missing development fixture");
    const runtime = { ...local, needsRemoteAssets: true };
    const progress = vi.fn();
    const page = {
      ...entry,
      pageOptions: { ...entry.pageOptions, onProgress: progress },
    };
    const install = vi
      .spyOn(fontAssets, "installFontChapterAssets")
      .mockImplementation(async (request) => {
        request.onProgress?.({ progressText: "loading" });
        return "verified-model-root";
      });
    try {
      expect(
        await prepareEditorialFontRuntime(
          runtime,
          paths,
          [],
          undefined,
          signal,
        ),
      ).toBe(runtime);
      expect(install).not.toHaveBeenCalled();
      for (const entries of [[page], [entry], []]) {
        const ready = await prepareEditorialFontRuntime(
          runtime,
          paths,
          entries,
          page.page,
          signal,
        );
        expect(ready.args.at(-1)).toBe("verified-model-root");
      }
      expect(progress).toHaveBeenCalledExactlyOnceWith({
        phase: "font_matching_downloading",
        progressText: "loading",
      });
      expect(install).toHaveBeenCalledWith(
        expect.objectContaining({
          signal,
          url: expect.stringContaining("/font-editorial-r31-20261206-r1/"),
        }),
      );
      install.mockRejectedValueOnce(new Error("download interrupted"));
      await expect(
        prepareEditorialFontRuntime(runtime, paths, [page], page.page, signal),
      ).rejects.toThrow("download interrupted");
    } finally {
      install.mockRestore();
    }
  });

  it("opens explicit development overrides only with absolute asset and executable paths", () => {
    expect(
      createTranslationChapterFontPort(
        { ...paths, isPackaged: true },
        existing,
      ),
    ).toBe(existing);
    vi.stubEnv("MGT_EDITORIAL_FONT_ASSETS", "relative");
    expect(() => createTranslationChapterFontPort(paths, existing)).toThrow(
      "absolute",
    );
    vi.stubEnv("MGT_EDITORIAL_FONT_ASSETS", "");
    expect(createTranslationChapterFontPort(paths, existing)).toBe(existing);
  });

  it.each([true, false])(
    "uses a staged edition during a normal startup (packaged=%s)",
    async (isPackaged) => {
      const root = mkdtempSync(join(tmpdir(), "font-edition-"));
      try {
        const resourcesDir = join(root, "resources");
        const appPaths = {
          ...paths,
          repoRoot: root,
          resourcesDir,
          dataRoot: join(root, "data"),
          isPackaged,
        };
        const override = isPackaged ? "ignored" : undefined;
        vi.stubEnv("MGT_EDITORIAL_FONT_PYTHON", override);
        vi.stubEnv("MGT_EDITORIAL_FONT_ASSETS", override);
        vi.stubEnv("MGT_EDITORIAL_FONT_REPRESENTATIVES", "1");
        expect(createTranslationChapterFontPort(appPaths, existing)).toBe(
          existing,
        );
        const model = join(
          isPackaged ? resourcesDir : join(root, "models"),
          "font-editorial",
          "v9-r2",
        );
        mkdirSync(model, { recursive: true });
        writeFileSync(join(model, "edition.json"), "{}");
        expect(
          resolveEditorialFontRuntime(appPaths, {
            platform: "win32",
            arch: "x64",
          }),
        ).toMatchObject({ needsRemoteAssets: isPackaged });
        mkdirSync(join(model, "model"), { recursive: true });
        writeFileSync(join(model, "model", "reletter-manifest.json"), "{}");
        expect(
          resolveEditorialFontRuntime(appPaths, {
            platform: "win32",
            arch: "x64",
          }),
        ).toMatchObject({ needsRemoteAssets: false });
        const runtime = resolveEditorialFontRuntime(appPaths);
        if (process.platform === "darwin" && process.arch === "arm64") {
          expect(Boolean(runtime)).toBe(isPackaged);
          return;
        }
        if (process.platform !== "win32" || process.arch !== "x64") {
          expect(runtime).toBeUndefined();
          return;
        }
        expect(runtime?.python).toContain(join(model, "python"));
        expect(runtime?.args).toContain(
          isPackaged
            ? join(resourcesDir, "font-editorial-worker")
            : join(root, "scripts", "font-editorial"),
        );
        expect(runtime?.args).toContain(
          join(appPaths.dataRoot, "cache", "font-editorial"),
        );
        expect(runtime?.env.MGT_EDITORIAL_FONT_VISION_DEVICE).toBe("auto");
        expect(runtime?.env).not.toHaveProperty(
          "MGT_EDITORIAL_FONT_REPRESENTATIVES",
        );
        await checkInstalledChoices(appPaths);
        await checkEarlierTypesetting(appPaths);
        respond({ ok: false, retryOnCpu: true, error: "device removed" });
        const failedDevice = spawn.getMockImplementation();
        if (!failedDevice)
          throw new Error("Missing simulated DirectML worker.");
        respond({
          ok: true,
          choices: [{ ...choice, runtimeVersion: "editorial-reletter-v9" }],
        });
        spawn.mockImplementationOnce(failedDevice);
        vi.stubEnv("MANGA_TRANSLATOR_FONT_MATCHING_THREADS", "1");
        const restored = await createTranslationChapterFontPort(
          appPaths,
          existing,
        ).prepare([entry], signal);
        expect(restored?.(entry.page.id, ordinary)?.runtimeVersion).toBe(
          "editorial-reletter-v9",
        );
        expect(
          spawn.mock.calls.at(-2)?.[2].env.MGT_EDITORIAL_FONT_VISION_DEVICE,
        ).toBe("auto");
        expect(
          spawn.mock.calls.at(-1)?.[2].env.MGT_EDITORIAL_FONT_VISION_DEVICE,
        ).toBe("cpu");
        for (const call of spawn.mock.calls.slice(-2)) {
          expect(call[2].env.MGT_EDITORIAL_FONT_ENCODER_THREADS).toBe("1");
          expect(call[2].env.MGT_EDITORIAL_FONT_PROCESSORS).toBeUndefined();
        }
        expect(existing.prepare).not.toHaveBeenCalled();
        const classic = vi.fn();
        existing.prepare.mockResolvedValue(classic);
        respond({ ok: false, error: "unavailable device" });
        const fallback = await createTranslationChapterFontPort(
          appPaths,
          existing,
        ).prepare([entry], signal);
        expect(fallback).toBe(classic);
        expect(existing.prepare).toHaveBeenCalledWith([entry], signal);
      } finally {
        rmSync(root, { force: true, recursive: true });
      }
    },
  );

  it.each([true, false])(
    "uses the app's isolated Apple Silicon interpreter (packaged=%s)",
    (isPackaged) => {
      const repoRoot = mkdtempSync(join(tmpdir(), "font-macos-"));
      try {
        const resourcesDir = join(repoRoot, "Resources");
        const appPaths = { ...paths, isPackaged, repoRoot, resourcesDir };
        vi.stubEnv("MGT_EDITORIAL_FONT_PYTHON", undefined);
        vi.stubEnv("MGT_EDITORIAL_FONT_ASSETS", undefined);
        vi.stubEnv("MGT_MAC_RUNTIME_ROOT", undefined);
        const apple = { platform: "darwin", arch: "arm64" } as const;
        expect(resolveEditorialFontRuntime(appPaths, apple)).toBeUndefined();
        const edition = isPackaged
          ? join(resourcesDir, "font-editorial", "v9-r2")
          : join(repoRoot, "models", "font-editorial", "v9-r2-macos-arm64");
        mkdirSync(edition, { recursive: true });
        writeFileSync(join(edition, "edition.json"), "{}");
        const runtime = resolveEditorialFontRuntime(appPaths, apple);
        expect(runtime?.python).toBe(
          join(
            isPackaged ? resourcesDir : join(repoRoot, ".tmp", "mac-runtime"),
            "tools",
            "python",
            "bin",
            "python3",
          ),
        );
        expect(runtime?.args).toContain("-S");
        expect(runtime?.args).toContain(
          isPackaged ? join(resourcesDir, "f9") : join(edition, "site"),
        );
        expect(runtime?.env.MGT_EDITORIAL_FONT_VISION_DEVICE).toBe("cpu");
        expect(
          resolveEditorialFontRuntime(appPaths, {
            platform: "darwin",
            arch: "x64",
          }),
        ).toBeUndefined();
      } finally {
        rmSync(repoRoot, { recursive: true, force: true });
      }
    },
  );

  it.each([
    "editorial-print-v2",
    "editorial-sequence-v3",
    "editorial-vision-v4",
    "editorial-series-v5",
    "editorial-palette-v6",
    "editorial-optical-v7",
    "editorial-impression-v8",
    "editorial-reletter-v9",
    "editorial-representative-v1",
    "editorial-reviewed-print-v1",
  ])(
    "binds %s results by page and full item identity even if the worker reverses them",
    async (runtimeVersion) => {
      const next = { ...entry, page: { ...entry.page, id: "page-2" } };
      respond({
        ok: true,
        choices: [
          {
            ...choice,
            page: next.page.id,
            weight: 700,
            runtimeVersion,
          },
          choice,
        ],
      });
      const chosen = await createTranslationChapterFontPort(
        paths,
        existing,
      ).prepare([entry, next], signal);
      expect(chosen?.(entry.page.id, ordinary)).toEqual({
        fontId: "jua",
        fontWeight: 400,
        runtimeVersion: "editorial-glyph-v1",
        groupId: "jua/400",
      });
      expect(chosen?.(next.page.id, ordinary)?.fontWeight).toBe(700);
      expect(chosen?.(next.page.id, ordinary)?.runtimeVersion).toBe(
        runtimeVersion,
      );
      expect(
        chosen?.(entry.page.id, { ...ordinary, jp: "台詞" }),
      ).toBeUndefined();
      expect(existing.prepare).not.toHaveBeenCalled();
      expect(spawn.mock.results[0].value.exitCode).toBe(0);
    },
  );

  it("keeps the complete chapter for the CPU fallback and sends only ordinary sources to the new worker", async () => {
    const sound = { ...ordinary, id: 2, textRole: "sound" };
    const mixed = {
      ...entry,
      items: [
        ordinary,
        sound,
        { ...ordinary, id: 3, jp: "" },
        { ...ordinary, id: 4, textRole: "sfx" },
        { ...ordinary, id: 5, bbox: { ...ordinary.bbox, w: 0 } },
      ],
    };
    const otherLanguage = {
      ...entry,
      pageOptions: { ...entry.pageOptions, sourceLanguage: "en" },
    };
    const fallback = vi.fn(() => ({ fontId: "dohyeon" }));
    existing.prepare.mockResolvedValue(fallback);
    respond({ ok: true, choices: [choice] }, [
      {
        id: entry.page.id,
        imagePath: entry.page.imagePath,
        blocks: [
          {
            id: choice.id,
            bbox: ordinary.bbox,
            bboxSpace: "normalized_1000",
            sourceText: ordinary.jp,
          },
        ],
      },
    ]);
    const chosen = await createTranslationChapterFontPort(
      paths,
      existing,
    ).prepare([mixed, otherLanguage], signal);
    expect(existing.prepare.mock.calls[0][0]).toEqual(
      [mixed, otherLanguage].map((e) => ({
        ...e,
        pageOptions: { ...e.pageOptions, ocrDevice: "cpu" },
      })),
    );
    expect(chosen?.(entry.page.id, ordinary)?.fontId).toBe("jua");
    expect(chosen?.(entry.page.id, sound)?.fontId).toBe("dohyeon");
  });

  it("delegates a chapter without eligible pixels without starting a worker", async () => {
    const fallback = vi.fn();
    existing.prepare.mockResolvedValue(fallback);
    const disabled = {
      ...entry,
      pageOptions: { ...entry.pageOptions, autoFontMatching: false },
    };
    expect(
      await createTranslationChapterFontPort(paths, existing).prepare(
        [disabled],
        signal,
      ),
    ).toBe(fallback);
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each([
    "MGT_EDITORIAL_FONT_REPRESENTATIVES",
    "MGT_EDITORIAL_FONT_PAGE_SOUNDS",
  ])(
    "uses the verified page sound decision without starting a second chapter worker with %s",
    async (setting) => {
      vi.stubEnv(setting, "1");
      const sound = { ...ordinary, id: 2, textRole: "sound" as const };
      respond({ ok: true, choices: [choice] });
      const port = createTranslationChapterFontPort(paths, existing);
      const resolveStyle = await port.prepare(
        [{ ...entry, items: [ordinary, sound] }],
        signal,
      );
      expect(resolveStyle?.(entry.page.id, ordinary)?.fontId).toBe("jua");
      expect(resolveStyle?.(entry.page.id, sound)).toBeUndefined();
      expect(existing.prepare).not.toHaveBeenCalled();
      expect(spawn).toHaveBeenCalledTimes(1);

      expect(
        await port.prepare([{ ...entry, items: [sound] }], signal),
      ).toBeUndefined();
      expect(existing.prepare).not.toHaveBeenCalled();
      expect(spawn).toHaveBeenCalledTimes(1);
    },
  );

  it("preserves page sound evidence when another region needs the existing chapter resolver", async () => {
    vi.stubEnv("MGT_EDITORIAL_FONT_REPRESENTATIVES", "1");
    const sound = { ...ordinary, id: 2, textRole: "sound" as const };
    const invalid = { ...sound, id: 3, bbox: { ...sound.bbox, w: 0 } };
    const fallback = vi.fn(() => ({ fontId: "dohyeon" }));
    existing.prepare.mockResolvedValue(fallback);
    const resolveStyle = await createTranslationChapterFontPort(
      paths,
      existing,
    ).prepare([{ ...entry, items: [sound, invalid] }], signal);
    expect(resolveStyle?.(entry.page.id, sound)).toBeUndefined();
    expect(resolveStyle?.(entry.page.id, invalid)?.fontId).toBe("dohyeon");
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("discards a partially read chapter if a later page fails", async () => {
    const next = { ...entry, page: { ...entry.page, id: "second-page" } };
    respond({ ok: true, failOnPage: next.page.id, choices: [choice] });
    await expect(
      createTranslationChapterFontPort(paths, existing).prepare(
        [entry, next],
        signal,
      ),
    ).rejects.toThrow("page read failed");
    expect(spawn.mock.results[0].value.exitCode).toBe(0);
  });

  it("matches grades, folios and punctuation in Japanese dialogue under auto detection", async () => {
    const dialogue = { ...ordinary, jp: "どうしたの" };
    const pause = { ...ordinary, id: 2, jp: "……！？" };
    const english = { ...ordinary, id: 3, jp: "Hello!" };
    const grades = { ...ordinary, id: 4, jp: "Ｓ Ａ Ｂ" };
    const folio = { ...ordinary, id: 5, jp: "２８０" };
    const letters = { ...ordinary, id: 6, jp: "FIN" };
    const label = { ...ordinary, id: 7, jp: "Ｂ２" };
    const eligible = [dialogue, pause, grades, folio, label];
    const auto = { ...entry.pageOptions, sourceLanguage: "auto" };
    const withoutKana = { ...entry.page, id: "latin-page" };
    respond({
      ok: true,
      choices: eligible.map((item) => ({
        ...choice,
        id: fontChapterItemIdentity(item),
      })),
    });
    const choose = await createTranslationChapterFontPort(
      paths,
      existing,
    ).prepare(
      [
        { ...entry, pageOptions: auto, items: [...eligible, english, letters] },
        {
          page: withoutKana,
          pageOptions: auto,
          items: [english, pause, grades, folio],
        },
      ],
      signal,
    );
    for (const item of eligible)
      expect(choose?.(entry.page.id, item)?.fontId).toBe("jua");
    expect(choose?.(entry.page.id, letters)).toBeUndefined();
    expect(choose?.(entry.page.id, english)).toBeUndefined();
    expect(choose?.(withoutKana.id, pause)).toBeUndefined();
    expect(choose?.(withoutKana.id, grades)).toBeUndefined();
    expect(choose?.(withoutKana.id, folio)).toBeUndefined();
  });

  it("uses kana in a sound effect to recognize notation beside kanji dialogue", async () => {
    const dialogue = { ...ordinary, jp: "【聖位障壁】！" };
    const pause = { ...ordinary, id: 2, jp: "!!" };
    const sound = {
      ...ordinary,
      id: 3,
      jp: "アッ",
      fontRole: "sfx_motion" as const,
    };
    const otherPage = { ...entry.page, id: "english-and-sound" };
    const pageOptions = { ...entry.pageOptions, sourceLanguage: "auto" };
    respond({
      ok: true,
      choices: [dialogue, pause].map((item) => ({
        ...choice,
        id: fontChapterItemIdentity(item),
      })),
    });
    const choose = await createTranslationChapterFontPort(
      paths,
      existing,
    ).prepare(
      [
        { ...entry, pageOptions, items: [dialogue, pause, sound] },
        {
          page: otherPage,
          pageOptions,
          items: [{ ...ordinary, jp: "Hello" }, pause, sound],
        },
      ],
      signal,
    );
    expect(choose?.(entry.page.id, pause)?.runtimeVersion).toBe(
      "editorial-glyph-v1",
    );
    expect(choose?.(entry.page.id, sound)).toBeUndefined();
    expect(choose?.(otherPage.id, pause)).toBeUndefined();
  });

  it.each([
    ["chapter", ["work", "chapter"]],
    ["other-chapter", [null, null]],
    [undefined, [null, null]],
  ])(
    "binds earlier references only to a shared work and chapter (%s)",
    async (chapter, expected) => {
      const first = {
        ...entry,
        pageOptions: {
          ...entry.pageOptions,
          fontMatchingWorkId: "work",
          fontMatchingChapterId: "chapter",
        },
      };
      const second = {
        ...first,
        page: { ...entry.page, id: "next-page" },
        pageOptions: {
          ...first.pageOptions,
          fontMatchingChapterId: chapter as string | undefined,
        },
      };
      respond(
        { ok: true, choices: [choice, { ...choice, page: second.page.id }] },
        undefined,
        expected,
      );
      await createTranslationChapterFontPort(paths, existing).prepare(
        [first, second],
        signal,
      );
    },
  );

  it.each([
    [{ ok: true, choices: [] }, "Incomplete"],
    [{ ok: true, choices: [choice, choice] }, "Unexpected"],
    [{ ok: false, error: "unreadable image" }, "unreadable image"],
    [{ ok: false }, "analysis failed"],
    [{ ok: true, choices: [{ ...choice, weight: 999 }] }, "900"],
  ])(
    "propagates incomplete or malformed worker results and releases the worker",
    async (result, error) => {
      respond(result as object);
      await expect(
        createTranslationChapterFontPort(paths, existing).prepare(
          [entry],
          signal,
        ),
      ).rejects.toThrow(String(error));
      expect(spawn.mock.results[0].value.exitCode).toBe(0);
    },
  );
});
