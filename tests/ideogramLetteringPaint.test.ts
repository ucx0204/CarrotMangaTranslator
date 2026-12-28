import {
  letteringPanelBoxes,
  measureLetteringPanels,
} from "../src/main/pipeline/ideogramLetteringTitlePanels";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";
import {
  createIdeogramLetteringGuide,
  ideogramLetteringPrompt,
  letteringLayout,
} from "../src/main/pipeline/ideogramLetteringGuide";
import { extractIdeogramLetteringLayer } from "../src/main/pipeline/ideogramLetteringLayer";
import {
  finishLetteringLayer,
  prepareLetteringPaint,
} from "../src/main/pipeline/ideogramLetteringPaint";
import {
  allowsLetteringPaint,
  suspectHollowLettering,
} from "../src/main/pipeline/ideogramLetteringStroke";
import { prepareIdeogramLetteringPreview } from "../src/main/pipeline/ideogramLettering";
import {
  applyFormatDefaultsToBlock,
  DEFAULT_BLOCK_FORMAT_DEFAULTS,
} from "../src/shared/blockFormat";
import {
  createCurvePreset,
  createPerspectivePreset,
  createWarpPreset,
} from "../src/shared/blockTransforms";
import { createPageJobTargetSnapshot } from "../src/shared/pageRevision";
import { DEFAULT_TEXT_EFFECT } from "../src/shared/textEffect";
import { DEFAULT_TEXT_GLOW } from "../src/shared/textGlow";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

const black = [0, 0, 0, 255],
  white = [255, 255, 255, 255],
  red = [210, 10, 33, 255],
  blue = [22, 89, 220, 255],
  clear = [0, 0, 0, 0];
const layout = { text: "딩동댕동", vertical: false };
const size = { width: 384, height: 256 };

function rect(
  img: PNG,
  x: number,
  y: number,
  w: number,
  h: number,
  color: number[],
) {
  const rgba = Buffer.from(color);
  for (let j = y; j < y + h; j++) {
    const i = 4 * (img.width * j + x);
    img.data.fill(rgba, i, i + 4 * w);
  }
}

function pixel(img: PNG, x: number, y: number) {
  const i = 4 * (img.width * y + x);
  return Array.from(img.data.subarray(i, i + 4));
}

function ring(
  img: PNG,
  x: number,
  y: number,
  size: number,
  ink: number[],
  gap: number[],
  height = size - 26,
) {
  rect(img, x, y, size, size, ink);
  rect(img, x + 13, y + 13, size - 26, height, gap);
}

function texturedPaper() {
  const source = new PNG(size);
  for (let i = 0; i < source.width * source.height; i++) {
    const v = (i * 57) % 109;
    source.data.set([v + 68, v + 42, v + 21, 255], i * 4);
  }
  return source;
}

// Four flat, outlined glyphs on textured artwork. The original positions
// and colors are independent of the monochrome Korean silhouette.
function letters(inks = [blue, red], rim = white, dy = 0) {
  const source = texturedPaper();
  const template = new PNG(size);
  for (let i = 0; i < 4; i++) {
    const x = 28 + i * 88,
      y = 85 + dy * (i - 1);
    const c = inks[Math.floor((i * inks.length) / 4)];
    rect(source, x - 7, y - 7, 70, 79, rim);
    rect(source, x, y, 56, 65, c);
    rect(source, x + 13, y + 13, 30, 39, rim);
    rect(template, x, 85, 56, 65, black);
    rect(template, x + 13, 98, 30, 39, clear);
  }
  return { source, template };
}

