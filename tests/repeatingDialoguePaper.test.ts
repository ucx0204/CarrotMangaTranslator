import { expect, it } from "vitest";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pixelsToBbox } from "../src/shared/geometry";
import { makePage } from "./koharuTypographyMask.fixture";

const width = 152,
  height = 96;
const box = { x: 20, y: 18, w: 111, h: 57 };
const at = (x: number, y: number) => 4 * (y * width + x);

function sample(paper: (x: number, y: number) => number[], ink = 242) {
  const page = { ...makePage(), width, height };
  const block = page.blocks[0];
  block.bbox = pixelsToBbox(box, width, height);
  block.textRole = "ordinary";
  const clean = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) clean.set(paper(x, y), at(x, y));
  const bitmap = Buffer.from(clean);
  for (const left of [28, 49, 70, 91, 112])
    for (let y = 28; y < 61; y++)
      for (let x = left; x < left + 13; x++) {
        if (x >= left + 4 && y > 32 && y < 56) continue;
        const p = at(x, y);
        bitmap.fill(ink, p, p + 3);
      }
  return {
    bitmap,
    clean,
    width,
    height,
    page,
    blockIds: [block.id],
    mode: "glyph" as const,
  };
}

const mono = (v: number) => [v, v, v];
const striped = (x: number) => mono(x % 9 < 2 ? 62 : 79);

function framed(x: number, y: number) {
  const gap = Math.max(
    box.x - x,
    x - (box.x + box.w - 1),
    box.y - y,
    y - (box.y + box.h - 1),
  );
  if (gap === 7) return mono(18);
  return mono(x % 12 < 3 && y % 12 < 4 ? 132 : 173);
}
it("continues screen dots when a nearby frame leaves less than a full cycle", () => {
  const input = sample(framed, 9);
  const ctx = buildPatternPageMask(input);
  expect(ctx.inpaintWindows).toHaveLength(0);
  pasteMeasuredPaper(ctx, input.bitmap, width);
  expect(input.bitmap.equals(input.clean)).toBe(true);
});

it("rejects a narrow donor band when the opposite phase disagrees", () => {
  const input = sample(framed, 9);
  input.bitmap.fill(
    112,
    at(67, box.y + box.h + 2),
    at(67, box.y + box.h + 2) + 3,
  );
  input.bitmap.fill(
    112,
    at(box.x + box.w + 2, 47),
    at(box.x + box.w + 2, 47) + 3,
  );
  expect(buildPatternPageMask(input).measuredPaper).toBeUndefined();
});

const softPaper = (x: number, y: number) => {
  const step = Math.round(7 * Math.cos(0.07 * x) + 9 * Math.sin(0.06 * y));
  return [91 + step, 122 + step, 149 + step];
};
it.each([9, 242])(
  "checks both tonal axes of a smooth background behind ink %i",
  (ink) => {
    const input = sample(softPaper, ink);
    const before = Buffer.from(input.bitmap);
    const ctx = buildPatternPageMask(input);
    expect(ctx.inpaintWindows).toHaveLength(0);
    pasteMeasuredPaper(ctx, input.bitmap, width);
    let untouched = 0,
      err = 0;
    for (let p = 0; p < before.length; p += 4) {
      const clean = before.readUInt32LE(p) === input.clean.readUInt32LE(p);
      if (clean && before.readUInt32LE(p) !== input.bitmap.readUInt32LE(p))
        untouched++;
      for (let c = 0; c < 4; c++)
        err = Math.max(err, Math.abs(input.bitmap[p + c] - input.clean[p + c]));
    }
    expect(untouched).toBe(0);
    expect(err).toBeLessThanOrEqual(1);
  },
);

