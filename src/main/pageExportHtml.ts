import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type {
  CustomFont,
  FontPreferences,
  MangaPage,
} from "../shared/libraryTypes";
import {
  PAGE_EXPORT_ASSET_DIRECTORY,
  type PageExportDocumentData,
  PAGE_EXPORT_RUNTIME_FILE,
  PAGE_EXPORT_STYLES_FILE,
} from "../shared/pageExportContracts";
import type {
  PageExportRasterSize,
  PageExportResolutionMode,
} from "../shared/pageExportLimits";
import { getAppPaths } from "./appPaths";
import {
  listCustomFonts,
  readFontPreferences,
  resolveCustomFontFilePath,
} from "./customFonts";

export type PageExportHtmlSource = {
  buildHtml: (
    page: MangaPage,
    imageSrc: string,
    outputSize: PageExportRasterSize,
    options?: PageExportHtmlOptions,
  ) => string;
};

export type PageExportUpdate =
  string | { digest: string; prefixLength: number; selection: string };

export type PageExportHtmlOptions = {
  collectDocument?: (identity: string, payload: PageExportUpdate) => void;
  resolutionMode?: PageExportResolutionMode;
  sourceSize?: PageExportRasterSize;
  transparentBackground?: boolean;
  visibleBlockIds?: string[];
};

export type PageExportHtmlDependencies = {
  assetDirectories: () => readonly string[];
  rendererStylesheet: () => string | null;
  fonts: {
    list: () => CustomFont[];
    readPreferences: (fonts: readonly CustomFont[]) => FontPreferences;
    resolveFilePath: (
      id: string,
      fonts?: readonly CustomFont[],
    ) => string | null;
  };
};

export function createPageExportHtmlSource(
  dependencies: PageExportHtmlDependencies,
): PageExportHtmlSource {
  return {
    buildHtml: (page, imageSrc, outputSize, options) =>
      buildPageExportHtmlWith(
        dependencies,
        page,
        imageSrc,
        outputSize,
        options,
      ),
  };
}

export function buildPageExportHtml(
  page: MangaPage,
  imageSrc: string,
  outputSize: PageExportRasterSize,
  options?: PageExportHtmlOptions,
): string {
  return buildPageExportHtmlWith(
    createProductionPageExportHtmlDependencies(),
    page,
    imageSrc,
    outputSize,
    options,
  );
}

