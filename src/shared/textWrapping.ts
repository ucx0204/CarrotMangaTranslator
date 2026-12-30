import type { RenderTextDirection, TextWordBreak } from "./textTypes";

export type { TextWordBreak } from "./textTypes";

export const TEXT_WORD_BREAK_VALUES = [
  "normal",
  "break-word",
  "break-all",
  "keep-all",
  "keep-all-overflow",
] as const satisfies readonly TextWordBreak[];

/** Matches the text overflow behavior used before wrapping became configurable. */
export const DEFAULT_TEXT_WORD_BREAK: TextWordBreak = "break-word";

const TEXT_WORD_BREAK_VALUE_SET: ReadonlySet<string> = new Set(
  TEXT_WORD_BREAK_VALUES,
);

export function resolveTextWordBreak(
  value: unknown,
  fallback: TextWordBreak = DEFAULT_TEXT_WORD_BREAK,
): TextWordBreak {
  if (typeof value === "string" && TEXT_WORD_BREAK_VALUE_SET.has(value)) {
    return value as TextWordBreak;
  }
  return TEXT_WORD_BREAK_VALUE_SET.has(fallback)
    ? fallback
    : DEFAULT_TEXT_WORD_BREAK;
}

/**
 * Blocks saved before v1.6.5 have no wordBreak field. Horizontal text used
 * eager character wrapping, while vertical text used break-word/anywhere CSS.
 */
export function resolveBlockTextWordBreak(
  value: unknown,
  renderDirection: RenderTextDirection,
): TextWordBreak {
  if (typeof value === "string" && TEXT_WORD_BREAK_VALUE_SET.has(value)) {
    return value as TextWordBreak;
  }
  return renderDirection === "vertical" ? "break-word" : "break-all";
}

export function allowsLongTokenFallback(wordBreak: TextWordBreak): boolean {
  return wordBreak === "break-word" || wordBreak === "keep-all-overflow";
}

export function keepsWordsTogether(wordBreak: TextWordBreak): boolean {
  return wordBreak === "keep-all" || wordBreak === "keep-all-overflow";
}

export function resolveCssTextWordBreak(
  wordBreak: TextWordBreak,
): Exclude<TextWordBreak, "keep-all-overflow"> {
  return wordBreak === "keep-all-overflow" ? "keep-all" : wordBreak;
}

// A complete Korean word beside a paired ellipsis is distinct from trailing
// punctuation mixed into the word. OCR may shorten six dots to three. The
// renderer uses UTF-16 offsets and the original characters are never replaced.
export function separateDialoguePause(source: string, text: string) {
  if (text.length > 15 || source.length > 15) return;
  const token = /(?:\.{6}|……)/u.exec(text);
  if (!token) return;
  const leading = token.index === 0;
  const word = text.replace(token[0], "");
  if (
    (!leading && token.index !== word.length) ||
    !/^[가-힣]{2,9}$/u.test(word)
  )
    return;
  const pause = /(?:\.{6}|\.{3}|……|…)/u.exec(source);
  if (!pause) return;
  const original = source.replace(pause[0], "");
  if (
    (leading ? pause.index !== 0 : pause.index !== original.length) ||
    !/^[\p{Script=Hiragana}\p{Script=Katakana}ー]{2,9}$/u.test(original)
  )
    return;
  return {
    leading,
    count: original.length,
    offset: leading ? token[0].length : token.index,
  };
}
