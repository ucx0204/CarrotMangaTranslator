import {
  applyFormatDefaultsToBlock,
  type BlockFormatDefaults,
} from "../../shared/blockFormat";
import {
  MAX_FONT_SIZE_PX,
  MIN_FONT_SIZE_PX,
} from "../../shared/blockFormatValues";
import type { TranslationBlock } from "../../shared/textTypes";
import { clamp } from "./sourceFontSizeMath";

export type OverlayFontSizeOptions = {
  aiFontSizeMatching?: boolean;
  /** @deprecated Compatibility with callers from before the intent split. */
  fontSizeAutoFit?: boolean;
  sourceFontSize?: {
    confidence: number;
    facePx: number;
    method: "raster-core-v1";
  };
};

export function applySizeOptions(
  block: TranslationBlock,
  formatDefaults: BlockFormatDefaults | undefined,
  options: OverlayFontSizeOptions | undefined,
): TranslationBlock {
  const formatted = applyFormatDefaultsToBlock(block, formatDefaults);
  const measured = options?.sourceFontSize;
  // A title on a high-resolution scan can exceed the persisted size range.
  // Cap only the stored hint, after peer estimation, without rounding small type.
  const sourceAware =
    measured && Number.isFinite(measured.facePx) && measured.facePx > 0
      ? {
          ...formatted,
          sourceFontFacePx: clamp(
            measured.facePx,
            MIN_FONT_SIZE_PX,
            MAX_FONT_SIZE_PX,
          ),
          sourceFontSizeConfidence: measured.confidence,
          sourceFontSizeMethod: measured.method,
        }
      : formatted;
  const aiFontSizeMatching =
    options?.aiFontSizeMatching ?? options?.fontSizeAutoFit;
  if (aiFontSizeMatching === undefined) return sourceAware;
  return {
    ...sourceAware,
    autoFitText: false,
    fontSizePx: block.fontSizePx,
    fontSizeIntent: aiFontSizeMatching ? "source-match" : "manual",
  };
}
