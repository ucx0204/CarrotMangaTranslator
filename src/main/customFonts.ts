import { resolveDemotedBlockFontId } from "../shared/demotedBlockFonts";
import { automaticFontChoicesSchema } from "../shared/automaticFontChoices";
import { normalizeFontPreferences } from "./customFontPreferences";
import { preserveDemotedFonts } from "./demotedFontMigration";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  basename,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { randomUUID } from "node:crypto";
import { DEFAULT_BLOCK_FONT_ID } from "../shared/blockFontCatalog";
import type {
  CustomFont,
  FontLibrarySnapshot,
  FontPreferences,
} from "../shared/libraryTypes";
import { getAppPaths } from "./appPaths";
import {
  ALLOWED_FONT_EXTENSIONS,
  sanitizeFontLabel,
  normalizeFontUuid,
} from "./customFontFileValidation";
import { logError } from "./logger";
import { registerCustomFontFile } from "./customFontRegistration";
import { validateCustomFontLoad } from "./customFontLoadValidation";

export type CustomFontLibraryDependencies = {
  validateFontLoad: (bytes: Buffer) => Promise<void>;
  /** Suppress directory creation and legacy migration in query methods only. */
  readOnlyQueries?: boolean;
  getFontsDirectory: () => string;
  getLegacyBundledFontsDirectory?: () => string;
  reportError: (message: string, error: unknown) => void;
};

export type CustomFontLibrary = {
  listCustomFonts: () => CustomFont[];
  readFontPreferences: (customFonts?: readonly CustomFont[]) => FontPreferences;
  saveFontPreferences: (
    value: unknown,
    customFonts?: readonly CustomFont[],
  ) => FontPreferences;
  getFontLibrarySnapshot: () => FontLibrarySnapshot;
  readAutomaticFontMatches: () =>
    | {
        customFonts: CustomFont[];
        autoMatches: NonNullable<FontPreferences["autoMatches"]>;
      }
    | undefined;
  registerCustomFontFromFile: (sourcePath: string) => Promise<CustomFont>;
  removeCustomFont: (id: string) => CustomFont[];
  resolveCustomFontFilePath: (
    id: string,
    fonts?: readonly CustomFont[],
  ) => string | null;
};

const productionDependencies: CustomFontLibraryDependencies = {
  validateFontLoad: validateCustomFontLoad,
  getFontsDirectory: () => getAppPaths().fontsDir,
  getLegacyBundledFontsDirectory: () => {
    const paths = getAppPaths();
    return paths.isPackaged
      ? join(paths.repoRoot, "out/renderer/assets/fonts")
      : join(paths.repoRoot, "src/renderer/src/assets/fonts");
  },
  reportError: logError,
};

export function createCustomFontLibrary(
  dependencies: CustomFontLibraryDependencies,
): CustomFontLibrary {
  return {
    listCustomFonts: () => listCustomFontsWith(dependencies),
    readFontPreferences: (fonts) =>
      readFontPreferencesWith(dependencies, fonts),
    saveFontPreferences: (value, fonts) =>
      saveFontPreferencesWith(dependencies, value, fonts),
    getFontLibrarySnapshot: () => getFontLibrarySnapshotWith(dependencies),
    readAutomaticFontMatches: () => readAutomaticFontMatchesWith(dependencies),
    registerCustomFontFromFile: (sourcePath) =>
      registerCustomFontFromFileWith(dependencies, sourcePath),
    removeCustomFont: (id) => removeCustomFontWith(dependencies, id),
    resolveCustomFontFilePath: (id, fonts) =>
      resolveCustomFontFilePathWith(dependencies, id, fonts),
  };
}

function fontsDir(dependencies: CustomFontLibraryDependencies): string {
  const dir = dependencies.getFontsDirectory();
  if (!dependencies.readOnlyQueries) mkdirSync(dir, { recursive: true });
  return dir;
}

const DEFAULT_FONT_PREFERENCES: FontPreferences = {
  favoriteIds: [],
  orderedIds: [],
  hiddenIds: [],
  defaultFontId: DEFAULT_BLOCK_FONT_ID,
};

export function isPathInside(rootPath: string, targetPath: string): boolean {
  const child = relative(rootPath, targetPath);
  return (
    child === "" || (!!child && !child.startsWith("..") && !isAbsolute(child))
  );
}

