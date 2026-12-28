import { resolveDemotedBlockFontId } from "../shared/demotedBlockFonts";
import {
  automaticFontChoicesSchema,
  canMatchRegisteredFont,
  editorialFontFaces,
} from "../shared/automaticFontChoices";
import {
  DEFAULT_BLOCK_FONT_ID,
  getPrioritizedBuiltInBlockFonts,
} from "../shared/blockFontCatalog";
import type { CustomFont, FontPreferences } from "../shared/libraryTypes";

function knownFontIds(customFonts: readonly CustomFont[]): Set<string> {
  return new Set([
    DEFAULT_BLOCK_FONT_ID,
    ...getPrioritizedBuiltInBlockFonts("ko").map((font) => font.id),
    ...customFonts.map((font) => font.id),
  ]);
}

function normalizeKnownIds(
  value: unknown,
  knownIds: ReadonlySet<string>,
): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    const candidate =
      typeof raw === "string" ? resolveDemotedBlockFontId(raw) : raw;
    if (
      typeof candidate === "string" &&
      knownIds.has(candidate) &&
      !seen.has(candidate)
    ) {
      seen.add(candidate);
      result.push(candidate);
    }
  }
  return result;
}

export function normalizeFontPreferences(
  value: unknown,
  customFonts: readonly CustomFont[],
): FontPreferences {
  const data =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const knownIds = knownFontIds(customFonts);
  const requestedDefault =
    typeof data.defaultFontId === "string"
      ? resolveDemotedBlockFontId(data.defaultFontId)
      : "";
  const defaultFontId = knownIds.has(requestedDefault)
    ? requestedDefault
    : DEFAULT_BLOCK_FONT_ID;
  const hiddenIds = normalizeKnownIds(data.hiddenIds, knownIds);
  const matches = automaticFontChoicesSchema.safeParse(data.autoMatches);
  const available = new Set(customFonts.map((font) => font.id));
  const autoMatches = matches.success
    ? matches.data.filter(
        ({ id, reference, weight }) =>
          !hiddenIds.includes(id) &&
          canMatchRegisteredFont(id) &&
          editorialFontFaces.some(
            (face) => face.id === reference && face.weight === weight,
          ) &&
          available.delete(id),
      )
    : [];
  return {
    ...(autoMatches.length ? { autoMatches } : {}),
    favoriteIds: normalizeKnownIds(data.favoriteIds, knownIds),
    orderedIds: normalizeKnownIds(data.orderedIds, knownIds),
    hiddenIds,
    defaultFontId,
  };
}
