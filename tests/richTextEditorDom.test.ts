/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TextStyleRun } from "../src/shared/richTextMarkup";
import type { TranslationBlock } from "../src/shared/textTypes";
import {
  clearRichTextEditorSelectionPreview,
  extractRichTextEditorRuns,
  getRichTextEditorCaretRun,
  getRichTextEditorSelection,
  insertPlainTextAtEditorSelection,
  renderRichTextEditorRuns,
  restoreRichTextEditorSelection,
} from "../src/renderer/src/lib/richTextEditorDom";

const options = {
  baseBold: false,
  baseItalic: false,
  baseFontSizePx: 20,
  baseFontFamily: "sans-serif",
  baseOpacity: 1,
  resolveFontFamily: (id: string | undefined) =>
    id === "display" ? "Display Font" : "sans-serif",
};

const decoratedBlock = {
  id: "decorated",
  type: "nonsolid",
  bbox: { x: 0, y: 0, w: 200, h: 100 },
  sourceText: "",
  translatedText: "",
  confidence: 1,
  sourceDirection: "horizontal",
  renderDirection: "horizontal",
  fontSizePx: 20,
  lineHeight: 1.2,
  textAlign: "center",
  textColor: "#111111",
  outlineColor: "#ffffff",
  outlineWidthPx: 2,
  backgroundColor: "#ffffff",
  opacity: 1,
  autoFitText: false,
} satisfies TranslationBlock;

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    font: "",
    measureText: (text: string) => ({ width: Array.from(text).length * 10 }),
  } as CanvasRenderingContext2D);
});

