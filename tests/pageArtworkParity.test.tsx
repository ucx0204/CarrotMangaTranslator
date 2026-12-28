/** @vitest-environment jsdom */

import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { OverlayBlock } from "../src/renderer/src/components/OverlayBlock";
import {
  ArtworkBlock,
  PageArtwork,
} from "../src/renderer/src/components/PageArtwork";
import { resolveOverlayBlockRenderModel } from "../src/renderer/src/components/overlayBlockModel";
import { FontsContext } from "../src/renderer/src/fonts/fontsContextValue";
import { DEFAULT_BLOCK_FONT_CATALOG } from "../src/renderer/src/lib/fonts";
import { createWorkspaceInteractionPreviewStore } from "../src/renderer/src/lib/workspaceInteractionPreview";
import type { TranslationBlock } from "../src/shared/textTypes";

const originalGetContext = HTMLCanvasElement.prototype.getContext;

beforeAll(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({
      font: "",
      measureText: (text: string) => ({ width: Array.from(text).length * 11 }),
    }),
  });
});

afterEach(cleanup);

afterAll(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: originalGetContext,
  });
});

function expectCurveFormattingArtifacts(
  container: HTMLElement,
  text: string,
): void {
  const curve = container.querySelector<SVGElement>(
    `svg[aria-label="${text}"]`,
  );
  const glyphCount = text.length;

  expect(curve?.querySelector("rect")?.getAttribute("fill")).toBe("#ffeeaa");
  expect(curve?.querySelectorAll("circle")).toHaveLength(glyphCount);
  expect(curve?.querySelectorAll('text[fill="#111111"]')).toHaveLength(
    glyphCount,
  );
  expect(
    curve?.querySelectorAll('[data-text-layer="outer"] text[fill="none"]'),
  ).toHaveLength(glyphCount);
  expect(
    curve?.querySelectorAll('[data-text-layer="outline"] text[fill="none"]'),
  ).toHaveLength(glyphCount);
  expect(
    curve?.querySelectorAll('[data-curve-decoration="underline"]'),
  ).toHaveLength(glyphCount);
  expect(
    curve?.querySelectorAll('[data-curve-decoration="strikethrough"]'),
  ).toHaveLength(glyphCount);
}

