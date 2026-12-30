import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { clipboardBlock } from "./fixtures/blockClipboard";
import { PageExportDocumentDataSchema } from "../src/shared/pageExportContracts";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { PNG } from "pngjs";
import type { MangaPage } from "../src/shared/libraryTypes";
import type { PageExportRenderSession } from "../src/main/pageExport";

const size = { width: 16, height: 16 };
const seen = new Set<string>();
const sessions: PageExportRenderSession[] = [];
const windows: ExportWindow[] = [];
let stalled = "";
let rootDir: string;
let probeSignal: AbortSignal | undefined;

// Only the Electron and image I/O boundaries are faked. The renderer session,
// HTML builder, timeout/cancellation protocol and library leases are real.
function reply<T>(stage: string, value: T): Promise<T> {
  seen.add(stage);
  return stalled === stage ? new Promise<T>(() => {}) : Promise.resolve(value);
}

class ExportWindow {
  isDestroyed = () => false;
  private listeners = new Map<string, (...args: unknown[]) => void>();
  crash() {
    this.listeners.get("render-process-gone")?.(
      {},
      { reason: "crashed", exitCode: -2147483645 },
    );
  }
  loadedPath = "";
  loads = 0;
  canReplacePage = false;
  canVerifyLayer = false;
  payload = "";
  rejectUpdate = false;
  updates: string[] = [];
  backgroundCalls = 0;
  destroy = vi.fn();
  setContentSize = vi.fn();
  webContents = {
    setWindowOpenHandler: vi.fn(),
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) =>
      this.listeners.set(event, listener),
    ),
    getURL: vi.fn(() => pathToFileURL(this.loadedPath).href),
    executeJavaScript: vi.fn((script: string): Promise<unknown> => {
      if (script.includes("window.replaceExportPage(")) {
        const accepted = runInNewContext(script, {
          document: {
            getElementById: (id: string) =>
              id === "page-export-data" ? { textContent: this.payload } : null,
          },
          crypto: webcrypto,
          TextEncoder,
          btoa,
          window: {
            replaceExportPage: (payload: string) => {
              this.updates.push(payload);
              this.payload = payload;
              return !this.rejectUpdate;
            },
          },
        });
        return reply("page-update", accepted);
      }
      return reply("render-readiness", {
        ...size,
        canReplacePage: this.canReplacePage,
        canVerifyLayer: this.canVerifyLayer,
      });
    }),
    debugger: {
      isAttached: () => false,
      attach: vi.fn(),
      detach: vi.fn(),
      sendCommand: vi.fn((method: string) => {
        if (method === "Emulation.setDefaultBackgroundColorOverride") {
          this.backgroundCalls += 1;
          return reply(`background-${this.backgroundCalls}`, {});
        }
        return reply(method, {
          data: PNG.sync.write(new PNG({ ...size })).toString("base64"),
        });
      }),
    },
  };
  constructor() {
    windows.push(this);
  }
  loadFile(path: string): Promise<void> {
    this.loads++;
    this.loadedPath = path;
    if (this.canVerifyLayer) {
      this.payload = readFileSync(path, "utf8")
        .split('id="page-export-data" type="application/json">')[1]
        .split("</script>")[0];
    }
    return reply("page-load", undefined);
  }
}

beforeEach(async () => {
  vi.resetModules();
  vi.doMock("electron", () => ({ BrowserWindow: ExportWindow }));
  rootDir = await mkdtemp(join(tmpdir(), "mgt-cancel-test-"));
  vi.stubEnv("MANGA_TRANSLATOR_LOG_PATH", join(rootDir, "app.log"));
  const assets = join(rootDir, "assets");
  await mkdir(assets);
  await Promise.all([
    writeFile(join(assets, "runtime.js"), "// isolated renderer fixture"),
    writeFile(join(assets, "styles.css"), "body { margin: 0; }"),
  ]);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  for (const session of sessions.splice(0)) session.cancel?.();
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  vi.doUnmock("electron");
  vi.unstubAllEnvs();
  seen.clear();
  windows.length = 0;
  stalled = "";
  probeSignal = undefined;
  await rm(rootDir, { recursive: true, force: true });
});

