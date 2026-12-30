import { resolveFontWeight } from "../../../shared/blockFontWeight";
import type React from "react";
import type {
  RenderTextDirection,
  TranslationBlock,
} from "../../../shared/textTypes";
import {
  resolveEffectiveTextColor,
  resolveEffectiveTextOutlineColor,
  resolveEffectiveTextOutlineWidthPx,
} from "../../../shared/textOutline";
import {
  allowsLongTokenFallback,
  resolveBlockTextWordBreak,
  resolveCssTextWordBreak,
  type TextWordBreak,
} from "../../../shared/textWrapping";
import { resolveBlockFontFamily, type BlockFontCatalog } from "../lib/fonts";
import { resolveFontWidthScale } from "../lib/blockFormatGeometry";
import type { BlockTextLine } from "../lib/textLineTypes";
import type { BlockTextLayout } from "../lib/overlayLayout";

export function resolveOverlayTextWrapStyle(
  block: TranslationBlock,
  layout: BlockTextLayout,
  fontCatalog: BlockFontCatalog,
  blockOpacityAtRoot: boolean,
): React.CSSProperties {
  const tracking = layout.fittedSpacing?.letterSpacing ?? block.letterSpacing;
  return {
    bottom: "auto",
    color: resolveEffectiveTextColor(block),
    fontFamily: resolveBlockFontFamily(block.fontFamily, fontCatalog),
    fontSize: `${layout.fontSizePx}px`,
    height: `${layout.layoutHeight}px`,
    left: 0,
    lineHeight: layout.fittedSpacing?.lineHeight ?? block.lineHeight,
    letterSpacing: tracking ? `${tracking}em` : undefined,
    right: "auto",
    // Plain blocks keep opacity on the root for the existing canvas contract.
    // Inline opacity switches to per-run values so one run can override it.
    opacity: blockOpacityAtRoot ? normalizeTextOpacity(block.textOpacity) : 1,
    textAlign: block.textAlign,
    top: 0,
    transform:
      layout.textScaleX === 1 && layout.textScaleY === 1
        ? undefined
        : `scale(${layout.textScaleX}, ${layout.textScaleY})`,
    transformOrigin: "top left",
    width: `${layout.layoutWidth}px`,
  };
}

function normalizeTextOpacity(value: number | undefined): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value as number));
}

export function resolveOverlayTextContentStyle(
  block: TranslationBlock,
  layout: BlockTextLayout,
  renderDirection: RenderTextDirection,
): React.CSSProperties {
  const scaleX = resolveFontWidthScale(
    layout.fittedSpacing?.fontWidthScale ?? block.fontWidthScale,
  );
  const hasBubbleSlots = Boolean(
    layout.lines?.some((line) => line.slot !== undefined),
  );
  const breakStyle = resolveWordBreakCss(
    resolveBlockTextWordBreak(block.wordBreak, renderDirection),
  );
  const geometryStyle = resolveTextContentGeometryStyle(
    hasBubbleSlots,
    layout,
    renderDirection,
    block.textAlign,
  );
  return {
    boxSizing: "border-box",
    writingMode:
      renderDirection === "vertical" ? "vertical-rl" : "horizontal-tb",
    textOrientation: renderDirection === "vertical" ? "upright" : undefined,
    width:
      renderDirection === "vertical"
        ? hasBubbleSlots
          ? `${layout.fitInnerWidth / scaleX}px`
          : "max-content"
        : `${layout.textContentWidth}px`,
    ...geometryStyle,
    maxHeight: "100%",
    overflow: "visible",
    // Both directions use fixed lines. Retain the selected word-break values
    // for fallback content; individual fixed lines prohibit browser reflow.
    overflowWrap: breakStyle.overflowWrap,
    wordBreak: breakStyle.wordBreak,
    whiteSpace: layout.lines ? "normal" : undefined,
    fontWeight: resolveFontWeight(block),
    fontStyle: block.italic ? "italic" : "normal",
    fontSynthesis: "weight style",
    ...resolveBlockTextOutlineCss(block, layout.fontSizePx),
    transform: scaleX === 1 ? undefined : `scaleX(${scaleX})`,
  };
}

function resolveTextContentGeometryStyle(
  hasBubbleSlots: boolean,
  layout: BlockTextLayout,
  renderDirection: RenderTextDirection,
  textAlign: TranslationBlock["textAlign"],
): Pick<
  React.CSSProperties,
  "flexShrink" | "height" | "maxWidth" | "position" | "transformOrigin"