function buildPageExportHtmlWith(
  dependencies: PageExportHtmlDependencies,
  page: MangaPage,
  imageSrc: string,
  outputSize: PageExportRasterSize,
  options: PageExportHtmlOptions = {},
): string {
  const assets = findPageExportAssets(dependencies.assetDirectories());
  const rendererStylesheet = dependencies.rendererStylesheet();
  if (!rendererStylesheet) {
    throw new Error("Renderer stylesheet is missing for page export.");
  }
  const customFonts = dependencies.fonts.list();
  const revisions: (string | undefined)[] = [
    rendererStylesheet,
    assets.stylesHref,
    assets.runtimeHref,
  ].map((href) => fileRevision(href, true));
  const customFontFaces = buildCustomFontFaces(
    customFonts,
    dependencies.fonts.resolveFilePath,
    revisions,
  );
  const data: PageExportDocumentData = {
    fontLibrary: {
      customFonts,
      preferences: dependencies.fonts.readPreferences(customFonts),
    },
    imageSrc,
    outputSize,
    sourceSize: options.sourceSize ?? outputSize,
    resolutionMode: options.resolutionMode ?? "safe-downscale",
    page: {
      id: page.id,
      name: page.name,
      width: page.width,
      height: page.height,
      blocks: page.blocks,
    },
    ...(options.transparentBackground ? { transparentBackground: true } : {}),
    ...(options.visibleBlockIds
      ? { visibleBlockIds: options.visibleBlockIds }
      : {}),
  };
  const payload = safeScriptJson(data);
  if (options.collectDocument && revisions.every(Boolean)) {
    const identity = JSON.stringify([
      dirname(page.imagePath),
      assets,
      rendererStylesheet,
      customFontFaces,
      revisions,
    ]);
    const update = reusablePageUpdate(data, payload);
    if (update !== undefined) {
      options.collectDocument(
        typeof update === "string" ? identity : identity + update.digest,
        update,
      );
    }
  }
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: mgt-image:; font-src data: mgt-font: file:; style-src 'unsafe-inline' file:; script-src file:; base-uri 'none'; form-action 'none';" />
<link rel="stylesheet" href="${escapeHtml(rendererStylesheet)}" />
<link rel="stylesheet" href="${escapeHtml(assets.stylesHref)}" />
<style data-mgt-custom-fonts>${customFontFaces}</style>
</head>
<body>
<div class="page-export-stage" id="stage"></div>
<script id="page-export-data" type="application/json">${payload}</script>
<script src="${escapeHtml(assets.runtimeHref)}" defer></script>
</body>
</html>`;
}

function reusablePageUpdate(
  data: PageExportDocumentData,
  payload: string,
): PageExportUpdate | undefined {
  if (payload.length <= 1024 * 1024) return payload;
  // A PSD can repeat several MiB of generated art for each text layer.
  // Bound the renderer's UTF-8 scratch space and keep larger records on
  // the original full-document path.
  if (
    !data.transparentBackground ||
    data.visibleBlockIds?.length !== 1 ||
    payload.length > 4 * 1024 * 1024
  )
    return;
  // Only a single visibility field at the end of the document may change.
  const selection = safeScriptJson(data.visibleBlockIds) + "}";
  if (
    selection.length > 2048 ||
    !payload.endsWith(',"visibleBlockIds":' + selection)
  )
    return;
  const prefixLength = payload.length - selection.length;
  const digest = createHash("sha256")
    .update(payload.slice(0, prefixLength))
    .digest("base64");
  return { digest, prefixLength, selection };
}

function fileRevision(href: string, appAsset = false) {
  try {
    const url = new URL(href);
    let stat = statSync(url, { bigint: true });
    // Electron synthesizes a new inode on every stat of an ASAR member.
    // Use the physical package revision only for our bundled app assets.
    if (appAsset && url.pathname.includes("/app.asar/")) {
      const { isPackaged, repoRoot } = getAppPaths();
      if (isPackaged && isPathInside(repoRoot, fileURLToPath(url))) {
        const nativeFs: typeof import("node:fs") = require("node:original-fs");
        stat = nativeFs.lstatSync(repoRoot, { bigint: true });
      }
    }
    if (!stat.isFile()) return;
    return [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs, stat.size].join(
      "/",
    );
  } catch (_error) {
    // A failed version probe only disables reuse. Keep the regular load and
    // its missing-font diagnostics in charge of availability.
    return undefined;
  }
}

function buildCustomFontFaces(
  fonts: CustomFont[],
  resolveFilePath: (id: string, fonts?: readonly CustomFont[]) => string | null,
  revisions: (string | undefined)[],
): string {
  return fonts
    .flatMap((font) => {
      const fontPath = resolveFilePath(font.id, fonts);
      if (!fontPath) return [];
      const fileUrl = pathToFileURL(fontPath).toString();
      revisions.push(fileRevision(fileUrl));
      return `@font-face { font-family: "${escapeCssString(font.family)}"; src: url("${escapeCssString(fileUrl)}"); font-display: swap; }`;
    })
    .join("\n");
}

function findPageExportAssets(assetDirectories: readonly string[]): {
  runtimeHref: string;
  stylesHref: string;
} {
  for (const assetDir of new Set(assetDirectories)) {
    const runtimeHref = resolveExistingFileUrlInside(
      assetDir,
      join(assetDir, PAGE_EXPORT_RUNTIME_FILE),
    );
    const stylesHref = resolveExistingFileUrlInside(
      assetDir,
      join(assetDir, PAGE_EXPORT_STYLES_FILE),
    );
    if (runtimeHref && stylesHref) return { runtimeHref, stylesHref };
  }
  throw new Error(
    `Page export assets are missing (${PAGE_EXPORT_RUNTIME_FILE}, ${PAGE_EXPORT_STYLES_FILE}). Run npm run compile:electron.`,
  );
}

function createProductionPageExportHtmlDependencies(): PageExportHtmlDependencies {
  return {
    assetDirectories: () => {
      const appPaths = getAppPaths();
      return [
        resolve(__dirname, `../${PAGE_EXPORT_ASSET_DIRECTORY}`),
        resolve(appPaths.repoRoot, "out", PAGE_EXPORT_ASSET_DIRECTORY),
      ];
    },
    rendererStylesheet: findRendererStylesheet,
    fonts: {
      list: listCustomFonts,
      readPreferences: readFontPreferences,
      resolveFilePath: resolveCustomFontFilePath,
    },
  };
}

function findRendererStylesheet(): string | null {
  const appPaths = getAppPaths();
  if (!appPaths.isPackaged) {
    const sourceStylesheet = resolveExistingFileUrlInside(
      appPaths.repoRoot,
      join(appPaths.repoRoot, "src", "renderer", "src", "styles.css"),
    );
    if (sourceStylesheet) return sourceStylesheet;
  }
  const rendererDir = resolve(__dirname, "../renderer");
  return (
    findRendererStylesheetFromIndex(rendererDir) ??
    findRendererStylesheetFromAssets(join(rendererDir, "assets"))
  );
}

function findRendererStylesheetFromIndex(rendererDir: string): string | null {
  const indexPath = join(rendererDir, "index.html");
  if (!existsSync(indexPath)) return null;
  const match = readFileSync(indexPath, "utf8").match(
    /<link[^>]+href=["']([^"']+index-[^"']+\.css)["']/i,
  );
  if (!match?.[1]) return null;
  const relativeHref = match[1]
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "");
  return resolveExistingFileUrlInside(
    rendererDir,
    resolve(rendererDir, relativeHref),
  );
}

function findRendererStylesheetFromAssets(assetDir: string): string | null {
  if (!existsSync(assetDir)) return null;
  const cssFile = readdirSync(assetDir)
    .filter((file) => /^index-.*\.css$/i.test(file))
    .sort()
    .at(-1);
  return cssFile
    ? resolveExistingFileUrlInside(assetDir, join(assetDir, cssFile))
    : null;
}

function resolveExistingFileUrlInside(
  rootPath: string,
  targetPath: string,
): string | null {
  const resolvedRoot = resolve(rootPath);
  const resolvedTarget = resolve(targetPath);
  if (
    !isPathInside(resolvedRoot, resolvedTarget) ||
    !existsSync(resolvedTarget)
  ) {
    return null;
  }
  return pathToFileURL(resolvedTarget).toString();
}

function isPathInside(rootPath: string, targetPath: string): boolean {
  const child = relative(rootPath, targetPath);
  return (
    child === "" || (!!child && !child.startsWith("..") && !isAbsolute(child))
  );
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (char) => {
    if (char === "&") return "&amp;";
    if (char === "<") return "&lt;";
    if (char === ">") return "&gt;";
    return "&quot;";
  });
}

function escapeCssString(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\d ")
    .replace(/\n/g, "\\a ");
}

function safeScriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