async function makeSession(
  sourceSize = size,
  fontPath?: string,
  imageUrl?: () => string,
) {
  const { createPageExportRenderSession } =
    await import("../src/main/pageExport");
  const { createPageExportHtmlSource } =
    await import("../src/main/pageExportHtml");
  const session = await createPageExportRenderSession({
    dataRoot: rootDir,
    probeImageSize: (_path, signal) => {
      probeSignal = signal;
      return reply("image-probe", sourceSize);
    },
    resolveImageUrl: () => {
      if (stalled === "image-decode") throw new Error("use image decoder");
      return imageUrl?.() ?? "data:image/png;base64,";
    },
    decodeFallback: (_path, signal) => {
      probeSignal = signal;
      return reply("image-decode", null);
    },
    htmlSource: createPageExportHtmlSource({
      assetDirectories: () => [join(rootDir, "assets")],
      rendererStylesheet: () =>
        pathToFileURL(join(rootDir, "assets", "styles.css")).href,
      fonts: {
        list: () =>
          fontPath
            ? [{ id: "k", family: "k", label: "K", fileName: "k.ttf" }]
            : [],
        readPreferences: () => ({
          hiddenIds: [],
          favoriteIds: [],
          orderedIds: [],
          defaultFontId: "default",
        }),
        resolveFilePath: () => fontPath ?? null,
      },
    }),
  });
  sessions.push(session);
  return session;
}