> {
  if (hasBubbleSlots) {
    return {
      flexShrink: 0,
      height: `${layout.fitInnerHeight}px`,
      maxWidth: "none",
      position: "relative",
      transformOrigin: "center center",
    };
  }
  return {
    height:
      renderDirection === "vertical" ? `${layout.fitInnerHeight}px` : undefined,
    // Fit the complete measured line before scaling. Flex shrink or a 100%
    // cap would clip the unscaled plane and push long rows to the right.
    ...(layout.fittedSpacing
      ? { flexShrink: 0, maxWidth: "none" }
      : { maxWidth: "100%" }),
    transformOrigin: resolveFontWidthOrigin(renderDirection, textAlign),
  };
}

function resolveWordBreakCss(wordBreak: TextWordBreak): {
  overflowWrap: React.CSSProperties["overflowWrap"];
  wordBreak: React.CSSProperties["wordBreak"];
} {
  if (allowsLongTokenFallback(wordBreak)) {
    return {
      overflowWrap: "anywhere",
      wordBreak: resolveCssTextWordBreak(wordBreak),
    };
  }
  return {
    overflowWrap: "normal",
    wordBreak: resolveCssTextWordBreak(wordBreak),
  };
}

export function resolveBlockTextOutlinePx(
  block: TranslationBlock,
  fontSizePx: number,
): number {
  return resolveEffectiveTextOutlineWidthPx(block, fontSizePx);
}

function resolveBlockTextOutlineCss(
  block: TranslationBlock,
  fontSizePx: number,
): React.CSSProperties {
  const width = resolveBlockTextOutlinePx(block, fontSizePx);
  return {
    "--mgt-vertical-symbol-outline-color":
      width > 0 ? resolveEffectiveTextOutlineColor(block) : "transparent",
    "--mgt-vertical-symbol-outline-width": `${width}px`,
    textShadow: "none",
    WebkitTextStrokeColor:
      width > 0 ? resolveEffectiveTextOutlineColor(block) : "transparent",
    // CSS/SVG strokes are centered on the glyph path. Doubling the stored
    // outward thickness keeps the visible outline equal to the requested px.
    WebkitTextStrokeWidth: `${width * 2}px`,
    paintOrder: "stroke fill",
  } as React.CSSProperties;
}

function resolveFontWidthOrigin(
  renderDirection: RenderTextDirection,
  textAlign: TranslationBlock["textAlign"],
): string {
  if (renderDirection === "vertical") return "center center";
  if (textAlign === "left") return "left center";
  if (textAlign === "right") return "right center";
  return "center center";
}

export function resolveFixedLineStyle(
  line: BlockTextLine,
  block: TranslationBlock,
  fontSizePx: number,
  renderDirection: RenderTextDirection,
  fixedColumnFontSizePx: number,
): React.CSSProperties {
  if (!line.slot)
    return {
      display: "block",
      whiteSpace: "pre",
      ...(line.lineBoxHeightPx === undefined
        ? {}
        : {
            lineHeight: `${line.lineBoxHeightPx}px`,
            ...(renderDirection === "vertical"
              ? {
                  marginRight: line.leadingOffsetPx,
                  width: line.lineBoxHeightPx,
                }
              : {
                  marginTop: line.leadingOffsetPx,
                  height: line.lineBoxHeightPx,
                }),
          }),
      width:
        renderDirection === "vertical"
          ? (line.lineBoxHeightPx ?? fixedColumnFontSizePx * block.lineHeight)
          : undefined,
    };
  if (renderDirection === "vertical") {
    const columnFontSizePx = line.runs.reduce(
      (largest, run) => Math.max(largest, run.renderedFontSizePx ?? fontSizePx),
      fontSizePx,
    );
    return {
      display: "block",
      height: line.slot.availableWidth,
      left: line.slot.blockOffsetPx,
      position: "absolute",
      textOrientation: "upright",
      top: line.slot.inlineOffsetPx,
      whiteSpace: "pre",
      width: columnFontSizePx * block.lineHeight,
      writingMode: "vertical-rl",
    };
  }
  return {
    display: "block",
    left: line.slot.inlineOffsetPx,
    position: "absolute",
    top: line.slot.blockOffsetPx,
    whiteSpace: "pre",
    width: line.slot.availableWidth,
  };
}