it("keeps the artwork between distant horizontal and vertical glyphs fully transparent", () => {
  for (const vertical of [false, true]) {
    const dims = vertical
      ? { width: 256, height: 640 }
      : { width: 640, height: 256 };
    const source = new PNG(dims),
      template = new PNG(dims);
    source.data.fill(255);
    for (let i = 0; i < 2; i++) {
      const x = 40 + 371 * i,
        t = 145 + 182 * i;
      ring(source, vertical ? 41 : x, vertical ? x : 41, 168, black, white);
      ring(template, vertical ? 41 : t, vertical ? t : 41, 168, black, clear);
    }
    for (let a = 238; a < 402; a++)
      for (let b = 40; b < 216; b++) {
        const i = vertical ? a * source.width + b : b * source.width + a;
        const v = (a * 123 + b * 144) % 230;
        source.data.set([v, v, v, 255], 4 * i);
      }
    const { paint, layer } = createIdeogramLetteringGuide(
      source,
      template,
      true,
      { text: "하악", vertical },
    );
    expect(paint).toBeDefined();
    let left = 0,
      right = 0,
      inside = 0;
    for (let i = 0; i < layer.width * layer.height; i++) {
      if (!layer.data[i * 4 + 3]) continue;
      const q = vertical ? Math.floor(i / layer.width) : i % layer.width;
      if (q < 238) left++;
      else if (q >= 402) right++;
      else inside++;
    }
    expect(inside).toBe(0);
    expect(Math.min(left, right)).toBeGreaterThan(2000);
    expect(
      prepareLetteringPaint(source, template, { text: "하", vertical }),
    ).toBeUndefined();
  }
});

it("anchors a single syllable at the dominant group and does not copy a smaller detached mark", () => {
  const source = texturedPaper(),
    template = new PNG(size);
  for (let i = 0; i < 2; i++) {
    const x = 20 + 259 * i,
      y = 36 + 100 * i,
      n = i ? 76 : 176;
    rect(source, x - 7, y - 7, n + 14, n + 14, white);
    ring(source, x, y, n, red, white);
  }
  ring(template, 96, 32, 192, black, clear);
  const { layer, stats } = createIdeogramLetteringGuide(
    source,
    template,
    true,
    { text: "쿵", vertical: false },
  );
  expect(stats.area.w).toBeGreaterThan(150);
  expect(stats.area.x + stats.area.w).toBeLessThan(235);
  expect(pixel(layer, 291, 142)).toEqual(clear);
});

it("assigns a single color per syllable on alternating multi-line titles", () => {
  const source = texturedPaper(),
    template = new PNG(size);
  for (let i = 0; i < 2; i++)
    for (let j = 0; j < 3; j++) {
      const x = 35 + 115 * j,
        y = 25 + 120 * i;
      rect(source, x - 7, y - 7, 90, 90, white);
      ring(source, x, y, 76, (i + j) % 2 ? red : blue, white, 37);
      ring(template, x, y, 76, black, clear, 37);
    }
  const { layer } = createIdeogramLetteringGuide(source, template, true, {
    text: "가나다\n라마바",
    vertical: false,
  });
  for (let i = 0; i < 2; i++)
    for (let j = 0; j < 3; j++) {
      const expected = (i + j) % 2 ? red : blue;
      expect(pixel(layer, 72 + 115 * j, 25 + 120 * i)).toEqual(expected);
      expect(pixel(layer, 72 + 115 * j, 82 + 120 * i)).toEqual(expected);
    }
});

it("ignores pinholes while still flagging four large hollow regions", () => {
  const { template } = letters();
  const solid = new PNG(size);
  solid.data.fill(255);
  rect(solid, 40, 80, 265, 72, black);
  const { stats } = createIdeogramLetteringGuide(solid, template, false);
  const generated = PNG.sync.read(PNG.sync.write(solid));
  for (let i = 0; i < 3; i++) rect(generated, 47 + 66 * i, 87, 51, 58, white);
  rect(generated, 245, 87, 3, 3, white);
  const before = Buffer.from(generated.data);
  expect(suspectHollowLettering({}, stats, solid, solid, generated)).toBe(
    false,
  );
  expect(generated.data.equals(before)).toBe(true);
  rect(generated, 245, 87, 51, 58, white);
  expect(suspectHollowLettering({}, stats, solid, solid, generated)).toBe(true);
});

it("moves an abrupt change of ink to the gap between syllables, with a separate rim for display", () => {
  const { source, template } = letters();
  const before = Buffer.from(source.data);
  const glyphs = Buffer.from(template.data);
  const result = createIdeogramLetteringGuide(source, template, true, layout);
  expect(result.paint).toBeDefined();
  expect(pixel(result.layer, 36, 91)).toEqual(blue);
  expect(pixel(result.layer, 119, 91)).toEqual(blue);
  expect(pixel(result.layer, 208, 91)).toEqual(red);
  expect(pixel(result.layer, 295, 91)).toEqual(red);
  expect(pixel(result.layer, 56, 117)).toEqual(clear);
  expect(pixel(result.layer, 21, 117)).toEqual(white);
  expect(pixel(result.guide, 21, 117)).toEqual(white);
  expect(source.data.equals(before)).toBe(true);
  expect(template.data.equals(glyphs)).toBe(true);
});

