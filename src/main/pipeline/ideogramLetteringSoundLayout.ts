import {
  DEFAULT_BLOCK_FONT_ID,
  isBuiltInBlockFontId,
} from "../../shared/blockFontCatalog";
import { resolveEffectiveTextOutlineColor } from "../../shared/textOutline";
import type { TranslationBlock } from "../../shared/textTypes";
import type { LetteringLayout } from "./ideogramLetteringPlacement";
import { automaticSoundStyle } from "./ideogramLetteringPunctuation";
import {
  allowsLetteringPaint,
  hasExplicitLetteringFace,
} from "./ideogramLetteringStroke";

import type { PNG } from "pngjs";
import type { BBox } from "../../shared/textTypes";
export type SoundCell = BBox & {
  angle?: number;
  stretch?: boolean;
  fontFamily?: TranslationBlock["fontFamily"];
};
export type SoundComposition = {
  cells: SoundCell[];
  alternate?: SoundCell[];
  arrangement: string;
  fontFamily: TranslationBlock["fontFamily"];
  display: (image: PNG, model?: PNG) => PNG;
  keepText?: boolean;
  title?: boolean;
  pageGrid?: boolean;
  fineSerifs?: boolean;
  reference?: PNG;
  hand?: {
    weight: number;
    across: number;
    stem: number;
    pen: number;
    swing: number;
    narrow: number;
    hollow: boolean;
    energy: number;
    density: number;
    profile?: Float64Array;
  };
  sample?: (guide: PNG, raw: PNG) => PNG | undefined;
  shape?: (sheet: PNG, boxes: BBox[]) => void;
};

type Size = { width: number; height: number };

function automaticFace(block: TranslationBlock) {
  const face = block.fontFamily ?? DEFAULT_BLOCK_FONT_ID;
  return (
    (face === DEFAULT_BLOCK_FONT_ID ||
      (block.autoFitText && isBuiltInBlockFontId(face))) &&
    !hasExplicitLetteringFace(block, false)
  );
}

function automaticPaint(block: TranslationBlock) {
  if (
    resolveEffectiveTextOutlineColor(block).toLowerCase() !==
    resolveEffectiveTextOutlineColor({})
  )
    return false;
  // Reviewed SFX re-enable fitting over the initial font preset. The manual
  // size marker and white fallback rim can survive that conversion together.
  // A later size edit turns fitting off. Never change the stored fallback.
  if (block.autoFitText && block.fontSizeIntent === "manual")
    return allowsLetteringPaint({ ...block, outlineWidthPx: undefined });
  return allowsLetteringPaint(block);
}

function columnRatio(block: TranslationBlock, syllables: number) {
  if (block.sourceDirection === "vertical") return 1.1;
  // Japanese OCR can mark a short stacked or diagonal run as horizontal.
  // Require a taller frame for two syllables. Marks do not earn an extra cell.
  const source = block.sourceText.match(
    /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu,
  );
  if (!source || source.length < 2) return 2;
  return syllables >= 3 ? 4 / 3 : 1.5;
}

export function automaticSoundLayout(block: TranslationBlock) {
  return (
    block.renderDirection === "horizontal" &&
    !block.layoutIntent &&
    !block.layoutIntentSuppressed &&
    !block.rotationDeg &&
    automaticSoundStyle(block) &&
    automaticFace(block) &&
    automaticPaint(block)
  );
}

export function reviewedSoundLayout(
  block: TranslationBlock,
  target: Size,
): Pick<LetteringLayout, "vertical"> | undefined {
  if (!automaticSoundLayout(block)) return;
  const run = /^([가-힣]+)[!?！？.。…⋯~〜～]*$/u.exec(
    block.translatedText.normalize("NFC"),
  );
  if (!run) return;
  const syllables = run[1].length;
  return {
    vertical:
      syllables > 1 &&
      target.height / target.width >= columnRatio(block, syllables),
  };
}
