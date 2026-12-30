import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";
import type { createPageExportRenderSession } from "../src/main/pageExport";
import {
  createLetteringTemplateRenderer,
  letteringDimensions,
} from "../src/main/pipeline/ideogramLetteringTemplate";
import type { MangaPage } from "../src/shared/libraryTypes";
import { serializeRichTextRuns } from "../src/shared/richTextMarkup";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

const dimensions = { width: 320, height: 256 };
const block = makeBlock();
const textLayout = {
  blockId: block.id,
  lines: null,
  fontSizePx: 48,
  innerWidth: 320,
  innerHeight: 256,
  rendered: "text" as const,
  overflow: false,
};

function exportSession() {
  const rendered = new PNG({ ...dimensions });
  rendered.data.set([12, 34, 56, 127], 32);
  return {
    renderPage: vi.fn(),
    renderTransparentPage: vi.fn(async (_page: MangaPage) =>
      PNG.sync.write(rendered),
    ),
    inspectLastLayout: vi.fn(async () => [textLayout]),
    cancel: vi.fn(),
    close: vi.fn(),
  };
}

it("preserves off-page display margins and both coordinate systems on the model grid", () => {
  const page = { ...makePage(), width: 2000, height: 1600 };
  const source = {
    ...block,
    bbox: { x: 0, y: 0, w: 320, h: 360 },
    bboxSpace: "normalized_1000" as const,
  };
  expect(letteringDimensions(source, page)).toEqual({
    target: { width: 640, height: 576 },
    width: 640,
    height: 576,
  });
  expect(
    letteringDimensions(
      {
        ...source,
        renderBbox: { x: -62, y: 80, w: 103, h: 1030 },
        renderBboxSpace: "pixels",
      },
      page,
    ),
  ).toEqual({
    target: { width: 103, height: 1030 },
    width: 256,
    height: 832,
  });
  expect(
    letteringDimensions(
      {
        ...source,
        bboxSpace: "pixels",
        renderBbox: { x: 100, y: -20, w: 400, h: 500 },
        renderBboxSpace: "normalized_1000",
      },
      page,
    ),
  ).toEqual({
    target: { width: 800, height: 800 },
    width: 512,
    height: 512,
  });
  expect(letteringDimensions({ ...source, bboxSpace: "pixels" }, page)).toEqual(
    {
      target: { width: 320, height: 360 },
      width: 320,
      height: 352,
    },
  );
});

it.each([
  ["horizontal", 79],
  ["vertical", 64],
] as const)(
  "isolates %s text and preserves punctuation, face and alpha",
  async (direction, size) => {
    const session = exportSession();
    const open = vi.fn<typeof createPageExportRenderSession>(
      async () => session,
    );
    const controller = new AbortController();
    const renderer = await createLetteringTemplateRenderer(
      "root",
      controller.signal,
      undefined,
      open,
    );
    const text = "이튿날\n쓱!";
    const translatedText = serializeRichTextRuns([
      { text, bold: true, italic: false },
    ]);
    const input = {
      ...block,
      fontFamily: "nanum-myeongjo",
      fontWeight: 700,
      bold: true,
      textColor: "#443322",
      rotationDeg: 43,
      fontWidthScale: 0.72,
      renderDirection: direction,
      translatedText,
    };
    const original = structuredClone(input);
    const result = await renderer.render(input, dimensions);
    const [[page]] = session.renderTransparentPage.mock.calls;
    expect(session.renderTransparentPage).toHaveBeenCalledWith(page, {
      format: "png",
      resolutionMode: "original",
      letteringMask: true,
    });
    expect(page.blocks).toHaveLength(1);
    expect(page.blocks[0]).not.toHaveProperty("rotationDeg");
    expect(page.blocks[0]).not.toHaveProperty("fontWidthScale");
    expect(page.blocks[0]).toMatchObject({
      id: block.id,
      sourceText: "",
      translatedText: text,
      fontFamily: input.fontFamily,
      fontWeight: 700,
      bold: true,
      fontSizePx: size,
      renderDirection: direction,
      textColor: "#000000",
      opacity: 0,
      autoFitText: false,
    });
    expect(input).toEqual(original);
    expect(result.text).toBe(text);
    expect(result.template.data.subarray(32, 36)).toEqual(
      Buffer.from([12, 34, 56, 127]),
    );
    expect(session.renderPage).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledOnce();
    const [[options]] = open.mock.calls;
    expect(options).toMatchObject({ dataRoot: "root", lowPriority: true });
    if (!options?.probeImageSize || !options.resolveImageUrl)
      throw new Error("Missing isolated template source");
    const { signal } = controller;
    await expect(
      options.decodeFallback("other-page.png", signal),
    ).resolves.toBeNull();
    await expect(
      options.probeImageSize(page.imagePath, signal),
    ).resolves.toEqual(dimensions);
    await expect(
      options.probeImageSize("other-page.png", signal),
    ).rejects.toThrow();
    const blank = PNG.sync.read(
      Buffer.from(
        options.resolveImageUrl(page.imagePath).split(",")[1],
        "base64",
      ),
    );
    expect(blank).toMatchObject(dimensions);
    expect(blank.data.every((value) => value === 255)).toBe(true);
    renderer.close();
    controller.abort();
    expect(session.close).toHaveBeenCalledOnce();
    expect(session.cancel).not.toHaveBeenCalled();
  },
);