it("protects the generated silhouette, including holes, displaced strokes and isolated noise", () => {
  const { source, template } = letters();
  const { paint } = createIdeogramLetteringGuide(
    source,
    template,
    true,
    layout,
  );
  const model = new PNG(size);
  rect(model, 60, 126, 47, 60, blue);
  rect(model, 72, 137, 24, 36, clear);
  rect(model, 306, 72, 1, 1, [20, 20, 20, 12]);
  const before = Buffer.from(model.data);
  const layer = finishLetteringLayer(model, paint);
  expect(pixel(layer, 61, 157)).toEqual(blue);
  expect(pixel(layer, 57, 157)).toEqual(white);
  expect(pixel(layer, 83, 157)).toEqual(clear);
  expect(pixel(layer, 35, 90)).toEqual(clear);
  expect(pixel(layer, 305, 72)).toEqual(clear);
  expect(model.data.equals(before)).toBe(true);
  expect(finishLetteringLayer(model)).toBe(model);
  rect(model, 0, 40, 3, 10, red);
  expect(finishLetteringLayer(model, paint)).toBe(model);
});

it("uses inversion for white, chroma for white plus red, and keeps conflicting green out of key extraction", () => {
  for (const inks of [[white], [white, red]]) {
    const { source, template } = letters(inks, black);
    const { guide, stats, paint } = createIdeogramLetteringGuide(
      source,
      template,
      true,
      layout,
    );
    expect(paint).toBeDefined();
    expect(stats.invert).toBe(inks.length === 1);
    expect(stats.chroma).toBe(inks.length === 2);
    const cutout = extractIdeogramLetteringLayer(guide, stats);
    if (!cutout.layer) throw new Error("Lost the white ink");
    const layer = finishLetteringLayer(cutout.layer, paint);
    expect(pixel(layer, 36, 91)).toEqual(white);
    expect(pixel(layer, 21, 117)).toEqual(black);
    expect(pixel(layer, 295, 91)).toEqual(inks.at(-1));
  }
  const { source, template } = letters([white, [0, 188, 44, 255]], black);
  expect(prepareLetteringPaint(source, template, layout)).toBeUndefined();
});

it("tracks diagonal source centers while leaving uncertain, plain and non-effect layouts alone", () => {
  const { source, template } = letters([black], white, 31);
  const { layer, stats } = createIdeogramLetteringGuide(
    source,
    template,
    true,
    layout,
  );
  expect(stats.theta).toBeLessThan(-12);
  expect(pixel(layer, 55, 50)[3]).toBe(255);
  expect(pixel(layer, 319, 210)[3]).toBe(255);
  expect(pixel(layer, 319, 50)[3]).toBe(0);
  expect(
    createIdeogramLetteringGuide(source, template, false, layout).paint,
  ).toBeUndefined();
  expect(
    createIdeogramLetteringGuide(source, template, true).paint,
  ).toBeUndefined();
  const tiny = new PNG({ width: 20, height: 20 });
  expect(prepareLetteringPaint(source, tiny, layout)).toBeUndefined();
  expect(prepareLetteringPaint(tiny, tiny, layout)).toBeUndefined();
  source.data.fill(255);
  expect(prepareLetteringPaint(source, template, layout)).toBeUndefined();
});

it("distinguishes the editor's automatic outline from authored effects and transforms", () => {
  const block = applyFormatDefaultsToBlock(
    makeBlock(),
    DEFAULT_BLOCK_FORMAT_DEFAULTS,
  );
  expect(allowsLetteringPaint(block)).toBe(true);
  for (const custom of [
    { outlineWidthPx: 0 },
    { outlineWidthPx: 3 },
    { outlineWidthScale: 0 },
    { outlineWidthScale: 1.5 },
    { textColor: "#d04080" },
    { outlineColor: "#de1234" },
    { outerOutlineWidthPx: 2 },
    { textGlow: DEFAULT_TEXT_GLOW },
    { textEffect: DEFAULT_TEXT_EFFECT },
    { textOpacity: 0.5 },
    { curveLayout: createCurvePreset("archUp") },
    { perspectiveTransform: createPerspectivePreset("topNarrow") },
    { warpTransform: createWarpPreset("bulge") },
  ])
    expect(allowsLetteringPaint({ ...block, ...custom })).toBe(false);
});

