import { initializeCanvas, readPsd, type LayerTextData } from "ag-psd";
import { PNG } from "pngjs";
import zlib, { deflateSync, inflateSync } from "node:zlib";
import { createPsdBackgroundEncoder } from "../src/main/jobs/pagePsdBackground";
import { describe, expect, it, vi } from "vitest";
import { makePngChunk } from "./helpers/imageFixtures";
import {
  buildPagePsd,
  cropTransparentPixelData,
  resolveEditablePsdText,
} from "../src/main/jobs/pagePsdExport";
import type { MangaPage } from "../src/shared/libraryTypes";
import type { TranslationBlock } from "../src/shared/textTypes";
import { createIdentityWarpTransform } from "../src/shared/blockTransforms";

initializeCanvas(
  () => {
    throw new Error("PSD verification must use pixel data");
  },
  (width, height) => ({
    width,
    height,
    colorSpace: "srgb",
    data: new Uint8ClampedArray(width * height * 4),
  }),
);

describe("layered PSD export", () => {
  it.each(["true", "false"])(
    "keeps partial shadow %s in the faithful raster rather than dropping it from editable text",
    (enabled) => {
      const block = {
        ...makeBlock(),
        translatedText: `a[shadow-enabled=${enabled}]b[/shadow-enabled]c`,
      };
      expect(resolveEditablePsdText(block, makePage())).toBeNull();
    },
  );

  it.each([0.5, 0.95, 1, 1.5])(
    "preserves horizontal scale ratio %s",
    (scale) => {
      expect(
        resolveEditablePsdText(
          { ...makeBlock(), fontWidthScale: scale },
          makePage(),
        )?.style?.horizontalScale,
      ).toBe(scale);
    },
  );
  it("does not add editable source text for an empty prepared block", () => {
    const page = makePage();
    const block = {
      ...makeBlock(),
      translatedText: "",
      textDisplayMode: "translation-only" as const,
    };
    expect(resolveEditablePsdText(block, page)).toBeNull();
    const background = makePng(4, 3, [255, 255, 255, 255]);
    const output = buildPagePsd({
      page: { ...page, blocks: [block] },
      compositePng: background,
      originalBackgroundPng: background,
      textLayers: [{ block, png: makePng(4, 3, [0, 0, 0, 0]) }],
    });
    const psd = readPsd(output, {
      skipCompositeImageData: true,
      skipLayerImageData: true,
      skipThumbnail: true,
    });
    expect(psd.children).toHaveLength(3);
    expect(psd.children?.[1].children).toHaveLength(0);
    expect(psd.children?.[2].text).toBeUndefined();
    expect(
      resolveEditablePsdText({ ...block, textDisplayMode: undefined }, page)
        ?.text,
    ).toBe(block.sourceText);
  });
  it.each(["active", "disabled", "stale"])(
    "round-trips %s generated lettering without mislabeling the visible layer",
    (state) => {
      const page = makePage();
      const layer = makePng(4, 3, [0, 0, 0, 0], [2, 1, 10, 20, 30, 255]);
      const block: TranslationBlock = {
        ...makeBlock(),
        generatedLettering: {
          version: 1,
          enabled: state !== "disabled",
          sourceText: "source",
          translatedText: state === "stale" ? "previous" : "translated",
          dataUrl: `data:image/png;base64,${layer.toString("base64")}`,
        },
      };
      const background = makePng(4, 3, [255, 255, 255, 255]);
      const output = buildPagePsd({
        page: { ...page, blocks: [block] },
        compositePng: background,
        originalBackgroundPng: background,
        textLayers: [{ block, png: layer }],
      });
      const psd = readPsd(output, {
        skipCompositeImageData: true,
        skipLayerImageData: true,
        skipThumbnail: true,
      });
      expect(psd.children).toHaveLength(3);
      expect(psd.children?.[0].children?.[1].text).toBeUndefined();
      expect(Boolean(psd.children?.[1]?.children?.[0]?.text)).toBe(
        state !== "active",
      );
    },
  );

  it("opens with an exact composite and preserves separate hidden raster and editable layers", () => {
    const page = makePage();
    const background = makePng(4, 3, [255, 255, 255, 255]);
    const cleaned = makePng(4, 3, [240, 240, 240, 255]);
    const text = makePng(4, 3, [0, 0, 0, 0], [2, 1, 10, 20, 30, 255]);
    const secondText = makePng(4, 3, [0, 0, 0, 0], [3, 2, 30, 20, 10, 255]);
    const firstBlock = page.blocks[0] as TranslationBlock;
    const secondBlock = {
      ...firstBlock,
      id: "block-2",
      translatedText: "second",
    };

    const output = buildPagePsd({
      page,
      compositePng: cleaned,
      originalBackgroundPng: background,
      cleanedBackgroundPng: cleaned,
      textLayers: [
        { block: firstBlock, png: text },
        { block: secondBlock, png: secondText },
      ],
    });
    expect(output.subarray(0, 4).toString()).toBe("8BPS");

    const psd = readPsd(output, {
      useImageData: true,
      skipThumbnail: true,
    });
    expect(psd.children).toHaveLength(3);
    const [rasters, editable, exact] = psd.children ?? [];
    if (!rasters || !editable || !exact || !exact.imageData || !psd.imageData)
      throw new Error("Expected complete PSD layers and composite");
    expect([rasters.hidden, editable.hidden, Boolean(exact.hidden)]).toEqual([
      true,
      true,
      false,
    ]);
    expect(Buffer.from(exact.imageData.data)).toEqual(
      PNG.sync.read(cleaned).data,
    );
    expect(Buffer.from(psd.imageData.data)).toEqual(
      PNG.sync.read(cleaned).data,
    );
    expect(rasters.children?.map((layer) => layer.name)).toEqual([
      "원본 배경 (Original)",
      "정리 배경 (Inpaint)",
      "001 translated [raster]",
      "002 second [raster]",
    ]);
    expect(rasters.children?.every((layer) => layer.text === undefined)).toBe(
      true,
    );
    const editableText = editable.children?.[0]?.text;
    expectRoundTrippedEditableText(editableText);
    expect(rasters.children?.[0]?.protected).toMatchObject({
      composite: true,
      position: true,
      transparency: true,
    });
  });

  it("writes finite document-space bounds for editable text instead of a canvas-sized box", () => {
    const text = resolveEditablePsdText(makeBlock(), {
      width: 1000,
      height: 1600,
    });

    expect(text).toMatchObject({
      left: 100,
      top: 160,
      right: 600,
      bottom: 640,
      boxBounds: [0, 0, 500, 480],
      bounds: {
        left: { units: "Pixels", value: 100 },
        top: { units: "Pixels", value: 160 },
        right: { units: "Pixels", value: 600 },
        bottom: { units: "Pixels", value: 640 },
      },
      boundingBox: {
        left: { units: "Pixels", value: 100 },
        top: { units: "Pixels", value: 160 },
        right: { units: "Pixels", value: 600 },
        bottom: { units: "Pixels", value: 640 },
      },
    });
    expect(text?.transform?.every(Number.isFinite)).toBe(true);
    expect(
      [text?.left, text?.top, text?.right, text?.bottom].every(Number.isFinite),
    ).toBe(true);
  });

  it("preserves measured font size and wrapped lines with the real PostScript font name", () => {
    const block = {
      ...makeBlock(),
      fontFamily: "dohyeon",
      fontSizePx: 24,
      autoFitText: true,
    };
    const text = resolveEditablePsdText(
      block,
      makePage(),
      "translated",
      "DoHyeon-Regular",
      {
        blockId: block.id,
        fontSizePx: 41.5,
        lines: ["first", "second"],
        innerWidth: 100,
        innerHeight: 120,
        overflow: false,
      },
    );
    expect(text?.text).toBe("first\rsecond");
    expect(text?.style).toMatchObject({
      font: { name: "DoHyeon-Regular" },
      fontSize: 41.5,
      horizontalScale: 1,
    });
    expect(
      resolveEditablePsdText(block, makePage(), "translated", null),
    ).toBeNull();
  });

  it("converts legacy outline scaling with the same font-size-dependent renderer rule", () => {
    const legacy = resolveEditablePsdText(
      { ...makeBlock(), outlineWidthScale: 1.7 },
      { width: 1000, height: 1600 },
    );
    const pixels = resolveEditablePsdText(
      { ...makeBlock(), outlineWidthPx: 8.5, outlineWidthScale: 1.7 },
      { width: 1000, height: 1600 },
    );

    expect(legacy?.style?.outlineWidth).toBeCloseTo(2.21);
    expect(pixels?.style?.outlineWidth).toBe(8.5);
  });

  it("crops transparent layer pixels and keeps complex text raster-only", () => {
    const data = new Uint8Array(4 * 3 * 4);
    data.set([1, 2, 3, 255], (1 * 4 + 2) * 4);
    expect(
      cropTransparentPixelData({ data, width: 4, height: 3 }),
    ).toMatchObject({
      left: 2,
      top: 1,
      imageData: { width: 1, height: 1 },
    });
    expect(
      resolveEditablePsdText(
        { ...makeBlock(), renderDirection: "vertical" },
        { width: 1000, height: 1600 },
      ),
    ).toBeNull();
    expect(
      resolveEditablePsdText(
        { ...makeBlock(), warpTransform: createIdentityWarpTransform(3) },
        { width: 1000, height: 1600 },
      ),
    ).toBeNull();
    expect(
      resolveEditablePsdText(
        {
          ...makeBlock(),
          textEffect: {
            enabled: true,
            color: "#000000",
            offsetXpx: 2,
            offsetYpx: 2,
            blurPx: 4,
            opacity: 0.5,
          },
        },
        { width: 1000, height: 1600 },
      ),
    ).toBeNull();
    expect(
      resolveEditablePsdText(
        {
          ...makeBlock(),
          translatedText: "[size=48]큰 글자[/size]와 보통 글자",
        },
        { width: 1000, height: 1600 },
      ),
    ).toBeNull();
    const unsupportedStyles: Partial<TranslationBlock>[] = [
      { textBackgroundEnabled: true, textBackgroundColor: "#ffffff" },
      {
        textBackgroundEnabled: true,
        textBackgroundColor: "#ffffff",
        textBackgroundOpacity: 0.4,
      },
      { outerOutlineColor: "#111111", outerOutlineWidthPx: 2 },
      { underline: true },
      { strikethrough: true },
      { emphasisMark: true },
      {
        textGlow: {
          enabled: true,
          color: "#ffffff",
          blurPx: 6,
          opacity: 0.8,
        },
      },
      { translatedText: "[background=#ffffff]부분 배경[/background]" },
      { translatedText: "[width=1.2]부분 장평[/width]" },
    ];
    for (const patch of unsupportedStyles) {
      expect(
        resolveEditablePsdText(
          { ...makeBlock(), ...patch },
          { width: 1000, height: 1600 },
        ),
      ).toBeNull();
    }
  });

  it.each(["gray", "color", "last blue"])(
    "encodes complete opaque %s RGB planes and preserves PSD channel order",
    (kind) => {
      const width = 137;
      const height = 129;
      const count = width * height;
      const data = Buffer.alloc(count * 4);
      for (let pixel = 0; pixel < count; pixel++) {
        const red = pixel % 251;
        data.set(
          kind === "color"
            ? [red, (pixel * 7) % 241, 255 - red, 255]
            : [red, red, red, 255],
          pixel * 4,
        );
      }
      if (kind === "last blue") data[data.length - 2] ^= 1;
      const before = Buffer.from(data);
      const layer = createPsdBackgroundEncoder()({ width, height, data });
      expect([layer.left, layer.top, layer.right, layer.bottom]).toEqual([
        0,
        0,
        width,
        height,
      ]);
      const raw = layer.rawData;
      expect(raw).toMatchObject({
        colorMode: 3,
        bitsPerChannel: 8,
        large: false,
      });
      if (!raw) throw new Error("Missing PSD channel records");
      expect(raw.channels.map((c) => [c.id, c.compression])).toEqual([
        [-1, 2],
        [0, 2],
        [1, 2],
        [2, 2],
      ]);
      for (const channel of raw.channels) {
        if (!channel.data) throw new Error("Missing channel");
        const expected = Buffer.alloc(count);
        for (let i = 0; i < count; i++)
          expected[i] = before[i * 4 + (channel.id === -1 ? 3 : channel.id)];
        expect(inflateSync(channel.data).equals(expected)).toBe(true);
      }
      expect(raw.channels[1].data === raw.channels[3].data).toBe(
        kind === "gray",
      );
      expect(data.equals(before)).toBe(true);

      const image = new PNG({ width, height });
      image.data = data;
      const png = PNG.sync.write(image);
      const bytes = buildPagePsd({
        page: { ...makePage(), width, height },
        compositePng: png,
        originalBackgroundPng: png,
        cleanedBackgroundPng: png,
        textLayers: [],
      });
      const psd = readPsd(bytes, { useImageData: true, skipThumbnail: true });
      for (const plane of [
        psd,
        psd.children?.[0].children?.[0],
        psd.children?.[0].children?.[1],
        psd.children?.[2],
      ]) {
        expect(Buffer.from(plane?.imageData?.data ?? []).equals(before)).toBe(
          true,
        );
      }
    },
  );

  it("shares opaque alpha only for equal plane sizes without reusing colors", () => {
    const encode = createPsdBackgroundEncoder();
    const data = Buffer.alloc(130 * 130 * 4, 255);
    const first = encode({ width: 130, height: 130, data }).rawData?.channels;
    data[0] = 53;
    const second = encode({ width: 130, height: 130, data }).rawData?.channels;
    const third = encode({
      width: 129,
      height: 130,
      data: data.subarray(130 * 4),
    }).rawData?.channels;
    if (!first?.[1].data || !second?.[1].data || !third?.[0].data)
      throw new Error("Missing full-page channels");
    expect(first[0].data === second[0].data).toBe(true);
    expect(inflateSync(first[1].data)[0]).toBe(255);
    expect(inflateSync(second[1].data)[0]).toBe(53);
    expect(inflateSync(third[0].data).length).toBe(129 * 130);
  });

  it("delegates nonstandard precision, partial alpha, malformed data and failed ZIP to the layer writer", () => {
    const encodePsdBackground = createPsdBackgroundEncoder();
    const width = 129,
      height = 129,
      count = width * height;
    const data = Buffer.alloc(count * 4, 255);
    const image = { width, height, data };
    data[data.length - 1] = 254;
    expect(encodePsdBackground(image).imageData).toBe(image);
    const high = { ...image, data: new Uint16Array(data) };
    expect(encodePsdBackground(high).imageData).toBe(high);
    const short = { ...image, data: data.subarray(0, -1) };
    expect(encodePsdBackground(short).imageData).toBe(short);
    data[data.length - 1] = 255;
    const original = Buffer.from(data);
    const compress = vi
      .spyOn(zlib, "deflateSync")
      .mockImplementationOnce(() => {
        throw new Error("Failed channel compression");
      });
    try {
      expect(encodePsdBackground(image).imageData).toBe(image);
      expect(compress).toHaveBeenCalledOnce();
      expect(data.equals(original)).toBe(true);
    } finally {
      compress.mockRestore();
    }
    expect(encodePsdBackground(image).rawData?.channels).toHaveLength(4);
  });

  it("keeps Chrome's split RGB and RGBA captures identical to the tagged decoder", () => {
    const width = 137;
    const height = 129;
    const page = { ...makePage(), width, height };
    const original = new PNG({ width, height });
    original.data.fill(255);
    const background = PNG.sync.write(original, { colorType: 2 });
    const layer = makePng(
      width,
      height,
      [17, 33, 99, 0],
      [width - 1, height - 1, 48, 29, 93, 122],
    );
    const build = (convert: (bytes: Buffer) => Buffer) =>
      buildPagePsd({
        page,
        compositePng: convert(background),
        originalBackgroundPng: convert(background),
        cleanedBackgroundPng: convert(background),
        textLayers: [{ block: page.blocks[0], png: convert(layer) }],
      });
    const tagged = build((png) =>
      Buffer.concat([
        png.subarray(0, 33),
        makePngChunk("gAMA", Buffer.from([0, 0, 177, 143])),
        png.subarray(33),
      ]),
    );
    const split = build((png) => {
      const size = png.readUInt32BE(33);
      return Buffer.concat([
        png.subarray(0, 33),
        makePngChunk("IDAT", png.subarray(41, 43)),
        makePngChunk("IDAT", png.subarray(43, 41 + size)),
        png.subarray(45 + size),
      ]);
    });
    expect(split.equals(tagged)).toBe(true);
    const raster = readPsd(split, {
      useImageData: true,
    }).children?.[0].children?.at(-1);
    expect([raster?.left, raster?.top]).toEqual([width - 1, height - 1]);
    expect(Array.from(raster?.imageData?.data ?? [])).toEqual([
      48, 29, 93, 122,
    ]);
    expect(() =>
      build((png) => {
        const corrupt = Buffer.from(png);
        corrupt[41] ^= 1;
        return corrupt;
      }),
    ).toThrow(/CRC/i);
  });

  it("keeps low-bit sample values without rescaling them in fallback layers", () => {
    const page = makePage();
    const rgba = makePng(4, 3, [255, 255, 255, 255]);
    const header = Buffer.from(rgba.subarray(16, 29));
    header[8] = 1;
    header[9] = 0;
    const mono = Buffer.concat([
      rgba.subarray(0, 8),
      makePngChunk("IHDR", header),
      makePngChunk("IDAT", deflateSync(Buffer.from([0, 240, 0, 240, 0, 240]))),
      makePngChunk("IEND", Buffer.alloc(0)),
    ]);
    const output = buildPagePsd({
      page,
      compositePng: rgba,
      originalBackgroundPng: mono,
      textLayers: [],
    });
    const original = readPsd(output, { useImageData: true }).children?.[0]
      .children?.[0];
    const samples = PNG.sync.read(mono, { skipRescale: true }).data;
    expect(samples[0]).toBe(1);
    expect(Buffer.from(original?.imageData?.data ?? [])).toEqual(samples);
  });

  it("rejects a broken full-canvas opaque text capture", () => {
    const page = makePage();
    const background = makePng(4, 3, [255, 255, 255, 255]);
    const opaqueTextCapture = makePng(4, 3, [16, 17, 20, 255]);

    expect(() =>
      buildPagePsd({
        page,
        compositePng: background,
        originalBackgroundPng: background,
        textLayers: [
          { block: page.blocks[0] as TranslationBlock, png: opaqueTextCapture },
        ],
      }),
    ).toThrow(/fully opaque.*block-1.*page\.png/i);
  });
});