it("keeps the blank source bound to each sheet when a renderer changes orientation", async () => {
  const session = exportSession();
  const open = vi.fn<typeof createPageExportRenderSession>(async () => session);
  const controller = new AbortController();
  const renderer = await createLetteringTemplateRenderer(
    "root",
    controller.signal,
    undefined,
    open,
  );
  try {
    const [[options]] = open.mock.calls;
    if (!options?.probeImageSize || !options.resolveImageUrl)
      throw new Error("Missing isolated template source");
    for (const [width, height] of [
      [320, 256],
      [256, 832],
      [832, 256],
    ]) {
      const size = Object.freeze({ width, height });
      session.renderTransparentPage.mockResolvedValueOnce(
        PNG.sync.write(new PNG({ width, height })),
      );
      await renderer.render(block, size);
      const path = session.renderTransparentPage.mock.lastCall?.[0].imagePath;
      if (!path) throw new Error("Missing guide source");
      const src = options.resolveImageUrl(path);
      const blank = new PNG({ width, height });
      blank.data.fill(255);
      expect(src).toBe(
        "data:image/png;base64," + PNG.sync.write(blank).toString("base64"),
      );
      await expect(
        options.probeImageSize(path, controller.signal),
      ).resolves.toStrictEqual(size);
    }
  } finally {
    renderer.close();
  }
});

it.each([
  [],
  [textLayout, textLayout],
  [{ ...textLayout, blockId: "another" }],
  [{ ...textLayout, overflow: true }],
  [{ ...textLayout, rendered: "hidden" as const }],
  [{ ...textLayout, rendered: "generated" as const }],
])(
  "rejects missing, stale, overflowing or non-text evidence %#",
  async (...layout) => {
    const session = exportSession();
    const renderer = await createLetteringTemplateRenderer(
      "root",
      new AbortController().signal,
      undefined,
      async () => ({ ...session, inspectLastLayout: async () => layout }),
    );
    await expect(renderer.render(block, dimensions)).rejects.toThrow(
      "가이드가 글자 영역을 넘습니다",
    );
    renderer.close();
  },
);

it.each(["inspectLastLayout", "renderTransparentPage"] as const)(
  "does not render an unverified specimen without %s",
  async (missing) => {
    const session = exportSession();
    const renderer = await createLetteringTemplateRenderer(
      "root",
      new AbortController().signal,
      undefined,
      async () => ({ ...session, [missing]: undefined }),
    );
    await expect(renderer.render(block, dimensions)).rejects.toThrow(
      "렌더링할 수 없습니다",
    );
    expect(session.renderTransparentPage).not.toHaveBeenCalled();
    renderer.close();
  },
);

it("cancels an in-flight transparent capture and ignores its late pixels", async () => {
  const controller = new AbortController();
  const session = exportSession();
  session.renderTransparentPage.mockImplementationOnce(async () => {
    controller.abort(new Error("closed preview"));
    return Buffer.alloc(0);
  });
  const renderer = await createLetteringTemplateRenderer(
    "root",
    controller.signal,
    undefined,
    async () => session,
  );
  await expect(renderer.render(block, dimensions)).rejects.toThrow(
    "closed preview",
  );
  await expect(renderer.render(block, dimensions)).rejects.toThrow(
    "closed preview",
  );
  expect(session.cancel).toHaveBeenCalledOnce();
  expect(session.renderTransparentPage).toHaveBeenCalledOnce();
  expect(session.inspectLastLayout).not.toHaveBeenCalled();
  renderer.close();
});

it("lays out one independent cell per glyph in a single transparent render", async () => {
  const session = exportSession();
  const source = {
    ...block,
    translatedText: "늘어…",
    renderDirection: "horizontal" as const,
  };
  const cells = Array.from(source.translatedText, (glyph, i) => ({
    glyph,
    x: 100 * i,
    ...(i === 1 && { fontFamily: "jua" as const }),
    y: 12,
    w: 100,
    h: 125,
  }));
  const ids = cells.map((_, i) => block.id + "-glyph-" + i);
  session.inspectLastLayout.mockResolvedValue(
    ids.map((blockId) => ({ ...textLayout, blockId })),
  );
  const renderer = await createLetteringTemplateRenderer(
    "D:/local",
    new AbortController().signal,
    undefined,
    async () => session,
  );
  const result = await renderer.render(source, dimensions, cells);
  expect(result.text).toBe(source.translatedText);
  expect(session.renderTransparentPage).toHaveBeenCalledOnce();
  const [{ blocks }] = session.renderTransparentPage.mock.calls[0];
  expect(blocks.map((b) => b.translatedText)).toEqual(["늘", "어", "…"]);
  expect(blocks.map((b) => b.id)).toEqual(ids);
  expect(blocks[1].fontFamily).toBe("jua");
  expect(blocks[0].fontFamily).toBe(source.fontFamily);
  expect(blocks[2].bbox).toEqual({ x: 625, y: 46.875, w: 312.5, h: 488.28125 });
  expect(blocks.every((b) => b.fontSizePx === 76)).toBe(true);
  // Overflow in the last cell is as fatal as failure in the first cell.
  session.inspectLastLayout.mockResolvedValue(
    ids.map((blockId, i) => ({ ...textLayout, blockId, overflow: i === 2 })),
  );
  await expect(renderer.render(source, dimensions, cells)).rejects.toThrow(
    /넘습니다/,
  );
  renderer.close();
});