it("paints the cutout for both default and unstyled SFX but skips a manual outline", async () => {
  const { source, template } = letters();
  const block = {
    ...makeBlock(),
    textRole: "sound" as const,
    translatedText: layout.text,
    bboxSpace: "pixels" as const,
    bbox: { x: 0, y: 0, w: size.width, h: size.height },
  };
  const page = {
    ...makePage(),
    ...size,
    blocks: [
      block,
      { ...block, id: "manual", outlineWidthPx: 4 },
      applyFormatDefaultsToBlock(
        { ...block, id: "editor" },
        DEFAULT_BLOCK_FORMAT_DEFAULTS,
      ),
      { ...block, id: "specimen", outlineWidthPx: 0, textColor: "#772222" },
    ],
  };
  const references: PNG[] = [];
  const [auto, manual, editor, specimen] =
    await prepareIdeogramLetteringPreview(
      page,
      {
        target: createPageJobTargetSnapshot("chapter", page),
        requestId: "artwork",
        blockIds: page.blocks.map(({ id }) => id),
        variant: "ideogram-4.6-q8",
        seed: 42,
      },
      new AbortController().signal,
      {
        dataRoot: "",
        openRenderer: async () => ({
          render: async () => ({
            text: layout.text,
            template: PNG.sync.read(PNG.sync.write(template)),
          }),
          close: vi.fn(),
        }),
        readCrops: async () =>
          page.blocks.map(() => Buffer.from(PNG.sync.write(source))),
        acquire: async () => ({
          engine: {
            edit: async ({ refs }) => {
              references.push(PNG.sync.read(refs[0]));
              return refs[0];
            },
          },
          release: async () => {},
        }),
      },
    );
  expect(auto.generated).toBeTruthy();
  expect(manual.guide).toBeTruthy();
  expect(references).toHaveLength(4);
  expect(references[0].data.equals(references[1].data)).toBe(false);
  expect(references[0].data.equals(references[2].data)).toBe(true);
  expect(references[0].data.equals(references[3].data)).toBe(true);
  expect(editor.guide).toBe(auto.guide);
  expect(editor.generated).toBe(auto.generated);
  expect(specimen.guide).toBe(auto.guide);
});

const titleText = "바람소리 날아라";
const backing = [245, 169, 31, 255],
  ink = [46, 34, 39, 255];
const titleSize = { width: 768, height: 224 };
function sampleTitle() {
  const source = new PNG(titleSize),
    template = new PNG(titleSize);
  source.data.fill(Buffer.from(ink));
  for (let y = 27; y < 197; y++)
    for (let x = 46; x < 722; x++) {
      const m = (x * 57 + y * 31) % 105;
      source.data.set(
        [18 + m, 12 + m, 22 + m, 255],
        4 * (y * source.width + x),
      );
    }
  for (const [x, y, s] of [
    [58, 51, 120],
    [178, 76, 72],
    [250, 43, 115],
  ]) {
    rect(source, x, y, s, s, backing);
    rect(source, x + 8, y + 26, s - 16, 9, ink);
    rect(source, x + 8, y + s - 24, s - 16, 9, ink);
    rect(source, x + 16, y + 8, 8, s - 16, ink);
    rect(source, x + s - 25, y + 8, 8, s - 16, ink);
    if (s > 90)
      for (const dx of [34, 48, 73, 90])
        rect(source, x + dx, y + 10, 2, 2, ink);
  }
  for (const [x, y, w, h] of [
    [384, 82, 47, 62],
    [450, 41, 97, 141],
    [580, 75, 49, 68],
    [650, 75, 49, 68],
  ]) {
    const rim = x === 450 ? [175, 18, 63, 255] : [75, 75, 75, 255];
    const strokes = [
      [x, y, w, 8],
      [x, y + h - 8, w, 8],
      [x, y, 8, h],
      [x + w - 8, y, 8, h],
    ];
    for (const [a, b, r, s] of strokes)
      rect(source, a - 5, b - 5, r + 10, s + 10, rim);
    for (const [a, b, r, s] of strokes)
      rect(source, a, b, r, s, [248, 248, 248, 255]);
  }
  for (let j = 0; j < 7; j++) {
    const x = 86 + j * 85;
    rect(template, x, 76, 12, 70, ink);
    rect(template, x, 76, 65, 12, ink);
    rect(template, x, 120, 65, 12, ink);
  }
  const layout = { title: true, text: titleText, vertical: false };
  return { source, template, layout };
}