function isSafeFontFileName(id: string, fileName: string): boolean {
  if (!fileName || fileName.includes("\0") || basename(fileName) !== fileName) {
    return false;
  }
  const ext = extname(fileName).toLowerCase();
  return ALLOWED_FONT_EXTENSIONS.has(ext) && fileName === `${id}${ext}`;
}

function resolveFontFilePath(
  fontsRoot: string,
  id: string,
  fileName: string,
): string | null {
  if (!isSafeFontFileName(id, fileName)) {
    return null;
  }
  const resolvedRoot = resolve(fontsRoot);
  const filePath = resolve(resolvedRoot, fileName);
  return isPathInside(resolvedRoot, filePath) ? filePath : null;
}

function normalizeCustomFont(value: unknown): CustomFont | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const font = value as Record<string, unknown>;
  const id = normalizeFontUuid(font.id);
  if (
    !id ||
    typeof font.label !== "string" ||
    typeof font.family !== "string" ||
    typeof font.fileName !== "string"
  ) {
    return null;
  }
  if (
    font.family !== `MGTUser-${id}` ||
    !isSafeFontFileName(id, font.fileName)
  ) {
    return null;
  }
  return {
    id,
    label: sanitizeFontLabel(font.label),
    family: `MGTUser-${id}`,
    fileName: font.fileName,
  };
}

function resolveExistingFontFilePath(
  font: CustomFont,
  fontsRoot: string,
): string | null {
  const filePath = resolveFontFilePath(fontsRoot, font.id, font.fileName);
  if (!filePath) {
    return null;
  }

  try {
    if (!statSync(filePath).isFile()) {
      return null;
    }
    const realRoot = realpathSync(resolve(fontsRoot));
    const realFilePath = realpathSync(filePath);
    return isPathInside(realRoot, realFilePath) ? filePath : null;
  } catch (_error) {
    return null;
  }
}

export const listCustomFonts = (): CustomFont[] =>
  listCustomFontsWith(productionDependencies);

function listCustomFontsWith(
  dependencies: CustomFontLibraryDependencies,
  selected?: ReadonlySet<string>,
): CustomFont[] {
  try {
    const legacyDirectory = dependencies.getLegacyBundledFontsDirectory?.();
    if (legacyDirectory && !dependencies.readOnlyQueries)
      preserveDemotedFonts(fontsDir(dependencies), legacyDirectory);
    const path = join(fontsDir(dependencies), "index.json");
    if (!existsSync(path)) {
      return [];
    }
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(parsed)) {
      return [];
    }
    const root = fontsDir(dependencies);
    return parsed
      .map(normalizeCustomFont)
      .filter((font): font is CustomFont => Boolean(font))
      .filter((font) => !selected || selected.has(font.id))
      .filter((font) => Boolean(resolveExistingFontFilePath(font, root)));
  } catch (error) {
    dependencies.reportError("Failed to read custom fonts index", error);
    return [];
  }
}

function saveIndex(
  dependencies: CustomFontLibraryDependencies,
  fonts: CustomFont[],
): void {
  const safeFonts = fonts
    .map(normalizeCustomFont)
    .filter((font): font is CustomFont => Boolean(font));
  const targetPath = join(fontsDir(dependencies), "index.json");
  const tempPath = `${targetPath}.${process.pid}.tmp`;
  writeFileSync(tempPath, JSON.stringify(safeFonts, null, 2), "utf8");
  renameSync(tempPath, targetPath);
}

export function readFontPreferences(
  customFonts: readonly CustomFont[] = listCustomFonts(),
): FontPreferences {
  return readFontPreferencesWith(productionDependencies, customFonts);
}

function readFontPreferencesWith(
  dependencies: CustomFontLibraryDependencies,
  customFonts: readonly CustomFont[] = listCustomFontsWith(dependencies),
): FontPreferences {
  const data = readStoredFontPreferences(dependencies);
  return data === undefined
    ? { ...DEFAULT_FONT_PREFERENCES }
    : normalizeFontPreferences(data, customFonts);
}

function readStoredFontPreferences(
  dependencies: CustomFontLibraryDependencies,
) {
  const path = join(fontsDir(dependencies), "preferences.json");
  if (!existsSync(path)) return;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    dependencies.reportError("Failed to read font preferences", error);
  }
}

