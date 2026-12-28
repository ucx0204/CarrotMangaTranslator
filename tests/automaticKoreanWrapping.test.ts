import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  makeBlock,
  makeChapter,
  makePage,
} from "./helpers/workspacePointerFixtures";
import type { TranslationBlock } from "../src/shared/textTypes";
import { DEFAULT_BLOCK_FONT_CATALOG } from "../src/renderer/src/lib/fonts";
import { resolveBlockTextLayout } from "../src/renderer/src/lib/overlayLayout";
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
