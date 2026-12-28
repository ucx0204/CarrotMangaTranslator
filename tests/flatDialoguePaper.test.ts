import { expect, it } from "vitest";
import { measureFlatDialoguePaper } from "../src/main/inpainting/flatDialoguePaper";
import {
  collectWhiteDialogue,
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { measureQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { normalizeBboxTo1000, pixelsToBbox } from "../src/shared/geometry";
import { makePage } from "./koharuTypographyMask.fixture";

const width = 128,
  height = 96;
const word = { x: 18, y: 20, w: 90, h: 42 };
const bounds = { x: 4, y: 6, w: 118, h: 70 };
const at = (x: number, y: number) => 4 * (y * width + x);

function printedPage() {
  const page = makePage();
  page.width = width;
  page.height = height;
  const block = page.blocks[0];
  block.bbox = pixelsToBbox(word, width, height);
  block.textRole = "ordinary";
  const clean = Buffer.alloc(width * height * 4, 255);
  for (let p = 0; p < clean.length; p += 4) clean.set([251, 252, 253], p);
  // Adjacent artwork and a detached mark outside the reading.
  for (let x = 0; x < width; x++) clean.fill(28, at(x, 68), at(x, 68) + 3);
  clean.fill(30, at(9, 42), at(9, 42) + 3);
  const bitmap = Buffer.from(clean);
  for (const x of [24, 44, 64, 84]) {
    for (let y = 26; y < 54; y++)
      for (let i = 0; i < 16; i++)
        if (y < 30 || (i >= 5 && i <= 7))
          bitmap.fill(21, at(x + i, y), at(x + i, y) + 3);
  }
  // Six pixels from the ink in the same native 8x8 JPEG cell.
  bitmap.fill(227, at(24, 39), at(24, 39) + 3);
  return { bitmap, clean, page, width, height, blockIds: [block.id] };
}

it.each(["qwen", "flux", "glyph"])(
  "restores only measured paper in %s, including the compression shoulder",
  (model) => {
    const opts = printedPage();
    const ctx = buildPatternPageMask({
      ...opts,
      conditionOnTypography: model === "qwen",
      mode: model === "glyph" ? "glyph" : "flux-region",
      typographySegmentation:
        model === "glyph"
          ? undefined
          : { imageWidth: width, imageHeight: height, detections: [] },
    });
    expect(ctx.inpaintWindows).toHaveLength(0);
    expect(ctx.validationBlockIds).toEqual(opts.blockIds);
    expect(ctx.pageMask[39 * width + 24]).toBe(1);
    expect(ctx.pageMask[68 * width + 29]).toBe(0);
    const before = Buffer.from(opts.bitmap);
    pasteMeasuredPaper(ctx, opts.bitmap, width);
    expect(opts.bitmap.equals(opts.clean)).toBe(true);
    expect(
      ctx.pageMask.some(
        (v, i) =>
          !v && before.readUInt32LE(i * 4) !== opts.bitmap.readUInt32LE(i * 4),
      ),
    ).toBe(false);
  },
);

it.each(["rule", "screen", "pale dots", "gradient", "alpha", "colour"])(
  "refuses a flat fill over %s",
  (kind) => {
    const { bitmap } = printedPage();
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const p = at(x, y);
        if (kind === "rule" && y === 47) bitmap.fill(11, p, p + 3);
        if (kind === "screen" && !(x % 4 || y % 4)) bitmap.fill(194, p, p + 3);
        if (kind === "pale dots" && !(x % 7 || y % 7))
          bitmap.fill(228, p, p + 3);
        if (kind === "gradient" && bitmap[p] > 241)
          bitmap.fill(234 + Math.floor(x / 6), p, p + 3);
      }
    if (kind === "alpha") bitmap[at(35, 45) + 3] = 128;
    if (kind === "colour") bitmap[at(35, 45)] = 113;
    expect(
      measureFlatDialoguePaper(bitmap, width, bounds, word),
    ).toBeUndefined();
  },
);

it("does not claim lettering cut by an explicit owner or a protected neighbor", () => {
  const opts = printedPage();
  const edge = { bounds: word, data: new Uint8Array(word.w * word.h).fill(1) };
  edge.data[(37 - word.y) * word.w + 29 - word.x] = 0;
  const ctx = buildPatternPageMask({
    ...opts,
    mode: "glyph",
    sourceEraseConstraintsByBlock: { [opts.blockIds[0]]: edge },
  });
  expect(ctx.measuredPaper).toBeUndefined();
  opts.page.blocks.push({
    ...opts.page.blocks[0],
    id: "peer",
    bbox: pixelsToBbox({ x: 25, y: 30, w: 10, h: 20 }, width, height),
  });
  expect(
    buildPatternPageMask({ ...opts, mode: "glyph" }).measuredPaper,
  ).toBeUndefined();
});

function finishQwenPage(opts: ReturnType<typeof printedPage>) {
  const ctx = buildPatternPageMask({
    ...opts,
    conditionOnTypography: true,
    mode: "flux-region",
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections: [],
    },
  });
  expect(ctx.inpaintWindows).toHaveLength(0);
  pasteMeasuredPaper(ctx, opts.bitmap, width);
  expect(opts.bitmap[at(29, 40)]).toBeGreaterThan(240);
}

