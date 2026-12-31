import {
  applyNaturalTextLayout as applyLayout,
  type NaturalTextLayoutOptions,
} from "../../shared/naturalTextLayout";
import type { TranslationBlock } from "../../shared/textTypes";
import type { PrepareNaturalWrap } from "../../shared/naturalTextLayoutParagraph";
import { resolveNaturalBoundaryPenalty } from "../../shared/naturalTextLayoutBreakQuality";
import {
  approximateGraphemeEm,
  naturalStyleScale,
} from "../../shared/naturalTextLayoutMetrics";
import {
  CLOSING_PUNCTUATION,
  OPENING_PUNCTUATION,
  isNaturalPunctuation,
  isNaturalWhitespace,
  isSemanticNaturalGrapheme,
} from "../../shared/naturalTextLayoutSegmentation";
import { createBubbleLineSolver } from "./nativeBalloon";

// Keep the language policy in shared code. Bit positions and grapheme units
// match line_breaks.rs. A paragraph owns its scratch space for a single layout.
function encodeGrapheme(value: string, preferred: boolean) {
  return (
    Number(isNaturalWhitespace(value)) |
    (Number(isSemanticNaturalGrapheme(value)) << 1) |
    (Number(CLOSING_PUNCTUATION.includes(value)) << 2) |
    (Number(OPENING_PUNCTUATION.includes(value)) << 3) |
    (Number(isNaturalPunctuation(value)) << 4) |
    (Number(preferred) << 5)
  );
}

export const prepareNativeWrap: PrepareNaturalWrap = (graphemes, profile) => {
  const n = graphemes.length;
  const solve = createBubbleLineSolver(n);
  if (!solve) return;
  const flags = Uint8Array.from(graphemes, (v, i) =>
    encodeGrapheme(v, profile.preferred.has(i + 1)),
  );
  const em = Float64Array.from(graphemes, approximateGraphemeEm);
  const penalties = (mode: "word" | "grapheme") =>
    Float64Array.from(graphemes, (_, i) =>
      resolveNaturalBoundaryPenalty(profile, mode, i + 1, n),
    );
  const word = penalties("word");
  const glyph = profile.koreanBreakPriority ? word : penalties("grapheme");
  const permitted = new Uint8Array(n);
  const plan = new Float64Array(5 + 2 * 12);
  return (slots, allowed, metrics, mode, minimum, single) => {
    if (slots.length > 12) return;
    permitted.fill(0);
    for (const boundary of allowed) permitted[boundary - 1] = 1;
    plan[0] = metrics.fontSizePx;
    plan[1] = metrics.letterSpacingPx;
    plan[2] = naturalStyleScale(metrics);
    plan[3] = minimum;
    plan[4] = Number(single);
    for (let i = 0; i < slots.length; i++) {
      const next = slots[i + 1];
      plan[5 + 2 * i] = slots[i].availableWidthPx;
      plan[6 + 2 * i] = Number(
        Boolean(next && next.regionIndex !== slots[i].regionIndex),
      );
    }
    return solve(
      slots.length,
      flags,
      em,
      mode === "word" ? word : glyph,
      permitted,
      plan,
    );
  };
};

export function applyNaturalTextLayout(
  block: TranslationBlock,
  options: NaturalTextLayoutOptions,
) {
  return applyLayout(block, options, prepareNativeWrap);
}
