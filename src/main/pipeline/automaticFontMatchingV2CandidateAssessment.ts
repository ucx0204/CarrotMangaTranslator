import type { AutomaticFontCandidate } from "../../shared/fontMatchingTypes";
import { stripRichTextMarkup } from "../../shared/richTextMarkup";
import { fontCandidateSupportsCodePoint } from "../fontCoverage";
import {
  resolveBlockFontPunctuationFallback,
  supportsBlockFontFallback,
} from "../../shared/blockFontPunctuationFallback";
import type { TranslationFontAssessmentV2 } from "./fontMatchingDecisionV2";

const WIDTH_CLASS_SCALE: Readonly<Record<number, number>> = {
  1: 0.5,
  2: 0.625,
  3: 0.75,
  4: 0.875,
  5: 1,
  6: 1.125,
  7: 1.25,
  8: 1.5,
  9: 2,
};

export function assessAutomaticFontTranslations(
  candidates: readonly AutomaticFontCandidate[],
  translatedText: string,
): readonly TranslationFontAssessmentV2[] {
  const text = visibleAutomaticFontText(translatedText);
  const characters: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code !== undefined && !/^\s$/u.test(char)) characters.push(code);
  }
  const builtIns = new Map<string, AutomaticFontCandidate>();
  for (const candidate of candidates) {
    if (candidate.source === "built-in")
      builtIns.set(candidate.fontId, candidate);
  }
  return candidates.map((candidate) =>
    assessTranslation(candidate, characters, builtIns),
  );
}

export function visibleAutomaticFontText(translatedText: string) {
  return stripRichTextMarkup(translatedText).trim().normalize("NFC");
}

export function resolveAutomaticFontCandidateWidthScale(
  candidate: AutomaticFontCandidate,
): number {
  return WIDTH_CLASS_SCALE[Math.round(candidate.width)] ?? 1;
}

function countMissingGlyphs(
  candidate: AutomaticFontCandidate,
  visibleCharacters: readonly number[],
  builtIns: ReadonlyMap<string, AutomaticFontCandidate>,
  fallback: ReturnType<typeof resolveBlockFontPunctuationFallback>,
) {
  const first = fallback && builtIns.get(fallback.fontId);
  const second = fallback?.secondary && builtIns.get(fallback.secondary.fontId);
  let missingGlyphCount = 0;
  for (const code of visibleCharacters) {
    if (fontCandidateSupportsCodePoint(candidate, code)) continue;
    if (
      fallback &&
      supportsBlockFontFallback(fallback, String.fromCodePoint(code))
    ) {
      if (first && fontCandidateSupportsCodePoint(first, code)) continue;
      if (second && fontCandidateSupportsCodePoint(second, code)) continue;
    }
    missingGlyphCount++;
  }
  return missingGlyphCount;
}

function assessTranslation(
  candidate: AutomaticFontCandidate,
  visibleCharacters: readonly number[],
  builtIns: ReadonlyMap<string, AutomaticFontCandidate>,
): TranslationFontAssessmentV2 {
  const fallback =
    candidate.source === "built-in"
      ? resolveBlockFontPunctuationFallback(candidate.fontId)
      : null;
  const missingGlyphCount = countMissingGlyphs(
    candidate,
    visibleCharacters,
    builtIns,
    fallback,
  );
  const glyphCoverage =
    visibleCharacters.length === 0
      ? 1
      : (visibleCharacters.length - missingGlyphCount) /
        visibleCharacters.length;
  const widthScale = resolveAutomaticFontCandidateWidthScale(candidate);
  const glyphsRenderable = missingGlyphCount === 0;
  return {
    fontId: candidate.fontId,
    glyphCoverage,
    glyphsRenderable,
    missingGlyphCount,
    layoutScore: clampScore(0.08 - Math.abs(widthScale - 1) * 0.12),
    // `autoFitText` is a preference, not proof that layout is impossible.
    layoutFeasible: glyphsRenderable,
  };
}

function clampScore(value: number): number {
  return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
}
