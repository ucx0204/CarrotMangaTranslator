import {
  displayPaperRim,
  measurePaperRim,
} from "../src/main/pipeline/ideogramLetteringPaperRim";
import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";
import { createPageJobTargetSnapshot } from "../src/shared/pageRevision";
import { prepareIdeogramLetteringPreview } from "../src/main/pipeline/ideogramLettering";
import {
  soundSpecimen,
  createIdeogramLetteringGuide,
  letteringLayout,
} from "../src/main/pipeline/ideogramLetteringGuide";
import { alpha, bounds } from "../src/main/pipeline/ideogramLetteringPixels";
import {
  paperMask,
  paperSound,
} from "../src/main/pipeline/ideogramLetteringPaperRun";
import {
  displayShadow,
  longShadow,
} from "../src/main/pipeline/ideogramLetteringPaperShadow";
import { visitLetteringCounters } from "../src/main/pipeline/ideogramLetteringStroke";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import type { TranslationBlock } from "../src/shared/textTypes";
import * as raster from "../src/main/pipeline/ideogramLetteringRaster";

vi.mock("electron", () => ({ app: { isPackaged: false } }));

function box(
  s: PNG,
  x: number,
  y: number,
  w: number,
  h: number,
  c: number | number[] = 0,
) {
  const pixel = typeof c === "number" ? [c, c, c, 255] : [...c, 255];
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++)
      s.data.set(pixel, 4 * (x + i + (y + j) * s.width));
}
function reference(horizontal = false) {
  const width = horizontal ? 344 : 66,
    height = horizontal ? 44 : 170;
  const page = makePage(),
    block = makeBlock();
  const bbox = { x: 52, y: 40, w: width, h: height / 1.6 };
  Object.assign(block, {
    bbox,
    bboxSpace: "normalized_1000",
    textRole: "sound",
    textColor: "#111111",
    autoFitText: true,
    sourceText: horizontal ? "バーン" : "さらさら",
    translatedText: horizontal ? "꽝 아아!!" : "살랑 살랑?",
    sourceDirection: horizontal ? "horizontal" : "vertical",
  });
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [{ id: "chosen", bbox, detectorConfidence: 0.99 }],
    regionOverrides: [],
    manualRegions: [],
    resolvedRegions: [
      { regionId: "chosen", blockId: block.id, resolvedAt: "now" },
    ],
  };
  page.blocks = [block];
  return { page, block, target: { width, height } };
}
function column(slope: number) {
  const src = new PNG({ width: 320, height: 800 });
  src.data.fill(255);
  for (let y = 92; y < 730; y += 64) {
    const x = 126 + Math.round((y - 400) * slope);
    box(src, x, y, 68, 12);
    box(src, x + 22, y + 16, 29, 11);
  }
  return src;
}
function type(n: number) {
  const template = new PNG({ width: 320, height: 800 });
  for (let i = 0; i < n; i++) {
    box(template, 126, 86 + i * 104, 66, 72);
    for (let j = 0; j < 36; j++)
      template.data.fill(
        0,
        4 * (141 + (102 + i * 104 + j) * 320),
        4 * (177 + (102 + i * 104 + j) * 320),
      );
  }
  return template;
}
function holes(p: PNG, t: number) {
  const m = alpha(p).map((v) => Number(v >= t));
  let n = 0;
  visitLetteringCounters(m, p.width, () => n++);
  return n;
}
it.each([0, 0.2, -0.17])(
  "follows the dark printed column on paper at slope %d, keeping counters and the reviewed block",
  (slope) => {
    const { page, block, target } = reference();
    const src = column(slope),
      raw = type(5),
      before = Buffer.from(src.data);
    box(src, 14, 612, 54, 10);
    const original = Buffer.from(src.data);
    const { base, paper } = soundSpecimen(page, block, src, target, false);
    expect(base.renderDirection).toBe("vertical");
    expect(block.renderDirection).toBe("horizontal");
    expect(paper?.axis.slope).toBeCloseTo(slope, 1);
    const layout = letteringLayout(page, block, base, block.translatedText);
    const { guide, layer, stats } = createIdeogramLetteringGuide(
      src,
      raw,
      true,
      layout,
      undefined,
      { plain: true, paper },
    );
    expect(guide.height).toBe(800);
    expect(stats.invert).toBe(false);
    const area = bounds(alpha(layer), 320, 800, 64);
    expect(area.h).toBeGreaterThan(550);
    expect(area.w).toBeLessThan(284);
    for (const t of [90, 128, 180]) expect(holes(layer, t)).toBe(5);
    expect(src.data.equals(original)).toBe(true);
    expect(src.data.equals(before)).toBe(false);
    if (paper) expect(paperMask(alpha(type(1)), 320, paper)).toBeUndefined();
  },
);
it("keeps source and display edits, style and existing placements even for a fractional shift", () => {
  const { page, block, target } = reference(),
    src = column(0.2);
  const shifted = { ...block.bbox, x: block.bbox.x + 0.001 };
  for (const change of [
    { renderDirection: "vertical" as const },
    { sourceDirection: "horizontal" as const },
    { textRole: "ordinary" as const },
    { rotationDeg: 0.001 },
    { textAlign: "right" as const },
    { autoFitText: false },
    { fontWeight: 700 },
    { fontFamily: "nanum-gothic" },
    { bold: true },
    { italic: true },
    { layoutIntentSuppressed: true as const },
    { textColor: "#121212" },
    { outlineWidthPx: 1 },
    { letterSpacing: 0.1 },
    { bbox: shifted },
    { renderBboxSpace: "normalized_1000" as const, renderBbox: shifted },
    { translatedText: "문구" },
    { translatedText: "가나다\n라마" },
    { translatedText: "가나다ABC" },
    { translatedText: "가나다라마바사아자차카타" },
  ]) {
    const b = { ...block, ...change };
    expect(soundSpecimen(page, b, src, target, false)).toEqual({ base: b });
  }
  expect(soundSpecimen(page, block, src, target, true).paper).toBeUndefined();
  expect(
    soundSpecimen(
      { ...page, soundEffectReview: undefined },
      block,
      src,
      target,
      false,
    ).paper,
  ).toBeUndefined();
  expect(paperSound(block, src, { width: 134, height: 320 })).toBeUndefined();
  expect(paperSound(block, src, { width: 19, height: 52 })).toBeUndefined();
  expect(paperSound(block, src, { width: 99, height: 120 })).toBeUndefined();
});
it("rejects paper without a continuous column, panel rules, filled areas, colored patches and pale strokes", () => {
  const { block, target } = reference();
  const src = column(0.2);
  box(src, 0, 0, 320, 800, 255);
  for (let i = 0; i < 7; i++) box(src, 35 + i * 36, 60, 2, 660, 0);
  expect(paperSound(block, src, target)).toBeUndefined();
  box(src, 100, 320, 110, 76, 0);
  expect(paperSound(block, src, target)).toBeUndefined();
  box(src, 110, 72, 98, 676, 0);
  expect(paperSound(block, src, target)).toBeUndefined();
  const tinted = column(0);
  tinted.data.fill(Buffer.from([255, 130, 118, 255]), 0, 4 * 320 * 82);
  expect(paperSound(block, tinted, target)).toBeUndefined();
  const light = column(0.14);
  for (let i = 0; i < light.data.length; i++)
    if (light.data[i] === 0) light.data[i] = 66;
  expect(paperSound(block, light, target)).toBeUndefined();
});
function banner(shift = 9, end = true) {
  const src = new PNG({ width: 832, height: 256 });
  src.data.fill(255);
  const marks = [
    [196, 124, 423, 8],
    [82, 99, 12, 50],
    [129, 104, 12, 51],
    [683, 97, 13, 53],
    [719, 95, 12, 56],
  ];
  if (shift)
    for (const [x, y, w, h] of marks)
      if (end || x < 620) box(src, x + shift, y + shift, w, h, 160);
  for (const [x, y, w, h] of marks) box(src, x, y, w, h);
  return src;
}
function typeLine() {
  const t = new PNG({ width: 832, height: 256 });
  for (let i = 0; i < 3; i++) box(t, 123 + 135 * i, 92, 66, 74);
  for (let i = 0; i < 2; i++) {
    box(t, 554 + 36 * i, 96, 10, 48);
    box(t, 554 + 36 * i, 157, 10, 10);
  }
  return t;
}
it("requires the same displaced gray shadow at both ends of a wide, dark bar", () => {
  const { block, target } = reference(true);
  for (const source of [banner(0), banner(10, false), column(0)])
    expect(paperSound(block, source, target)).toBeUndefined();
  const src = banner(),
    s = longShadow(src, target);
  expect(s?.gray).toBe(160);
  expect(s?.dx).toBeGreaterThan(6);
  const run = paperSound(block, src, target);
  expect(run?.vertical).toBe(false);
  if (!s || !run) return;
  const m = alpha(typeLine());
  expect(paperMask(m, 832, run)).toBeDefined();
  expect(paperMask(new Uint8Array(m.length), 832, run)).toBeUndefined();
  const layer = new PNG({ width: 832, height: 256 });
  box(layer, 120, 60, 50, 80);
  box(layer, 660, 157, 20, 22);
  const result = displayShadow(layer, s, alpha(layer));
  expect(result.height).toBeGreaterThan(s.h);
  expect(result.height).toBeLessThan(layer.height);
  expect(bounds(alpha(result), 832, result.height).w).toBeGreaterThan(560);
  box(layer, 825, 102, 3, 3);
  expect(displayShadow(layer, s, alpha(layer))).toBe(layer);
});
it("passes the original model grid to the engine, then removes only empty display rows on guide and model layers", async () => {
  const { page, block } = reference(true),
    src = banner(),
    template = PNG.sync.read(PNG.sync.write(typeLine()));
  const shapes: number[] = [];
  const read = vi.spyOn(raster, "fitLetteringReference").mockReturnValue(src);
  const save = vi
    .spyOn(raster, "letteringLayerUrl")
    .mockImplementation((img) => {
      shapes.push(img.height);
      return PNG.sync.write(img).toString("base64");
    });
  try {
    const [out] = await prepareIdeogramLetteringPreview(
      page,
      {
        requestId: "paper",
        blockIds: [block.id],
        variant: "ideogram-4.6-q4",
        seed: 42,
        target: createPageJobTargetSnapshot("test", page),
      },
      new AbortController().signal,
      {
        dataRoot: "",
        readCrops: async () => [Buffer.from(PNG.sync.write(src))],
        openRenderer: async () => ({
          close() {},
          render: async () => ({ text: block.translatedText, template }),
        }),
        acquire: async () => ({
          release: async () => {},
          engine: {
            edit: async (job) => {
              expect(job.height).toBe(256);
              expect(job.width).toBe(832);
              expect(PNG.sync.read(job.refs[1]).data.equals(src.data)).toBe(
                true,
              );
              return job.refs[0];
            },
          },
        }),
      },
    );
    expect(out.issue).toBeUndefined();
    expect(out.generated).toBeDefined();
    expect(shapes).toHaveLength(2);
    expect(shapes.every((h) => h >= 106 && h < 125)).toBe(true);
  } finally {
    save.mockRestore();
    read.mockRestore();
  }
});
it("keeps the intact template if syllables touch or occupy an inseparable run", () => {
  const { page, block, target } = reference(),
    src = column(0.17),
    raw = type(1);
  const { base, paper } = soundSpecimen(page, block, src, target, false);
  const layout = letteringLayout(page, block, base, block.translatedText);
  const fallback = createIdeogramLetteringGuide(src, raw, true, layout);
  const prepared = createIdeogramLetteringGuide(
    src,
    raw,
    true,
    layout,
    undefined,
    { plain: true, paper },
  );
  expect(prepared.layer.data.equals(fallback.layer.data)).toBe(true);
  const compressed = new PNG({ width: 320, height: 800 });
  for (let i = 0; i < 5; i++) box(compressed, 118, 106 + 68 * i, 51, 66);
  expect(paper).toBeDefined();
  if (!paper) return;
  expect(paperMask(alpha(compressed), 320, paper)).toBeUndefined();
  expect(
    paperMask(alpha(type(7)), 320, { ...paper, text: "새로운 이야기는" }),
  ).toBeDefined();
});