it.each(["horizontal", "vertical"])(
  "preserves a %s dashed panel line even through gradient fallback",
  (axis) => {
    const opts = printedPage();
    const { bitmap } = opts;
    const marks: number[] = [];
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 6; j++) {
        const p =
          axis === "horizontal"
            ? at(26 + 17 * i + j, 58)
            : at(104, 21 + i * 10 + j);
        bitmap.fill(20, p, p + 3);
        marks.push(p);
      }
    expect(
      measureFlatDialoguePaper(bitmap, width, bounds, word),
    ).toBeUndefined();
    finishQwenPage(opts);
    expect(marks.every((p) => bitmap[p] === 20)).toBe(true);
  },
);

it.each([
  [4, 194],
  [7, 228],
])(
  "keeps %ipx screen dots that overlap strokes and feathering",
  (pitch, level) => {
    const opts = printedPage();
    const marks: number[] = [];
    for (let y = 0; y < height; y += pitch)
      for (let x = 0; x < width; x += pitch) {
        const p = at(x, y);
        opts.bitmap.fill(level, p, p + 3);
        marks.push(p);
      }
    finishQwenPage(opts);
    expect(marks.every((p) => opts.bitmap[p] === level)).toBe(true);
  },
);

it("distinguishes four aligned punctuation dots from a two-dimensional screen", () => {
  const opts = printedPage();
  const marks: number[] = [];
  for (let x = 26; x <= 50; x += 8)
    for (let y = 56; y < 59; y++)
      for (let i = 0; i < 3; i++) {
        const p = at(x + i, y);
        opts.bitmap.fill(24, p, p + 3);
        marks.push(p);
      }
  finishQwenPage(opts);
  expect(marks.every((p) => opts.bitmap[p] > 240)).toBe(true);
});

it("retains coloured lettering and ink connected to the frame outside the selection", () => {
  const { bitmap } = printedPage();
  bitmap.set([8, 27, 97], at(28, 28));
  expect(measureFlatDialoguePaper(bitmap, width, bounds, word)).toBeUndefined();
  bitmap.fill(21, at(28, 28), at(28, 28) + 3);
  for (let y = 53; y < 83; y++) bitmap.fill(21, at(30, y), at(30, y) + 3);
  expect(measureFlatDialoguePaper(bitmap, width, bounds, word)).toBeUndefined();
});

it("only completes the aligned dot of a clipped vertical column", () => {
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const draw = (x: number, y: number, w: number, h: number) => {
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++)
        bitmap.fill(17, at(x + i, y + j), at(x + i, y + j) + 3);
  };
  const frame = { x: 12, y: 2, w: 62, h: 92 };
  const column = { x: 26, y: 12, w: 34, h: 72 };
  draw(20, 17, 19, 15);
  draw(40, 38, 16, 15);
  draw(40, 60, 16, 15);
  draw(20, 43, 4, 4);
  draw(17, 67, 4, 4);
  const patch = measureFlatDialoguePaper(bitmap, width, frame, column);
  const selected = (x: number, y: number) =>
    patch?.data[(y - frame.y) * frame.w + x - frame.x];
  expect(selected(20, 43)).toBe(1);
  expect(selected(17, 67)).toBe(0);
  expect(patch?.pixels.length).toBe(3);
});

it("leaves sound and empty selections to the original mask policy", () => {
  const opts = printedPage();
  opts.page.blocks[0].textRole = "sound";
  expect(
    buildPatternPageMask({ ...opts, mode: "glyph" }).inpaintWindows,
  ).toHaveLength(1);
  opts.page.blocks[0].textRole = "ordinary";
  opts.page.blocks[0].sourceText = "";
  expect(
    buildPatternPageMask({ ...opts, mode: "glyph" }).inpaintWindows,
  ).toHaveLength(1);
});