function expectRoundTrippedEditableText(
  editableText: LayerTextData | undefined,
): void {
  expect(editableText).toBeDefined();
  if (!editableText) throw new Error("Expected an editable PSD text layer.");
  expect(editableText.text).toBe("translated");
  expect(
    [
      editableText.left,
      editableText.top,
      editableText.right,
      editableText.bottom,
    ].every((value) => typeof value === "number" && Number.isFinite(value)),
  ).toBe(true);
  expect(editableText.left).toBeCloseTo(0.4);
  expect(editableText.top).toBeCloseTo(0.3);
  expect(editableText.right).toBeCloseTo(2.4);
  expect(editableText.bottom).toBeCloseTo(1.3);
  expect(editableText.boxBounds).toEqual([0, 0, 2, 1]);
  expect(editableText.bounds?.left.value).toBeCloseTo(0.4);
  expect(editableText.bounds?.top.value).toBeCloseTo(0.3);
  expect(editableText.bounds?.right.value).toBeCloseTo(2.4);
  expect(editableText.bounds?.bottom.value).toBeCloseTo(1.3);
}

function makePng(
  width: number,
  height: number,
  fill: [number, number, number, number],
  pixel?: [number, number, number, number, number, number],
): Buffer {
  const image = new PNG({ width, height });
  for (let index = 0; index < width * height; index += 1) {
    image.data.set(fill, index * 4);
  }
  if (pixel) {
    const [x, y, r, g, b, a] = pixel;
    image.data.set([r, g, b, a], (y * width + x) * 4);
  }
  return PNG.sync.write(image);
}

function makePage(): MangaPage {
  return {
    id: "page-1",
    name: "page.png",
    imagePath: "page.png",
    inpaintedImagePath: "page-clean.png",
    dataUrl: "",
    width: 4,
    height: 3,
    blocks: [makeBlock()],
    analysisStatus: "idle",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeBlock(): TranslationBlock {
  return {
    id: "block-1",
    type: "nonsolid",
    bbox: { x: 100, y: 100, w: 500, h: 300 },
    sourceText: "source",
    translatedText: "translated",
    confidence: 1,
    sourceDirection: "horizontal",
    renderDirection: "horizontal",
    fontSizePx: 24,
    lineHeight: 1.2,
    textAlign: "center",
    textColor: "#112233",
    outlineColor: "#ffffff",
    outlineWidthScale: 1,
    backgroundColor: "#ffffff",
    opacity: 0.2,
  };
}