it.each(["boundary", "crossing", "isolated", "alpha", "frame"])(
  "rejects a smooth estimate near %s",
  (kind) => {
    const input = sample(softPaper);
    const { bitmap } = input;
    if (kind === "boundary") bitmap[at(66, box.y - 1)] -= 12;
    if (kind === "alpha") bitmap[at(65, 30) + 3] = 192;
    if (kind === "isolated") bitmap[at(66, 40) + 1] -= 9;
    if (kind === "frame")
      for (let y = 17; y < 76; y++) bitmap[at(box.x + box.w - 1, y) + 2] = 200;
    if (kind === "crossing")
      for (let i = 0; i < height; i++)
        bitmap.fill(10, at(67, i), at(67, i) + 3);
    expect(buildPatternPageMask(input).measuredPaper).toBeUndefined();
  },
);

it("keeps an explicit green guide after a manual selection vetoes the paper estimate", () => {
  const input = sample(striped);
  const block = input.page.blocks[0];
  block.bubbleLayout = {
    version: 1,
    direction: "horizontal",
    confidence: 1,
    insetRatio: 0,
    regions: [
      {
        spans: [
          { blockStart: 0, blockEnd: 1, inlineStart: 0.2, inlineEnd: 0.8 },
        ],
      },
    ],
    origin: "manual",
  };
  const current = buildPatternPageMask({
    ...input,
    bubbleLayoutConstraintBlockIds: [block.id],
  });
  expect(current.inpaintWindows).toHaveLength(1);
  expect(current.pageMask[30 * width + 30]).toBe(0);
  expect(current.pageMask[30 * width + 50]).toBe(1);
  // A persisted guide by itself cannot authorize a zero-padding prepass.
  expect(buildPatternPageMask(input).pageMask[30 * width + 30]).toBe(1);
});

it("avoids a scan-line estimate on an out-of-date page grid", () => {
  const input = sample(striped);
  input.page.width++;
  expect(buildPatternPageMask(input).measuredPaper).toBeUndefined();
});

it("does not borrow a neighbouring speech bubble for a free-standing sound", () => {
  const input = sample(striped);
  const block = input.page.blocks[0];
  block.textRole = "sound";
  const owner = {
    bounds: { x: 1, y: 1, w: 8, h: 8 },
    data: new Uint8Array(64).fill(1),
  };
  const ctx = buildPatternPageMask({
    ...input,
    sourceEraseConstraintsByBlock: { [block.id]: owner },
  });
  expect(ctx.pageMask[30 * width + 30]).toBe(1);
  expect(ctx.pageMask[2 * width + 2]).toBe(0);
});

it.each([
  { kind: "vertical stripes", paper: striped, ink: 242 },
  {
    kind: "horizontal stripes",
    paper: (_: number, y: number) => mono(y % 7 < 3 ? 155 : 172),
    ink: 10,
  },
  {
    kind: "screen dots",
    paper: (x: number, y: number) =>
      mono(x % 5 === 2 && y % 7 === 1 ? 102 : 148),
    ink: 10,
  },
  {
    kind: "coloured gradient",
    paper: (_: number, y: number) => [42 + y, 75 + y, 100 + y],
    ink: 235,
  },
  { kind: "dark paper", paper: () => mono(21), ink: 242 },
  { kind: "a low-contrast light caption", paper: () => mono(220), ink: 250 },
])("continues $kind at native pixel coordinates", ({ paper, ink }) => {
  const input = sample(paper, ink);
  const ctx = buildPatternPageMask(input);
  expect(ctx.inpaintWindows).toHaveLength(0);
  const source = Buffer.from(input.bitmap);
  pasteMeasuredPaper(ctx, input.bitmap, width);
  expect(input.bitmap.equals(input.clean)).toBe(true);
  const patch = ctx.measuredPaper?.[0].patch;
  expect(patch?.pixels.byteLength).toBeLessThan(box.w * box.h);
  const outside = ctx.pageMask.some(
    (v, i) =>
      Boolean(v) !==
      (source.readUInt32LE(4 * i) !== input.clean.readUInt32LE(4 * i)),
  );
  expect(outside).toBe(false);
});