it("keeps the model input unchanged and reuses only the measured frame, tones and density", () => {
  const { source, template, layout } = sampleTitle(),
    copy = Buffer.from(source.data);
  const old = prepareLetteringPaint(source, template, {
    ...layout,
    title: false,
  });
  const result = prepareLetteringPaint(source, template, layout);
  if (!old || !result?.paint.panels) throw Error("missing panels");
  const { layer, paint, guide } = result;
  const panels = result.paint.panels;
  expect(guide.data.equals(old.guide.data)).toBe(true);
  expect(source.data.equals(copy)).toBe(true);
  expect(panels.boxes.map((b) => b.h)).toEqual([120, 72, 115]);
  expect(panels.boxes[0].spots).toBeGreaterThan(2);
  expect(panels.cells[4].h).toBeGreaterThan(panels.cells[5].h);
  expect(pixel(layer, 20, 50)).toEqual(backing);
  expect(pixel(layer, 170, 46)).toEqual(clear);
  expect(pixel(layer, 10, 90)).toEqual(clear);

  const model = new PNG(titleSize);
  for (let i = 0; i < 7; i++) rect(model, 30 + i * 104, 40, 70, 144, black);
  const before = Buffer.from(model.data);
  const out = finishLetteringLayer(model, paint);
  expect(pixel(out, 80, 100)).toEqual(ink);
  expect(pixel(layer, 80, 100)).toEqual(backing);
  expect(pixel(out, 520, 100)).toEqual([248, 248, 248, 255]);
  expect(pixel(out, 767, 100)).toEqual(clear);
  expect(out.data.equals(finishLetteringLayer(model, paint).data)).toBe(true);
  expect(model.data.equals(before)).toBe(true);
  const merged = new PNG(titleSize);
  rect(merged, 30, 60, 710, 100, black);
  const fallback = finishLetteringLayer(merged, paint);
  expect(
    fallback.data.equals(finishLetteringLayer(merged, old.paint).data),
  ).toBe(true);
  expect(
    prepareLetteringPaint(source, template, {
      ...layout,
      balloon: { left: 0, bottom: 0 },
    })?.paint.panels,
  ).toBeUndefined();
});

it("requires a reviewed automatic title and preserves manual styles for either guide face", () => {
  const page = makePage();
  const block = {
    ...makeBlock(),
    textRole: "sound" as const,
    translatedText: titleText,
    textColor: "#111111",
    autoFitText: true,
  };
  const bold = {
    ...block,
    fontFamily: "nanum-myeongjo",
    fontWeight: 700,
    bold: true,
  };
  expect(letteringLayout(page, block, block, titleText)?.title).toBe(true);
  expect(letteringLayout(page, block, bold, titleText)?.title).toBe(true);
  const auto = { ...block, fontSizeIntent: "manual" as const };
  expect(letteringLayout(page, auto, auto, titleText)?.title).toBe(true);
  const styles: Partial<typeof block>[] = [
    { autoFitText: false },
    { fontSizeIntent: "manual", autoFitText: undefined },
    { textAlign: "left" },
    { textBackgroundEnabled: true },
    { bubbleLayoutPaddingRatio: 0 },
    { renderBbox: block.bbox },
    { rotationDeg: 2 },
    { letterSpacing: 1 },
    { outlineWidthPx: 0 },
    { outlineWidthPx: 2 },
    { outlineColor: "#ab78bf" },
    { textColor: "#ffee23" },
    { fontFamily: "registered-test" },
    { fontWeight: 500 },
    { bold: true },
    { italic: true },
    { underline: true },
    { strikethrough: true },
    { fontWidthScale: 1.1 },
    { renderDirection: "vertical" },
    { layoutIntentSuppressed: true },
  ];
  for (const style of styles) {
    const edited = { ...block, ...style };
    expect(letteringLayout(page, edited, edited, titleText)?.title).toBeFalsy();
    expect(
      letteringLayout(page, edited, { ...edited, ...{ bold: true } }, titleText)
        ?.title,
    ).toBeFalsy();
  }
  expect(letteringLayout(page, block, block, "두 줄")?.title).toBe(false);
  const ordinary = { ...block, textRole: "ordinary" as const };
  expect(letteringLayout(page, ordinary, ordinary, titleText)?.title).toBe(
    false,
  );
});