// Chapter matching must not walk an unrelated font collection on every run.
function readAutomaticFontMatchesWith(
  dependencies: CustomFontLibraryDependencies,
) {
  const data = readStoredFontPreferences(dependencies);
  if (!data || typeof data !== "object" || !("autoMatches" in data)) return;
  const selected = automaticFontChoicesSchema.safeParse(data.autoMatches);
  if (!selected.success || !selected.data.length) return;
  const ids = new Set(selected.data.map(({ id }) => id));
  const customFonts = listCustomFontsWith(dependencies, ids);
  const { autoMatches } = normalizeFontPreferences(data, customFonts);
  if (autoMatches) return { customFonts, autoMatches };
}

export function saveFontPreferences(
  value: unknown,
  customFonts: readonly CustomFont[] = listCustomFonts(),
): FontPreferences {
  return saveFontPreferencesWith(productionDependencies, value, customFonts);
}

function saveFontPreferencesWith(
  dependencies: CustomFontLibraryDependencies,
  value: unknown,
  customFonts: readonly CustomFont[] = listCustomFontsWith(dependencies),
): FontPreferences {
  const preferences = normalizeFontPreferences(value, customFonts);
  const targetPath = join(fontsDir(dependencies), "preferences.json");
  const tempPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, JSON.stringify(preferences, null, 2), "utf8");
    renameSync(tempPath, targetPath);
  } finally {
    if (existsSync(tempPath)) {
      rmSync(tempPath, { force: true });
    }
  }
  return preferences;
}

export const getFontLibrarySnapshot = (): FontLibrarySnapshot =>
  getFontLibrarySnapshotWith(productionDependencies);

function getFontLibrarySnapshotWith(
  dependencies: CustomFontLibraryDependencies,
): FontLibrarySnapshot {
  const customFonts = listCustomFontsWith(dependencies);
  return {
    customFonts,
    preferences: readFontPreferencesWith(dependencies, customFonts),
  };
}

export function registerCustomFontFromFile(
  sourcePath: string,
): Promise<CustomFont> {
  return registerCustomFontFromFileWith(productionDependencies, sourcePath);
}

function registerCustomFontFromFileWith(
  dependencies: CustomFontLibraryDependencies,
  sourcePath: string,
): Promise<CustomFont> {
  return registerCustomFontFile(
    {
      validateFontLoad: dependencies.validateFontLoad,
      listFonts: () => listCustomFontsWith(dependencies),
      saveFonts: (fonts) => saveIndex(dependencies, fonts),
      getFontsDirectory: () => fontsDir(dependencies),
    },
    sourcePath,
  );
}

export function removeCustomFont(id: string): CustomFont[] {
  return removeCustomFontWith(productionDependencies, id);
}

function removeCustomFontWith(
  dependencies: CustomFontLibraryDependencies,
  id: string,
): CustomFont[] {
  const normalizedId = normalizeFontUuid(resolveDemotedBlockFontId(id));
  if (!normalizedId) {
    return listCustomFontsWith(dependencies);
  }
  const fonts = listCustomFontsWith(dependencies);
  const target = fonts.find((font) => font.id === normalizedId);
  if (target) {
    const fontPath = resolveExistingFontFilePath(
      target,
      fontsDir(dependencies),
    );
    try {
      if (fontPath) {
        rmSync(fontPath, { force: true });
      }
    } catch (error) {
      dependencies.reportError("Failed to delete custom font file", {
        id: normalizedId,
        error,
      });
    }
  }
  const remaining = fonts.filter((font) => font.id !== normalizedId);
  saveIndex(dependencies, remaining);
  saveFontPreferencesWith(
    dependencies,
    readFontPreferencesWith(dependencies, fonts),
    remaining,
  );
  return remaining;
}

export function resolveCustomFontFilePath(
  id: string,
  fonts?: readonly CustomFont[],
): string | null {
  return resolveCustomFontFilePathWith(productionDependencies, id, fonts);
}

function resolveCustomFontFilePathWith(
  dependencies: CustomFontLibraryDependencies,
  id: string,
  fonts?: readonly CustomFont[],
): string | null {
  const normalizedId = normalizeFontUuid(resolveDemotedBlockFontId(id));
  if (!normalizedId) {
    return null;
  }
  const candidate = (fonts ?? listCustomFontsWith(dependencies)).find(
    (candidate) => candidate.id === normalizedId,
  );
  const font = normalizeCustomFont(candidate);
  if (!font) return null;
  return resolveExistingFontFilePath(font, fontsDir(dependencies));
}
