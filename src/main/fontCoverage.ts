import type {
  AutomaticFontCandidate,
  AutomaticFontUnicodeRange,
} from "../shared/fontMatchingTypes";

import type { UiLocale } from "../shared/uiLocales";

const LOCALE_PROBES: Readonly<Record<UiLocale, readonly number[]>> = {
  ko: [0xac00, 0xb098, 0xd55c],
  en: [0x41, 0x61, 0x30],
  ja: [0x3042, 0x30a2, 0x65e5],
  "zh-Hans": [0x4e2d, 0x56fd],
  "zh-Hant": [0x4e2d, 0x570b],
};

export function resolveSupportedLocales(
  ranges: readonly AutomaticFontUnicodeRange[],
): UiLocale[] {
  return (Object.entries(LOCALE_PROBES) as Array<[UiLocale, readonly number[]]>)
    .filter(([, probes]) =>
      probes.every((codePoint) => rangesContainCodePoint(ranges, codePoint)),
    )
    .map(([locale]) => locale);
}

type Coverage = Pick<AutomaticFontCandidate, "unicodeRanges" | "emptyGlyphs">;

function hasBlank(mask: string, c: number) {
  return (mask.charCodeAt(c >>> 3) & (1 << (c & 7))) !== 0;
}

export function fontCandidateSupportsCodePoint(
  candidate: Coverage,
  codePoint: number,
) {
  return (
    isIgnorableCodePoint(codePoint) ||
    ((!candidate.emptyGlyphs || !hasBlank(candidate.emptyGlyphs, codePoint)) &&
      rangesContainCodePoint(candidate.unicodeRanges, codePoint))
  );
}

export function fontCandidateSupportsText(
  candidate: Coverage,
  text: string,
): boolean {
  for (const character of text) {
    const codePoint = character.codePointAt(0);
    if (
      codePoint !== undefined &&
      !fontCandidateSupportsCodePoint(candidate, codePoint)
    ) {
      return false;
    }
  }
  return true;
}

export function fontCandidateCoversRange(
  candidate: Coverage,
  startCodePoint: number,
  endCodePoint: number,
): boolean {
  if (!isValidCodePointRange(startCodePoint, endCodePoint)) {
    return false;
  }
  if (candidate.emptyGlyphs)
    return (
      countFontCandidateCodePointsInRange(
        candidate,
        startCodePoint,
        endCodePoint,
      ) ===
      endCodePoint - startCodePoint + 1
    );
  let cursor = startCodePoint;
  for (const [start, end] of candidate.unicodeRanges) {
    if (end < cursor) continue;
    if (start > cursor) return false;
    cursor = Math.max(cursor, end + 1);
    if (cursor > endCodePoint) return true;
  }
  return false;
}

export function countFontCandidateCodePointsInRange(
  candidate: Coverage,
  startCodePoint: number,
  endCodePoint: number,
): number {
  if (!isValidCodePointRange(startCodePoint, endCodePoint)) {
    return 0;
  }
  return candidate.unicodeRanges.reduce((count, [start, end]) => {
    const overlapStart = Math.max(start, startCodePoint);
    const overlapEnd = Math.min(end, endCodePoint);
    if (candidate.emptyGlyphs) {
      const limit = Math.min(overlapEnd, 0xffff);
      for (let point = overlapStart; point <= limit; point++)
        if (hasBlank(candidate.emptyGlyphs, point)) count--;
    }
    return (
      count + (overlapStart <= overlapEnd ? overlapEnd - overlapStart + 1 : 0)
    );
  }, 0);
}

function rangesContainCodePoint(
  ranges: readonly AutomaticFontUnicodeRange[],
  codePoint: number,
): boolean {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const range = ranges[middle];
    if (codePoint < range[0]) {
      high = middle - 1;
    } else if (codePoint > range[1]) {
      low = middle + 1;
    } else {
      return true;
    }
  }
  return false;
}

function isValidCodePointRange(
  startCodePoint: number,
  endCodePoint: number,
): boolean {
  return (
    Number.isInteger(startCodePoint) &&
    Number.isInteger(endCodePoint) &&
    startCodePoint >= 0 &&
    startCodePoint <= endCodePoint &&
    endCodePoint <= 0x10ffff
  );
}

function isIgnorableCodePoint(codePoint: number): boolean {
  return (
    codePoint <= 0x20 ||
    codePoint === 0x200b ||
    codePoint === 0x200c ||
    codePoint === 0x200d ||
    codePoint === 0xfe0e ||
    codePoint === 0xfe0f
  );
}