function shortCaption() {
  const opts = printedPage();
  const { bitmap } = opts;
  bitmap.fill(255);
  const gray = (x: number, y: number, level: number) =>
    bitmap.fill(level, at(x, y), at(x, y) + 3);
  // A short caption with two bodies goes through the gradient path.
  for (const x of [24, 62])
    for (let y = 25; y < 56; y++)
      for (let i = 0; i < 14; i++) if (y < 29 || i <= 2) gray(x + i, y, 18);
  return { opts, bitmap, gray };
}

it("does not use a pale spot to enlarge a detected balloon", () => {
  const { bitmap, gray } = shortCaption();
  const x = 31,
    y = 39;
  gray(x, y, 238);
  const evidence = measureQwenPaperGradient(bitmap, width, bounds, word);
  expect(evidence?.data[(y - bounds.y) * bounds.w + x - bounds.x]).toBe(0);
});

it.each([
  [26, 0],
  [26, 64],
  [28, 128],
])(
  "rejects non-opaque paper at x=%i alpha=%i in a gradient or its rim",
  (x, alpha) => {
    const { bitmap, opts } = shortCaption();
    bitmap.set([0, 0, 0, alpha], at(x, 35));
    const before = Buffer.from(bitmap);
    const ctx = buildPatternPageMask({
      ...opts,
      mode: "flux-region",
      conditionOnTypography: true,
      typographySegmentation: {
        imageWidth: width,
        imageHeight: height,
        detections: [],
      },
    });
    expect(ctx.measuredPaper).toBeUndefined();
    expect(ctx.inpaintWindows).toHaveLength(1);
    pasteMeasuredPaper(ctx, bitmap, width);
    expect(bitmap.equals(before)).toBe(true);
  },
);

it.each([
  "jpeg",
  "scaled",
  "line",
  "spots",
  "tint",
  "alpha",
  "outside",
  "boundary",
  "isolated",
])("confirms a faint fringe on short readings (%s)", (kind) => {
  const { opts, bitmap, gray } = shortCaption();
  const x = kind === "scaled" ? 57 : kind === "isolated" ? 48 : 31,
    y = kind === "line" ? 59 : 39;
  gray(x, y, 238);
  // A dark rule entering the bottom of the OCR box from the artwork.
  if (kind === "line") for (let i = y; i < 88; i++) gray(x + 1, i, 14);
  if (kind === "spots") for (const j of [y - 7, y + 7]) gray(x, j, 238);
  if (kind === "alpha") bitmap[at(x, y) + 3] = 127;
  if (kind === "tint") bitmap[at(x, y) + 1] = 251;
  if (kind === "outside") gray(17, 26, 238);
  const owner = { bounds: word, data: new Uint8Array(word.w * word.h).fill(1) };
  if (kind === "boundary") owner.data[(y - word.y) * word.w + x - word.x] = 0;
  const ctx = buildPatternPageMask({
    ...opts,
    mode: "flux-region",
    conditionOnTypography: true,
    sourceEraseConstraintsByBlock: { [opts.page.blocks[0].id]: owner },
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections: [],
    },
  });
  expect(ctx.inpaintWindows).toHaveLength(0);
  const extra = ["jpeg", "scaled", "outside"].includes(kind);
  expect(ctx.pageMask[y * width + x]).toBe(Number(extra));
  pasteMeasuredPaper(ctx, bitmap, width);
  expect(bitmap[at(x, y)]).toBe(extra ? 255 : 238);
  if (kind === "outside") expect(bitmap[at(17, 26)]).toBe(238);
  if (kind === "line") expect(bitmap[at(x + 1, y)]).toBe(14);
  expect(bitmap[at(25, 44)]).toBe(255);
});

function compressedReading() {
  const opts = printedPage();
  const block = opts.page.blocks[0];
  // Slight colour changes in a black letter and a pale, detached neighbour.
  opts.bitmap[at(29, 40)] = 35;
  opts.bitmap.set([236, 237, 237], at(29, 55));
  return { ...opts, block, mode: "glyph" as const };
}

it("rejects partial white repairs when the protected mask splits a dark letter", () => {
  const opts = compressedReading();
  const ctx = createEmptyPatternMaskContext(width, height);
  const glyph = { bounds: word, data: new Uint8Array(word.w * word.h).fill(1) };
  const core = (40 - word.y) * word.w + 29 - word.x;
  glyph.data[core] = 0;
  expect(collectWhiteDialogue(opts, opts.block, word, glyph, ctx)).toBe(false);
  expect(ctx.measuredPaper).toBeUndefined();
  expect(ctx.pageMask.some(Boolean)).toBe(false);
  glyph.data[core] = 1;
  expect(collectWhiteDialogue(opts, opts.block, word, glyph, ctx)).toBe(true);
  expect(ctx.measuredPaper).toHaveLength(1);
});

