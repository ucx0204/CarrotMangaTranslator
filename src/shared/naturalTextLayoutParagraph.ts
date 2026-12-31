import {
  resolveNaturalBreakProfile,
  type NaturalBreakProfile,
} from "./naturalTextLayoutBreaks";
import {
  prepareNaturalWrapMode,
  type NaturalTextMetrics,
  type NaturalWrapMode,
} from "./naturalTextLayoutMetrics";
import {
  countSemanticNaturalGraphemes,
  normalizeParagraphWhitespace,
  segmentNaturalTextGraphemes,
} from "./naturalTextLayoutSegmentation";
import type { NaturalShapeLineSlot } from "./naturalTextLayoutShape";

export type NaturalWrapPath = {
  cost: number;
  lines: { next: number; width: number }[];
};

// Undefined requests the portable solver. Null is a conclusive "doesn't fit".
type NaturalWrapSolver = (
  slots: readonly NaturalShapeLineSlot[],
  allowed: ReadonlySet<number>,
  metrics: NaturalTextMetrics,
  mode: NaturalWrapMode,
  minimum: number,
  allowSingle: boolean,
) => NaturalWrapPath | null | undefined;

export type PrepareNaturalWrap = (
  graphemes: string[],
  profile: NaturalBreakProfile,
) => NaturalWrapSolver | undefined;

export function prepareNaturalParagraph(
  text: string,
  locale?: string,
  prepare?: PrepareNaturalWrap,
) {
  const normalized = normalizeParagraphWhitespace(
    text.replace(/\r\n?/gu, "\n").replace(/\n/gu, " "),
  );
  const graphemes = segmentNaturalTextGraphemes(normalized);
  const breakProfile = resolveNaturalBreakProfile(
    normalized,
    graphemes,
    locale,
  );
  return {
    text,
    graphemes,
    visibleCount: countSemanticNaturalGraphemes(graphemes, 0, graphemes.length),
    breakProfile,
    wrapMode: prepareNaturalWrapMode(normalized, locale),
    solve: prepare?.(graphemes, breakProfile),
  };
}

export type NaturalParagraph = ReturnType<typeof prepareNaturalParagraph>;
