import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  makeBlock,
  makeChapter,
  makePage,
} from "./helpers/workspacePointerFixtures";
import type { TranslationBlock } from "../src/shared/textTypes";
import { DEFAULT_BLOCK_FONT_CATALOG } from "../src/renderer/src/lib/fonts";
import { resolveBlockTextLayout } from "../src/renderer/src/lib/overlayLayout";
import { getTextMeasureContext } from "../src/renderer/src/lib/blockTextMeasurement";
import { resolveAutomaticKoreanSpacing } from "../src/renderer/src/lib/automaticKoreanSpacing";
import {
  resolveOverlayTextContentStyle,
  resolveOverlayTextWrapStyle,
} from "../src/renderer/src/components/overlayTextStyles";
import { clearSourceFontFaceRatioCache } from "../src/renderer/src/lib/sourceFontSizeMatching";
import { resolveOutputLineRanges } from "../src/renderer/src/lib/inlineLineMetrics";
import {
  adjustBlocksFontSizeInChapter,
  resolveBlockFontSizeAtNaturalPageScale,
} from "../src/renderer/src/lib/blockFontSizeAdjustment";

const page = { width: 1000, height: 1000 };
const fonts = DEFAULT_BLOCK_FONT_CATALOG;
const advances: Record<string, number> = {
  " ": 0.28,
  ",": 0.27,
  ".": 0.2,
  "!": 0.37,
  "?": 0.36,
  "…": 0.7,
};

