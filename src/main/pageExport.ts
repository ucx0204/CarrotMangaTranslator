/* eslint-disable max-lines -- the hidden production renderer lifecycle and capture protocol are intentionally colocated */
import { BrowserWindow } from "electron";
import { constants as osPriority, setPriority } from "node:os";
import { rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { MangaPage } from "../shared/libraryTypes";
import type {
  PageWorkflowRuleRenderRequest,
  PageWorkflowRuleRenderResult,
} from "../shared/pageWorkflowTypes";
import {
  pageExportLayoutEvidenceSchema,
  type PageExportLayoutEvidence,
} from "../shared/pageExportContracts";
import {
  ORIGINAL_PAGE_EXPORT_RASTER_LIMITS,
  PAGE_EXPORT_SOURCE_RASTER_LIMITS,
  SAFE_PAGE_EXPORT_RASTER_LIMITS,
  fitPageExportRasterSize,
  pageExportRasterSizesEqual,
  type PageExportRasterLimits,
  type PageExportRasterSize,
} from "../shared/pageExportLimits";
import { createLibraryImageUrl } from "./imageProtocol";
import { tMain } from "./i18n";
import {
  captureExportPageImage,
  type PageExportCaptureOptions,
} from "./pageExportCapture";
import type { PageExportTileStitcher } from "./pageExportTileStitch";
import {
  buildPageExportHtml,
  type PageExportHtmlSource,
  type PageExportUpdate,
} from "./pageExportHtml";
import {
  throwIfAborted,
  throwPageExportCleanupError,
  withAbortableTimeout,
  withTimeout,
} from "./pageExportLifecycle";
import {
  assertPageExportRasterBudget,
  buildBoundedPageExportDataUrl,
  probePageExportSourceImage,
} from "./pageExportRasterSafety";
import {
  createPageExportTempOwner,
  type PageExportTempOwner,
} from "./pageExportTemp";
import type { ImageDecodeFallback } from "./regionCrop";
import { createProductionPsdFontResolver } from "./psdFontResolver";
import { observeRendererCrash } from "./mainWindow";

const MAX_EXPORT_VIEWPORT_SIDE_PX = 4096;
const ORIGINAL_EXPORT_VIEWPORT_SIDE_PX = 256;
const PAGE_LOAD_TIMEOUT_MS = 15_000;
const ORIGINAL_PAGE_LOAD_TIMEOUT_MS = 60_000;
const RENDER_READY_TIMEOUT_MS = 20_000;
const ORIGINAL_RENDER_READY_TIMEOUT_MS = 120_000;
const DEBUGGER_SETUP_TIMEOUT_MS = 10_000;
const IMAGE_SOURCE_TIMEOUT_MS = 60_000;
const STRICT_SAFE_PNG_CAPTURE_OPTIONS = {
  format: "png",
  resolutionMode: "strict-safe",
} as const satisfies PageExportCaptureOptions;

// Public operations belong to the created session even when passed as callbacks
// or destructured by consumers (for example the PSD text-layer renderer).
export type PageExportRenderSession = {
  preparePage?: (this: void, page: MangaPage) => Promise<void>;
  applyWorkflowRules?: (
    request: PageWorkflowRuleRenderRequest,
  ) => Promise<PageWorkflowRuleRenderResult>;
  renderPage: (
    this: void,
    page: MangaPage,
    captureOptions?: PageExportCaptureOptions,
  ) => Promise<Buffer>;
  renderTransparentPage?: (
    this: void,
    page: MangaPage,
    captureOptions?: PageExportCaptureOptions,
  ) => Promise<Buffer>;
  inspectLastLayout?: (this: void) => Promise<PageExportLayoutEvidence>;
  resolvePsdFontName?: (
    this: void,
    fontId: string | undefined,
  ) => string | null;
  cancel?: (this: void) => void;
  close: (this: void) => void;
};

export type PageExportImageProbe = (
  imagePath: string,
  signal: AbortSignal,
) => Promise<PageExportRasterSize>;

type PageExportRenderOptions = {
  dataRoot: string;
  decodeFallback: ImageDecodeFallback;
  htmlSource?: PageExportHtmlSource;
  resolveImageUrl?: (path: string) => string;
  probeImageSize?: PageExportImageProbe;
  stitchTiles?: PageExportTileStitcher;
  lowPriority?: boolean;
};

type ResolvedPageExportImage = {
  src: string;
  size: PageExportRasterSize;
};

export async function createPageExportRenderSession(
  options: PageExportRenderOptions,
): Promise<PageExportRenderSession> {
  const tempOwner = await createPageExportTempOwner(() =>
    createExportWindow(options.lowPriority === true),
  );
  return new ManagedPageExportRenderSession(options, tempOwner);
}

type ExportWindowState = ReturnType<typeof createExportWindow>;

class ManagedPageExportRenderSession implements PageExportRenderSession {
  private readonly cancellation = new AbortController();
  private active = false;
  private closed = false;
  private lastRenderFailure: { error: unknown } | null = null;
  private psdFontResolver?: ReturnType<typeof createProductionPsdFontResolver>;

  readonly resolvePsdFontName = (fontId: string | undefined): string | null => {
    this.psdFontResolver ??= createProductionPsdFontResolver();
    return this.psdFontResolver(fontId);
  };

  readonly applyWorkflowRules = async (
    request: PageWorkflowRuleRenderRequest,
  ): Promise<PageWorkflowRuleRenderResult> => {
    if (this.closed || this.active)
      throw new Error("지금은 일괄 편집을 실행할 수 없습니다.");
    this.active = true;
    this.lastRenderFailure = null;
    try {
      return await withAbortableTimeout(
        () =>
          this.tempOwner.owner.win.webContents.executeJavaScript(
            `window.applyWorkflowRules(${JSON.stringify(request)})`,
          ),
        60_000,
        "일괄 편집 계측 시간이 초과되었습니다.",
        this.operationSignal(),
      );
    } catch (error) {
      this.tempOwner.owner.document = undefined;
      this.lastRenderFailure = { error };
      throw error;
    } finally {
      this.finishActiveRender();
    }
  };

  constructor(
    private readonly options: PageExportRenderOptions,
    private readonly tempOwner: PageExportTempOwner<ExportWindowState>,
  ) {}

  readonly renderPage = (
    page: MangaPage,
    captureOptions: PageExportCaptureOptions = STRICT_SAFE_PNG_CAPTURE_OPTIONS,
  ): Promise<Buffer> => {
    return this.render(page, false, captureOptions);
  };

  readonly preparePage = async (page: MangaPage): Promise<void> => {
    // Workflow measurements use original page coordinates and never capture a bitmap.
    await this.render(
      page,
      false,
      { format: "png", resolutionMode: "original" },
      false,
    );
  };

  readonly renderTransparentPage = (
    page: MangaPage,
    captureOptions: PageExportCaptureOptions = STRICT_SAFE_PNG_CAPTURE_OPTIONS,
  ): Promise<Buffer> => {
    return this.render(page, true, captureOptions);
  };

  readonly inspectLastLayout = async (): Promise<PageExportLayoutEvidence> => {
    if (this.closed || this.active)
      throw new Error("Page layout inspection requires an idle open renderer.");
    const value: unknown = await withAbortableTimeout(
      () =>
        this.tempOwner.owner.win.webContents.executeJavaScript(
          `Array.from(document.querySelectorAll("[data-layout-evidence]"), element => JSON.parse(element.dataset.layoutEvidence))`,
        ),
      60_000,
      "Page layout inspection timed out",
      this.operationSignal(),
    );
    return pageExportLayoutEvidenceSchema.parse(value);
  };

  readonly cancel = (): void => {
    if (this.closed) return;
    this.closed = true;
    this.cancellation.abort(
      new DOMException("Page export cancelled", "AbortError"),
    );
    try {
      this.tempOwner.owner.win.destroy();
    } finally {
      // An active render still owns its pending file writes and cleanup.
      if (!this.active) this.tempOwner.release();
    }
  };

  readonly close = (): void => {
    if (this.closed) return;
    if (this.active) {
      throw new Error("Page export session cannot close while rendering.");
    }
    this.closed = true;
    closeExportResources(this.tempOwner, this.lastRenderFailure);
  };

  private finishActiveRender(): void {
    this.active = false;
    if (!this.closed) return;
    try {
      this.tempOwner.release();
    } catch (error) {
      throwPageExportCleanupError(this.lastRenderFailure, [error]);
    }
  }

  private operationSignal(): AbortSignal {
    return AbortSignal.any([
      this.cancellation.signal,
      this.tempOwner.owner.crashSignal,
    ]);
  }

  private async render(
    page: MangaPage,
    transparentBackground: boolean,
    captureOptions: PageExportCaptureOptions,
    capture = true,
  ): Promise<Buffer> {
    if (this.closed) throw new Error("Page export session is closed.");
    if (this.active)
      throw new Error("Page export session is already rendering.");
    this.active = true;
    this.lastRenderFailure = null;
    const capturePage = () => {
      if (this.tempOwner.owner.crashSignal.aborted) {
        const previousWindow = this.tempOwner.owner.win;
        this.tempOwner.owner = createExportWindow(
          this.options.lowPriority === true,
        );
        if (!previousWindow.isDestroyed()) previousWindow.destroy();
      }
      return renderPageInSession(
        page,
        this.options,
        this.tempOwner.directory,
        this.tempOwner.owner,
        this.operationSignal(),
        transparentBackground,
        captureOptions,
        capture,
      );
    };
    try {
      try {
        return await capturePage();
      } catch (error) {
        this.cancellation.signal.throwIfAborted();
        if (!this.tempOwner.owner.crashSignal.aborted) throw error;
        return await capturePage();
      }
    } catch (error) {
      this.tempOwner.owner.document = undefined;
      this.lastRenderFailure = { error };
      throw error;
    } finally {
      this.finishActiveRender();
    }
  }
}

function closeExportResources(
  tempOwner: PageExportTempOwner<ExportWindowState>,
  lastRenderFailure: { error: unknown } | null,
): void {
  const cleanupErrors: unknown[] = [];
  try {
    if (tempOwner.owner.win.webContents.debugger.isAttached()) {
      tempOwner.owner.win.webContents.debugger.detach();
    }
  } catch (error) {
    cleanupErrors.push(error);
  }
  try {
    tempOwner.owner.win.destroy();
  } catch (error) {
    cleanupErrors.push(error);
  }
  try {
    tempOwner.release();
  } catch (error) {
    cleanupErrors.push(error);
  }
  throwPageExportCleanupError(lastRenderFailure, cleanupErrors);
}

export async function renderPageWithTranslationBlocksForExport(
  page: MangaPage,
  options: PageExportRenderOptions,
): Promise<Buffer> {
  const session = await createPageExportRenderSession(options);
  try {
    return await session.renderPage(page);
  } finally {
    session.close();
  }
}

function createExportWindow(lowPriority = false): {
  win: BrowserWindow;
  crashSignal: AbortSignal;
  setAllowedHtmlUrl: (url: string | null) => void;
  document?: { identity: string; pixels: number };
} {
  let allowedHtmlUrl: string | null = null;
  const win = new BrowserWindow({
    width: 800,
    height: 600,
    show: false,
    useContentSize: true,
    backgroundColor: "#ffffff",
    transparent: true,
    webPreferences: {
      offscreen: true,
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  const crash = new AbortController();
  observeRendererCrash(win, "page-export", (detail) =>
    crash.abort(new Error(detail)),
  );
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (url !== allowedHtmlUrl) event.preventDefault();
  });
  if (lowPriority) {
    win.webContents.once("did-start-loading", () => {
      try {
        const processId = win.webContents.getOSProcessId();
        if (processId > 0) {
          setPriority(processId, osPriority.priority.PRIORITY_BELOW_NORMAL);
        }
      } catch (error) {
        void error;
        // Priority is a best-effort optimization; isolation still holds because
        // page rendering runs in this dedicated Chromium renderer process.
      }
    });
  }
  return {
    win,
    crashSignal: crash.signal,
    setAllowedHtmlUrl: (url) => {
      allowedHtmlUrl = url;
    },
  };
}

async function ensureExportDebugger(
  win: BrowserWindow,
  signal: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);
  const debuggerApi = win.webContents.debugger;
  if (!debuggerApi.isAttached()) debuggerApi.attach("1.3");
  await withTimeout(
    debuggerApi.sendCommand("Page.enable"),
    DEBUGGER_SETUP_TIMEOUT_MS,
    "PNG export debugger setup timeout",
    signal,
  );
}

async function renderPageInSession(
  page: MangaPage,
  options: PageExportRenderOptions,
  renderDir: string,
  windowState: ReturnType<typeof createExportWindow>,
  signal: AbortSignal,
  transparentBackground = false,
  captureOptions: PageExportCaptureOptions = STRICT_SAFE_PNG_CAPTURE_OPTIONS,
  capture = true,
): Promise<Buffer> {
  const resolutionMode = captureOptions.resolutionMode ?? "strict-safe";
  const sourceLimits = resolvePageExportSourceLimits(resolutionMode);
  const image = await withAbortableTimeout(
    (signal) => resolveExportImageSource(page, options, signal, sourceLimits),
    IMAGE_SOURCE_TIMEOUT_MS,
    "PNG export image preflight timeout",
    signal,
  );
  throwIfAborted(signal);
  const plannedOutputSize = resolvePageExportOutputSize(
    image.size,
    page.name,
    resolutionMode,
  );
  const outputLimits = resolvePageExportOutputLimits(resolutionMode);
  const html = buildRenderSessionHtml({
    image,
    options,
    outputSize: plannedOutputSize,
    page,
    resolutionMode,
    transparentBackground,
    visibleBlockIds: captureOptions.visibleBlockIds,
  });
  // Serialized renders share one short, private file name.
  const htmlPath = join(renderDir, "page.html");
  const viewport = resolveExportViewportSize(plannedOutputSize, resolutionMode);
  windowState.win.setContentSize(viewport.width, viewport.height);
  try {
    const pixels = await loadExportDocument(
      windowState,
      html,
      htmlPath,
      image.size,
      resolutionMode,
      signal,
    );
    throwIfAborted(signal);
    const renderedOutputSize = await waitForExportRenderReady(
      windowState.win,
      resolutionMode,
      signal,
    );
    assertPageExportRasterBudget(renderedOutputSize, page.name, outputLimits);
    if (!pageExportRasterSizesEqual(renderedOutputSize, plannedOutputSize)) {
      throw new Error(
        tMain("export.errors.imageDimensionsChanged", { name: page.name }),
      );
    }
    if (html.identity && canUpdatePage(html.payload, renderedOutputSize)) {
      windowState.document = { identity: html.identity, pixels };
    }
    if (!capture) return Buffer.alloc(0);
    await ensureExportDebugger(windowState.win, signal);
    return await captureExportPageImage(
      windowState.win,
      plannedOutputSize,
      page.name,
      captureOptions,
      transparentBackground,
      {
        temporaryDirectory: renderDir,
        signal,
        stitchTiles: options.stitchTiles,
      },
    );
  } finally {
    windowState.setAllowedHtmlUrl(null);
    await rm(htmlPath, { force: true });
  }
}

async function loadExportDocument(
  windowState: ExportWindowState,
  html: ReturnType<typeof buildRenderSessionHtml>,
  htmlPath: string,
  sourceSize: PageExportRasterSize,
  mode: PageExportCaptureOptions["resolutionMode"],
  signal: AbortSignal,
): Promise<number> {
  const previous = windowState.document;
  windowState.document = undefined;
  const url = pathToFileURL(htmlPath).toString();
  const pixels = sourceSize.width * sourceSize.height;
  const deadline =
    mode === "original" ? ORIGINAL_PAGE_LOAD_TIMEOUT_MS : PAGE_LOAD_TIMEOUT_MS;
  // Chromium retains decoded images for the lifetime of a document. Rotate
  // after one safe raster of source pixels, independently of output scale.
  if (
    previous &&
    html.payload !== undefined &&
    previous.identity === html.identity &&
    previous.pixels + pixels <= SAFE_PAGE_EXPORT_RASTER_LIMITS.maxPixels &&
    windowState.win.webContents.getURL() === url
  ) {
    const updated = await withTimeout(
      windowState.win.webContents.executeJavaScript(
        replacePageScript(html.payload),
      ),
      deadline,
      "PNG export page update timeout",
      signal,
    );
    if (updated !== true)
      throw new Error("Page export document rejected the update.");
    return previous.pixels + pixels;
  }
  windowState.setAllowedHtmlUrl(url);
  await writeFile(htmlPath, html.source, "utf8");
  throwIfAborted(signal);
  await withTimeout(
    windowState.win.loadFile(htmlPath),
    deadline,
    "PNG export page load timeout",
    signal,
  );
  return pixels;
}

function canUpdatePage(
  payload: PageExportUpdate | undefined,
  rendered: Awaited<ReturnType<typeof waitForExportRenderReady>>,
) {
  return (
    rendered.canReplacePage === true &&
    (typeof payload === "string" || rendered.canVerifyLayer === true)
  );
}

function replacePageScript(update: PageExportUpdate) {
  if (typeof update === "string")
    return `window.replaceExportPage(${JSON.stringify(update)})`;
  // Confirm the exact page bytes still in the renderer before changing
  // visibility. The full update parser and readiness checks run each time.
  return `(async () => {
    const previous = document.getElementById("page-export-data").textContent;
    const prefix = previous.slice(0, ${JSON.stringify(update.prefixLength)});
    const bytes = new TextEncoder().encode(prefix);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    if (btoa(String.fromCharCode(...new Uint8Array(digest))) !== ${JSON.stringify(update.digest)}) return false;
    return window.replaceExportPage(prefix + ${JSON.stringify(update.selection)});
  })()`;
}

function buildRenderSessionHtml({
  image,
  options,
  outputSize,
  page,
  resolutionMode,
  transparentBackground,
  visibleBlockIds,
}: {
  image: ResolvedPageExportImage;
  options: PageExportRenderOptions;
  outputSize: PageExportRasterSize;
  page: MangaPage;
  resolutionMode: NonNullable<PageExportCaptureOptions["resolutionMode"]>;
  transparentBackground: boolean;
  visibleBlockIds?: string[];
}) {
  let identity: string | undefined;
  let payload: PageExportUpdate | undefined;
  const htmlOptions = {
    collectDocument(key: string, json: PageExportUpdate) {
      identity = key;
      payload = json;
    },
    resolutionMode:
      resolutionMode === "original"
        ? ("original" as const)
        : ("safe-downscale" as const),
    sourceSize: image.size,
    transparentBackground,
    visibleBlockIds,
  };
  const source = options.htmlSource
    ? options.htmlSource.buildHtml(page, image.src, outputSize, htmlOptions)
    : buildPageExportHtml(page, image.src, outputSize, htmlOptions);
  return { source, identity, payload };
}

async function resolveExportImageSource(
  page: MangaPage,
  options: PageExportRenderOptions,
  signal: AbortSignal,
  sourceLimits: PageExportRasterLimits,
): Promise<ResolvedPageExportImage> {
  const paths = [page.inpaintedImagePath, page.imagePath].filter(
    (path, index, candidates): path is string =>
      Boolean(path) && candidates.indexOf(path) === index,
  );
  const failures: unknown[] = [];
  for (const imagePath of paths) {
    throwIfAborted(signal);
    let size: PageExportRasterSize;
    try {
      size = await resolvePageExportSourceSize(
        imagePath,
        options,
        signal,
        sourceLimits,
      );
    } catch (error) {
      if (signal.aborted) throw error;
      failures.push(error);
      if (imagePath === paths.at(-1)) throw error;
      continue;
    }
    try {
      const src = (options.resolveImageUrl ?? createLibraryImageUrl)(imagePath);
      return { src, size };
    } catch (error) {
      failures.push(error);
    }
    try {
      const fallback = await options.decodeFallback(imagePath, signal);
      throwIfAborted(signal);
      if (fallback) {
        return {
          src: buildBoundedPageExportDataUrl(
            fallback,
            size,
            basename(imagePath),
            sourceLimits,
          ),
          size,
        };
      }
    } catch (error) {
      if (signal.aborted) throw error;
      failures.push(error);
    }
  }
  throw new AggregateError(
    failures,
    `출력할 이미지를 읽지 못했습니다: ${basename(paths.at(-1) ?? "")}`,
  );
}

async function resolvePageExportSourceSize(
  imagePath: string,
  options: PageExportRenderOptions,
  signal: AbortSignal,
  sourceLimits: PageExportRasterLimits,
): Promise<PageExportRasterSize> {
  const probe =
    options.probeImageSize ??
    ((path: string, probeSignal: AbortSignal) =>
      probePageExportSourceImage(path, probeSignal, sourceLimits));
  const size = await probe(imagePath, signal);
  throwIfAborted(signal);
  assertPageExportRasterBudget(size, basename(imagePath), sourceLimits);
  return size;
}

function resolvePageExportSourceLimits(
  mode: NonNullable<PageExportCaptureOptions["resolutionMode"]>,
): PageExportRasterLimits {
  if (mode === "strict-safe") return SAFE_PAGE_EXPORT_RASTER_LIMITS;
  return mode === "original"
    ? ORIGINAL_PAGE_EXPORT_RASTER_LIMITS
    : PAGE_EXPORT_SOURCE_RASTER_LIMITS;
}

function resolvePageExportOutputLimits(
  mode: NonNullable<PageExportCaptureOptions["resolutionMode"]>,
): PageExportRasterLimits {
  return mode === "original"
    ? ORIGINAL_PAGE_EXPORT_RASTER_LIMITS
    : SAFE_PAGE_EXPORT_RASTER_LIMITS;
}

function resolvePageExportOutputSize(
  sourceSize: PageExportRasterSize,
  label: string,
  mode: NonNullable<PageExportCaptureOptions["resolutionMode"]>,
): PageExportRasterSize {
  assertPageExportRasterBudget(
    sourceSize,
    label,
    resolvePageExportSourceLimits(mode),
  );
  return mode === "safe-downscale"
    ? fitPageExportRasterSize(sourceSize)
    : { ...sourceSize };
}

function resolveExportViewportSize(
  size: PageExportRasterSize,
  mode: NonNullable<PageExportCaptureOptions["resolutionMode"]>,
): PageExportRasterSize {
  // Original-size artwork uses explicit dimensions on a max-content stage.
  // CDP captures the full clip beyond the viewport, so avoid allocating
  // another page-sized backing surface for the hidden window.
  const limit =
    mode === "original"
      ? ORIGINAL_EXPORT_VIEWPORT_SIDE_PX
      : MAX_EXPORT_VIEWPORT_SIDE_PX;
  return {
    width: Math.min(size.width, limit),
    height: Math.min(size.height, limit),
  };
}

async function waitForExportRenderReady(
  win: BrowserWindow,
  resolutionMode: NonNullable<PageExportCaptureOptions["resolutionMode"]>,
  signal: AbortSignal,
): Promise<
  PageExportRasterSize & { canReplacePage?: boolean; canVerifyLayer?: boolean }
> {
  const timeoutMs =
    resolutionMode === "original"
      ? ORIGINAL_RENDER_READY_TIMEOUT_MS
      : RENDER_READY_TIMEOUT_MS;
  const value: unknown = await withTimeout(
    win.webContents.executeJavaScript(`
    new Promise((resolve, reject) => {
      const startedAt = Date.now();
      let observer;
      let deadline;
      const finish = () => {
        if (observer) {
          observer.disconnect();
          clearTimeout(deadline);
        }
      };
      const tick = () => {
        const body = document.body;
        const renderError = body && body.dataset.error;
        if (renderError) {
          finish();
          reject(new Error("PNG export render failed: " + renderError));
          return;
        }
        if (body && body.dataset.ready === "1") {
          finish();
          resolve({
            canReplacePage: typeof globalThis.replaceExportPage === "function",
            canVerifyLayer: typeof globalThis.crypto?.subtle?.digest === "function",
            width: Number(body.dataset.outputWidth),
            height: Number(body.dataset.outputHeight),
          });
          return;
        }
        if (Date.now() - startedAt > ${timeoutMs}) {
          finish();
          reject(new Error("PNG export render timeout"));
          return;
        }
        if (!body || typeof MutationObserver !== "function") {
          setTimeout(tick, 40);
        } else if (!observer) {
          observer = new MutationObserver(tick);
          observer.observe(body, {attributes: true, attributeFilter: ["data-ready", "data-error"]});
          deadline = setTimeout(() => {
            finish();
            reject(new Error("PNG export render timeout"));
          }, ${timeoutMs});
        }
      };
      tick();
    })
  `),
    timeoutMs,
    "PNG export renderer readiness timeout",
    signal,
  );
  if (!isPageExportRasterSizeShape(value)) {
    throw new Error("PNG export renderer returned an invalid output size.");
  }
  return value;
}

function isPageExportRasterSizeShape(
  value: unknown,
): value is PageExportRasterSize {
  return (
    typeof value === "object" &&
    value !== null &&
    "width" in value &&
    typeof value.width === "number" &&
    "height" in value &&
    typeof value.height === "number"
  );
}