it.each(["rows", "columns"])(
  "restores antialiased lettering over coloured %s",
  (axis) => {
    const input = sample((x, y) => {
      const v = axis === "rows" ? x : y;
      return [40 + v, 60 + v, 68 + v];
    });
    for (let y = 30; y < 60; y++) {
      const i = at(27, y);
      for (let c = 0; c < 3; c++)
        input.bitmap[i + c] = Math.round((input.clean[i + c] + 242) / 2);
    }
    const ctx = buildPatternPageMask(input);
    expect(ctx.inpaintWindows).toHaveLength(0);
    pasteMeasuredPaper(ctx, input.bitmap, width);
    expect(input.bitmap.equals(input.clean)).toBe(true);
  },
);

it.each(["qwen", "flux"])(
  "uses the same native paper for %s with typography",
  (engine) => {
    const input = sample(striped);
    const ctx = buildPatternPageMask({
      ...input,
      mode: "flux-region",
      conditionOnTypography: engine === "qwen",
      typographySegmentation: {
        imageWidth: width,
        imageHeight: height,
        detections: [],
      },
    });
    expect(ctx.inpaintWindows).toHaveLength(0);
    pasteMeasuredPaper(ctx, input.bitmap, width);
    expect(input.bitmap.equals(input.clean)).toBe(true);
  },
);

it.each([
  "crossing",
  "dashes",
  "tint",
  "alpha",
  "opposite",
  "margin",
  "group",
  "owner",
  "peer",
  "manual",
  "sound",
  "codex",
  "blank",
])(
  "keeps the model path for an uncertain or protected reading (%s)",
  (kind) => {
    const input = sample(striped);
    const { bitmap, page } = input;
    const block = page.blocks[0];
    const owner = { bounds: box, data: new Uint8Array(box.w * box.h).fill(1) };
    const white = (x: number, y: number) =>
      bitmap.fill(242, at(x, y), at(x, y) + 3);
    if (kind === "crossing") for (let i = 0; i < width; i++) white(i, 42);
    if (kind === "dashes")
      for (let x = 34; x < 99; x += 20)
        for (let j = 0; j < 5; j++) white(x + j, 66);
    if (kind === "tint") bitmap[at(30, 30)] = 135;
    if (kind === "alpha") bitmap[at(30, 30) + 3] = 192;
    if (kind === "opposite") bitmap.fill(0, at(30, 30), at(30, 30) + 3);
    if (kind === "margin") white(66, box.y + box.h - 1);
    if (kind === "owner") owner.data[(30 - box.y) * box.w + 30 - box.x] = 0;
    if (kind === "peer")
      page.blocks.push({
        ...block,
        id: "peer",
        bbox: pixelsToBbox({ x: 29, y: 30, w: 9, h: 12 }, width, height),
      });
    if (kind === "manual")
      block.bubbleLayout = {
        version: 1,
        direction: "horizontal",
        confidence: 1,
        insetRatio: 0,
        regions: [],
        origin: "manual",
      };
    if (kind === "sound") block.textRole = "sound";
    if (kind === "blank") block.sourceText = "";
    const ctx = buildPatternPageMask({
      ...input,
      mode: kind === "codex" ? "codex-region" : "glyph",
      sharedInpaintGroupIdsByBlock:
        kind === "group" ? { [block.id]: ["joint"] } : undefined,
      sourceEraseConstraintsByBlock: { [block.id]: owner },
    });
    expect(ctx.measuredPaper?.length).toBeUndefined();
    expect(ctx.inpaintWindows).toHaveLength(1);
    if (kind === "owner" || kind === "peer") {
      expect(ctx.pageMask[30 * width + 30]).toBe(0);
      expect(ctx.pageMask[30 * width + 50]).toBe(1);
      expect(ctx.validationWindowMasks[0]).toBe(ctx.inpaintWindowMasks[0]);
    }
  },
);