beforeEach(() => {
  clearSourceFontFaceRatioCache();
  const context = {
    font: "",
    measureText(text: string) {
      const size = Number(/([\d.]+)px/u.exec(this.font)?.[1]);
      return {
        width: [...text].reduce((w, g) => w + (advances[g] ?? 0.95) * size, 0),
        actualBoundingBoxAscent: size * 0.8,
        actualBoundingBoxDescent: size * 0.2,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: size * 0.95,
      };
    },
  };
  vi.stubGlobal("CanvasRenderingContext2D", class {});
  vi.stubGlobal("document", {
    createElement: () => ({ getContext: () => context }),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearSourceFontFaceRatioCache();
});

function dialogue(
  translatedText: string,
  width: number,
  patch: Partial<TranslationBlock> = {},
  shaped = false,
) {
  return makeBlock(shaped, {
    translatedText,
    renderBbox: { x: 100, y: 100, w: width, h: 191 },
    textRole: "ordinary",
    fontSizeIntent: "source-match",
    autoFitText: false,
    fontSizePx: 20,
    wordBreak: "keep-all-overflow",
    ...patch,
  });
}

function layout(block: TranslationBlock, dialogueFontSizePx?: number) {
  const result = resolveBlockTextLayout(
    block,
    block.translatedText,
    page,
    page,
    fonts,
    { dialogueFontSizePx },
  );
  return {
    ...result,
    rows: result.lines?.map((line) =>
      line.runs.map((run) => run.text).join(""),
    ),
  };
}

describe("automatic horizontal Korean dialogue", () => {
  it("keeps feasible mask plans with negative tracking or spaces omitted by soft wrapping", () => {
    const tracked = layout(
      dialogue("가나", 36, { letterSpacing: -0.12 }, true),
    );
    expect(tracked.rows).toEqual(["가나"]);
    expect(tracked.lines?.[0].slot).toBeDefined();
    const wrapped = layout(dialogue("가나 다라", 38, {}, true));
    expect(wrapped.rows).toEqual(["가나", "다라"]);
    expect(resolveOutputLineRanges(wrapped.lines ?? [], "가나 다라")).toEqual([
      { start: 0, end: 3 },
      { start: 3, end: 5 },
    ]);
    expect(wrapped.lines?.every((line) => Boolean(line.slot))).toBe(true);
  });

  it("keeps the nearest size that fits the final mark and preserves the space offset", () => {
    const block = dialogue("가가, 자자!", 105, { fontSizePx: 48 });
    const original = structuredClone(block);
    const result = layout(block);
    expect(result).toMatchObject({
      rows: ["가가,", "자자!"],
      fontSizePx: 46,
      overflow: false,
    });
    expect(
      resolveOutputLineRanges(result.lines ?? [], block.translatedText),
    ).toEqual([
      { start: 0, end: 4 },
      { start: 4, end: 7 },
    ]);
    expect(result.lines?.every((line) => !line.slot && line.width <= 105)).toBe(
      true,
    );
    expect(block).toEqual(original);
  });

  it.each(["keep-all-overflow", "break-word", undefined] as const)(
    "balances a long token at the same size with %s",
    (wordBreak) => {
      const result = layout(dialogue("기다려요", 60, { wordBreak }));
      expect(result).toMatchObject({
        rows: ["기다", "려요"],
        fontSizePx: 20,
        overflow: false,
      });
    },
  );

  it("keeps both parts of a long ending readable inside the same detected slots", () => {
    const result = layout(dialogue("기다려요……?!", 82, {}, true));
    expect(result).toMatchObject({
      rows: ["기다", "려요……?!"],
      fontSizePx: 20,
      overflow: false,
    });
    expect(
      result.lines?.every(
        (line) => line.slot && line.width <= line.slot.availableWidth,
      ),
    ).toBe(true);
  });

  it("never trades both a smaller size and another word split for end marks", () => {
    const result = layout(dialogue("기다려요……?!", 80));
    expect(result).toMatchObject({
      rows: ["기다려요", "……?!"],
      fontSizePx: 20,
      overflow: false,
    });
  });

  it("protects the original face height and a copied page's fallback height", () => {
    const measured = {
      sourceFontSizeConfidence: 0.95,
      sourceFontSizeMethod: "raster-core-v1" as const,
    };
    const sample = (patch: Partial<TranslationBlock>) =>
      layout(dialogue("가가, 자자!", 105, { ...measured, ...patch }));
    expect(sample({ sourceFontFacePx: 46 })).toMatchObject({
      rows: ["가가,", "자자!"],
      fontSizePx: 46,
    });
    for (const source of [
      { sourceFontFacePx: 48 },
      { sourceFontFaceFallbackPx: 48 },
    ]) {
      expect(sample(source).fontSizePx).toBeGreaterThanOrEqual(48 * 0.96);
    }
  });

  it("keeps custom glyph scaling, letter spacing and output line offsets when zoomed", () => {
    const block = dialogue("기다려요", 59, {
      fontWidthScale: 0.9,
      letterSpacing: 0.04,
    });
    const atPageSize = layout(block);
    const zoomed = resolveBlockTextLayout(
      block,
      block.translatedText,
      page,
      { width: 500, height: 500 },
      fonts,
      { textLayoutStageSize: page },
    );
    expect(atPageSize.rows).toEqual(["기다", "려요"]);
    expect(zoomed.lines).toEqual(atPageSize.lines);
    expect(zoomed.textContentWidth).toBeCloseTo(59 / 0.9);
    expect(zoomed.fontSizePx).toBe(20);
    expect(
      resolveOutputLineRanges(zoomed.lines ?? [], block.translatedText),
    ).toEqual([
      { start: 0, end: 2 },
      { start: 2, end: 4 },
    ]);
  });

  it("preserves a one-syllable reply and a punctuation-only block", () => {
    expect(layout(dialogue("왜?", 45)).rows).toEqual(["왜?"]);
    expect(layout(dialogue("……", 20)).rows).toEqual(["…", "…"]);
    expect(layout(dialogue("아, 잠깐", 40)).rows).toEqual(["아,", "잠깐"]);
  });

  it.each(["normal", "break-all", "keep-all"] as const)(
    "preserves explicit %s wrapping",
    (wordBreak) => {
      const result = layout(dialogue("기다려요", 60, { wordBreak }));
      expect(result.rows).toEqual(
        wordBreak === "keep-all" ? ["기다려요"] : ["기다려", "요"],
      );
    },
  );

  it.each([
    "기다려\n요",
    "기다려\r\n요",
    "기다려\n!",
    "기다려  요",
    "待ってね",
    "等一下吧",
    "wait",
    "가나AB",
    "가나🙂라",
  ])(
    "preserves explicit breaks, custom spacing and other scripts in %j",
    (translatedText) => {
      const block = dialogue(translatedText, 60);
      expect(layout(block)).toEqual(layout({ ...block, textRole: "sound" }));
    },
  );

  it("preserves manual sizing, locked page sizes, sound effects and rotation", () => {
    const block = dialogue("가가, 자자!", 105, { fontSizePx: 48 });
    const prior = { rows: ["가가,", "자자", "!"], fontSizePx: 48 };
    // Manual text preserves the visible space that source matching trims.
    const manual = {
      rows: ["가가,", " ", "자자", "!"],
      fontSizePx: 48,
      overflow: true,
    };
    expect(layout({ ...block, fontSizeIntent: "manual" })).toMatchObject(
      manual,
    );
    expect(layout({ ...block, textRole: "sound" })).toMatchObject(prior);
    expect(layout({ ...block, rotationDeg: 15 })).toMatchObject(prior);
    expect(layout(block, 48)).toMatchObject(prior);
    expect(layout({ ...block, wordBreak: undefined })).toMatchObject(prior);
    expect(
      layout({ ...block, fontSizeIntent: "manual", lineHeight: 1.5 }),
    ).toMatchObject(manual);
  });

  it("does not turn a manually drawn contour into a generated one", () => {
    const block = dialogue("기다려요", 60, {}, true);
    if (!block.bubbleLayout) throw Error("Expected a shape");
    block.bubbleLayout.origin = "manual";
    expect(layout(block).rows).toEqual(["기다려", "요"]);
  });

  it("uses the same visible size for the inspector and a multi-block size edit", () => {
    const block = dialogue("가가, 자자!", 105, { fontSizePx: 48 });
    const peer = { ...block, id: "peer", translatedText: "응!" };
    const sheet = {
      ...makePage({ blockPatch: block, additionalBlocks: [peer] }),
      ...page,
    };
    const chapter = makeChapter(sheet);
    const adjusted = adjustBlocksFontSizeInChapter(
      chapter,
      sheet.id,
      [block.id, peer.id],
      1,
      fonts,
    );
    expect(resolveBlockFontSizeAtNaturalPageScale(block, sheet, fonts)).toBe(
      46,
    );
    expect(
      adjusted.pages[0].blocks.map((b) => [b.fontSizePx, b.fontSizeIntent]),
    ).toEqual([
      [46.5, "manual"],
      [48.5, "manual"],
    ]);
    expect(sheet.blocks[0].fontSizeIntent).toBe("source-match");
  });
});

function narrowDialogue(
  shaped: boolean,
  patch: Partial<TranslationBlock> = {},
) {
  return dialogue(
    "일어났어요!",
    102,
    {
      renderBbox: { x: 100, y: 100, w: 102, h: 89 },
      sourceText: "起きました！",
      lineHeight: 1.18,
      fontWidthScale: 1,
      sourceFontFacePx: 46,
      sourceFontSizeConfidence: 0.95,
      sourceFontSizeMethod: "raster-core-v1",
      ...patch,
    },
    shaped,
  );
}

describe("automatic punctuation near the contour", () => {
  function caption(text: string, width: number, shaped = false) {
    return narrowDialogue(shaped, {
      sourceFontFacePx: 20,
      renderBbox: { x: 100, y: 100, w: width, h: 191 },
      translatedText: text,
    });
  }
  it.each([false, true])(
    "attaches a short shouted ending at its existing size, shape=%s",
    (shaped) => {
      const b = caption("불량아!?", 60, shaped),
        original = structuredClone(b);
      const old = resolveBlockTextLayout(
        b,
        b.translatedText,
        page,
        page,
        fonts,
        { measuringDialoguePeers: true },
      );
      const result = layout(b);
      expect(old.lines?.map((l) => l.runs.map((r) => r.text).join(""))).toEqual(
        ["불량아", "!?"],
      );
      expect(result.rows).toEqual(["불량", "아!?"]);
      expect(result.fontSizePx).toBe(old.fontSizePx);
      expect(result.lines?.every((l) => Boolean(l.slot) === shaped)).toBe(true);
      expect(result.overflow).toBe(false);
      expect(
        resolveOutputLineRanges(result.lines ?? [], b.translatedText),
      ).toEqual([
        { start: 0, end: 2 },
        { start: 2, end: 5 },
      ]);
      expect(b).toEqual(original);
    },
  );
  it("prefers a whole word, protects particles and respects explicit spacing", () => {
    const b = caption("기다려!", 63);
    const result = layout(b);
    expect(result).toMatchObject({
      rows: ["기다려!"],
      fontSizePx: 21,
      overflow: false,
    });
    expect(result.fittedSpacing?.fontWidthScale).toBeGreaterThanOrEqual(0.92);
    expect(result.fittedSpacing?.letterSpacing).toBeUndefined();
    expect(layout(caption("이것도!", 60)).rows).toEqual(["이것도", "!"]);
    expect(layout({ ...b, letterSpacing: 0.1 }).fittedSpacing).toBeUndefined();
    expect(
      layout({ ...b, fontSizeIntent: "manual" }).fittedSpacing,
    ).toBeUndefined();
    expect(layout({ ...b, lineHeight: 1.3 }).fittedSpacing).toBeUndefined();
  });
  it("keeps an ending with a broad syllable at full height without thinning small ink", () => {
    const context = getTextMeasureContext();
    const read = context.measureText.bind(context);
    const broad = vi
      .spyOn(context, "measureText")
      .mockImplementation((text) => {
        const box = read(text);
        return {
          ...box,
          actualBoundingBoxAscent: box.actualBoundingBoxAscent * 0.875,
          actualBoundingBoxDescent: box.actualBoundingBoxDescent * 0.875,
        };
      });
    try {
      const b = caption("이것도!", 69);
      const result = layout(b);
      expect(result).toMatchObject({
        rows: ["이것도!"],
        fontSizePx: 24,
        overflow: false,
        fittedSpacing: { fontWidthScale: 0.88 },
      });
      expect(
        layout({ ...b, fontWidthScale: 0.98 }).fittedSpacing,
      ).toBeUndefined();
      const small = { ...caption("이것도!", 38), sourceFontFacePx: 11 };
      expect(layout(small).rows).toEqual(["이것도", "!"]);
      expect(
        layout({ ...caption("이것도!", 39), sourceFontFacePx: 11 })
          .fittedSpacing?.fontWidthScale,
      ).toBe(0.92);
    } finally {
      broad.mockRestore();
    }
  });
  it("uses available letter spacing before narrowing the face and preserves the original string", () => {
    const context = getTextMeasureContext();
    const read = context.measureText.bind(context);
    const probe = vi
      .spyOn(context, "measureText")
      .mockImplementation((text) => {
        const box = read(text);
        return { ...box, actualBoundingBoxRight: Math.max(0, box.width - 4) };
      });
    try {
      const b = { ...caption("어서 와요!", 46), wordBreak: undefined };
      const result = layout(b);
      expect(result.rows).toEqual(["어서", "와요!"]);
      expect(result.fittedSpacing).toMatchObject({
        fontWidthScale: 1,
        letterSpacing: -0.04,
      });
      expect(
        resolveOverlayTextWrapStyle(b, result, fonts, true).letterSpacing,
      ).toBe("-0.04em");
      expect(b.letterSpacing).toBeUndefined();
      const zoomed = resolveBlockTextLayout(
        b,
        b.translatedText,
        page,
        { width: 470, height: 470 },
        fonts,
        { textLayoutStageSize: page },
      );
      expect(zoomed.lines).toEqual(result.lines);
      expect(zoomed.fittedSpacing).toEqual(result.fittedSpacing);
    } finally {
      probe.mockRestore();
    }
  });
});

describe("automatic Korean spacing in narrow dialogue", () => {
  it("keeps the original row pitch when the canvas reports no combined ink bounds", () => {
    const block = narrowDialogue(true);
    const before = resolveBlockTextLayout(
      block,
      block.translatedText,
      page,
      page,
      fonts,
      { measuringDialoguePeers: true },
    );
    const input = {
      block,
      text: block.translatedText,
      fontCatalog: fonts,
      pageSize: page,
      scale: 1,
      allowReflow: true,
      fitInnerWidth: before.fitInnerWidth,
      fitInnerHeight: before.fitInnerHeight,
    };
    expect(
      resolveAutomaticKoreanSpacing(input, before, 46)?.fontSizePx,
    ).toBeGreaterThan(before.fontSizePx);
    const unsure = {
      ...input,
      block: { ...block, sourceFontSizeConfidence: 0.1 },
    };
    expect(resolveAutomaticKoreanSpacing(unsure, before, 46)).toBeNull();
    const context = getTextMeasureContext();
    const read = context.measureText.bind(context);
    const incomplete = vi
      .spyOn(context, "measureText")
      .mockImplementation((text) => {
        const measured = read(text);
        return text.length === 1
          ? measured
          : {
              ...measured,
              actualBoundingBoxAscent: 0,
              actualBoundingBoxDescent: 0,
            };
      });
    try {
      expect(resolveAutomaticKoreanSpacing(input, before, 46)).toBeNull();
    } finally {
      incomplete.mockRestore();
    }
  });
  it.each([false, true])(
    "enlarges the measured face without escaping the existing limits (contour %s)",
    (shaped) => {
      const block = narrowDialogue(shaped);
      const original = structuredClone(block);
      const baseline = resolveBlockTextLayout(
        block,
        block.translatedText,
        page,
        page,
        fonts,
        { measuringDialoguePeers: true },
      );
      const fitted = layout(block);
      expect(baseline.fontSizePx).toBe(35);
      expect(fitted.fontSizePx).toBeGreaterThan(baseline.fontSizePx);
      expect(fitted.rows?.join("")).toBe(block.translatedText);
      expect(fitted.overflow).toBe(false);
      expect(fitted.rect).toEqual(baseline.rect);
      expect(block).toEqual(original);
      const spacing = fitted.fittedSpacing;
      if (!spacing) throw Error("Expected spacing");
      expect(spacing.lineHeight).toBeGreaterThanOrEqual(1.12);
      expect(spacing.fontWidthScale).toBeGreaterThanOrEqual(0.92);
      expect(spacing.fontWidthScale * fitted.fontSizePx).toBeGreaterThanOrEqual(
        35,
      );
      const pitch = fitted.fontSizePx * spacing.lineHeight;
      expect((fitted.lines?.length ?? 0) * pitch).toBeLessThanOrEqual(
        fitted.fitInnerHeight,
      );
      for (const line of fitted.lines ?? []) {
        expect(Boolean(line.slot)).toBe(shaped);
        expect(line.width * spacing.fontWidthScale).toBeLessThanOrEqual(
          fitted.fitInnerWidth,
        );
        if (line.slot) {
          expect(line.width).toBeLessThanOrEqual(line.slot.availableWidth);
          expect(line.slot.blockOffsetPx + pitch).toBeLessThanOrEqual(
            fitted.fitInnerHeight,
          );
        }
      }
      expect(
        resolveOverlayTextWrapStyle(block, fitted, fonts, true).lineHeight,
      ).toBe(spacing.lineHeight);
      expect(
        resolveOverlayTextContentStyle(block, fitted, "horizontal"),
      ).toMatchObject({
        transform: `scaleX(${spacing.fontWidthScale})`,
        transformOrigin: "center center",
        flexShrink: 0,
        maxWidth: "none",
      });
      const zoomed = resolveBlockTextLayout(
        block,
        block.translatedText,
        page,
        { width: 500, height: 500 },
        fonts,
        { textLayoutStageSize: page },
      );
      expect(zoomed.lines).toEqual(fitted.lines);
      expect(zoomed.fittedSpacing).toEqual(spacing);
    },
  );

  it("keeps the displayed spacing when the first size step freezes automatic fitting", () => {
    const block = narrowDialogue(true);
    const fitted = layout(block);
    const sheet = makePage({ blockPatch: block });
    const result = adjustBlocksFontSizeInChapter(
      makeChapter(sheet),
      sheet.id,
      [block.id],
      -1,
      fonts,
    );
    expect(resolveBlockFontSizeAtNaturalPageScale(block, sheet, fonts)).toBe(
      fitted.fontSizePx,
    );
    expect(result.pages[0].blocks[0]).toMatchObject({
      ...fitted.fittedSpacing,
      fontSizePx: fitted.fontSizePx - 0.5,
      fontSizeIntent: "manual",
    });
    expect(sheet.blocks[0].lineHeight).toBe(1.18);
  });

  it("recovers an overflowing fallback at the readable minimum without changing the stored contour", () => {
    const block = narrowDialogue(true, {
      translatedText: "이것도 정말 좋아요",
      renderBbox: { x: 100, y: 100, w: 26.5, h: 39 },
      sourceFontFacePx: 17,
    });
    if (!block.bubbleLayout) throw Error("Expected a contour");
    const [span] = block.bubbleLayout.regions[0].spans;
    span.inlineStart = 0.18;
    span.inlineEnd = 0.82;
    const original = structuredClone(block);
    const prior = resolveBlockTextLayout(
      block,
      block.translatedText,
      page,
      page,
      fonts,
      { measuringDialoguePeers: true },
    );
    expect(prior).toMatchObject({ fontSizePx: 10, overflow: true });
    expect(prior.lines?.length).toBeGreaterThan(3);
    const fitted = layout(block);
    expect(fitted).toMatchObject({
      fontSizePx: 10,
      overflow: false,
      rect: prior.rect,
      rows: ["이것도", "정말", "좋아요"],
    });
    expect(fitted.lines?.every((line) => !line.slot)).toBe(true);
    expect(fitted.fittedSpacing?.fontWidthScale).toBeGreaterThanOrEqual(0.86);
    expect(block).toEqual(original);
    expect(
      layout({ ...block, letterSpacing: 0.1 }).fittedSpacing,
    ).toBeUndefined();
  });

  it("keeps manual geometry, formatting, unavailable metrics and peer sizes authoritative", () => {
    const custom = narrowDialogue(true);
    if (!custom.bubbleLayout) throw Error("Expected a contour");
    custom.bubbleLayout.origin = "manual";
    expect(layout(custom).fittedSpacing).toBeUndefined();
    const protectedSettings: Partial<TranslationBlock>[] = [
      { fontSizeIntent: "manual" },
      { fontSizeIntent: undefined },
      { fontWidthScale: 0.95 },
      { letterSpacing: 0.01 },
      { lineHeight: 1.19 },
      { textRole: "sound" },
      { rotationDeg: 8 },
      { translatedText: "일어났\n어요!" },
      { translatedText: "**일어났어요!**" },
      { wordBreak: "break-all" },
      { sourceFontSizeConfidence: 0.1 },
      { sourceFontFacePx: 33 },
    ];
    for (const patch of protectedSettings) {
      expect(layout(narrowDialogue(true, patch)).fittedSpacing).toBeUndefined();
    }
    expect(layout(narrowDialogue(true), 35).fittedSpacing).toBeUndefined();
    vi.stubGlobal("CanvasRenderingContext2D", undefined);
    expect(layout(narrowDialogue(true)).fittedSpacing).toBeUndefined();
  });
});
