import { rasterStage } from "../runtimeSupport/nativeRaster";
import { tryLetterHoles } from "../runtimeSupport/nativeLettering";
import {
  DEFAULT_BLOCK_FONT_ID,
  isBuiltInBlockFontId,
} from "../../shared/blockFontCatalog";
import type { MangaPage } from "../../shared/libraryTypes";
import { reviewedVerticalSource } from "./ideogramLetteringFrame";
import type { PNG } from "pngjs";
import {
  resolveEffectiveTextColor,
  resolveEffectiveTextOutlineColor,
  resolveEffectiveTextOutlineWidthScale,
} from "../../shared/textOutline";
import type { TranslationBlock } from "../../shared/textTypes";
import type { estimateLetteringStyle } from "./ideogramLetteringStyle";

export function requestedColumn(
  block: TranslationBlock,
  target: { width: number; height: number },
  work?: { page: MangaPage; block: TranslationBlock },
) {
  const reviewed = reviewedVerticalSource(block, work);
  if (
    (!block.renderBbox && !reviewed) ||
    block.renderDirection !== "vertical" ||
    block.textRole !== "sound" ||
    block.textAlign !== "center" ||
    block.layoutIntent ||
    block.layoutIntentSuppressed ||
    (block.fontFamily && !isBuiltInBlockFontId(block.fontFamily))
  )
    return;
  const ink = resolveEffectiveTextColor(block);
  return {
    aspect: target.width / target.height,
    ...(reviewed ? { reviewed } : {}),
    ink:
      ink === resolveEffectiveTextColor({})
        ? undefined
        : Number.parseInt(ink.slice(1), 16),
  };
}

type StrokeStyle = ReturnType<typeof estimateLetteringStyle>["stats"];
type Formatting = Pick<
  TranslationBlock,
  | "textOpacity"
  | "textEffect"
  | "textGlow"
  | "outlineWidthPx"
  | "outerOutlineWidthPx"
  | "outlineWidthScale"
>;

export function hasExplicitLetteringFace(
  block: TranslationBlock,
  sample: boolean,
) {
  return (
    (block.bold && !sample) ||
    block.fontWeight !== undefined ||
    block.italic ||
    block.underline ||
    block.strikethrough ||
    block.emphasisMark ||
    block.letterSpacing ||
    (block.fontWidthScale ?? 1) !== 1
  );
}

// Keep registered and authored faces intact. Older sound specimens saved a
// built-in font, a zero-width rim and a sampled ink. Validate that ink against
// the source before constructing their strokes.
export function brushIntent(
  block: TranslationBlock,
  text: string,
  sample?: boolean,
) {
  if (
    text !== block.translatedText ||
    hasExplicitLetteringFace(block, !!sample)
  )
    return;
  const face = block.fontFamily ?? DEFAULT_BLOCK_FONT_ID;
  if (
    face !== DEFAULT_BLOCK_FONT_ID &&
    (!isBuiltInBlockFontId(face) || block.outlineWidthPx !== 0)
  )
    return;
  if (
    resolveEffectiveTextOutlineColor(block).toLowerCase() !==
    resolveEffectiveTextOutlineColor({})
  )
    return;
  const color = resolveEffectiveTextColor(block).toLowerCase();
  const ink =
    color === resolveEffectiveTextColor({})
      ? undefined
      : Number.parseInt(color.slice(1), 16);
  const auto =
    !block.layoutIntentSuppressed &&
    !block.layoutIntent &&
    block.outlineWidthPx === undefined &&
    block.renderDirection === "horizontal";
  return { auto, ink };
}

// Older built-in templates retained the sampled solid ink with a zero rim.
// Their bold weight can stay intact when matching surface wear.
export function sampledTitleInk(block: TranslationBlock, text: string) {
  return block.textRole === "sound" &&
    block.outlineWidthPx === 0 &&
    block.textAlign === "center" &&
    !block.layoutIntent &&
    !block.layoutIntentSuppressed &&
    !block.textBackgroundEnabled &&
    !block.bubbleLayout &&
    block.bubbleLayoutPaddingRatio === undefined
    ? brushIntent(block, text, true)?.ink
    : undefined;
}

/** Enumerate enclosed white components. Consumes the binary mask and reuses queue. */
export function visitLetteringCounters(
  marked: Uint8Array,
  w: number,
  visit: (queue: Uint32Array, size: number) => void,
  scratch?: Uint32Array,
) {
  const pixels = marked.length;
  const queue =
    scratch && scratch.length >= pixels ? scratch : new Uint32Array(pixels);
  // Pigment sampling depends on the traversal order. The native walk
  // returns ordered, non-overlapping slices of the same scratch buffer.
  if (pixels >= 4096) {
    const used = rasterStage("letterCounters")?.(w, marked, queue);
    if (used !== undefined) {
      for (let i = 0; i < used;) {
        const n = queue[i++];
        visit(queue.subarray(i, i + n), n);
        i += n;
      }
      return;
    }
  }
  let size = 0;
  function enqueue(i: number) {
    if (marked[i]) return;
    marked[i] = 1;
    queue[size++] = i;
  }
  function interior(start: number) {
    let border = false;
    size = 0;
    enqueue(start);
    for (let n = 0; n < size; n++) {
      const p = queue[n];
      const x = p % w;
      if (x === 0 || x + 1 === w || p < w || p + w >= pixels) border = true;
      if (x > 0) enqueue(p - 1);
      if (x + 1 < w) enqueue(p + 1);
      if (p >= w) enqueue(p - w);
      if (p + w < pixels) enqueue(p + w);
    }
    return border ? 0 : size;
  }
  for (let i = 0; i < pixels; i++) {
    if (marked[i]) continue;
    const enclosed = interior(i);
    if (enclosed) visit(queue, enclosed);
  }
}

