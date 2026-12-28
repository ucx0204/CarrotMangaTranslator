import { drawPrintedRibbons } from "./printedRibbonPaper.fixture";
import { assert, expect, it } from "vitest";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import { bboxToPixelRect } from "../src/main/inpainting/maskGeometry";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { selectedPaperGradient } from "../src/main/inpainting/qwenPaperGradient";

const width = 512,
  height = 384;
const frame = { x: 44, y: 34, w: 420, h: 310 };
const background = [247, 250, 255],
  gold = [48, 132, 198];
const at = (x: number, y: number) => (y + frame.y) * width + x + frame.x;
type Options = Parameters<typeof buildPatternPageMask>[0];

function sign() {
  const bitmap = Buffer.alloc(width * height * 4, 255);
  function fill(x: number, y: number, w: number, h: number, bgr: number[]) {
    for (let i = y; i < y + h; i++)
      for (let j = x; j < x + w; j++) bitmap.set(bgr, 4 * at(j, i));
  }
  fill(-4, -4, frame.w + 8, frame.h + 8, background);
  // Artwork entering the selection and the short terminal of a split rule.
  fill(-2, 20, 22, 72, [21, 51, 142]);
  fill(27, 99, 22, 4, gold);
  fill(91, 100, 298, 2, gold);
  fill(35, 201, 345, 3, gold);
  const clean = Buffer.from(bitmap);
  for (const [index, color] of [
    [19, 13, 15],
    [141, 36, 224],
    [67, 8, 88],
  ].entries()) {
    for (let j = 0; j < 6; j++) {
      const x = 47 + j * 52,
        y = 25 + index * 99;
      fill(x, y, 9, 53, color);
      fill(x, y, 36, 7, color);
      fill(x + 18, y + 21, 11, 25, color);
    }
  }
  return { bitmap, clean, fill };
}

function reviewed() {
  const page = makePage();
  Object.assign(page, { width, height });
  const b = page.blocks[0];
  b.bbox = pixelsToBbox(frame, width, height);
  b.renderBbox = { ...b.bbox };
  b.sourceText = "夏の日の空に浮かぶ白い船の秘密";
  b.textRole = "sound";
  page.soundEffectReview = {
    producer: "hayai-regions-v1",
    contractVersion: 3,
    regions: [],
    regionOverrides: [],
    manualRegions: [
      {
        id: "type",
        bbox: { ...b.bbox },
        detectorConfidence: 1,
        createdAt: page.createdAt,
      },
    ],
    resolvedRegions: [
      { regionId: "type", blockId: b.id, resolvedAt: page.updatedAt },
    ],
  };
  const { bitmap, clean, fill } = sign();
  const detections = [20, 211].map((y) =>
    makeFilledDetection("text", 0, [84, y + frame.y, 397, y + frame.y + 78]),
  );
  const o: Options = {
    bitmap,
    width,
    height,
    page,
    blockIds: [b.id],
    mode: "flux-region",
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    measureQwenBrush: false,
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections,
    },
  };
  return { o, b, clean, fill, detections };
}

it.each([true, false])(
  "resolves a missed middle row on the same offset page for both erasers (Ideogram %s)",
  (ideogram) => {
    const { o, b, clean } = reviewed();
    o.measureIdeogramOutline = ideogram;
    o.measureQwenBrush = !ideogram;
    const before = Buffer.from(o.bitmap);
    const context = buildPatternPageMask(o);
    expect(o.bitmap.equals(before)).toBe(true);
    const entry = context.measuredPaper?.[0];
    assert(entry);
    expect(entry.blockId).toBe(b.id);
    expect(entry.patch.bounds).toEqual(frame);
    expect(context.pageMask[at(53, 125)]).toBe(1);
    expect(context.pageMask[at(29, 100)]).toBe(0);
    expect(context.pageMask[at(180, 201)]).toBe(0);
    expect(context.pageMask[at(18, 44)]).toBe(0);
    expect(context.blocksErased).toBe(1);
    expect(context.inpaintWindows).toHaveLength(0);
    pasteMeasuredPaper(context, o.bitmap, width);
    expect(o.bitmap.equals(clean)).toBe(true);
  },
);

function direct({ o, b }: ReturnType<typeof reviewed>) {
  return selectedPaperGradient(o, b, frame, frame, bboxToPixelRect);
}
it("does not assume ownership from a previous OCR scan, a selected neighbor, or an automatic run", () => {
  const f = reviewed();
  const { b, o } = f;
  const other: Partial<Options>[] = [
    { blockIds: ["another"] },
    { hasProtectedMask: true },
    { workflowDialogueRunId: "work" },
    { mode: "glyph" },
    { conditionOnTypography: false },
    { measureIdeogramOutline: false },
    {
      sourceEraseConstraintsByBlock: {
        [b.id]: {
          bounds: frame,
          data: new Uint8Array(frame.w * frame.h).fill(1),
        },
      },
    },
    { sharedInpaintGroupIdsByBlock: { [b.id]: ["group"] } },
    { bubbleLayoutConstraintBlockIds: [b.id] },
    {
      typographySegmentation: {
        imageWidth: width + 1,
        imageHeight: height,
        detections: f.detections,
      },
    },
  ];
  for (const change of other)
    expect(direct({ ...f, o: { ...o, ...change } })).toBeUndefined();
  expect(
    direct({ ...f, o: { ...o, blockIds: undefined, blockId: b.id } }),
  ).toBeDefined();
  b.renderBbox = { ...b.bbox, x: b.bbox.x + 1 };
  expect(direct(f)).toBeUndefined();
  b.renderBbox = { ...b.bbox };
  o.page.soundEffectReview = undefined;
  expect(direct(f)).toBeUndefined();
});