describe("rich text editor DOM", () => {
  it("renders scaled plain runs without block appearance metadata", () => {
    const root = makeRoot();
    const runs = [{ text: "가", bold: false, italic: false, widthScale: 0.5 }];
    renderRichTextEditorRuns(root, runs, options);
    expect(extractRichTextEditorRuns(root)).toEqual(runs);
    expect(
      root.querySelector<HTMLElement>("[data-rich-text-glyph]")?.style
        .transform,
    ).toBe("scaleX(0.5)");
  });
  it.each([0.5, 1.5, 2])(
    "scales glyph ink and occupied width while preserving selection and markup: %s",
    (widthScale) => {
      const root = makeRoot();
      const runs = [
        { text: "가A\n나", bold: false, italic: false, widthScale },
      ];
      renderRichTextEditorRuns(root, runs, {
        ...options,
        block: decoratedBlock,
      });
      const glyphs = root.querySelectorAll<HTMLElement>(
        "[data-rich-text-glyph]",
      );
      expect(glyphs).toHaveLength(3);
      for (const glyph of glyphs) {
        expect(glyph.style.transform).toBe(`scaleX(${widthScale})`);
        expect(glyph.parentElement?.style.width).toBe(`${10 * widthScale}px`);
      }
      expect(extractRichTextEditorRuns(root)).toEqual(runs);
      restoreRichTextEditorSelection(root, { start: 0, end: 2 });
      expect(document.getSelection()?.toString()).toBe("가A");
      expect(getRichTextEditorSelection(root)).toEqual({ start: 0, end: 2 });
      restoreRichTextEditorSelection(root, { start: 3, end: 4 });
      expect(document.getSelection()?.toString()).toBe("나");
      expect(getRichTextEditorSelection(root)).toEqual({ start: 3, end: 4 });
    },
  );
  // The editor field takes the tone of the block's base ink (paper for dark
  // lettering, dark for light lettering). Only a run that would vanish against
  // that field gets an editor-only backdrop; nothing is persisted.
  it.each([
    ["#111111", "#000000", ""],
    ["#111111", "#a32727", ""],
    ["#111111", "#ffffff", "rgb(17, 17, 17)"],
    ["#ffffff", "#ffffff", ""],
    ["#ffffff", "#000000", "rgb(255, 255, 255)"],
  ])(
    "on a %s-ink block keeps unoutlined %s ink readable without strips",
    (textColor, color, backdrop) => {
      const root = makeRoot();
      const runs = [{ text: "잠깐!", bold: true, italic: false, color }];
      renderRichTextEditorRuns(root, runs, {
        ...options,
        block: { ...decoratedBlock, textColor, outlineWidthPx: 0 },
      });
      const glyph = root.firstElementChild as HTMLElement;
      expect(glyph.style.backgroundColor).toBe(backdrop);
      expect(glyph.dataset.backgroundColor).toBeUndefined();
      expect(extractRichTextEditorRuns(root)).toEqual(runs);
    },
  );

  it("previews outlines as a thin editor-only ring and keeps the run outline", () => {
    const root = makeRoot();
    const runs = [
      {
        text: "외곽",
        bold: false,
        italic: false,
        outlineColor: "#ff0000",
        outlineWidthPx: 8,
      },
    ];
    renderRichTextEditorRuns(root, runs, { ...options, block: decoratedBlock });
    const shadow = (root.firstElementChild as HTMLElement).style.textShadow;
    const offsets = [
      ...shadow.matchAll(/rgb\(255, 0, 0\) (-?[\d.]+)px (-?[\d.]+)px(?=,|$)/g),
    ].map(([, x, y]) => Math.hypot(Number(x), Number(y)));
    expect(offsets.length).toBeGreaterThan(0);
    expect(Math.max(...offsets)).toBeLessThanOrEqual(1.5);
    expect(shadow).toMatch(/#ff0000|rgb\(255, 0, 0\)/);
    expect(extractRichTextEditorRuns(root)).toEqual(runs);
  });

  it("renders and extracts only supported safe run attributes", () => {
    const root = makeRoot();
    const runs: TextStyleRun[] = [
      { text: "보통 ", bold: false, italic: false },
      {
        text: "큰 글자",
        bold: true,
        italic: true,
        sizePx: 40,
        fontFamily: "display",
        opacity: 0.45,
        underline: true,
        strikethrough: true,
        emphasisMark: true,
        widthScale: 1.2,
        color: "#112233",
        backgroundColor: "#fefefe",
        outlineColor: "#ffffff",
        outlineWidthPx: 2,
        outerOutlineColor: "#000000",
        outerOutlineWidthPx: 3,
        glowColor: "#ff8800",
        glowBlurPx: 6,
        glowOpacity: 0.65,
        lineHeight: 1.8,
        letterSpacing: -0.15,
      },
    ];

    renderRichTextEditorRuns(root, runs, { ...options, block: decoratedBlock });
    const styled = root.querySelectorAll(
      "[data-rich-text-run]",
    )[1] as HTMLElement;
    expect(styled.style.fontSize).toBe("32px");
    expect(styled.style.fontFamily).toContain("Display Font");
    expect(styled.style.opacity).toBe("0.45");
    expect(styled.style.textDecorationColor).toBe("rgb(17, 34, 51)");
    expect(styled.style.webkitTextStrokeWidth).toBe("0px");
    const glyph = styled.querySelector<HTMLElement>("[data-rich-text-glyph]");
    expect(glyph?.style.webkitTextStrokeColor).toBe("transparent");
    expect(glyph?.style.webkitTextStrokeWidth).toBe("0px");
    expect(glyph?.style.textShadow).toContain("rgb(255, 255, 255)");
    expect(glyph?.style.textShadow).toContain("rgba(255, 136, 0, 0.65)");
    expect(extractRichTextEditorRuns(root)).toEqual(runs);
  });

  it("maps a visual selection to stable plain-text offsets and restores it", () => {
    const root = makeRoot();
    renderRichTextEditorRuns(
      root,
      [
        { text: "가나", bold: false, italic: false },
        { text: "다라", bold: true, italic: false },
      ],
      options,
    );

    restoreRichTextEditorSelection(root, { start: 1, end: 3 });
    expect(getRichTextEditorSelection(root)).toEqual({ start: 1, end: 3 });
    expect(document.getSelection()?.toString()).toBe("나다");
  });

  it("reads the actual style run at a collapsed visual caret", () => {
    const root = makeRoot();
    renderRichTextEditorRuns(
      root,
      [
        { text: "기본", bold: false, italic: false },
        {
          text: "꾸밈",
          bold: true,
          italic: false,
          sizePx: 48,
          opacity: 0.6,
        },
      ],
      options,
    );
    const styledText = root.querySelectorAll("[data-rich-text-run]")[1]
      ?.firstChild;
    if (!styledText) throw new Error("Expected styled text node");
    const range = document.createRange();
    range.setStart(styledText, 1);
    range.collapse(true);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);

    expect(getRichTextEditorCaretRun(root)).toEqual({
      text: "",
      bold: true,
      italic: false,
      sizePx: 48,
      opacity: 0.6,
    });
  });

  it("keeps a saved selection visibly marked while formatting controls own focus", () => {
    const root = makeRoot();
    const runs: TextStyleRun[] = [
      { text: "가나다라", bold: false, italic: false },
    ];

    renderRichTextEditorRuns(root, runs, options, { start: 1, end: 3 });

    expect(
      Array.from(root.querySelectorAll("[data-rich-text-selection]"))
        .map((element) => element.textContent)
        .join(""),
    ).toBe("나다");
    expect(extractRichTextEditorRuns(root)).toEqual(runs);
    clearRichTextEditorSelectionPreview(root);
    expect(root.querySelector("[data-rich-text-selection]")).toBeNull();
  });

  it("pastes plain text without preserving arbitrary external HTML", () => {
    const root = makeRoot();
    renderRichTextEditorRuns(
      root,
      [{ text: "앞뒤", bold: false, italic: false }],
      options,
    );
    restoreRichTextEditorSelection(root, { start: 1, end: 1 });

    expect(insertPlainTextAtEditorSelection(root, "<b>삽입</b>")).toBe(true);
    expect(root.querySelector("b")).toBeNull();
    expect(extractRichTextEditorRuns(root)[0]?.text).toBe("앞<b>삽입</b>뒤");
  });

  it("normalizes browser-created block elements to explicit newlines", () => {
    const root = makeRoot();
    root.innerHTML =
      '<span data-rich-text-run data-bold="false" data-italic="false">첫 줄</span>' +
      '<div><span data-rich-text-run data-bold="true" data-italic="false">둘째 줄</span></div>';

    expect(extractRichTextEditorRuns(root)).toEqual([
      { text: "첫 줄\n", bold: false, italic: false },
      { text: "둘째 줄", bold: true, italic: false },
    ]);
  });
});

function makeRoot(): HTMLDivElement {
  const root = document.createElement("div");
  root.contentEditable = "true";
  document.body.append(root);
  return root;
}
