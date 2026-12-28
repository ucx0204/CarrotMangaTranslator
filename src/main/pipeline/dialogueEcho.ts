import type { PromptWorkContext } from "../../shared/workContextTypes";
import type { OverlayItem } from "./types";
import { normalizeEvidence } from "./pageContextEvidence";

type Turns = NonNullable<PromptWorkContext["dialogue"]>["turns"];

/** Exact long copies of distinct turns despite different source text.
 * Repeated choruses, short reactions and legitimate translations of the same
 * source are common. Never rewrite a single translation based on a match. */
export function hasDialogueEcho(
  items: readonly OverlayItem[],
  turns: Turns,
): boolean {
  if (turns.length < 2) return false;
  const ordinary = items.filter(
    (item) => item.textRole !== "sound" && item.reviewStatus !== "needs_review",
  );
  const copies = new Set<string>();
  let cursor = 0;
  for (const item of ordinary) {
    const source = normalizeEvidence(item.sourceText ?? item.jp);
    const target = normalizeEvidence(item.translatedText ?? item.ko);
    if (target.length < 7 || source.length < 4 || copies.has(target)) continue;
    const index = turns.findIndex(
      (turn, i) => i >= cursor && target === normalizeEvidence(turn.target),
    );
    if (index < 0) continue;
    const original = normalizeEvidence(turns[index].source);
    if (original.length < 4 || sharesPhrase(original, source)) continue;
    copies.add(target);
    cursor = index + 1;
  }
  return copies.size >= 2 && copies.size * 2 >= ordinary.length;
}

function sharesPhrase(original: string, source: string): boolean {
  for (let i = 0; i <= source.length - 3; i++) {
    if (original.includes(source.slice(i, i + 3))) return true;
  }
  return false;
}
