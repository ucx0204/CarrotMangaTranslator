import { resolveBlockDisplayText } from "../../../shared/blockDisplayText";
import { resolveFontWeight } from "../../../shared/blockFontWeight";
import {
  DEFAULT_BLOCK_FONT_ID,
  isBuiltInBlockFontId,
} from "../../../shared/blockFontCatalog";
import { parseRichText } from "../../../shared/richTextMarkup";
import {
  resolveBlockFontPunctuationFallback,
  supportsBlockFontFallback,
} from "../../../shared/blockFontPunctuationFallback";
import type { TranslationBlock } from "../../../shared/textTypes";
import { clearSourceFontFaceRatioCache } from "./sourceFontSizeMatching";
import {
  checkedSample,
  checkRegisteredInk,
  waitForRegisteredFallback,
  registeredFontRule,
} from "./registeredFontInk";
import { preloadFamily } from "./fontRangeLoading";
import {
  normalizeBlockFontFamily,
  resolveBlockFontFamily,
  type BlockFontCatalog,
} from "./fonts";

type BlockFontLoadRequest = {
  css: string;
  family: string;
  required: boolean;
  probe?: string;
};

export type BlockFontLoadReport = {
  failures: Array<{ css: string; error: unknown }>;
  missingFamilies: string[];
};

type BlockFontSet = {
  load: (font: string, text?: string) => Promise<FontFace[]>;
};

type BlockFontDocument = {
  fonts: BlockFontSet;
};

type BlockFontRequestOutcome = {
  faces?: FontFace[];
  error?: unknown;
};

type BlockFontRequestEntry = {
  status: "loading" | "ready";
  checked?: Set<string>;
  promise: Promise<BlockFontRequestOutcome>;
};

const BLOCK_FONT_LOAD_SAMPLE = "Aa가나다漢字かな";
const requestCacheByDocument = new WeakMap<
  BlockFontDocument,
  Map<string, BlockFontRequestEntry>
>();

export function createBlockFontLoadKey(
  blocks: Iterable<TranslationBlock>,
  catalog: BlockFontCatalog,
): string {
  return JSON.stringify(collectBlockFontLoadRequests(blocks, catalog));
}

export async function loadBlockFonts(
  targetDocument: BlockFontDocument,
  blocks: readonly TranslationBlock[],
  catalog: BlockFontCatalog,
): Promise<BlockFontLoadReport> {
  return loadBlockFontsForKey(
    targetDocument,
    createBlockFontLoadKey(blocks, catalog),
  );
}

export async function loadBlockFontsForKey(
  targetDocument: BlockFontDocument,
  loadKey: string,
): Promise<BlockFontLoadReport> {
  const requests = parseBlockFontLoadKey(loadKey);
  const outcomes = await Promise.all(
    requests.map((request) => prepareRequest(targetDocument, request)),
  );
  const failures: BlockFontLoadReport["failures"] = [];
  const missingFamilies = new Set<string>();
  requests.forEach((request, index) => {
    const outcome = outcomes[index] as BlockFontRequestOutcome;
    if ("error" in outcome) {
      failures.push({ css: request.css, error: outcome.error });
      return;
    }
    if (request.required && outcome.faces?.length === 0) {
      missingFamilies.add(request.family);
    }
  });
  return { failures, missingFamilies: [...missingFamilies] };
}

async function prepareRequest(
  doc: BlockFontDocument,
  request: BlockFontLoadRequest,
) {
  const css = request.css;
  const primary = request.probe ? css.split(",")[0] : css;
  const entry = loadBlockFontRequest(doc, css, primary);
  const outcome = await entry.promise;
  if (
    !request.probe ||
    !outcome.faces ||
    checkedSample(entry.checked, request.probe)
  )
    return outcome;
  const face = outcome.faces.find((f) =>
    request.family.startsWith(`"${f.family}",`),
  );
  // Loading a fallback must not conceal a missing registration on export.
  const rule = face && registeredFontRule(face.family);
  if (!rule) return { faces: [] };
  try {
    if (checkRegisteredInk(rule, request.probe)) {
      await doc.fonts.load(primary, BLOCK_FONT_LOAD_SAMPLE);
    }
    await waitForRegisteredFallback(css, request.probe);
    entry.checked ??= new Set();
    for (const char of request.probe) entry.checked.add(char);
  } catch (error) {
    requestCacheByDocument.get(doc)?.delete(request.css);
    return { error };
  }
  return outcome;
}

/** True only after every concrete face request in the key has settled. */
export function areBlockFontsReadyForKey(
  targetDocument: BlockFontDocument,
  loadKey: string,
): boolean {
  const requests = parseBlockFontLoadKey(loadKey);
  if (requests.length === 0) return true;
  const cache = requestCacheByDocument.get(targetDocument);
  return Boolean(
    cache &&
    requests.every(({ css, probe }) => {
      const entry = cache.get(css);
      return (
        entry?.status === "ready" &&
        (!probe || checkedSample(entry.checked, probe))
      );
    }),
  );
}