it("rejects damaged stock, a single ruled row and a missing outer row", () => {
  const f = reviewed();
  f.detections.pop();
  f.detections.push(makeFilledDetection("text", 0, [60, 31, 437, 72]));
  f.detections.push(makeFilledDetection("text", 0, [172, 269, 202, 308]));
  expect(direct(f)).toBeUndefined();
  const a = reviewed();
  a.fill(0, 197, 420, 8, background);
  expect(direct(a)).toBeUndefined();
  const b = reviewed();
  b.fill(34, 17, 346, 73, background);
  expect(direct(b)).toBeUndefined();
  const c = reviewed();
  c.o.bitmap[at(81, 83) * 4 + 3] = 61;
  expect(direct(c)).toBeUndefined();
  const d = reviewed();
  for (let y = 3; y < 310; y += 2)
    for (let x = 0; x < 420; x++) {
      const k = 4 * at(x, y);
      if (d.o.bitmap[k] === background[0]) d.o.bitmap[k] -= 13;
    }
  expect(direct(d)).toBeUndefined();
});

it("keeps a separately owned reading intact even inside a reviewed masthead", () => {
  const f = reviewed();
  f.o.page.blocks.push({
    ...f.b,
    id: "peer",
    bbox: pixelsToBbox(
      { x: frame.x + 40, y: frame.y + 118, w: 180, h: 61 },
      width,
      height,
    ),
  });
  expect(direct(f)).toBeUndefined();
});

it("keeps paper and two colors of lettering on folded stock in the same validation binding", () => {
  const { o, b, clean, detections } = reviewed();
  const box = { ...frame, h: 438 },
    tall = 512;
  o.height = o.page.height = tall;
  o.typographySegmentation = {
    imageWidth: width,
    imageHeight: tall,
    detections,
  };
  b.bbox = pixelsToBbox(box, width, tall);
  b.renderBbox = { ...b.bbox };
  const review = o.page.soundEffectReview;
  assert(review);
  review.manualRegions[0].bbox = { ...b.bbox };
  const plus = (image: Buffer, blank: boolean) => {
    const result = Buffer.alloc(tall * width * 4, 255);
    image.copy(result);
    for (let y = 310; y < box.h; y++)
      for (let x = 0; x < box.w; x++) result.set(background, 4 * at(x, y));
    drawPrintedRibbons(
      result,
      width,
      frame.x + 148,
      frame.y + 290,
      blank ? { ink: "blank" } : {},
    );
    return result;
  };
  o.bitmap = plus(o.bitmap, false);
  const context = buildPatternPageMask(o);
  expect(context.measuredPaper).toHaveLength(1);
  const patch = context.measuredPaper?.[0].patch;
  expect(patch?.pixels.length).toBe(box.w * box.h * 3);
  expect(context.validationBlockIds).toEqual([b.id]);
  pasteMeasuredPaper(context, o.bitmap, width);
  expect(o.bitmap.equals(plus(clean, true))).toBe(true);
});

it.each([true, false])(
  "continues a broken rule only behind removed strokes with matching banks (%s)",
  (same) => {
    const { o, fill } = reviewed();
    const other = same ? gold : [92, 42, 152];
    fill(27, 99, 22, 4, background);
    fill(27, 100, 22, 2, other);
    fill(68, 64, 5, 46, [23, 72, 21]);
    const result = buildPatternPageMask(o);
    expect(result.measuredPaper).toHaveLength(1);
    pasteMeasuredPaper(result, o.bitmap, width);
    const color = (x: number, y: number) =>
      Array.from(o.bitmap.subarray(4 * at(x, y), 4 * at(x, y) + 3));
    expect(color(69, 100)).toEqual(same ? gold : background);
    expect(color(53, 101)).toEqual(same ? gold : background);
    expect(color(69, 96)).toEqual(background);
    expect(color(36, 100)).toEqual(other);
    expect(color(121, 101)).toEqual(gold);
  },
);

it.each(["blank", "speck", "wide"])(
  "keeps a %s break in an otherwise aligned separator",
  (gap) => {
    const f = reviewed();
    f.fill(27, 99, 22, 4, background);
    f.fill(27, 100, 22, 2, gold);
    f.fill(117, 8, 179, 2, gold);
    if (gap === "speck") f.fill(63, 100, 1, 1, [14, 36, 8]);
    if (gap === "wide") f.fill(91, 100, 110, 2, background);
    f.detections.push(makeFilledDetection("bubble", 1, [65, 93, 315, 291]));
    f.detections[0] = makeFilledDetection(
      "onomatopoeia",
      1,
      f.detections[0].box,
    );
    const patch = direct(f);
    assert(patch);
    expect(patch.data[100 * frame.w + 63]).toBe(0);
    expect(patch.data[8 * frame.w + 155]).toBe(0);
  },
);
it("avoids filling a thumbnail or a row of isolated boxes", () => {
  const f = reviewed();
  const small = pixelsToBbox({ ...frame, h: 95 }, width, height);
  f.b.bbox = f.b.renderBbox = small;
  const review = f.o.page.soundEffectReview;
  assert(review);
  review.manualRegions[0].bbox = small;
  expect(direct(f)).toBeUndefined();
  const boxes = reviewed();
  boxes.fill(0, 0, frame.w, frame.h, background);
  for (const y of [72, 148, 221]) boxes.fill(0, y, frame.w, 2, gold);
  boxes.fill(36, 29, 110, 36, [22, 18, 32]);
  expect(direct(boxes)).toBeUndefined();
});
