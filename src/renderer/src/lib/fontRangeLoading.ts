import type { resolveBlockFontPunctuationFallback } from "../../../shared/blockFontPunctuationFallback";

type Companion = ReturnType<typeof resolveBlockFontPunctuationFallback>;
const rangesBySet = new WeakMap<FontFaceSet, Map<string, Uint8Array>>();

// FontFaceSet.load fetches every matching family in the stack, even when
// the first face supplies the whole line. Only defer the additional backup
// when all cuts of a bundled family declare the same complete subset.
export function preloadFamily(
  family: string,
  companion: Companion,
  text: string,
) {
  if (!companion || typeof document === "undefined") return family;
  const backup =
    companion.secondary ?? (companion.checkRange ? companion : undefined);
  if (!backup) return family;
  const source = companion.secondary
    ? companion.cssFamily
    : family.split(",")[0];
  const coverage = declaredCoverage(document.fonts, source);
  if (!coverage) return family;
  for (const c of text.normalize("NFC")) {
    if (c.length !== 1 || !coverage[c.charCodeAt(0)]) return family;
  }
  return family.replace(`, ${backup.cssFamily}`, "");
}

function declaredCoverage(fonts: FontFaceSet, source: string) {
  if (!fonts?.values) return;
  const cache = rangesBySet.get(fonts) ?? new Map<string, Uint8Array>();
  if (cache.has(source)) return cache.get(source);
  let descriptor: string | undefined;
  for (const face of fonts.values()) {
    if (`"${face.family}"` !== source) continue;
    if (descriptor && descriptor !== face.unicodeRange) return;
    descriptor = face.unicodeRange;
  }
  if (!descriptor) return;
  const coverage = parseBmpCoverage(descriptor);
  if (!coverage) return;
  cache.set(source, coverage);
  rangesBySet.set(fonts, cache);
  return coverage;
}

function parseBmpCoverage(descriptor: string) {
  const coverage = new Uint8Array(0x10000);
  for (const range of descriptor.split(",")) {
    const match = /^U\+([0-9a-f]{1,4})(?:-([0-9a-f]{1,4}))?$/i.exec(
      range.trim(),
    );
    if (!match) return;
    const first = parseInt(match[1], 16);
    const last = match[2] ? parseInt(match[2], 16) : first;
    coverage.fill(1, first, last + 1);
  }
  return coverage;
}