describe("page artwork renderer parity", () => {
  it("certifies actual native shape slots, not rectangular or transformed fallback text", () => {
    const shaped = makeBlocks().find((block) => block.id === "bubble");
    if (!shaped) throw new Error("Shape fixture missing");
    const cases = [
      shaped,
      { ...shaped, id: "rectangle", bubbleLayout: undefined },
      { ...shaped, id: "rotated", rotationDeg: 12 },
      {
        ...shaped,
        id: "wrong-direction",
        renderDirection: "vertical" as const,
      },
      { ...shaped, id: "too-large", fontSizePx: 400 },
    ];
    const before = structuredClone(cases);
    const { container } = render(
      <PageArtwork
        fontCatalog={DEFAULT_BLOCK_FONT_CATALOG}
        imageSrc="source.png"
        page={{
          id: "shape-evidence",
          name: "shape.png",
          width: 1000,
          height: 1400,
          blocks: cases,
        }}
        visualSize={{ width: 1000, height: 1400 }}
      />,
    );
    const evidence = [
      ...container.querySelectorAll("[data-layout-evidence]"),
    ].map((node) =>
      JSON.parse(node.getAttribute("data-layout-evidence") ?? "null"),
    );
    expect(evidence.map((item) => [item.blockId, item.shapeFlow])).toEqual([
      ["bubble", "contained"],
      ["rectangle", "unverified"],
      ["rotated", "unverified"],
      ["wrong-direction", "unverified"],
      ["too-large", "unverified"],
    ]);
    expect(cases).toEqual(before);
  });
  it("keeps prepared empty blocks selectable with no source or background in exported artwork", () => {
    const block = makeBlock("prepared", {
      sourceText: "원문은 출력하지 않음",
      translatedText: "",
      textDisplayMode: "translation-only",
      textBackgroundEnabled: true,
    });
    const pageSize = { width: 1000, height: 1400 };
    const editor = render(
      withFonts(
        <OverlayBlock
          block={block}
          pageSize={pageSize}
          stageSize={pageSize}
          selected
          showChrome
          textLayoutStageSize={pageSize}
          interactionPreviewStore={createWorkspaceInteractionPreviewStore()}
          onPointerDown={() => {}}
          onResizePointerDown={() => {}}
        />,
      ),
    );
    expect(editor.container.textContent).not.toContain(block.sourceText);
    expect(
      editor.container.querySelector("[data-layout-evidence]"),
    ).not.toBeNull();
    const exported = render(
      <PageArtwork
        fontCatalog={DEFAULT_BLOCK_FONT_CATALOG}
        imageSrc="source.png"
        page={{ ...pageSize, id: "page", name: "page", blocks: [block] }}
        visualSize={pageSize}
      />,
    );
    expect(exported.container.textContent).not.toContain(block.sourceText);
    expect(exported.container.querySelector(".overlay-text-main")).toBeNull();
    const legacy = render(
      <PageArtwork
        fontCatalog={DEFAULT_BLOCK_FONT_CATALOG}
        imageSrc="source.png"
        page={{
          ...pageSize,
          id: "page",
          name: "page",
          blocks: [{ ...block, textDisplayMode: undefined }],
        }}
        visualSize={pageSize}
      />,
    );
    expect(legacy.container.textContent).toContain(block.sourceText);
  });
  it.each(["horizontal", "vertical"] as const)(
    "keeps inline width geometry identical on ink and both outline planes: %s",
    (renderDirection) => {
      const block = makeBlock("width", {
        translatedText: "앞[width=1.5]가A\n[/width]뒤",
        renderDirection,
        autoFitText: false,
        outerOutlineWidthPx: 2,
        letterSpacing: 0.1,
      });
      const { container } = render(
        <PageArtwork
          fontCatalog={DEFAULT_BLOCK_FONT_CATALOG}
          imageSrc="source.png"
          page={{
            id: "page",
            name: "page",
            width: 1000,
            height: 1400,
            blocks: [block],
          }}
          visualSize={{ width: 1000, height: 1400 }}
        />,
      );
      const widths = ["main", "outline", "outer"].map((layer) => {
        const glyphs = container.querySelectorAll<HTMLElement>(
          `.overlay-text-${layer} [style*="scaleX(1.5)"]`,
        );
        expect(glyphs).toHaveLength(2);
        return [...glyphs].map((glyph) => glyph.parentElement?.style.width);
      });
      expect(widths[1]).toEqual(widths[0]);
      expect(widths[2]).toEqual(widths[0]);
      if (renderDirection === "horizontal")
        expect(widths[0]).toEqual(["16.5px", "16.5px"]);
      expect(container.querySelector(".overlay-text-main")?.textContent).toBe(
        "앞가A뒤",
      );
    },
  );
  it("shows a sexual refusal only on the affected editor box and omits it from exported artwork", () => {
    const blocked = makeBlock("blocked", {
      imageGenerationBlocked: "sexual",
      translatedText: "거부된 글자",
      textBackgroundEnabled: true,
    });
    const allowed = makeBlock("allowed", { translatedText: "성공" });
    const pageSize = { width: 1000, height: 1400 };
    const editor = render(
      withFonts(
        <>
          {[blocked, allowed].map((block) => (
            <OverlayBlock
              key={block.id}
              block={block}
              pageSize={pageSize}
              stageSize={pageSize}
              selected={false}
              showChrome={false}
              textLayoutStageSize={pageSize}
              interactionPreviewStore={createWorkspaceInteractionPreviewStore()}
              onPointerDown={() => {}}
              onResizePointerDown={() => {}}
            />
          ))}
        </>,
      ),
    );
    expect(
      editor.container.querySelectorAll(
        '[data-image-generation-blocked="sexual"]',
      ),
    ).toHaveLength(1);
    expect(editor.container.textContent).toContain("선정성 판단으로 생성 차단");
    expect(editor.container.textContent).not.toContain("거부된 글자");
    expect(editor.container.textContent).toContain("성공");
    const exported = render(
      <PageArtwork
        fontCatalog={DEFAULT_BLOCK_FONT_CATALOG}
        imageSrc="source.png"
        page={{ id: "p", name: "p", ...pageSize, blocks: [blocked, allowed] }}
        visualSize={pageSize}
      />,
    );
    expect(
      exported.container.querySelector("[data-image-generation-blocked]"),
    ).toBeNull();
    expect(
      exported.container.querySelector(".text-background-layer"),
    ).toBeNull();
    expect(exported.container.textContent).not.toContain("거부된 글자");
    expect(exported.container.textContent).toContain("성공");
  });

  it("measures the active generated image instead of overflow in its hidden text fallback", () => {
    const block = makeBlock("image-overflow", {
      sourceText: "ギロ",
      translatedText: "찌릿",
      autoFitText: false,
      layoutIntentSuppressed: true,
      fontSizeIntent: "manual",
      fontSizePx: 100,
      lineHeight: 1,
      renderBbox: { x: 461, y: 318, w: 402, h: 79 },
      generatedLettering: {
        version: 1,
        sourceText: "ギロ",
        translatedText: "찌릿",
        dataUrl: "data:image/png;base64,aGVsbG8=",
      },
    });
    const artwork = (value: TranslationBlock) => (
      <PageArtwork
        fontCatalog={DEFAULT_BLOCK_FONT_CATALOG}
        imageSrc="source.png"
        page={{
          id: "generated-page",
          name: "Generated lettering",
          width: 844,
          height: 1200,
          blocks: [value],
        }}
        visualSize={{ width: 844, height: 1200 }}
      />
    );
    const { container, rerender } = render(artwork(block));
    const measurement = () =>
      JSON.parse(
        container
          .querySelector("[data-layout-evidence]")
          ?.getAttribute("data-layout-evidence") ?? "null",
      );
    expect(container.querySelector('img[alt="찌릿"]')).not.toBeNull();
    expect(measurement()).toMatchObject({ lines: null, overflow: false });
    rerender(artwork({ ...block, translatedText: "번쩍" }));
    expect(container.querySelector('img[alt="번쩍"]')).toBeNull();
    expect(measurement().overflow).toBe(true);
  });

  it("reports the actual wrapped lines rather than only the requested newlines", () => {
    const block = makeBlock("measured", {
      bbox: { x: 10, y: 10, w: 33, h: 300 },
      renderBbox: { x: 10, y: 10, w: 33, h: 300 },
      renderBboxSpace: "normalized_1000",
      bboxSpace: "normalized_1000",
      layoutIntentSuppressed: true,
      translatedText: "가나\n다라!!",
      autoFitText: false,
      fontSizePx: 18,
      fontSizeIntent: "manual",
      renderDirection: "horizontal",
      wordBreak: "keep-all-overflow",
    });
    const { container } = render(
      <PageArtwork
        fontCatalog={DEFAULT_BLOCK_FONT_CATALOG}
        imageSrc="data:image/png;base64,"
        page={{
          id: "page",
          name: "page",
          width: 1000,
          height: 1000,
          blocks: [block],
        }}
        visualSize={{ width: 1000, height: 1000 }}
      />,
    );
    const evidence = JSON.parse(
      container
        .querySelector("[data-layout-evidence]")
        ?.getAttribute("data-layout-evidence") ?? "null",
    );
    const lines = Array.from(
      container.querySelectorAll(".overlay-text-main .overlay-text-line"),
      (line) => line.textContent,
    );
    expect(evidence.lines).toEqual(lines);
    expect(lines).not.toEqual(block.translatedText.split("\n"));
    expect(lines.join("")).toBe("가나다라!!");
  });

  it("uses byte-identical artwork DOM apart from editor-only annotations", () => {
    const blocks = makeBlocks();
    const page = {
      id: "page-parity",
      name: "page.png",
      width: 1000,
      height: 1400,
      blocks,
    };
    const visualSize = { width: 836, height: 1200 };
    const exported = render(
      <PageArtwork
        fontCatalog={DEFAULT_BLOCK_FONT_CATALOG}
        imageSrc="data:image/png;base64,"
        page={page}
        visualSize={visualSize}
      />,
    );
    const panel = render(
      withFonts(
        <>
          {blocks.map((block) => (
            <OverlayBlock
              block={block}
              interactionPreviewStore={createWorkspaceInteractionPreviewStore()}
              key={block.id}
              onPointerDown={() => undefined}
              onResizePointerDown={() => undefined}
              pageSize={{ width: page.width, height: page.height }}
              pointerDisabled
              selected={false}
              showChrome={false}
              stageSize={visualSize}
              textLayoutStageSize={{
                width: page.width,
                height: page.height,
              }}
            />
          ))}
        </>,
      ),
    );

    expect(readArtworkBlocks(exported.container)).toEqual(
      readArtworkBlocks(panel.container),
    );
    const bubbleLine = exported.container.querySelector<HTMLElement>(
      '[data-bubble-slot=""]',
    );
    expect(bubbleLine).not.toBeNull();
    expect(bubbleLine?.style.position).toBe("absolute");
    expect(bubbleLine?.style.width).not.toBe("");
    expect(bubbleLine?.parentElement?.style.maxWidth).toBe("none");
    expect(bubbleLine?.parentElement?.style.flexShrink).toBe("0");
    expect(bubbleLine?.parentElement?.style.transform).toBe("scaleX(0.8)");
    const verticalBubbleColumn = exported.container.querySelector<HTMLElement>(
      '[data-bubble-direction="vertical"]',
    );
    expect(verticalBubbleColumn).not.toBeNull();
    expect(verticalBubbleColumn?.style.position).toBe("absolute");
    expect(verticalBubbleColumn?.style.writingMode).toBe("vertical-rl");
    expect(verticalBubbleColumn?.style.height).not.toBe("");
    expect(verticalBubbleColumn?.style.width).not.toBe("");
    expect(verticalBubbleColumn?.parentElement?.style.width).not.toBe(
      "max-content",
    );
    const effectLayers = Array.from(
      exported.container.querySelectorAll<HTMLElement>(".text-effect-layer"),
    );
    expect(effectLayers).toHaveLength(4);
    expect(effectLayers.map((layer) => layer.style.filter)).toEqual([
      "drop-shadow(rgba(18, 52, 86, 0.7) 2.508px 4.2857px 5.926px)",
      "drop-shadow(rgba(68, 102, 204, 0.8) 0px 0px 8.4657px)",
      "drop-shadow(rgba(136, 34, 68, 0.55) -3.344px 5.1429px 10.1589px)",
      "drop-shadow(rgba(34, 119, 85, 0.65) 1.672px -2.5714px 4.2329px)",
    ]);
    expect(
      exported.container.querySelector(
        ".text-effect-layer .overlay-block-chrome",
      ),
    ).toBeNull();
    expect(
      exported.container.querySelector<HTMLElement>(".text-background-layer")
        ?.style.backgroundColor,
    ).toBe("rgb(250, 248, 240)");

    expectCurveFormattingArtifacts(exported.container, "곡선 텍스트");
  });

  it("omits block text when the shared artwork model hides it", () => {
    const block = makeBlock("hidden", {});
    const size = { width: 1000, height: 800 };
    const model = resolveOverlayBlockRenderModel({
      block,
      excluded: false,
      fontCatalog: DEFAULT_BLOCK_FONT_CATALOG,
      multiSelected: false,
      pageSize: size,
      pointerDisabled: true,
      selected: false,
      showChrome: false,
      stageSize: size,
      textLayoutStageSize: size,
      textVisible: false,
    });
    const { container } = render(
      <ArtworkBlock
        block={block}
        fontCatalog={DEFAULT_BLOCK_FONT_CATALOG}
        model={model}
      />,
    );

    expect(container.querySelector(".overlay-text")).toBeNull();

    const transparent = render(
      <PageArtwork
        fontCatalog={DEFAULT_BLOCK_FONT_CATALOG}
        imageSrc="data:image/png;base64,"
        page={{
          id: "transparent",
          name: "transparent.png",
          width: size.width,
          height: size.height,
          blocks: [],
        }}
        showImage={false}
        visualSize={size}
      />,
    );
    expect(
      transparent.container.querySelector("[data-transparent-background]"),
    ).not.toBeNull();
    expect(transparent.container.querySelector("img")).toBeNull();
  });

  it("keeps persisted outlines identical in editor and export", () => {
    const blocks = [
      makeBlock("automatic-dark", {
        translatedText: "자동 검정",
        textColor: "#111111",
        outlineColor: "#ffffff",
        outlineWidthScale: 1,
      }),
      makeBlock("automatic-inverse-curve", {
        bbox: { x: 100, y: 350, w: 500, h: 180 },
        translatedText: "자동 흰색",
        textColor: "#f7f7f2",
        outlineColor: "#111111",
        outlineWidthScale: 1,
        curveLayout: {
          version: 1,
          alignment: "center",
          offsetEm: 0,
          orientation: "tangent",
          path: {
            type: "quadratic",
            start: { x: 0.05, y: 0.7 },
            control: { x: 0.5, y: 0.05 },
            end: { x: 0.95, y: 0.7 },
          },
        },
      }),
    ];
    const page = {
      id: "outline-parity",
      name: "outline.png",
      width: 1000,
      height: 800,
      blocks,
    };
    const visualSize = { width: 1000, height: 800 };
    const exported = render(
      <PageArtwork
        fontCatalog={DEFAULT_BLOCK_FONT_CATALOG}
        imageSrc="data:image/png;base64,"
        page={page}
        visualSize={visualSize}
      />,
    );
    const panel = render(
      withFonts(
        <>
          {blocks.map((block) => (
            <OverlayBlock
              block={block}
              interactionPreviewStore={createWorkspaceInteractionPreviewStore()}
              key={block.id}
              onPointerDown={() => undefined}
              onResizePointerDown={() => undefined}
              pageSize={{ width: page.width, height: page.height }}
              pointerDisabled
              selected={false}
              showChrome={false}
              stageSize={visualSize}
              textLayoutStageSize={visualSize}
            />
          ))}
        </>,
      ),
    );

    for (const container of [exported.container, panel.container]) {
      const normal = Array.from(
        container.querySelectorAll<HTMLElement>(
          ".overlay-text-outline .overlay-text-content",
        ),
      ).find((element) => element.textContent === "자동 검정");
      expect(normal?.style.textShadow).toBe("none");
      expect(normal?.style.webkitTextStrokeColor).toBe("rgb(255, 255, 255)");
      expect(
        Number.parseFloat(normal?.style.webkitTextStrokeWidth ?? "0"),
      ).toBeGreaterThan(0);
      const curveGlyph = container.querySelector<SVGTextElement>(
        'svg[aria-label="자동 흰색"] [data-text-layer="outline"] text',
      );
      expect(curveGlyph?.getAttribute("fill")).toBe("none");
      const mainGlyph = container.querySelector<SVGTextElement>(
        'svg[aria-label="자동 흰색"] [data-text-layer="main"] text',
      );
      expect(mainGlyph?.getAttribute("fill")).toBe("#f7f7f2");
      expect(mainGlyph?.getAttribute("stroke")).toBe("none");
      expect(curveGlyph?.getAttribute("stroke")).toBe("#111111");
      expect(Number(curveGlyph?.getAttribute("stroke-width"))).toBeGreaterThan(
        0,
      );
    }
  });
});

