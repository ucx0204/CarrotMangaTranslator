import type { TranslationBlock } from "../../shared/textTypes";
import { isEditorialVocalTurn } from "../../shared/editorialUtteranceSize";
import {
  resolveAutomaticTextOutlineColor,
  resolveEffectiveTextColor,
  resolveEffectiveTextOutlineColor,
  resolveEffectiveTextOutlineWidthPx,
} from "../../shared/textOutline";
import type { AutomaticFontDecisionV2 } from "./automaticFontMatchingV2";

export function applyAutomaticFontDecisionV2(
  block: TranslationBlock,
  decision: AutomaticFontDecisionV2 | undefined,
): TranslationBlock {
  const selection = applicableSelection(decision);
  if (!selection || !decision) return block;
  const applied: TranslationBlock = {
    ...block,
    ...(block.fontRole === undefined
      ? {
          fontRole: decision.role.primary,
          fontRoleConfidence: decision.role.confidence,
        }
      : {}),
    fontFamily: selection.fontId,
    fontWeight: selection.fontWeight,
    ...(selection.fontWeight === undefined
      ? {}
      : {
          bold: selection.fontWeight >= 600,
        }),
    ...(selection.italic === undefined ? {} : { italic: selection.italic }),
    // Font matching may choose a face and source-polarity colors, but outline
    // thickness belongs to the user's block/default formatting. In particular,
    // never let a learned/profile selection replace it with a legacy scale.
    ...inverseColors(block, decision.inverseTextStyle),
  };
  if (
    decision.sourceChapterStyle?.runtimeVersion.startsWith("editorial-") &&
    isEditorialVocalTurn(applied)
  ) {
    applied.editorialUtteranceSizing = true;
  } else {
    delete applied.editorialUtteranceSizing;
  }
  if (resolveEffectiveTextOutlineWidthPx(applied, applied.fontSizePx) <= 0) {
    return applied;
  }
  return {
    ...applied,
    outlineColor: resolveAutomaticTextOutlineColor(applied),
  };
}

function applicableSelection(decision: AutomaticFontDecisionV2 | undefined) {
  if (decision?.sourceChapterStyle) return decision.sourceChapterStyle;
  return decision?.result.decision.mode === "apply"
    ? decision.result.selectedStyle
    : null;
}

function inverseColors(
  block: TranslationBlock,
  style: AutomaticFontDecisionV2["inverseTextStyle"],
) {
  if (!style) return;
  if (
    style.defaultColorsOnly &&
    (resolveEffectiveTextColor(block) !== resolveEffectiveTextColor({}) ||
      resolveEffectiveTextOutlineColor(block) !==
        resolveEffectiveTextOutlineColor({}))
  )
    return;
  return { textColor: style.textColor, outlineColor: style.outlineColor };
}