/** Font declarations can change when the custom-font library is refreshed. */
export function clearBlockFontLoadCache(
  targetDocument: BlockFontDocument,
): void {
  requestCacheByDocument.delete(targetDocument);
  clearSourceFontFaceRatioCache();
}

function loadBlockFontRequest(
  targetDocument: BlockFontDocument,
  css: string,
  primary: string,
): BlockFontRequestEntry {
  let cache = requestCacheByDocument.get(targetDocument);
  if (!cache) {
    cache = new Map();
    requestCacheByDocument.set(targetDocument, cache);
  }
  const existing = cache.get(css);
  if (existing) return existing;

  const promise = Promise.resolve()
    .then(() => targetDocument.fonts.load(primary, BLOCK_FONT_LOAD_SAMPLE))
    .then<BlockFontRequestOutcome, BlockFontRequestOutcome>(
      (faces) => {
        clearSourceFontFaceRatioCache();
        const current = cache.get(css);
        if (current) current.status = "ready";
        return { faces };
      },
      (error: unknown) => {
        // A transient load failure may recover on the next page visit.
        cache.delete(css);
        return { error };
      },
    );
  const entry: BlockFontRequestEntry = { promise, status: "loading" };
  cache.set(css, entry);
  return entry;
}

function collectBlockFontLoadRequests(
  blocks: Iterable<TranslationBlock>,
  catalog: BlockFontCatalog,
): BlockFontLoadRequest[] {
  const requests = new Map<string, BlockFontLoadRequest>();
  const probes = new Map<string, Set<string>>();
  for (const block of blocks) {
    const displayText = resolveBlockDisplayText(block);
    if (!displayText.trim()) continue;
    const { runs, plainText } = parseRichText(
      displayText,
      Boolean(block.bold),
      Boolean(block.italic),
      block.fontWeight,
    );
    for (const run of [
      {
        text: plainText,
        fontFamily: block.fontFamily,
        bold: Boolean(block.bold),
        fontWeight: block.fontWeight,
        italic: Boolean(block.italic),
      },
      ...runs,
    ]) {
      const fontId = run.fontFamily ?? block.fontFamily;
      const family = resolveBlockFontFamily(fontId, catalog);
      const id = resolveEffectiveFontId(fontId, catalog);
      const required = isManagedFont(id, catalog);
      const fallback = resolveBlockFontPunctuationFallback(id);
      const style = `${run.italic ? "italic" : "normal"} ${resolveFontWeight(run)} 16px`;
      const css = `${style} ${preloadFamily(family, fallback, run.text)}`;
      requests.set(css, { css, family, required });
      if (required && !isBuiltInBlockFontId(id))
        addProbe(probes, css, run.text);
      if (fallback && css.includes(fallback.cssFamily))
        addCompanion(requests, style, fallback, run.text);
    }
  }
  probes.forEach((chars, css) => {
    const request = requests.get(css);
    if (request) request.probe = [...chars].sort().join("");
  });
  return [...requests.values()].sort((left, right) =>
    left.css.localeCompare(right.css),
  );
}

function addCompanion(
  requests: Map<string, BlockFontLoadRequest>,
  style: string,
  fallback: NonNullable<ReturnType<typeof resolveBlockFontPunctuationFallback>>,
  text: string,
) {
  for (const character of text) {
    const needsExplicitRequest = fallback.checkRange
      ? fallback.characters.includes(character)
      : supportsBlockFontFallback(fallback, character);
    if (!needsExplicitRequest) continue;
    const css = `${style} ${fallback.cssFamily}`;
    requests.set(css, { css, family: fallback.cssFamily, required: true });
    return;
  }
}

function addProbe(probes: Map<string, Set<string>>, css: string, text: string) {
  const sample = probes.get(css) ?? new Set<string>();
  for (const char of text.normalize("NFC")) sample.add(char);
  probes.set(css, sample);
}

function resolveEffectiveFontId(
  fontFamily: string | undefined,
  catalog: BlockFontCatalog,
): string {
  return (
    normalizeBlockFontFamily(fontFamily, catalog) ??
    catalog.preferences.defaultFontId
  );
}

function isManagedFont(id: string, catalog: BlockFontCatalog): boolean {
  return (
    id !== DEFAULT_BLOCK_FONT_ID &&
    (isBuiltInBlockFontId(id) ||
      catalog.customFonts.some((font) => font.id === id))
  );
}

function parseBlockFontLoadKey(loadKey: string): BlockFontLoadRequest[] {
  if (!loadKey) return [];
  const parsed: unknown = JSON.parse(loadKey);
  if (!Array.isArray(parsed) || !parsed.every(isBlockFontLoadRequest)) {
    throw new Error("Invalid block font load key.");
  }
  return parsed;
}

function isBlockFontLoadRequest(value: unknown): value is BlockFontLoadRequest {
  return (
    typeof value === "object" &&
    value !== null &&
    "css" in value &&
    typeof value.css === "string" &&
    "family" in value &&
    typeof value.family === "string" &&
    "required" in value &&
    typeof value.required === "boolean" &&
    (!("probe" in value) || typeof value.probe === "string")
  );
}
