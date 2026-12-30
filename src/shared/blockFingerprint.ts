import type { TranslationBlock } from "./textTypes";

export function hashTranslationBlocks(blocks: TranslationBlock[]): string {
  return hashStableValue(blocks);
}

export function hashStableValue(value: unknown): string {
  const state = { h1: 0xdeadbeef, h2: 0x41c6ce57 };
  appendValue(state, value);
  let { h1, h2 } = state;

  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);

  return `${(h2 >>> 0).toString(16).padStart(8, "0")}${(h1 >>> 0)
    .toString(16)
    .padStart(8, "0")}`;
}

type FingerprintState = { h1: number; h2: number };

// Feed the same sorted JSON fragments straight into the page-v1 accumulator.
// Re-joining nested arrays and objects would copy each lettering image once
// per parent. Preserve the historical comma gaps and object interpolation
// for values JSON.stringify cannot represent on their own.
function appendValue(
  state: FingerprintState,
  value: unknown,
  missing?: string,
): void {
  if (value === null || typeof value !== "object") {
    const text = JSON.stringify(value);
    appendText(state, missing === undefined ? text : (text ?? missing));
    return;
  }

  if (Array.isArray(value)) {
    appendText(state, "[");
    const length = value.length;
    for (let i = 0; i < length; i += 1) {
      if (i) appendText(state, ",");
      if (i in value) appendValue(state, value[i], "");
    }
    appendText(state, "]");
    return;
  }

  const source = value as Record<string, unknown>;
  const keys = Object.keys(source)
    .filter((key) => source[key] !== undefined)
    .sort();
  appendText(state, "{");
  for (let i = 0; i < keys.length; i += 1) {
    if (i) appendText(state, ",");
    const key = keys[i];
    appendText(state, JSON.stringify(key));
    appendText(state, ":");
    appendValue(state, source[key], "undefined");
  }
  appendText(state, "}");
}

function appendText(state: FingerprintState, value: string): void {
  let { h1, h2 } = state;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  state.h1 = h1;
  state.h2 = h2;
}