function withFonts(children: React.ReactNode): React.JSX.Element {
  return (
    <FontsContext.Provider
      value={{
        baseOptions: [],
        busy: false,
        catalog: DEFAULT_BLOCK_FONT_CATALOG,
        options: [],
        registerFont: async () => undefined,
        removeFont: async () => undefined,
        savePreferences: async () => undefined,
      }}
    >
      {children}
    </FontsContext.Provider>
  );
}

function readArtworkBlocks(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(".overlay-block"),
    (block) => {
      const artwork = block.cloneNode(true) as HTMLElement;
      artwork
        .querySelectorAll(".overlay-block-chrome, .overlay-excluded-badge")
        .forEach((annotation) => annotation.remove());
      return artwork.outerHTML;
    },
  );
}

function makeBlocks(): TranslationBlock[] {
  return [
    makeBlock("generated", {
      sourceText: "ドン",
      translatedText: "쾅",
      rotationDeg: 12,
      bbox: { x: 300, y: 350, w: 100, h: 100 },
      renderBbox: { x: 320, y: 350, w: 130, h: 100 },
      generatedLettering: {
        version: 1,
        sourceText: "ドン",
        translatedText: "쾅",
        dataUrl: "data:image/png;base64,aGVsbG8=",
      },
    }),
    makeBlock("rich", {
      bbox: { x: 123.4, y: 80.25, w: 281.5, h: 144.75 },
      translatedText: "**굵게** 그리고 *기울임*",
      rotationDeg: 13.5,
      fontWidthScale: 0.86,
      letterSpacing: 0.08,
      textBackgroundEnabled: true,
      textBackgroundColor: "#faf8f0",
      textEffect: {
        enabled: true,
        color: "#123456",
        offsetXpx: 3,
        offsetYpx: 5,
        blurPx: 7,
        opacity: 0.7,
      },
    }),
    makeBlock("vertical", {
      bbox: { x: 620.2, y: 120.4, w: 150.7, h: 370.3 },
      renderDirection: "vertical",
      translatedText: "세로쓰기",
      textEffect: {
        enabled: true,
        color: "#4466cc",
        offsetXpx: 0,
        offsetYpx: 0,
        blurPx: 10,
        opacity: 0.8,
      },
      wordBreak: "keep-all",
    }),
    makeBlock("perspective", {
      bbox: { x: 170.1, y: 530.6, w: 520.8, h: 120.2 },
      perspectiveTransform: {
        version: 1,
        corners: [
          { x: 0.04, y: 0.1 },
          { x: 0.98, y: 0 },
          { x: 0.91, y: 0.94 },
          { x: 0.02, y: 0.82 },
        ],
      },
      textEffect: {
        enabled: true,
        color: "#882244",
        offsetXpx: -4,
        offsetYpx: 6,
        blurPx: 12,
        opacity: 0.55,
      },
      translatedText: "원근 변환",
    }),
    makeBlock("curve", {
      bbox: { x: 110.5, y: 760.25, w: 700.5, h: 180.75 },
      curveLayout: {
        version: 1,
        alignment: "center",
        fitSpacing: true,
        offsetEm: 0.15,
        orientation: "tangent",
        path: {
          type: "quadratic",
          start: { x: 0.05, y: 0.7 },
          control: { x: 0.5, y: 0.05 },
          end: { x: 0.95, y: 0.7 },
        },
      },
      textEffect: {
        enabled: true,
        color: "#227755",
        offsetXpx: 2,
        offsetYpx: -3,
        blurPx: 5,
        opacity: 0.65,
      },
      translatedText:
        "[background=#ffeeaa][glow-color=#ff6600][glow-blur=4][glow-opacity=0.5]곡[/glow-opacity][/glow-blur][/glow-color][/background]선 텍스트",
      underline: true,
      strikethrough: true,
      emphasisMark: true,
      outerOutlineColor: "#331100",
      outerOutlineWidthPx: 2,
      textGlow: {
        enabled: true,
        color: "#ff8800",
        blurPx: 6,
        opacity: 0.65,
      },
    }),
    makeBlock("empty", {
      bbox: { x: 80, y: 1030, w: 240, h: 90 },
      sourceText: "",
      translatedText: "",
    }),
    makeBlock("excluded", {
      bbox: { x: 420, y: 1030, w: 360, h: 90 },
      inpaintExcluded: true,
      translatedText: "인페인팅 제외 텍스트",
    }),
    makeBlock("bubble", {
      autoFitText: false,
      bbox: { x: 650, y: 980, w: 280, h: 180 },
      fontWidthScale: 0.8,
      bubbleLayout: {
        version: 1,
        direction: "horizontal",
        confidence: 0.96,
        insetRatio: 0.04,
        regions: [
          {
            spans: [
              {
                blockStart: 0,
                blockEnd: 1,
                inlineStart: 0.12,
                inlineEnd: 0.88,
              },
            ],
          },
        ],
      },
      fontSizePx: 24,
      lineHeight: 1,
      translatedText: "말풍선 모양 줄배치",
    }),
    makeBlock("vertical-bubble", {
      autoFitText: false,
      bbox: { x: 330, y: 760, w: 280, h: 180 },
      renderBbox: { x: 330, y: 760, w: 280, h: 180 },
      fontWidthScale: 0.75,
      bubbleLayout: {
        version: 1,
        direction: "vertical",
        confidence: 0.96,
        insetRatio: 0.04,
        regions: [
          {
            spans: [
              {
                blockStart: 0.1,
                blockEnd: 0.9,
                inlineStart: 0.12,
                inlineEnd: 0.88,
              },
            ],
          },
        ],
      },
      fontSizePx: 24,
      lineHeight: 1,
      renderDirection: "vertical",
      sourceDirection: "vertical",
      translatedText: "세로 말풍선",
    }),
  ];
}

function makeBlock(
  id: string,
  overrides: Partial<TranslationBlock>,
): TranslationBlock {
  return {
    autoFitText: true,
    backgroundColor: "#ffffff",
    bbox: { x: 100, y: 100, w: 300, h: 160 },
    confidence: 1,
    fontFamily: "nanum-myeongjo",
    fontSizePx: 32,
    id,
    lineHeight: 1.18,
    opacity: 1,
    renderDirection: "horizontal",
    sourceDirection: "horizontal",
    sourceText: "",
    textAlign: "center",
    textColor: "#111111",
    translatedText: "텍스트",
    type: "nonsolid",
    ...overrides,
  };
}