function makePage(): MangaPage {
  return {
    id: "page",
    name: "page.png",
    imagePath: join(rootDir, "page.png"),
    dataUrl: "",
    ...size,
    blocks: [],
    analysisStatus: "idle",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

it("reuses a ready renderer only under the same page directory and document URL", async () => {
  const session = await makeSession();
  const win = windows[0];
  win.canReplacePage = true;
  await session.renderPage(makePage());
  const name = '"); throw Error("bad"); //</script>\u2028&';
  await session.renderTransparentPage?.(
    { ...makePage(), name },
    {
      format: "png",
      resolutionMode: "original",
      visibleBlockIds: ["second"],
    },
  );
  expect(win.loads).toBe(1);
  expect(JSON.parse(win.updates[0])).toMatchObject({
    page: { name },
    resolutionMode: "original",
    transparentBackground: true,
    visibleBlockIds: ["second"],
  });
  win.webContents.getURL.mockReturnValueOnce("file:///elsewhere");
  await session.renderPage(makePage());
  await session.renderPage({
    ...makePage(),
    imagePath: join(rootDir, "other", "page.png"),
  });
  expect(win.loads).toBe(3);
  expect(win.updates).toHaveLength(1);
});

function largePage() {
  const block = clipboardBlock();
  if (!block.generatedLettering) throw new Error("Missing lettering");
  const png = new PNG({ width: 512, height: 512 });
  png.data.fill(137);
  const art = PNG.sync.write(png, { deflateLevel: 0 });
  block.generatedLettering.dataUrl =
    "data:image/png;base64," + art.toString("base64");
  return {
    ...makePage(),
    blocks: [block, clipboardBlock('"), alert(1), "//</script>\u2028&')],
  };
}

it("reuses identical large artwork for one layer at a time and rejects altered bytes", async () => {
  let source = "data:image/png;base64,";
  const session = await makeSession(size, undefined, () => source);
  const win = windows[0];
  win.canReplacePage = win.canVerifyLayer = true;
  const page = largePage();
  const capture = session.renderTransparentPage;
  if (!capture) throw new Error("Missing layer renderer");
  const render = (index: number) =>
    capture(page, {
      format: "png",
      resolutionMode: "original",
      visibleBlockIds: [page.blocks[index].id],
    });
  await render(0);
  const first = PageExportDocumentDataSchema.parse(JSON.parse(win.payload));
  expect(win.payload.length).toBeGreaterThan(1024 * 1024);
  await render(1);
  expect(win.loads).toBe(1);
  const updated = PageExportDocumentDataSchema.parse(JSON.parse(win.payload));
  expect(updated).toEqual({ ...first, visibleBlockIds: [page.blocks[1].id] });
  expect(
    win.webContents.executeJavaScript.mock.calls.every(
      ([script]) => script.length < 8192,
    ),
  ).toBe(true);
  source += "AA==";
  await render(0);
  page.blocks[1].translatedText = "편집한 대사";
  await render(1);
  expect(win.loads).toBe(3);
  win.payload = win.payload.replace("편집한 대사", "바뀌어 버린 대사");
  await expect(render(0)).rejects.toThrow("rejected");
  expect(win.updates).toHaveLength(1);
  await render(0);
  expect(win.loads).toBe(4);
});

it("keeps large captures on disk without verification support or outside a single bounded layer", async () => {
  const session = await makeSession();
  const win = windows[0];
  win.canReplacePage = true;
  const page = largePage();
  const capture = session.renderTransparentPage;
  if (!capture) throw new Error("Missing layer renderer");
  const layer = {
    format: "png" as const,
    visibleBlockIds: [page.blocks[0].id],
  };
  await capture(page, layer);
  await capture(page, layer);
  win.canVerifyLayer = true;
  await session.renderPage(page);
  await capture(page, { format: "png" });
  const huge = {
    ...page,
    blocks: [
      page.blocks[0],
      { ...page.blocks[0], id: "b" },
      { ...page.blocks[0], id: "c" },
    ],
  };
  await capture(huge, layer);
  expect(win.payload.length).toBeGreaterThan(4 * 1024 * 1024);
  await capture(huge, layer);
  expect(win.loads).toBe(6);
  expect(win.updates).toHaveLength(0);
});

it("observes renderer completion and errors immediately and releases every observer", async () => {
  const session = await makeSession();
  const win = windows[0];
  await session.renderPage(makePage());
  const script = win.webContents.executeJavaScript.mock.calls.find(([code]) =>
    code.includes("dataset.ready"),
  )?.[0];
  if (!script) throw new Error("Missing readiness script");
  for (const result of ["ready", "error", "timeout"]) {
    const dataset: Record<string, string> = {
      outputWidth: "61",
      outputHeight: "83",
    };
    const disconnect = vi.fn(),
      observe = vi.fn();
    let notify: (() => void) | undefined;
    const body = { dataset };
    const pending = runInNewContext(script, {
      document: { body },
      crypto: webcrypto,
      Date,
      setTimeout,
      clearTimeout,
      MutationObserver: class {
        constructor(callback: () => void) {
          notify = callback;
        }
        observe = observe;
        disconnect = disconnect;
      },
    }) as Promise<unknown>;
    expect(observe).toHaveBeenCalledWith(body, {
      attributes: true,
      attributeFilter: ["data-ready", "data-error"],
    });
    if (result === "timeout") {
      const rejected = expect(pending).rejects.toThrow("render timeout");
      await vi.runAllTimersAsync();
      await rejected;
    } else {
      dataset.ready = "1";
      if (result === "error") dataset.error = "missing font";
      notify?.();
      if (result === "error")
        await expect(pending).rejects.toThrow("missing font");
      else
        await expect(pending).resolves.toMatchObject({
          width: 61,
          height: 83,
          canVerifyLayer: true,
        });
    }
    expect(disconnect).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  }
});

it("reloads changed or missing font files and runtime assets", async () => {
  const font = join(rootDir, "k.ttf");
  await writeFile(font, "first");
  const session = await makeSession(size, font);
  const win = windows[0];
  win.canReplacePage = true;
  await session.renderPage(makePage());
  await session.renderPage(makePage());
  expect(win.updates).toHaveLength(1);
  await writeFile(font, "changed");
  await session.renderPage(makePage());
  await writeFile(join(rootDir, "assets", "styles.css"), "/* changed */");
  await session.renderPage(makePage());
  await rm(font);
  await session.renderPage(makePage());
  await session.renderPage(makePage());
  expect(win.loads).toBe(5);
  expect(win.updates).toHaveLength(1);
});

it("discards a rejected update before rendering the next page", async () => {
  const session = await makeSession();
  const win = windows[0];
  win.canReplacePage = true;
  await session.renderPage(makePage());
  win.rejectUpdate = true;
  await expect(session.renderPage(makePage())).rejects.toThrow("rejected");
  await session.renderPage(makePage());
  expect(win.loads).toBe(2);
  expect(win.updates).toHaveLength(1);
});

it("reloads after one safe raster of decoded source pixels", async () => {
  const dimensions = { width: 4096, height: 4096 };
  const session = await makeSession(dimensions);
  const win = windows[0];
  win.webContents.executeJavaScript.mockResolvedValue({
    ...dimensions,
    canReplacePage: true,
  });
  await session.preparePage?.({ ...makePage(), ...dimensions });
  await session.preparePage?.({ ...makePage(), ...dimensions });
  expect(win.loads).toBe(2);
  expect(win.setContentSize).toHaveBeenLastCalledWith(256, 256);
});

it("cancels rule measurement and releases its renderer directory", async () => {
  const session = await makeSession();
  await session.renderPage(makePage());
  stalled = "rule-measurement";
  windows[0].webContents.executeJavaScript.mockImplementation(() =>
    reply(stalled, size),
  );
  if (!session.applyWorkflowRules) throw new Error("Rule renderer missing");
  const page = makePage();
  let failure: unknown;
  const running = session
    .applyWorkflowRules({
      chapter: {
        id: "chapter",
        workId: "work",
        title: "Test",
        sourceKind: "images",
        status: "idle",
        pageOrder: [page.id],
        pages: [page],
        createdAt: page.createdAt,
        updatedAt: page.updatedAt,
      },
      pageId: page.id,
      schemes: [],
      glossary: [],
      inspect: true,
    })
    .catch((error: unknown) => {
      failure = error;
    });
  await vi.waitFor(() => expect(seen.has(stalled)).toBe(true));
  session.cancel?.();
  await running;
  expect(failure).toMatchObject({ name: "AbortError" });
  expect(existsSync(dirname(windows[0].loadedPath))).toBe(false);
  expect(windows[0].destroy).toHaveBeenCalledOnce();
});

it("prepares actual layout without screenshot capture and keeps the session reusable", async () => {
  const session = await makeSession();
  if (!session.preparePage) throw new Error("Missing layout preparation");
  const { preparePage, renderPage } = session;
  await preparePage(makePage());
  await preparePage({ ...makePage(), id: "second" });
  expect(windows).toHaveLength(1);
  expect(seen.has("render-readiness")).toBe(true);
  expect(windows[0].webContents.debugger.sendCommand).not.toHaveBeenCalled();
  expect(existsSync(windows[0].loadedPath)).toBe(false);
  await renderPage(makePage());
  expect(seen.has("Page.captureScreenshot")).toBe(true);
  session.close();
  expect(windows[0].destroy).toHaveBeenCalledOnce();
});

it.each([3496, 6992])(
  "prepares %i × 4961 pages at original scale for workflow rules",
  async (width) => {
    const dimensions = { width, height: 4961 };
    const session = await makeSession(dimensions);
    windows[0].webContents.executeJavaScript.mockResolvedValue(dimensions);
    expect(session.preparePage).toBeDefined();
    await session.preparePage?.({ ...makePage(), ...dimensions });
    expect(windows[0].webContents.debugger.sendCommand).not.toHaveBeenCalled();
    await expect(
      session.renderPage({ ...makePage(), ...dimensions }),
    ).rejects.toThrow();
    session.close();
  },
);

it("retries a crashed output renderer once, propagates a second crash, and can save the next page", async () => {
  const session = await makeSession();
  stalled = "render-readiness";
  const result = session
    .renderPage(makePage())
    .catch((error: unknown) => error);
  await vi.waitFor(() =>
    expect(windows[0].webContents.executeJavaScript).toHaveBeenCalled(),
  );
  windows[0].crash();
  await vi.waitFor(() =>
    expect(windows[1]?.webContents.executeJavaScript).toHaveBeenCalled(),
  );
  expect(windows[0].destroy).toHaveBeenCalledOnce();
  windows[1].crash();
  expect(await result).toMatchObject({
    message: "page-export: crashed (exit -2147483645)",
  });
  expect(windows).toHaveLength(2);
  stalled = "";
  expect(await session.renderPage(makePage())).toBeInstanceOf(Buffer);
  expect(windows).toHaveLength(3);
  expect(windows[1].destroy).toHaveBeenCalledOnce();
  expect(await readFile(join(rootDir, "app.log"), "utf8")).toContain(
    '"role":"page-export"',
  );
});

it("finishes the same page on a replacement renderer after one crash", async () => {
  const session = await makeSession();
  stalled = "render-readiness";
  const result = session.renderPage(makePage());
  await vi.waitFor(() =>
    expect(windows[0].webContents.executeJavaScript).toHaveBeenCalled(),
  );
  stalled = "";
  windows[0].crash();
  expect(await result).toBeInstanceOf(Buffer);
  expect(windows).toHaveLength(2);
});

it("shares a native batch renderer while preserving page cancellation and final cleanup", async () => {
  const { withModelWorkload } =
    await import("../src/main/runtimeSupport/modelWorkload");
  const { acquirePageExportRenderSession } =
    await import("../src/main/pageExportWorkload");
  const create = vi.fn(() => makeSession());
  const options = { dataRoot: rootDir, decodeFallback: async () => null };
  await withModelWorkload(
    "page-renderer",
    new AbortController().signal,
    async () => {
      for (let index = 0; index < 3; index++) {
        const lease = await acquirePageExportRenderSession(
          options,
          undefined,
          create,
        );
        await lease.value.renderPage({ ...makePage(), id: String(index) });
        await lease.release();
        expect(windows[0].destroy).not.toHaveBeenCalled();
      }
    },
  );
  expect(create).toHaveBeenCalledOnce();
  expect(windows[0].destroy).toHaveBeenCalledOnce();
});

it.each([
  "image-probe",
  "image-decode",
  "page-load",
  "page-update",
  "render-readiness",
  "Page.enable",
  "Page.captureScreenshot",
  "background-1",
  "background-2",
])("cancels stalled %s without waiting for its timeout", async (stage) => {
  stalled = stage;
  const session = await makeSession();
  const win = windows[0];
  if (stage === "page-update") {
    win.canReplacePage = true;
    await session.renderPage(makePage());
  }
  let result: unknown;
  const render = stage.startsWith("background")
    ? session.renderTransparentPage
    : session.renderPage;
  if (!render) throw new Error("Expected transparent page rendering support");
  const rendering = render(makePage(), {
    format: "png",
    resolutionMode: "original",
  }).then(
    () => {
      result = "completed";
    },
    (error: unknown) => {
      result = error;
    },
  );
  await vi.waitFor(() => expect(seen.has(stage)).toBe(true));
  session.cancel?.();
  session.cancel?.();
  await vi.waitFor(() => expect(result).toMatchObject({ name: "AbortError" }), {
    timeout: 500,
  });
  await rendering;
  expect(vi.getTimerCount()).toBe(0);
  expect(win.destroy).toHaveBeenCalledOnce();
  expect(probeSignal?.aborted).toBe(true);
  if (win.loadedPath) expect(existsSync(dirname(win.loadedPath))).toBe(false);
  await expect(session.renderPage(makePage())).rejects.toThrow("closed");
  session.close();
});

it("releases the cancelled sync page lease but preserves another page's owner", async () => {
  stalled = "render-readiness";
  const session = await makeSession();
  const { AppActivityGate } = await import("../src/main/appActivityGate");
  const { libraryMutationCoordinator } =
    await import("../src/main/libraryStore/libraryMutationCoordinator");
  const { withLibraryContentEdit } = await import("../src/main/library/lock");
  const { pageContentResource } =
    await import("../src/shared/appActivityTypes");
  const gate = new AppActivityGate();
  const target = pageContentResource("chapter", "page");
  const other = pageContentResource("chapter", "other");
  libraryMutationCoordinator.configureActivityGate(gate);
  const otherOwner = gate.acquire({
    id: "other",
    kind: "page-edit",
    category: "operation",
    resources: [other],
    blocksQuit: true,
    mutatesLibrary: true,
  });
  let result: unknown;
  const rendering = withLibraryContentEdit([target], () =>
    session.renderPage(makePage(), {
      format: "png",
      resolutionMode: "original",
    }),
  ).then(
    () => {
      result = "completed";
    },
    (error: unknown) => {
      result = error;
    },
  );
  try {
    await vi.waitFor(() => expect(seen.has(stalled)).toBe(true));
    expect(() => gate.assertAvailable([target])).toThrow();
    session.cancel?.();
    await vi.waitFor(
      () => expect(result).toMatchObject({ name: "AbortError" }),
      { timeout: 500 },
    );
    await rendering;
    expect(() => gate.assertAvailable([target])).not.toThrow();
    expect(() => gate.assertAvailable([other])).toThrow();
    expect(libraryMutationCoordinator.getActiveCountForTests()).toBe(0);
    await expect(
      withLibraryContentEdit([target], async () => "edited"),
    ).resolves.toBe("edited");
  } finally {
    session.cancel?.();
    otherOwner.release();
    libraryMutationCoordinator.configureActivityGate(null);
  }
});

it("cancels one session without cancelling an independent session", async () => {
  const first = await makeSession();
  const second = await makeSession();
  stalled = "page-load";
  let result: unknown;
  const rendering = first.renderPage(makePage()).catch((error: unknown) => {
    result = error;
  });
  await vi.waitFor(() => expect(seen.has(stalled)).toBe(true));
  first.cancel?.();
  await vi.waitFor(() => expect(result).toMatchObject({ name: "AbortError" }));
  await rendering;
  stalled = "";
  await expect(second.renderPage(makePage())).resolves.toBeInstanceOf(Buffer);
  expect(windows[1].destroy).not.toHaveBeenCalled();
  second.close();
  expect(windows[1].destroy).toHaveBeenCalledOnce();
});