it("leaves a neighbouring reading untouched even when the two masks do not share ink", () => {
  const opts = compressedReading();
  const peer = {
    ...opts.block,
    id: "next",
    bbox: pixelsToBbox({ x: 106, y: 22, w: 10, h: 30 }, width, height),
  };
  opts.page.blocks.push(peer);
  const ctx = createEmptyPatternMaskContext(width, height);
  const glyph = { bounds: word, data: new Uint8Array(word.w * word.h).fill(1) };
  expect(collectWhiteDialogue(opts, opts.block, word, glyph, ctx)).toBe(false);
  expect(ctx.measuredPaper).toBeUndefined();
  peer.bbox = pixelsToBbox({ x: 114, y: 22, w: 10, h: 30 }, width, height);
  expect(collectWhiteDialogue(opts, opts.block, word, glyph, ctx)).toBe(true);
  expect(ctx.measuredPaper?.map(({ blockId }) => blockId)).toEqual([
    opts.block.id,
  ]);
});

it.each(["pixels", "normalized_1000"] as const)(
  "keeps compressed white dialogue inside the original protected glyph mask (%s)",
  (space) => {
    const opts = compressedReading();
    const { bitmap, block } = opts;
    block.bbox = normalizeBboxTo1000(
      space === "pixels" ? word : block.bbox,
      { width, height },
      space,
    );
    const whole = {
      bounds: { x: 0, y: 0, w: width, h: height },
      data: new Uint8Array(width * height).fill(1),
    };
    const prior = buildPatternPageMask({
      ...opts,
      sourceEraseConstraintsByBlock: { [block.id]: whole },
    });
    expect(prior.inpaintWindows).toHaveLength(1);
    const c = buildPatternPageMask(opts);
    expect(c.inpaintWindows).toHaveLength(0);
    expect(c.validationBlockIds).toEqual(opts.blockIds);
    expect(c.pageMask.some((v, i) => v && !prior.pageMask[i])).toBe(false);
    const before = Buffer.from(bitmap);
    pasteMeasuredPaper(c, bitmap, width);
    expect(bitmap.readUInt32LE(at(29, 40))).toBe(
      opts.clean.readUInt32LE(at(29, 40)),
    );
    expect(bitmap.readUInt32LE(at(29, 55))).toBe(
      opts.clean.readUInt32LE(at(29, 55)),
    );
    expect(
      c.pageMask.some(
        (v, i) =>
          !v && before.readUInt32LE(4 * i) !== bitmap.readUInt32LE(4 * i),
      ),
    ).toBe(false);
    expect(bitmap[at(9, 42)]).toBe(30);
    expect(bitmap[at(29, 68)]).toBe(28);
    const next = Buffer.from(bitmap);
    pasteMeasuredPaper(c, next, width);
    expect(next.equals(bitmap)).toBe(true);
  },
);

it.each([
  "line",
  "colour",
  "alpha",
  "tone",
  "effect",
  "manual",
  "shared",
  "overlap",
  "region",
])("keeps %s on the existing model route for compressed dialogue", (kind) => {
  const opts = compressedReading();
  const { block, bitmap } = opts;
  if (kind === "line")
    for (let x = 0; x < width; x++) bitmap.fill(11, at(x, 47), at(x, 47) + 3);
  if (kind === "colour") bitmap[at(29, 40)] = 55;
  if (kind === "alpha") bitmap[at(30, 18) + 3] = 253;
  if (kind === "tone")
    for (let x = 0; x < width; x++) bitmap.fill(219, at(x, 18), at(x, 18) + 3);
  if (kind === "effect") block.textRole = "sound";
  if (kind === "manual")
    block.bubbleLayout = {
      version: 1,
      direction: "horizontal",
      origin: "manual",
      confidence: 1,
      insetRatio: 0,
      regions: [],
    };
  if (kind === "overlap")
    opts.page.blocks.push({
      ...block,
      id: "peer",
      bbox: pixelsToBbox({ x: 30, y: 30, w: 45, h: 21 }, width, height),
    });
  const context = buildPatternPageMask({
    ...opts,
    mode: kind === "region" ? "flux-region" : "glyph",
    sharedInpaintGroupIdsByBlock:
      kind === "shared" ? { [block.id]: ["group"] } : undefined,
    typographySegmentation:
      kind === "region"
        ? { imageWidth: width, imageHeight: height, detections: [] }
        : undefined,
  });
  expect(context.measuredPaper).toBeUndefined();
  expect(context.inpaintWindows.length).toBeGreaterThan(0);
});