function ruled(gaps: number[], rules = [150, 171]) {
  const src = column(0);
  for (const [i, x] of rules.entries()) {
    const gap = gaps[i];
    box(src, x, 33, 3, 738, 152);
    for (let y = 92; y < 730; y += 64) {
      box(src, x, y - gap, 3, 27 + 2 * gap, 255);
      box(src, x, y, 3, 12);
      box(src, x, y + 16, 3, 11);
    }
  }
  return src;
}
it("requires repeated opposing white clearances, matching rules and a real intersection", () => {
  const src = ruled([12, 12]),
    before = Buffer.from(src.data);
  const rim = measurePaperRim(src, 170);
  if (!rim) throw Error("missing rim");
  expect(rim.radius).toBe(10);
  expect(src.data.equals(before)).toBe(true);
  for (const sheet of [
    ruled([12], [150]),
    ruled([12, 12, 12], [150, 171, 185]),
    ruled([12, 12], [150, 159]),
    ruled([12, 12], [90, 225]),
    ruled([3, 3]),
    ruled([0, 0]),
    ruled([14, 7]),
  ])
    expect(measurePaperRim(sheet, 170)).toBeUndefined();
  expect(measurePaperRim(src, 80)).toBeUndefined();
  expect(measurePaperRim(src, 450)).toBeUndefined();
  const faint = ruled([12, 12]);
  for (let y = 92; y < 730; y += 64) box(faint, 150, y, 24, 27, 100);
  expect(measurePaperRim(faint, 170)).toBeUndefined();
  expect(
    measurePaperRim(new PNG({ width: 50, height: 90 }), 170),
  ).toBeUndefined();
  const ink = new PNG({ width: 320, height: 800 });
  box(ink, 134, 75, 48, 34);
  expect(displayPaperRim(ink, rim, alpha(ink))).toBe(ink);
  box(ink, 134, 140, 48, 56);
  const raw = Buffer.from(ink.data);
  const out = displayPaperRim(ink, rim, alpha(ink));
  expect(out).not.toBe(ink);
  expect(ink.data.equals(raw)).toBe(true);
  const at = (x: number, y: number) => [
    ...out.data.subarray(4 * (320 * y + x), 4 * (320 * y + x + 1)),
  ];
  expect(at(150, 90)).toEqual([0, 0, 0, 255]);
  expect(at(150, 126)).toEqual([255, 255, 255, 255]);
  expect(at(126, 90)).toEqual([255, 255, 255, 255]);
  expect(at(121, 90)).toEqual([0, 0, 0, 0]);
  expect(at(150, 215)).toEqual([0, 0, 0, 0]);
  box(ink, 171, 4, 4, 8);
  expect(displayPaperRim(ink, rim, alpha(ink))).toBe(ink);
});
it("keeps the white rim in the display layers only and never covers a protected neighbor", () => {
  const { page, block, target } = reference(),
    src = ruled([12, 12]);
  const { paper, base } = soundSpecimen(page, block, src, target, false);
  if (!paper?.rim) throw Error("expected rules");
  const layout = letteringLayout(page, block, base, block.translatedText);
  const make = (withRim: boolean) =>
    createIdeogramLetteringGuide(src, type(5), true, layout, undefined, {
      plain: true,
      paper: { ...paper, rim: withRim ? paper.rim : undefined },
    });
  const raw = make(false),
    shown = make(true);
  expect(raw.guide.data.equals(shown.guide.data)).toBe(true);
  expect(raw.stats).toEqual(shown.stats);
  expect(shown.layer.data.equals(raw.layer.data)).toBe(false);
  expect(shown.display?.(raw.layer).data.equals(shown.layer.data)).toBe(true);
  const bounds = {
    ...block.bbox,
    w: block.bbox.w * 0.2,
    h: block.bbox.h * 0.2,
  };
  const other = { ...block, id: "other", bbox: bounds };
  const adjacent = { ...page, blocks: [block, other] };
  expect(
    soundSpecimen(adjacent, block, src, target, false).paper?.rim,
  ).toBeUndefined();
  expect(soundSpecimen(page, block, src, target, true).paper).toBeUndefined();
});