// Visit visible counters in a monochrome print, discarding tiny pinholes.
// The queue belongs to visitLetteringCounters and is valid for this call only.
export function visitPrintedInk(
  src: PNG,
  visit: Parameters<typeof visitLetteringCounters>[2],
) {
  const { width: w, height: h, data } = src;
  const a = new Uint8Array(w * h);
  if (rasterStage("printedNegatives")?.(w, data, a) !== 1)
    for (let i = 0; i < a.length; i++) if (data[i * 4 + 1] < 110) a[i] = 255;
  visitLetteringCounters(a, w, (q, n) => {
    if (n >= a.length * 0.002) visit(q, n);
  });
}

// Dark-page lettering is already inverted before inference. All three inputs use light paper.
function counters(image: PNG) {
  const native = tryLetterHoles(image);
  if (native) return native;
  const { width: w, height: h, data } = image;
  const pixels = w * h;
  const marked = new Uint8Array(pixels);
  let ink = 0;
  for (let i = 0; i < pixels; i++) {
    const p = i * 4;
    if (Math.min(data[p], data[p + 1], data[p + 2]) >= 127) continue;
    marked[i] = 1;
    ink++;
  }
  let count = 0,
    area = 0;
  visitLetteringCounters(marked, w, (_queue, enclosed) => {
    if (enclosed < Math.max(12, pixels * 0.0001)) return;
    count++;
    area += enclosed;
  });
  return { count, ratio: area / Math.max(1, ink) };
}

function plainOriginal(s: StrokeStyle) {
  const tone = s.ink[0];
  return (
    s.clear &&
    s.noise <= 16 &&
    !s.chroma &&
    s.ink.length === 1 &&
    Math.max(...tone) - Math.min(...tone) <= 24 &&
    Math.min(...s.paper.map((c) => (s.invert ? 255 - c : c))) >= 192
  );
}
function hasLetteringDecoration(block: Formatting) {
  return (
    !!block.textEffect ||
    !!block.textGlow ||
    (block.textOpacity ?? 1) < 1 ||
    !!block.outlineWidthPx ||
    !!block.outerOutlineWidthPx ||
    !!block.outlineWidthScale
  );
}

/** Newly created SFX persist the automatic outline. It is not a manual
 * decoration. Keep the stricter rule for flat-paper stroke repair. */
export function allowsLetteringPaint(block: TranslationBlock) {
  if (block.warpTransform || block.perspectiveTransform || block.curveLayout)
    return false;
  if (block.outlineWidthScale === undefined)
    return !hasLetteringDecoration(block);
  return (
    block.outlineWidthPx === undefined &&
    resolveEffectiveTextOutlineWidthScale(block) ===
      resolveEffectiveTextOutlineWidthScale({}) &&
    resolveEffectiveTextColor(block).toLowerCase() ===
      resolveEffectiveTextColor({}) &&
    resolveEffectiveTextOutlineColor(block).toLowerCase() ===
      resolveEffectiveTextOutlineColor({}) &&
    !hasLetteringDecoration({ ...block, outlineWidthScale: undefined })
  );
}

export function outlinedEffectInk(block: Formatting, style: StrokeStyle) {
  if (
    !style.clear ||
    style.chroma ||
    style.invert ||
    style.ink.length !== 2 ||
    hasLetteringDecoration(block)
  )
    return;
  return style.ink[0];
}

export function plainHangulContrast(
  block: Formatting & Pick<TranslationBlock, "translatedText">,
  style: StrokeStyle,
) {
  if (
    style.invert ||
    hasLetteringDecoration(block) ||
    !plainOriginal(style) ||
    !/[가-힣]/u.test(block.translatedText)
  )
    return;
  const contrast = 255 - style.ink[0][0];
  if (contrast >= 156) return contrast;
}

/** Only suspect newly hollow strokes on flat monochrome originals. Never fill counters in-place. */
export function suspectHollowLettering(
  block: Formatting,
  style: StrokeStyle,
  source: PNG,
  guide: PNG,
  output: PNG,
) {
  if (hasLetteringDecoration(block) || !plainOriginal(style)) return false;
  const generated = counters(output);
  if (generated.count < 4 || generated.ratio < 0.18) return false;
  const before = counters(guide);
  if (
    generated.count <= 2 * before.count ||
    generated.count - before.count < 4 ||
    generated.ratio - before.ratio < 0.18
  )
    return false;
  const reference = counters(source);
  return reference.ratio < 0.18 && generated.ratio - reference.ratio >= 0.18;
}