it("declines broken panels, a neutral border, ambiguous words and shifted sources", () => {
  const { source } = sampleTitle();
  const palette = measureLetteringPalette(source);
  if (!palette) throw Error("missing palette");
  const get = (img = source, p = palette, text = titleText, split = 0.47) =>
    measureLetteringPanels(img, p, text, split);
  expect(get()?.boxes).toHaveLength(3);
  expect(get(source, palette, titleText, 0.16)).toBeUndefined();
  for (const text of [
    "바람소리날아라",
    "바람 소리",
    "어디…",
    "긴글자처럼보이는아주긴말 은신기하다",
  ])
    expect(get(source, palette, text)).toBeUndefined();
  const single = { ...palette, inks: palette.inks.slice(0, 1) };
  expect(get(source, single)).toBeUndefined();
  const empty = sampleTitle().source;
  rect(empty, 58, 51, 120, 120, backing);
  expect(get(empty)).toBeUndefined();
  const broken = sampleTitle().source;
  rect(broken, 176, 50, 10, 125, ink);
  expect(get(broken)).toBeUndefined();
  const wide = sampleTitle().source;
  rect(wide, 58, 51, 82, 120, ink);
  expect(get(wide)).toBeUndefined();
  const neutral = {
    ...palette,
    inks: palette.inks.map((g) => ({
      ...g,
      samples: g.samples.map((s) => ({ ...s, flank: 0, opposite: 0 })),
    })),
  };
  expect(get(source, neutral)).toBeUndefined();
  const short = {
    ...palette,
    inks: palette.inks.map((g) => ({
      ...g,
      samples: g.samples.map((s) => ({ ...s, y: 92 })),
    })),
  };
  expect(get(source, short)).toBeUndefined();
  const bands = new Uint8Array(400);
  bands.fill(255, 2, 6);
  bands.fill(255, 16, 21);
  expect(letteringPanelBoxes(bands, 40, 2)).toBeUndefined();
});

it("requests the rendered point count only for automatic, separated punctuation", () => {
  const prompt = (
    text: string,
    title = true,
    inks = [white, red],
    rim = black,
  ) => {
    const { source, template } = letters(inks, rim);
    const { paint, stats } = createIdeogramLetteringGuide(
      source,
      template,
      true,
      { ...layout, text, title },
    );
    if (!paint) throw Error("Missing colored template");
    return ideogramLetteringPrompt(text, false, stats, paint)
      .instruction_caption;
  };
  for (const [text, count] of [
    ["…", 3],
    ["...", 3],
    ["‥", 2],
    ["……", 6],
  ] as const) {
    const result = prompt(text);
    expect(result.high_level_instruction).toContain('"' + text + '"');
    expect(result.content_that_stay_the_same[0].desc).toContain(
      count + " separate round dots",
    );
    expect(result.content_that_stay_the_same[1].desc).toContain(
      "flat chroma green",
    );
    expect(result.style_change_instructions[0].desc).toContain("punctuation");
  }
  const standard = prompt("…", false).high_level_instruction;
  expect(standard).toContain("Korean lettering");
  for (const text of [
    "!",
    "?!",
    "...!",
    "한글…",
    "Z…",
    "… 3",
    ".",
    "···",
    "？",
    "... ...",
  ])
    expect(prompt(text).high_level_instruction).toBe(standard);
  expect(prompt("…", true, [white], black).high_level_instruction).toBe(
    standard,
  );
  expect(prompt("…", true, [red], white).high_level_instruction).toContain(
    "punctuation",
  );
});