function reviewedLine() {
  const { page, block } = reference(true);
  const target = { width: 876, height: 48 };
  const bbox = { x: 35, y: 100, w: target.width, h: target.height / 1.6 };
  block.bbox = bbox;
  block.translatedText = "~푸른 하늘을 향해 힘차게 날아가자~";
  const review = page.soundEffectReview;
  if (!review) throw Error("missing review");
  review.regions = [];
  review.manualRegions = [
    { id: "chosen", bbox, detectorConfidence: 1, createdAt: "now" },
  ];
  return { page, block, dimensions: { target } };
}

function thinLine(height = 40, ink = [235, 250, 255], count = 15) {
  const src = new PNG({ width: 832, height: 256 });
  src.data.fill(Buffer.from([102, 196, 199, 255]));
  const y = Math.floor((src.height - height) / 2);
  box(src, 50, y, 732, height, [61, 135, 160]);
  box(src, 50, y, 732, 1, [37, 85, 124]);
  box(src, 50, y + height - 1, 732, 1, [37, 85, 124]);
  for (let i = 0; i < count; i++) {
    const x = 70 + i * 47;
    box(src, x, y + 10, 26, 4, ink);
    box(src, x + 10, y + 10, 4, 18, ink);
    box(src, x + 18, y + 24, 10, 4, ink);
  }
  return src;
}
function lineTemplate() {
  const t = new PNG({ width: 832, height: 256 });
  for (let i = 0; i < 15; i++) {
    const x = 133 + i * 38;
    box(t, x, 113, 31, 4);
    box(t, x + 12, 114, 4, 28);
    box(t, x + 21, 138, 10, 4);
  }
  return t;
}
it("recovers the same repeated bright ink across a one-pixel crop change only for opted-in horizontal rows", () => {
  const palette = (s: PNG, subtitle: boolean) =>
    measureLetteringPalette(s, undefined, undefined, subtitle);
  const even = thinLine(),
    odd = thinLine(41);
  expect(palette(even, false)).toBeUndefined();
  const previous = palette(odd, false);
  expect(previous?.inks[0].hue).toBe(-1);
  expect(palette(even, true)?.inks[0].color).toBe(previous?.inks[0].color);
  expect(palette(odd, true)).toEqual(previous);
  expect(palette(thinLine(40, [18, 25, 40]), true)).toBeUndefined();
  expect(palette(thinLine(40, undefined, 4), true)).toBeUndefined();
});
it("preserves the exact selected frame, the requested face, direction and authored formatting", () => {
  const work = reviewedLine(),
    { page, block } = work;
  const accepted = (b: TranslationBlock, specimen = b) =>
    letteringLayout(page, b, specimen, b.translatedText)?.title &&
    raster.reviewedSubtitle({ ...work, block: b }, specimen);
  expect(accepted(block)).toBe(true);
  expect(
    accepted(block, { ...block, fontWeight: 700, bold: true }),
  ).toBeFalsy();
  const moved = { ...block.bbox, x: block.bbox.x + 0.001 };
  const changes: Partial<TranslationBlock>[] = [
    { bbox: moved },
    { renderBbox: moved, renderBboxSpace: "normalized_1000" },
    { fontSizeIntent: "manual" },
    { fontFamily: "nanum-gothic" },
    { rotationDeg: 2 },
    { sourceDirection: "vertical" },
    { renderDirection: "vertical" },
    { layoutIntent: "horizontal" },
    { layoutIntentSuppressed: true },
    { textRole: "ordinary" },
    { bold: true },
    { textColor: "#164494" },
    { outlineWidthPx: 0 },
    { textOpacity: 0.75 },
    { autoFitText: false },
    { translatedText: "한글 제목\n두 번째 줄" },
    { translatedText: "아주 짧은 제목" },
    { translatedText: "이야기의 새로운 시작 ABC" },
  ];
  for (const change of changes)
    expect(
      accepted({ ...block, ...change }),
      JSON.stringify(change),
    ).toBeFalsy();
  page.soundEffectReview = undefined;
  expect(accepted(block)).toBeFalsy();
});
it("keeps all RGBA samples and padding on plain guide and model layers, rejecting clipped or off-center ink", () => {
  const {
    block,
    dimensions: { target },
  } = reviewedLine();
  const layout = {
    text: block.translatedText,
    vertical: false,
    subtitle: true,
  };
  const plain = createIdeogramLetteringGuide(
    thinLine(40, undefined, 4),
    lineTemplate(),
    true,
    layout,
  );
  const shown = raster.fitSubtitleRows(plain, target, layout);
  const display = shown.display;
  if (!display) throw Error("missing subtitle display");
  const verify = (image: PNG, output: PNG) => {
    const a = bounds(alpha(image), image.width, image.height, 0);
    const b = bounds(alpha(output), output.width, output.height, 0);
    expect(b.y).toBeGreaterThanOrEqual(2);
    expect(output.height - b.y - b.h).toBeGreaterThanOrEqual(2);
    expect(output.height).toBeLessThan(55);
    expect(
      Math.abs(output.width - (target.width * output.height) / target.height),
    ).toBeLessThan(1);
    const copy = new PNG({ width: output.width, height: output.height });
    PNG.bitblt(image, copy, a.x, a.y, a.w, a.h, b.x, b.y);
    expect(output.data.equals(copy.data)).toBe(true);
  };
  verify(plain.layer, shown.layer);
  const model = new PNG({ width: 832, height: 256 });
  box(model, 48, 105, 730, 44, [232, 242, 255]);
  model.data[(105 * 832 + 48) * 4 + 3] = 1;
  verify(model, display(model));
  for (const [x, y, w, h] of [
    [0, 109, 720, 38],
    [56, 60, 700, 44],
    [56, 126, 700, 5],
    [56, 92, 700, 72],
    [129, 108, 702, 40],
    [300, 108, 120, 40],
    [0, 0, 0, 0],
  ]) {
    const reject = new PNG({ width: 832, height: 256 });
    box(reject, x, y, w, h);
    expect(display(reject)).toBe(reject);
  }
  expect(raster.fitSubtitleRows(plain, target)).toBe(plain);
  expect(raster.fitSubtitleRows(shown, target, layout)).toBe(shown);
});
it("leaves a plain subtitle untouched when a proportional crop would be too thin or fill most of the model tile", () => {
  const layout = {
    text: reviewedLine().block.translatedText,
    vertical: false,
    subtitle: true,
  };
  const plain = createIdeogramLetteringGuide(
    thinLine(40, undefined, 4),
    lineTemplate(),
    true,
    layout,
  );
  for (const target of [
    { width: 1200, height: 32 },
    { width: 480, height: 96 },
  ]) {
    expect(raster.fitSubtitleRows(plain, target, layout)).toBe(plain);
    expect(plain.display).toBeUndefined();
  }
});
it("keeps the model grid and the selected guide authoritative while restoring both display layers", async () => {
  const { page, block } = reviewedLine();
  const src = thinLine(),
    template = PNG.sync.read(PNG.sync.write(lineTemplate()));
  const read = vi
    .spyOn(raster, "fitLetteringReference")
    .mockImplementation(() => PNG.sync.read(PNG.sync.write(src)));
  try {
    for (const explicit of [false, true]) {
      let inverted = false;
      const [out] = await prepareIdeogramLetteringPreview(
        page,
        {
          target: createPageJobTargetSnapshot("test", page),
          requestId: "line",
          variant: "ideogram-4.6-q4",
          seed: 42,
          blockIds: [block.id],
          guideStyle: explicit ? "myeongjo-bold" : "current",
        },
        new AbortController().signal,
        {
          dataRoot: "",
          readCrops: async () => [Buffer.from(PNG.sync.write(src))],
          openRenderer: async () => ({
            close() {},
            render: async () => ({ text: block.translatedText, template }),
          }),
          acquire: async () => ({
            release: async () => {},
            engine: {
              edit: async (job) => {
                expect([job.width, job.height]).toEqual([832, 256]);
                inverted =
                  PNG.sync.read(job.refs[1]).data[0] === 255 - src.data[0];
                return job.refs[0];
              },
            },
          }),
        },
      );
      expect(out.issue).toBeUndefined();
      expect(inverted).toBe(!explicit);
      for (const url of [out.guide, out.generated]) {
        if (!url) throw Error("missing output");
        const img = PNG.sync.read(Buffer.from(url.split(",")[1], "base64"));
        if (explicit) expect(img.height).toBe(256);
        else {
          expect(img.height).toBeLessThan(64);
          const b = bounds(alpha(img), img.width, img.height, 0);
          expect(b.h).toBeGreaterThan(30);
          expect(Math.min(b.y, img.height - b.y - b.h)).toBeGreaterThanOrEqual(
            2,
          );
        }
      }
    }
  } finally {
    read.mockRestore();
  }
});
