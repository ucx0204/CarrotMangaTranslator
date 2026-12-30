import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBlock } from "./helpers/workspacePointerFixtures";
import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../src/shared/blockFormat";
import type { TranslationBlock } from "../src/shared/textTypes";
import { DEFAULT_BLOCK_FONT_CATALOG } from "../src/renderer/src/lib/fonts";
import { resolveBlockTextLayout } from "../src/renderer/src/lib/overlayLayout";
import {
  getTextMeasureContext,
  trimBracketSpace,
} from "../src/renderer/src/lib/blockTextMeasurement";
import { koreanBreaks } from "../src/renderer/src/lib/bubbleFontSizeFitting";
import {
  centerKoreanRows,
  fitKoreanWordRows,
} from "../src/renderer/src/lib/koreanWordFit";
import { measureRenderedHangulInk } from "../src/renderer/src/lib/renderedGlyphEvidence";
import {
  measureColumnFit,
  measureRejoinedEnding,
  measureWordBounds,
} from "../src/renderer/src/lib/koreanSpacingMeasurement";
import { resolveOutputLineRanges } from "../src/renderer/src/lib/inlineLineMetrics";
import { resolveFixedLineStyle } from "../src/renderer/src/components/overlayTextStyles";
import { clearSourceFontFaceRatioCache } from "../src/renderer/src/lib/sourceFontSizeMatching";

const page = { width: 1000, height: 1000 };
let markWidth: number | undefined,
  hand = false,
  bounds = true,
  fallback = false,
  bracketBearing = 0,
  overhang = 1;
const context = {
  font: "",
  measureText(text: string) {
    const size = Number(/([\d.]+)px/u.exec(this.font)?.[1]);
    const advance = hand ? 0.82 : 0.92;
    // The syllable with a final consonant is taller on both sides.
    const tall = text.includes("늘");
    return {
      width: [...text].reduce(
        (w, g) =>
          w +
          (g === " "
            ? 0.28
            : /[?!.~…─]/u.test(g)
              ? (markWidth ?? advance)
              : advance) *
            size,
        0,
      ),
      actualBoundingBoxAscent: size * (hand ? (tall ? 0.7 : 0.55) : 0.8),
      actualBoundingBoxDescent: size * (hand ? (tall ? 0.11 : -0.05) : 0.2),
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight:
        size *
        (advance * overhang -
          (/^[〉》」』】]$/u.test(text) ? bracketBearing : 0)),
      fontBoundingBoxAscent: bounds ? size * 0.8 : NaN,
      fontBoundingBoxDescent: bounds
        ? size * (fallback && tall ? 0.3 : 0.2)
        : NaN,
    };
  },
};

beforeEach(() => {
  markWidth = undefined;
  hand = false;
  bounds = true;
  fallback = false;
  bracketBearing = 0;
  overhang = 1;
  clearSourceFontFaceRatioCache();
  vi.stubGlobal("CanvasRenderingContext2D", class {});
  vi.stubGlobal("document", {
    createElement: () => ({ getContext: () => context }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearSourceFontFaceRatioCache();
});

function caption(translatedText: string, width = 106, shaped = false) {
  return makeBlock(shaped, {
    translatedText,
    sourceText: "冒険者ですよ",
    sourceFontSizeMethod: "raster-core-v1",
    textRole: "ordinary",
    sourceDirection: "vertical",
    renderDirection: "horizontal",
    renderBbox: { x: 100, y: 100, w: width, h: 180 },
    bboxSpace: "normalized_1000",
    renderBboxSpace: "normalized_1000",
    fontSizeIntent: "source-match",
    sourceFontFacePx: 30,
    sourceFontSizeConfidence: 0.91,
    autoFitText: false,
    fontSizePx: 12,
    lineHeight: DEFAULT_BLOCK_FORMAT_DEFAULTS.lineHeight,
    wordBreak: "keep-all-overflow",
  });
}

function render(block: TranslationBlock) {
  const result = resolveBlockTextLayout(
    block,
    block.translatedText,
    page,
    page,
    DEFAULT_BLOCK_FONT_CATALOG,
  );
  const lines = result.lines ?? [];
  return {
    ...result,
    lines,
    rows: lines.map((line) => line.runs.map((run) => run.text).join("")),
  };
}

describe("measured closing-bracket bearings in Korean dialogue", () => {
  const dialogue = (text: string) => ({
    ...caption(text, 280, true),
    workflowOrigin: {
      geometryKey: "auto",
      initialFontSize: 12,
      sizeApplied: true,
    },
  });

  it.each([
    "《우주》와",
    "〈우주〉에",
    "『우주』로",
    "「우주」의",
    "【별2】는",
  ])("keeps the literal glyphs, slots and source ranges for %s", (text) => {
    const block = dialogue(text);
    const saved = structuredClone(block);
    const normal = render(block);
    bracketBearing = 0.45;
    const result = render(block);
    const [line] = result.lines;
    expect(result.rows).toEqual([text]);
    expect(result.fontSizePx).toBe(normal.fontSizePx);
    expect(result.overflow).toBe(false);
    expect(line.slot).toEqual(normal.lines[0].slot);
    expect(line.width).toBeCloseTo(
      normal.lines[0].width - 0.35 * result.fontSizePx,
    );
    expect(line.runs.map((r) => r.text)).toEqual([
      text.slice(0, 3),
      text[3],
      text[4],
    ]);
    expect(line.runs[1].letterSpacing).toBeCloseTo(-0.35);
    expect(resolveOutputLineRanges(result.lines, text)).toEqual([
      { start: 0, end: text.length },
    ]);
    const zoom = resolveBlockTextLayout(
      block,
      text,
      page,
      { width: 600, height: 600 },
      DEFAULT_BLOCK_FONT_CATALOG,
      { textLayoutScale: 0.6 },
    );
    expect(zoom.lines).toEqual(result.lines);
    expect(block).toEqual(saved);
  });

  it("keeps authored spacing, ideographs, explicit breaks and non-dialogue intact", () => {
    const block = dialogue("《우주》와");
    const changes: Partial<TranslationBlock>[] = [
      { workflowOrigin: undefined },
      { fontSizePx: 18 },
      { textRole: "sound" },
      { italic: true },
      { layoutIntentSuppressed: true },
      { letterSpacing: -0.06 },
      { letterSpacing: 0.19 },
      { translatedText: "《우주》 와" },
      { translatedText: "《우주》\n와" },
      { translatedText: "《우주》[letter-spacing=0.2]와[/letter-spacing]" },
      { translatedText: "《우주[letter-spacing=-0.12]》[/letter-spacing]와" },
      { translatedText: "「宇宙」の星" },
      { translatedText: "《宇宙》和星" },
      { translatedText: "《宇宙》와" },
      { translatedText: "《우주》와 星" },
    ];
    for (const change of changes) {
      const b = { ...block, ...change };
      bracketBearing = 0;
      const original = render(b);
      bracketBearing = 0.45;
      expect(render(b)).toEqual(original);
    }
  });

  it("handles more than one quote, retaining original tracking when evidence is absent", () => {
    const run = { text: "〈하늘〉과 《땅》은", bold: false, italic: false };
    const line = { width: 160, runs: [run] };
    const ctx = getTextMeasureContext();
    ctx.font = "16px serif";
    for (const missing of [0, 0.24, NaN, 1]) {
      bracketBearing = missing;
      expect(trimBracketSpace(line, 16, ctx)).toBe(line);
    }
    bracketBearing = 0.6;
    const tracked = { ...line, runs: [{ ...run, letterSpacing: 0.1 }] };
    expect(trimBracketSpace(tracked, 16, ctx)).toBe(tracked);
    const mixed = { ...line, runs: [run, run] };
    expect(trimBracketSpace(mixed, 16, ctx)).toBe(mixed);
    const fitted = trimBracketSpace(line, 16, ctx);
    expect(fitted.runs.map((r) => r.text)).toEqual([
      "〈하늘",
      "〉",
      "과 《땅",
      "》",
      "은",
    ]);
    expect(fitted.width).toBeCloseTo(160 - 16 * 0.8);
  });
});

describe("word boundaries in automatic Korean dialogue", () => {
  it.each([
    ["B급 탐험가인", true],
    ["5개 남았어요", false],
    ["꿈을 이루어요", true],
    ["모두 믿어줘요", false],
  ] as const)(
    "keeps %s intact without reducing height or losing the contour",
    (text, shaped) => {
      const block = caption(text, 106, shaped);
      const saved = structuredClone(block);
      const prior = render({ ...block, layoutIntentSuppressed: true });
      const result = render(block);
      expect(prior.rows).not.toEqual(text.split(" "));
      expect(result.rows).toEqual(text.split(" "));
      expect(result.fontSizePx).toBe(prior.fontSizePx);
      expect(result.rect).toEqual(prior.rect);
      expect(result.overflow).toBe(false);
      const zoom = resolveBlockTextLayout(
        block,
        text,
        page,
        { width: 600, height: 600 },
        DEFAULT_BLOCK_FONT_CATALOG,
        { textLayoutScale: 0.6 },
      );
      expect(zoom.lines).toEqual(result.lines);
      expect(zoom.fittedSpacing).toEqual(result.fittedSpacing);
      expect(zoom.textScaleX).toBeCloseTo(0.6);
      for (const line of result.lines) {
        expect(Boolean(line.slot)).toBe(shaped);
        expect(line.width).toBeLessThanOrEqual(
          line.slot?.availableWidth ?? result.textContentWidth,
        );
      }
      expect(resolveOutputLineRanges(result.lines, text)).toEqual([
        { start: 0, end: 3 },
        { start: 3, end: 7 },
      ]);
      expect(block).toEqual(saved);
    },
  );

  it("uses only the necessary width and can keep complete one-syllable words", () => {
    const result = render(caption("내일도 올 거거든", 80));
    expect(result.rows).toEqual(["내일도", "올", "거거든"]);
    expect(result.fittedSpacing).toEqual({
      lineHeight: DEFAULT_BLOCK_FORMAT_DEFAULTS.lineHeight,
      fontWidthScale: 0.93,
    });
    expect(render(caption("다음에 오겠어요", 79)).rows).toEqual([
      "다음에",
      "오겠",
      "어요",
    ]);
    expect(render(caption("내일 다시 나가자", 80, true)).rows).toEqual([
      "내일",
      "다시",
      "나가자",
    ]);
    expect(
      render(caption("내일 다시 나가자", 100)).fittedSpacing,
    ).toBeUndefined();
  });

  it("retains an unavoidable break when further narrowing would leave too little ink", () => {
    const text = "B급 탐험가인";
    for (const b of [
      caption(text, 103),
      { ...caption(text, 42), sourceFontFacePx: 12 },
      { ...caption(text, 50), sourceFontFacePx: 13 },
    ]) {
      expect(render(b).rows).toEqual(["B급", "탐험가", "인"]);
      expect(render(b).fittedSpacing).toBeUndefined();
    }
  });

  it("keeps manual contours, explicit formatting, locked line breaks and non-dialogue unchanged", () => {
    const b = caption("B급 탐험가인", 106, true);
    if (!b.bubbleLayout) throw Error("Missing contour");
    const changes: Partial<TranslationBlock>[] = [
      { bubbleLayout: { ...b.bubbleLayout, origin: "manual" } },
      { layoutIntent: "horizontal" },
      { layoutIntentSuppressed: true },
      { sourceFontSizeConfidence: 0.3 },
      { fontSizeIntent: "manual" },
      { textRole: "sound" },
      { rotationDeg: 8 },
      { lineHeight: 1.3 },
      { letterSpacing: 0.02 },
      { fontWidthScale: 0.98 },
      { wordBreak: "keep-all" },
      { translatedText: "B급 탐\n험가인" },
      { translatedText: "B급 **탐험가인**" },
      { translatedText: "B rank explorer" },
      { textBackgroundEnabled: true },
      { textGlow: { enabled: true, color: "#ffffff", blurPx: 2, opacity: 1 } },
    ];
    for (const change of changes)
      expect(render({ ...b, ...change }).fittedSpacing).toBeUndefined();
  });
});

describe("small changes for whole Korean words in tall detected balloons", () => {
  function detected(text: string, width: number) {
    return {
      ...caption(text, width, true),
      workflowOrigin: {
        geometryKey: "auto",
        initialFontSize: 12,
        sizeApplied: true,
        fontApplied: true,
      },
    };
  }

  it("respects the original pause line beside a whole Korean word, without inserting a hard break", () => {
    markWidth = 0.27;
    const block = {
      ...detected("그렇네요......", 121),
      sourceText: "そうですね......",
      bbox: { x: 50, y: 50, w: 68, h: 180 },
    };
    const saved = structuredClone(block);
    const original = render({ ...block, workflowOrigin: undefined });
    const after = render(block);
    expect(after.rows).toEqual(["그렇네요", "......"]);
    expect(original.rows).not.toEqual(after.rows);
    expect(after.fontSizePx).toBe(original.fontSizePx);
    expect(after.overflow).toBe(false);
    expect(after.rect).toEqual(original.rect);
    expect(
      resolveOutputLineRanges(after.lines, block.translatedText).map(
        ({ start, end }) => block.translatedText.slice(start, end),
      ),
    ).toEqual(after.rows);
    expect(render(JSON.parse(JSON.stringify(block))).rows).toEqual(after.rows);
    expect(block).toEqual(saved);
    for (const change of [
      { sourceText: "そうですね" },
      { sourceDirection: "horizontal" as const },
      { bbox: { ...block.bbox, w: 33 } },
      { bboxSpace: "pixels" as const },
      { layoutIntentSuppressed: true as const },
    ]) {
      expect(render({ ...block, ...change }).rows).toEqual(original.rows);
    }
    const tight = render({
      ...block,
      renderBbox: { x: 100, y: 100, w: 96, h: 180 },
    });
    expect(tight.overflow).toBe(false);
    expect(tight.rows.join("")).toBe(block.translatedText);
  });

  it("gives a long final pause its own row only when both words still fit at the original size", () => {
    markWidth = 0.8;
    const block = {
      ...detected("정말 아름답군……", 122),
      sourceText: "なんと美しい......",
      bbox: { x: 50, y: 50, w: 70, h: 200 },
    };
    const saved = structuredClone(block);
    const before = render({ ...block, workflowOrigin: undefined });
    const next = render(block);
    expect(next.rows).toEqual(["정말", "아름답군", "……"]);
    expect(before.rows).not.toEqual(next.rows);
    expect(next.fontSizePx).toBe(before.fontSizePx);
    expect(next.overflow).toBe(false);
    expect(next.rect).toEqual(before.rect);
    expect(
      resolveOutputLineRanges(next.lines, block.translatedText).map(
        ({ start, end }) => block.translatedText.slice(start, end),
      ),
    ).toEqual(["정말 ", "아름답군", "……"]);
    for (const change of [
      { layoutIntentSuppressed: true as const },
      { sourceText: "なんと美しい..." },
      { sourceText: "Hello......" },
      { sourceDirection: "horizontal" as const },
    ]) {
      expect(render({ ...block, ...change }).rows).toEqual(before.rows);
    }
    const shortPause = { ...block, translatedText: "정말 아름답군..." };
    expect(render(shortPause).rows).toEqual(
      render({ ...shortPause, workflowOrigin: undefined }).rows,
    );
    expect(render(JSON.parse(JSON.stringify(block))).rows).toEqual(next.rows);
    expect(block).toEqual(saved);
  });

  it("keeps the full mixed word and the final question together at the same ink height", () => {
    const b = {
      ...detected("이번 제2왕녀가 맞을까요?", 129),
      bubbleLayout: undefined,
    };
    const original = structuredClone(b);
    const previous = render({ ...b, workflowOrigin: undefined });
    const next = render(b);
    expect(previous.rows.at(-1)).toBe("?");
    expect(next.rows).toEqual(["이번", "제2왕녀가", "맞을까요?"]);
    expect(next.fontSizePx).toBe(previous.fontSizePx);
    expect(next.overflow).toBe(false);
    expect(b).toEqual(original);
    for (const change of [
      { outlineWidthPx: 5 },
      { letterSpacing: 0.07 },
      { layoutIntentSuppressed: true as const },
      { fontSizePx: 29 },
      { workflowOrigin: { ...b.workflowOrigin, fontApplied: false } },
    ]) {
      expect(render({ ...b, ...change }).fittedSpacing).toBeUndefined();
    }
  });

  it("keeps printed small syllables in their contour without moving individual words to a new cut", () => {
    overhang = 1.1;
    const block = {
      ...detected("처음 보는데도 반가워", 44),
      sourceFontFacePx: 12,
    };
    const original = structuredClone(block);
    const previous = render({ ...block, workflowOrigin: undefined });
    const next = render(block);
    expect(next.fontSizePx).toBe(12);
    expect(next.rows).toEqual(["처음", "보는데도", "반가워"]);
    expect(next.fontSizePx).toBe(previous.fontSizePx);
    expect(next.overflow).toBe(false);
    expect(
      koreanBreaks(block.translatedText, previous.lines).splits,
    ).toHaveLength(1);
    expect(block).toEqual(original);
  });

  it("centers a drifting line inside its own contour without moving a glyph to another row", () => {
    const block = detected("따뜻하게 웃는 동생이야", 188);
    if (!block.renderBbox || !block.bubbleLayout)
      throw Error("missing contour");
    block.renderBbox.h = 150;
    block.bubbleLayout.regions[0].spans = [
      { blockStart: 0, blockEnd: 0.36, inlineStart: 0.18, inlineEnd: 0.82 },
      { blockStart: 0.36, blockEnd: 0.38, inlineStart: 0.18, inlineEnd: 0.95 },
      { blockStart: 0.38, blockEnd: 0.62, inlineStart: 0.3, inlineEnd: 0.95 },
      { blockStart: 0.62, blockEnd: 0.64, inlineStart: 0.18, inlineEnd: 0.95 },
      { blockStart: 0.64, blockEnd: 1, inlineStart: 0.18, inlineEnd: 0.82 },
    ];
    const old = render({ ...block, workflowOrigin: undefined });
    const saved = structuredClone(block),
      result = render(block);
    const centers = (r: ReturnType<typeof render>) =>
      r.lines.map(
        ({ slot }) =>
          Number(slot?.inlineOffsetPx) + Number(slot?.availableWidth) / 2,
      );
    expect(old.rows).toEqual(["따뜻하게", "웃는", "동생이야"]);
    expect(centers(old)[1] - centers(old)[0]).toBeGreaterThan(16);
    expect(result.rows).toEqual(old.rows);
    expect(result.fontSizePx).toBe(old.fontSizePx);
    expect(result.overflow).toBe(false);
    for (const [i, line] of result.lines.entries()) {
      const prior = old.lines[i].slot,
        { slot } = line;
      if (!prior || !slot) throw Error("lost slot");
      expect(slot.blockOffsetPx).toBe(prior.blockOffsetPx);
      expect(slot.inlineOffsetPx).toBeGreaterThanOrEqual(prior.inlineOffsetPx);
      expect(slot.inlineOffsetPx + slot.availableWidth).toBeLessThanOrEqual(
        prior.inlineOffsetPx + prior.availableWidth + 1e-6,
      );
      expect(line.width).toBeLessThanOrEqual(slot.availableWidth);
      expect(centers(result)[i]).toBeCloseTo(centers(result)[0]);
    }
    expect(block).toEqual(saved);
  });

  it("retains small word cuts when a shape, the ink or its leading leaves no safe room", () => {
    const text = "처음 보는데도 반가워";
    const block = { ...detected(text, 44), sourceFontFacePx: 12 };
    const base = render({ ...block, workflowOrigin: undefined });
    const input = {
      block,
      text,
      scale: 1,
      pageSize: page,
      fitInnerWidth: 44,
      fitInnerHeight: 180,
      fontCatalog: DEFAULT_BLOCK_FONT_CATALOG,
      allowReflow: true,
    };
    expect(base.fontSizePx).toBe(12);
    expect(fitKoreanWordRows(input, base)).toBeUndefined();
    overhang = 1.1;
    const next = fitKoreanWordRows(input, base);
    expect(next).toBeDefined();
    if (!next || !block.bubbleLayout) throw Error("missing contour");
    expect(fitKoreanWordRows(input, next)).toBeUndefined();
    expect(
      fitKoreanWordRows(input, { ...base, fontSizePx: 11 }),
    ).toBeUndefined();
    expect(
      fitKoreanWordRows({ ...input, fitInnerHeight: 28 }, base),
    ).toBeUndefined();
    expect(
      fitKoreanWordRows({ ...input, fitInnerWidth: 38 }, base),
    ).toBeUndefined();
    const multi = structuredClone(block.bubbleLayout);
    multi.regions.push({ ...multi.regions[0] });
    expect(
      fitKoreanWordRows(
        { ...input, block: { ...block, bubbleLayout: multi } },
        base,
      ),
    ).toBeUndefined();
    const ctx = getTextMeasureContext();
    const prior = ctx.measureText.bind(ctx);
    const tall = vi.spyOn(ctx, "measureText").mockImplementation((s) => {
      const m = prior(s);
      return s === text ? { ...m, actualBoundingBoxAscent: 18 } : m;
    });
    try {
      expect(fitKoreanWordRows(input, base)).toBeUndefined();
    } finally {
      tall.mockRestore();
    }
  });

  it("leaves a mixed word alone when there is no separate punctuation row", () => {
    const block = {
      ...detected("두 번째로 제3성문에 도착", 117),
      bubbleLayout: undefined,
    };
    const before = render({ ...block, workflowOrigin: undefined });
    expect(before.lines.length).toBeGreaterThanOrEqual(3);
    expect(render(block).rows).toEqual(before.rows);
  });

  it.each([
    [
      145,
      "미리 '진실'을 말한 적 있어",
      "미리 '/진실'/을 말한/적 있어",
      "미리/'진실'을/말한/적 있어",
    ],
    [
      155,
      "미리 '진실'을 말한 적 있어",
      "미리 '진실/'을 말한/적 있어",
      "미리/'진실'을/말한/적 있어",
    ],
    [
      145,
      '"약속"을 지킨 사람은 누구야?',
      '"약속"/을 지킨/사람은/누구야?',
      '"약속"을/지킨/사람은/누구야?',
    ],
    [
      155,
      "이제 《별》을 내어 줘",
      "이제 《별》/을 내어 줘",
      "이제/《별》을/내어 줘",
    ],
    [
      115,
      "안 돼 '행복' 사라져요",
      "안 돼 '/행복'/사라져요",
      "안 돼/'행복'/사라져요",
    ],
    [
      145,
      "처음이었습니다 '행복'을 느낀 건",
      "처음이었/습니다 '/행복'을/느낀 건",
      "처음이었/습니다/'행복'을/느낀 건",
    ],
  ] as const)(
    "keeps matched quotes and particles inside the original contour (%ipx, %s)",
    (width, text, before, after) => {
      const block = detected(text, width);
      const prior = structuredClone(block);
      const old = render({ ...block, workflowOrigin: undefined });
      expect(old.rows.join("/")).toBe(before);
      const result = render(block);
      expect(result.rows.join("/")).toBe(after);
      expect(result.overflow).toBe(false);
      expect(result.fontSizePx).toBe(old.fontSizePx);
      expect(result.rect).toEqual(old.rect);
      expect(
        result.lines.every((l) => l.slot && l.width <= l.slot.availableWidth),
      ).toBe(true);
      const ranges = resolveOutputLineRanges(result.lines, text);
      expect(
        ranges.map(({ start, end }) => text.slice(start, end).trimEnd()),
      ).toEqual(result.rows);
      expect(ranges.at(-1)?.end).toBe(text.length);
      expect(block).toEqual(prior);
    },
  );

  it("keeps separate speakers, tilted writing and disjoint or clipping slots as they were", () => {
    const text = "따뜻하게 웃는 동생이야";
    const block = detected(text, 125);
    const base = render(block),
      input = {
        block,
        text,
        scale: 1,
        pageSize: page,
        fitInnerWidth: 188,
        fitInnerHeight: 180,
        fontCatalog: DEFAULT_BLOCK_FONT_CATALOG,
        allowReflow: true,
      };
    expect(base.lines).toHaveLength(3);
    const lines = base.lines.map((line, i) => ({
      ...line,
      slot: {
        blockOffsetPx: i * 40,
        inlineOffsetPx: i === 1 ? 32 : 0,
        availableWidth: 144,
        regionIndex: 0,
      },
    }));
    const pair = { ...base, lines };
    expect(centerKoreanRows(input, pair)).toBeDefined();
    const rich = { ...lines[1], runs: [...lines[1].runs, ...lines[1].runs] };
    expect(
      centerKoreanRows(input, { ...pair, lines: [lines[0], rich, lines[2]] }),
    ).toBeUndefined();
    expect(centerKoreanRows(input, { ...base, lines: null })).toBeUndefined();
    for (const change of [
      { fontSizePx: 24 },
      { rotationDeg: 5 },
      { italic: true },
      { outlineWidthPx: 4 },
    ]) {
      expect(
        centerKoreanRows({ ...input, block: { ...block, ...change } }, pair),
      ).toBeUndefined();
    }
    const other = { ...lines[1], slot: undefined };
    expect(
      centerKoreanRows(input, { ...pair, lines: [lines[0], other, lines[2]] }),
    ).toBeUndefined();
    for (const change of [
      { regionIndex: 1 },
      { availableWidth: 1 },
      { inlineOffsetPx: 156 },
    ]) {
      const altered = lines.map((line, i) =>
        i === 1 ? { ...line, slot: { ...line.slot, ...change } } : line,
      );
      expect(
        centerKoreanRows(input, { ...pair, lines: altered }),
      ).toBeUndefined();
    }
    overhang = 12;
    expect(centerKoreanRows(input, pair)).toBeUndefined();
  });

  it("keeps two separated syllables at the same size on one measured central row", () => {
    hand = true;
    const block = detected("하하", 100);
    if (!block.renderBbox || !block.bubbleLayout)
      throw Error("missing contour");
    block.renderBbox.h = 100;
    block.bubbleLayout.regions[0].spans = [
      { blockStart: 0, blockEnd: 0.33, inlineStart: 0.12, inlineEnd: 0.42 },
      { blockStart: 0.33, blockEnd: 0.67, inlineStart: 0.12, inlineEnd: 0.88 },
      { blockStart: 0.67, blockEnd: 1, inlineStart: 0.58, inlineEnd: 0.88 },
    ];
    const old = render({ ...block, workflowOrigin: undefined });
    expect(old.rows).toEqual(["하", "하"]);
    const saved = structuredClone(block);
    const result = render(block);
    expect(result.rows).toEqual(["하하"]);
    expect(result.fontSizePx).toBe(old.fontSizePx);
    expect(result.overflow).toBe(false);
    expect(result.lines[0].slot?.regionIndex).toBe(0);
    expect(result.lines[0].width).toBeLessThanOrEqual(
      Number(result.lines[0].slot?.availableWidth),
    );
    expect(block).toEqual(saved);
    for (const change of [
      { letterSpacing: 0.04 },
      { outlineWidthPx: 2 },
      { lineHeight: 1.25 },
      { italic: true },
    ]) {
      const edited = { ...block, ...change };
      expect(render(edited)).toEqual(
        render({ ...edited, workflowOrigin: undefined }),
      );
    }
    hand = false;
    expect(render(block).rows).toEqual(old.rows);
  });

  it("does not squeeze aligned pairs or reproject an unmeasurably small row", () => {
    const text = "하하";
    const block = detected(text, 38);
    const base = render({ ...block, workflowOrigin: undefined });
    expect(base.rows).toEqual(["하", "하"]);
    expect(render(block)).toEqual(base);
    const input = {
      block,
      text,
      scale: 1,
      pageSize: page,
      fitInnerWidth: 38,
      fitInnerHeight: 180,
      fontCatalog: DEFAULT_BLOCK_FONT_CATALOG,
      allowReflow: true,
    };
    const lines = base.lines.map((line, i) => ({
      ...line,
      slot: {
        inlineOffsetPx: i * 20,
        blockOffsetPx: i * 24,
        availableWidth: 18,
        regionIndex: 0,
      },
    }));
    expect(
      fitKoreanWordRows(input, { ...base, lines, fontSizePx: 13 }),
    ).toBeUndefined();
    expect(
      fitKoreanWordRows(input, {
        ...base,
        lines: lines.map((l) => ({ ...l, slot: undefined })),
      }),
    ).toBeUndefined();
  });

  it("keeps the previous rows if a quotation repair cannot fit or the ink overhangs", () => {
    const text = "미리 '진실'을 말한 적 있어";
    const block = detected(text, 145);
    const base = render({ ...block, workflowOrigin: undefined });
    const input = {
      block,
      text,
      scale: 1,
      pageSize: page,
      fitInnerWidth: 145,
      fitInnerHeight: 180,
      fontCatalog: DEFAULT_BLOCK_FONT_CATALOG,
      allowReflow: true,
    };
    expect(fitKoreanWordRows(input, base)).toBeDefined();
    expect(
      fitKoreanWordRows({ ...input, fitInnerHeight: 32 }, base),
    ).toBeUndefined();
    overhang = 8;
    expect(fitKoreanWordRows(input, base)).toBeUndefined();
  });

  it("does not infer missing quotes or change authored punctuation layouts", () => {
    const auto = detected("미리 '진실'을 말한 적 있어", 145);
    for (const change of [
      { translatedText: "미리 '진실을 말한 적 있어" },
      { translatedText: "미리 '진실’로 말한 적 있어" },
      { translatedText: "미리 '진실\n'을 말한 적 있어" },
      { translatedText: "미리 '진실'을 **말한** 적 있어" },
      { letterSpacing: 0.03 },
      { outlineWidthPx: 5 },
      { textRole: "sound" },
      { fontSizeIntent: "manual" },
      { layoutIntentSuppressed: true },
      { lineHeight: 1.26 },
    ] satisfies Partial<TranslationBlock>[]) {
      const b = { ...auto, ...change };
      expect(render(b)).toEqual(render({ ...b, workflowOrigin: undefined }));
    }
  });

  it("takes a single automatic final syllable back onto its phrase without clipping the contour", () => {
    overhang = 1.13;
    const block = detected("밤마다 기다리던 날", 119);
    const saved = structuredClone(block);
    const before = render({ ...block, workflowOrigin: undefined });
    expect(before.rows).toEqual(["밤마다", "기다리던", "날"]);
    const output = render(block);
    expect(output.rows).toEqual(["밤마다", "기다리던 날"]);
    expect(output.fontSizePx).toBeGreaterThanOrEqual(
      Number(block.sourceFontFacePx) * 0.9,
    );
    expect(output.overflow).toBe(false);
    expect(output.rect).toEqual(before.rect);
    expect(
      output.lines.every((l) => l.slot && l.width <= l.slot.availableWidth),
    ).toBe(true);
    expect(resolveOutputLineRanges(output.lines, block.translatedText)).toEqual(
      [
        { start: 0, end: 4 },
        { start: 4, end: 10 },
      ],
    );
    const zoom = resolveBlockTextLayout(
      block,
      block.translatedText,
      page,
      { width: 500, height: 500 },
      DEFAULT_BLOCK_FONT_CATALOG,
      { textLayoutScale: 0.5 },
    );
    expect(zoom.lines).toEqual(output.lines);
    expect(zoom.fittedSpacing).toEqual(output.fittedSpacing);
    expect(block).toEqual(saved);
  });

  it.each([132, 129])(
    "keeps a complete final word on the second line at %i pixels",
    (width) => {
      overhang = 1.13;
      markWidth = 0.28;
      const b = detected("마음이 가는 사람이니까.", width);
      expect(render({ ...b, workflowOrigin: undefined }).rows).not.toEqual([
        "마음이 가는",
        "사람이니까.",
      ]);
      const result = render(b);
      expect(result.rows).toEqual(["마음이 가는", "사람이니까."]);
      expect(result.fontSizePx).toBe(width === 132 ? 31 : 30);
      expect(
        result.lines.every((l) => l.slot && l.width <= l.slot.availableWidth),
      ).toBe(true);
      expect(result.fittedSpacing?.letterSpacing).toBeUndefined();
    },
  );

  it("checks the loaded glyph overhang before widening the final phrase", () => {
    overhang = 1.13;
    const read = context.measureText.bind(context);
    const painted = vi
      .spyOn(context, "measureText")
      .mockImplementation((text) => {
        const m = read(text);
        if (text.includes(" ")) m.actualBoundingBoxRight = m.width + 1.2;
        return m;
      });
    try {
      const output = render(detected("밤마다 기다리던 날", 120));
      expect(output.rows).toEqual(["밤마다", "기다리던 날"]);
      expect(output.fittedSpacing?.fontWidthScale).toBe(0.88);
      const last = output.lines[1];
      expect(last.width + 2.4).toBeLessThanOrEqual(
        Number(last.slot?.availableWidth),
      );
    } finally {
      painted.mockRestore();
    }
  });

  it("leaves intact rows, punctuation and unmeasured faces to their original fit", () => {
    for (const words of [
      ["밤마다", "돌아온", "이야기"],
      ["밤마다", "기다리던", "날"],
      ["밤마다", "기다리던", "──"],
    ]) {
      const text = words.join(" ");
      const block = detected(text, 119);
      const base = render({ ...block, workflowOrigin: undefined });
      expect(base.rows).toEqual(words);
      const input = {
        block:
          words[2] === "날" ? { ...block, sourceFontFacePx: undefined } : block,
        text,
        scale: 1,
        pageSize: page,
        fitInnerWidth: 119,
        fitInnerHeight: 180,
        fontCatalog: DEFAULT_BLOCK_FONT_CATALOG,
        allowReflow: true,
      };
      expect(fitKoreanWordRows(input, base)).toBeUndefined();
    }
    markWidth = 0.28;
    expect(
      render(detected("마음이 가는 사람이니까.", 126)).fittedSpacing,
    ).toBeUndefined();
  });

  it("protects manual settings, neighbouring contours and small ink", () => {
    overhang = 1.13;
    const b = detected("밤마다 기다리던 날", 119);
    if (!b.bubbleLayout) throw Error("Missing contour");
    const overrides: Partial<TranslationBlock>[] = [
      { workflowOrigin: undefined },
      { workflowOrigin: { ...b.workflowOrigin, fontApplied: false } },
      { workflowOrigin: { ...b.workflowOrigin, sizeApplied: false } },
      { workflowOrigin: { ...b.workflowOrigin, initialFontSize: 13 } },
      { layoutIntentSuppressed: true },
      { bubbleLayout: { ...b.bubbleLayout, origin: "manual" } },
      { bubbleLayout: undefined },
      { italic: true },
      { outerOutlineWidthPx: 1 },
      { outlineWidthPx: 2 },
      { outlineWidthScale: 1.2 },
      { letterSpacing: 0.02 },
      { fontWidthScale: 0.98 },
      { lineHeight: 1.35 },
      { translatedText: "밤마다\n기다리던\n날" },
      { wordBreak: "keep-all" },
      { textRole: "sound" },
      { sourceFontSizeConfidence: 0.3 },
    ];
    for (const change of overrides)
      expect(render({ ...b, ...change }).fittedSpacing).toBeUndefined();
    expect(
      render({ ...detected(b.translatedText, 93), sourceFontFacePx: 23 })
        .fittedSpacing,
    ).toBeUndefined();
    expect(
      render(detected(b.translatedText, 111)).fittedSpacing,
    ).toBeUndefined();
  });
});

function handwritten() {
  hand = true;
  return {
    ...caption("오늘도 가자"),
    renderBbox: { x: 100, y: 100, w: 29, h: 114 },
    fontFamily: "gaegu",
    fontWeight: 400,
    sourceFontFacePx: 23,
    workflowOrigin: {
      geometryKey: "key",
      initialFontSize: 12,
      sizeApplied: true,
    },
  } satisfies TranslationBlock;
}

describe("upright Korean handwriting in an automatic one-syllable column", () => {
  it("reserves actual ink clearance between adjacent strokes and each end of the column", () => {
    const b = handwritten();
    const prior = render({ ...b, layoutIntentSuppressed: true });
    const result = render(b);
    expect(result.fontSizePx).toBeGreaterThan(prior.fontSizePx);
    expect(result.rows).toEqual(["오", "늘", "도", "가", "자"]);
    expect(result.overflow).toBe(false);
    expect(result.rect).toEqual(prior.rect);
    expect(resolveOutputLineRanges(result.lines, b.translatedText)[2]).toEqual({
      start: 2,
      end: 4,
    });
    let top = 0,
      bottom = 0;
    const size = result.fontSizePx;
    context.font = size + "px sans-serif";
    for (const [index, line] of result.lines.entries()) {
      const style = resolveFixedLineStyle(line, b, size, "horizontal", size);
      top += Number(style.marginTop);
      const metrics = context.measureText(result.rows[index]);
      const center =
        top +
        (Number(style.height) +
          metrics.fontBoundingBoxAscent -
          metrics.fontBoundingBoxDescent) /
          2;
      expect(
        center - metrics.actualBoundingBoxAscent - bottom,
      ).toBeGreaterThanOrEqual(index ? 2 : 0);
      bottom = center + metrics.actualBoundingBoxDescent;
      top += Number(style.height);
    }
    expect(bottom).toBeLessThan(result.fitInnerHeight);
    expect(top).toBeLessThanOrEqual(result.fitInnerHeight);
  });

  it("avoids optical positioning with missing bounds or excessive side bearings", () => {
    const b = handwritten();
    const prior = render({ ...b, layoutIntentSuppressed: true });
    bounds = false;
    expect(render(b)).toEqual(prior);
    bounds = true;
    fallback = true;
    expect(render(b)).toEqual(prior);
    fallback = false;
    overhang = 1.7;
    expect(render(b)).toEqual(render({ ...b, layoutIntentSuppressed: true }));
  });

  it("does not apply a column plan after a line merge or when a hinted face stops growing", () => {
    const block = handwritten();
    const text = block.translatedText;
    const fontCatalog = DEFAULT_BLOCK_FONT_CATALOG;
    const prior = render({ ...block, layoutIntentSuppressed: true });
    const input = {
      block,
      text,
      fontCatalog,
      pageSize: page,
      allowReflow: true,
      scale: 1,
      fitInnerWidth: prior.fitInnerWidth,
      fitInnerHeight: prior.fitInnerHeight,
    };
    const before = koreanBreaks(text, prior.lines);
    const glyphs = text.replaceAll(" ", "");
    const ink = measureRenderedHangulInk(
      block,
      text,
      prior.fontSizePx,
      fontCatalog,
    );
    const same = measureRenderedHangulInk(block, text, 31, fontCatalog);
    if (!ink || !same) throw Error("Missing sampled ink");
    expect(measureColumnFit(input, 31, glyphs, before, ink)).toBeDefined();
    expect(
      measureColumnFit(
        { ...input, fitInnerWidth: 60 },
        31,
        glyphs,
        before,
        ink,
      ),
    ).toBeUndefined();
    expect(measureColumnFit(input, 31, glyphs, before, same)).toBeUndefined();
    expect(
      measureWordBounds(input, 31, { fontWidthScale: 0.86, lineHeight: 1.1 }),
    ).toBeUndefined();
  });

  it("requires automatic size evidence and unmodified strokes", () => {
    const b = handwritten();
    const changes: Partial<TranslationBlock>[] = [
      { workflowOrigin: undefined },
      { workflowOrigin: { ...b.workflowOrigin, sizeApplied: false } },
      { sourceDirection: "horizontal" },
      { outlineWidthPx: 4 },
      { outerOutlineWidthPx: 1 },
      { outlineWidthScale: 1.1 },
      { italic: true },
      { translatedText: "오늘" },
      {
        translatedText: "오늘도가자구나",
        renderBbox: { ...b.renderBbox, h: 162 },
      },
    ];
    for (const patch of changes) {
      const { lines } = render({ ...b, ...patch });
      expect(lines.every((line) => line.leadingOffsetPx === undefined)).toBe(
        true,
      );
    }
  });
});

describe("punctuation clusters in source-matched Korean", () => {
  it.each([
    ["꿰뚫어라!!", 42, 0.42, ["꿰", "뚫", "어", "라", "!!"]],
    ["시험관이라니 최고~~", 85, 0.66, ["시험관", "이라니", "최고~~"]],
  ] as const)(
    "keeps the final expressive cluster together in automatic unshaped text %s",
    (text, width, mark, rows) => {
      markWidth = mark;
      const block = caption(text, width);
      block.bbox = block.renderBbox ?? block.bbox;
      delete block.renderBbox;
      delete block.renderBboxSpace;
      const original = render(block);
      const auto = { geometryKey: "a", fontApplied: true, sizeApplied: true };
      block.workflowOrigin = { ...auto, initialFontSize: block.fontSizePx };
      const out = render(block);
      expect(out.rows).toEqual(rows);
      expect(out.rows).not.toEqual(original.rows);
      expect(out.fontSizePx).toEqual(original.fontSizePx);
      expect(out.overflow).toBe(false);
      const scale = out.fittedSpacing?.fontWidthScale ?? 1;
      expect(out.lines.every((line) => line.width * scale <= width)).toBe(true);
      const ranges = resolveOutputLineRanges(out.lines, text);
      const slice = (r: (typeof ranges)[number]) =>
        text.slice(r.start, r.end).trim();
      expect(ranges.map(slice)).toEqual(rows);
      expect(render({ ...block, italic: true }).rows).toEqual(original.rows);
    },
  );
  it.each([
    ["그 후에는...?", 95, 0.28, ["그", "후에는", "...?"]],
    ["전혀 재미없어...!!", 67, 0.32, ["전혀", "재미", "없어", "...!!"]],
    ["『윈드 패스』──", 117, 0.99, ["『윈드", "패스』", "──"]],
    ["한숨......", 68, 0.32, ["한숨", "......"]],
  ] as const)(
    "preserves every character when rejoining %s",
    (text, width, mark, rows) => {
      markWidth = mark;
      const block = caption(text, width);
      const saved = structuredClone(block);
      const prior = render({ ...block, layoutIntentSuppressed: true });
      const output = render(block);
      expect(output.rows).toEqual(rows);
      expect(prior.rows).not.toEqual(rows);
      expect(output.fontSizePx).toBe(prior.fontSizePx);
      expect(output.rect).toEqual(prior.rect);
      expect(output.overflow).toBe(false);
      expect(output.lines.every((l) => !l.slot && l.width <= width)).toBe(true);
      const ranges = resolveOutputLineRanges(output.lines, text);
      expect(
        ranges.map(({ start, end }) => text.slice(start, end).trimEnd()),
      ).toEqual(rows);
      expect(render(JSON.parse(JSON.stringify(block))).lines).toEqual(
        output.lines,
      );
      expect(block).toEqual(saved);
    },
  );

  it("uses spare width only in a very broad automatic face", () => {
    hand = true;
    markWidth = 0.5;
    const block = { ...caption("오~~!!", 114), sourceFontFacePx: 23 };
    const old = render({ ...block, layoutIntentSuppressed: true });
    const value = render(block);
    expect(old.rows).toEqual(["오~", "~!!"]);
    expect(value.rows).toEqual([block.translatedText]);
    expect(value.fontSizePx).toEqual(old.fontSizePx);
    expect(value.fittedSpacing?.fontWidthScale).toBe(0.84);
    expect(value.lines[0].width).toBeLessThanOrEqual(value.textContentWidth);
    expect(
      render({ ...caption("오~~!!", 110), sourceFontFacePx: 23 }).rows,
    ).toEqual(old.rows);
  });

  it("keeps explicit breaks, styled runs, disabled sizing and sound effects unchanged", () => {
    markWidth = 0.28;
    const block = caption("그 후에는...?", 95);
    const manual: Partial<TranslationBlock>[] = [
      { translatedText: "그 후에는.\n..?" },
      { translatedText: "그 후에는.<b>..?</b>" },
      { letterSpacing: 0.025 },
      { lineHeight: 1.22 },
      { fontSizeIntent: "manual" },
      { layoutIntent: "horizontal" },
      { textRole: "sound" },
      { rotationDeg: 2 },
      { sourceFontSizeConfidence: 0.4 },
      { textBackgroundEnabled: true },
    ];
    for (const p of manual) {
      const original = { ...block, ...p };
      expect(render(original)).toEqual(
        render({ ...original, layoutIntentSuppressed: true }),
      );
    }
  });

  it("keeps a protected contour and rejects a second region, lost slot or moved word", () => {
    markWidth = 0.28;
    const text = "그 후에는...?",
      width = 95;
    const base = render({
      ...caption(text, width),
      layoutIntentSuppressed: true,
    });
    const slot = (w: number, index = 0) => ({
      availableWidth: w,
      regionIndex: index,
      inlineOffsetPx: 0,
      blockOffsetPx: 0,
    });
    const lines = base.lines.map((line, i) => ({
      ...line,
      slot: slot(i === 2 ? 15 : width),
    }));
    const input = {
      block: caption(text, width, true),
      text,
      fontCatalog: DEFAULT_BLOCK_FONT_CATALOG,
      pageSize: page,
      allowReflow: true,
      scale: 1,
      fitInnerWidth: width,
      fitInnerHeight: base.fitInnerHeight,
    };
    const check = (candidate: typeof lines, dim = width) =>
      measureRejoinedEnding(
        { ...input, fitInnerWidth: dim },
        { ...base, lines: candidate },
        "...?",
      );
    const widened = check(lines);
    expect(widened?.lines.map((l) => l.runs[0].text)).toEqual([
      "그",
      "후에는",
      "...?",
    ]);
    expect(
      widened?.lines.every((l) => l.slot && l.width <= l.slot.availableWidth),
    ).toBe(true);
    expect(check(lines, 32)).toBeUndefined();
    expect(check(lines, 200)).toBeUndefined();
    expect(
      check(
        lines.map((line, i) =>
          i === 2 ? { ...line, slot: slot(width, 1) } : line,
        ),
      ),
    ).toBeUndefined();
    expect(
      check(
        lines.map((line) => ({ ...line, runs: [...line.runs, ...line.runs] })),
      ),
    ).toBeUndefined();
    const slots = lines.map((line) => ({ ...line, slot: slot(width) }));
    expect(check(slots)?.lines[2].slot).toEqual(slots[2].slot);
    expect(
      measureRejoinedEnding(input, { ...base, lines }, "...?", {
        lineHeight: 1,
        fontWidthScale: 1,
      }),
    ).toBeUndefined();
  });
});
