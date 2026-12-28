import { assert, expect, it } from "vitest";
import {
  isIllustratedTitleGroup,
  selectedPrintGroups,
} from "../src/main/inpainting/qwenIllustratedPlate";
import { pixelsToBbox } from "../src/shared/geometry";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { distanceToMask } from "../src/main/inpainting/pageMaskComposite";
import { expandWindowMaskToPage } from "../src/main/inpainting/inpaintingWindowMask";
import {
  completeMastheadRows,
  measureSpotColourPrint,
} from "../src/main/inpainting/qwenSpotColour";
import { makePage } from "./koharuTypographyMask.fixture";

const width = 800,
  height = 500;
const frame = { x: 80, y: 150, w: 640, h: 208 };
const bounds = { x: 78, y: 148, w: 644, h: 212 };
const at = (x: number, y: number) => (frame.y + y) * width + frame.x + x;
const pigment = [
  [96, 54, 80],
  [5, 182, 245],
  [232, 153, 15],
  [95, 6, 228],
  [7, 5, 11],
  [81, 220, 11],
];
type Strip =
  | "full"
  | "single"
  | "small"
  | "narrow"
  | "apart"
  | "flat"
  | "same"
  | "three"
  | "reverse";
type Fill = (
  x: number,
  y: number,
  w: number,
  h: number,
  colour: number,
) => void;

function smallerRow(strip: Strip, fill: Fill) {
  const count = strip === "small" ? 1 : strip === "narrow" ? 3 : 8;
  for (let i = 0; i < count; i++) {
    if (strip === "apart" && i >= 2 && i <= 5) continue;
    const x = 55 + i * 65;
    const colour = strip === "same" ? 1 : i < 4 ? 2 : 3;
    if (strip === "three") {
      for (const y of [12, 57]) {
        fill(x, y, 8, 30, colour);
        fill(x, y, 36, 8, colour);
      }
    } else {
      fill(x, 20, 8, i % 2 ? 36 : 48, colour);
      fill(x, 20, 36, 8, colour);
    }
  }
}

function print(strip: Strip, flip: boolean, suffix = 490) {
  const ink = new Uint8Array(width * height);
  function fill(x: number, y: number, w: number, h: number, colour: number) {
    for (let j = 0; j < h; j++) {
      const i = at(
        strip === "reverse" ? frame.w - x - w : x,
        flip ? frame.h - 1 - y - j : y + j,
      );
      ink.fill(colour, i, i + w);
    }
  }
  for (let i = 0; i < 5; i++) {
    const x = 20 + i * 95;
    fill(x, 106, 18, 84, 1);
    fill(x, 106, 62, 13, 1);
  }
  if (strip !== "single") {
    smallerRow(strip, fill);
    fill(suffix, 117, 10, 56, 4);
    fill(suffix + 25, 120, 28, 10, 4);
    fill(suffix + 25, 158, 28, 10, 4);
  }
  if (strip === "full") {
    fill(8, 22, 13, 13, 5); // an unrelated colour with a bright edge
    fill(1, 18, 6, 54, 2); // artwork crossing the frame edge
    fill(590, 93, 14, 83, 4); // ink from the illustration
    fill(86, 60, 6, 6, 2); // a detached dot inside the smaller row
  }
  return render(ink, strip);
}

function render(ink: Uint8Array, strip: Strip) {
  const dist = distanceToMask(ink, width, height);
  const bitmap = Buffer.alloc(4 * width * height, 255);
  for (let i = 0; i < ink.length; i++) {
    const y = Math.floor(i / width);
    const glow =
      strip === "flat" && y < frame.y + 85
        ? 0
        : 0.9 * Math.exp(-0.5 * (dist[i] / 7) ** 2);
    const background = pigment[0].map((v) => Math.round(v + (255 - v) * glow));
    bitmap.set(ink[i] ? pigment[ink[i]] : background, 4 * i);
  }
  return bitmap;
}

function cover(strip: Strip = "full", flip = false, suffix?: number) {
  const page = makePage();
  Object.assign(page, { width, height });
  const block = page.blocks[0];
  block.bbox = pixelsToBbox(frame, width, height);
  block.renderBbox = { ...block.bbox };
  block.textRole = "sound";
  block.sourceText = "風の中の小さな旅";
  block.rotationDeg = 0;
  const review: NonNullable<typeof page.soundEffectReview> = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [],
    regionOverrides: [],
    manualRegions: [
      {
        id: "cover",
        bbox: { ...block.bbox },
        detectorConfidence: 1,
        createdAt: page.createdAt,
      },
    ],
    resolvedRegions: [
      { blockId: block.id, regionId: "cover", resolvedAt: page.updatedAt },
    ],
  };
  page.soundEffectReview = review;
  const bitmap = print(strip, flip, suffix);
  const original = measureSpotColourPrint(bitmap, width, bounds);
  assert.isDefined(original);
  const complete = () => completeMastheadRows(bitmap, page, block, original);
  const options: Parameters<typeof buildPatternPageMask>[0] = {
    page,
    width,
    height,
    bitmap,
    mode: "flux-region",
    conditionOnTypography: true,
    blockIds: [block.id],
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections: [],
    },
  };
  return { page, block, review, bitmap, original, complete, options };
}

it.each(["Qwen", "Ideogram"])(
  "includes both rows and the dark final glyph in the %s model and validation masks",
  (engine) => {
    const { original, options, block } = cover();
    const result = buildPatternPageMask({
      ...options,
      measureIdeogramOutline: engine === "Ideogram",
      measureQwenBrush: engine === "Qwen",
    });
    expect(result.inpaintWindowGroupIds).toEqual([
      [
        "qwen-masthead:" + block.id,
        "qwen-masthead-lines:" +
          encodeURIComponent(block.sourceText) +
          ":" +
          block.id,
      ],
    ]);
    expect(isIllustratedTitleGroup(result.inpaintWindowGroupIds[0])).toBe(
      "masthead:" + block.sourceText,
    );
    const previous = expandWindowMaskToPage(original, width, height);
    expect(previous[at(60, 24)]).toBe(0);
    for (const mask of [
      result.inpaintWindowMasks[0],
      result.validationWindowMasks[0],
    ]) {
      const actual = expandWindowMaskToPage(mask, width, height);
      expect(previous.every((v, i) => !v || actual[i] === 1)).toBe(true);
      for (const x of [60, 125, 190, 255, 320, 385, 450, 515])
        expect(actual[at(x, 24)]).toBe(1);
      for (const i of [at(90, 62), at(495, 138), at(520, 124), at(520, 161)])
        expect(actual[i]).toBe(1);
      for (const i of [
        at(4, 38),
        at(12, 28),
        at(596, 150),
        at(203, 90),
        at(209, 47),
      ])
        expect(actual[i]).toBe(0);
      expect(
        actual.every(
          (v, i) =>
            !v ||
            previous[i] ||
            (i % width >= frame.x &&
              i % width < frame.x + frame.w &&
              Math.floor(i / width) >= frame.y &&
              Math.floor(i / width) < frame.y + frame.h),
        ),
      ).toBe(true);
    }
  },
);

it("accepts a smaller lower row after the reader corrected the original region", () => {
  const { block, review, page, complete } = cover("full", true);
  review.regions = [
    { id: "cover", bbox: { ...block.bbox, w: 320 }, detectorConfidence: 0.83 },
  ];
  review.manualRegions = [];
  expect(complete()).toBeUndefined();
  review.regionOverrides = [
    { regionId: "cover", bbox: { ...block.bbox }, updatedAt: page.updatedAt },
  ];
  const measured = complete();
  assert.isDefined(measured);
  const mask = expandWindowMaskToPage(measured, width, height);
  expect(mask[at(60, 180)]).toBe(1);
  expect(mask[at(515, 180)]).toBe(1);
});

it("keeps each of three lines separate and recognises a terminal on the left", () => {
  const three = cover("three").complete();
  assert.isDefined(three);
  const rows = expandWindowMaskToPage(three, width, height);
  expect(rows[at(60, 18)]).toBe(1);
  expect(rows[at(60, 48)]).toBe(0);
  expect(rows[at(60, 60)]).toBe(1);
  expect(rows[at(25, 120)]).toBe(1);
  const reversed = cover("reverse").complete();
  assert.isDefined(reversed);
  expect(
    expandWindowMaskToPage(reversed, width, height)[at(frame.w - 495, 138)],
  ).toBe(1);
});

it("requires measured primary ink and keeps the supplied outline authoritative", () => {
  const { page, block, original, bitmap, options } = cover();
  const empty = { bounds, data: new Uint8Array(original.data.length) };
  expect(completeMastheadRows(bitmap, page, block, empty)).toBeUndefined();
  const { inpaintWindowMasks } = buildPatternPageMask({
    ...options,
    measureIdeogramOutline: true,
    sourceEraseConstraintsByBlock: {
      [block.id]: { ...original, outlinedReading: original },
    },
  });
  const model = expandWindowMaskToPage(inpaintWindowMasks[0], width, height);
  expect(model[at(25, 120)]).toBe(1);
  expect(model[at(60, 24)]).toBe(0);
});

it("retains the original mask for an unreviewed sound effect", () => {
  const { page, options, original } = cover();
  page.soundEffectReview = undefined;
  const model = buildPatternPageMask({ ...options, measureQwenBrush: true })
    .inpaintWindowMasks[0];
  expect(model.bounds).toEqual(original.bounds);
  expect(Buffer.from(model.data).equals(original.data)).toBe(true);
});

it.each<Strip>(["single", "small", "narrow", "apart", "flat", "same"])(
  "keeps the measured spot mask when %s print cannot establish another row",
  (strip) => {
    const { complete, original } = cover(strip);
    const before = original.data.slice();
    expect(complete()).toBeUndefined();
    expect(original.data.every((v, i) => v === before[i])).toBe(true);
  },
);

it("leaves separated black artwork alone even when a second line is present", () => {
  const { complete } = cover("full", false, 532);
  const measured = complete();
  assert.isDefined(measured);
  const mask = expandWindowMaskToPage(measured, width, height);
  expect(mask[at(60, 24)]).toBe(1);
  expect(mask[at(537, 140)]).toBe(0);
});

it("rejects stale review geometry, moved text, ordinary blocks and a neighbouring caption", () => {
  const { page, review, block, complete } = cover();
  page.soundEffectReview = undefined;
  expect(complete()).toBeUndefined();
  page.soundEffectReview = review;
  review.manualRegions[0].bbox.x += 20;
  expect(complete()).toBeUndefined();
  review.manualRegions[0].bbox = { ...block.bbox };
  block.renderBbox = { ...block.bbox, x: block.bbox.x + 1 };
  expect(complete()).toBeUndefined();
  block.renderBbox = { ...block.bbox };
  block.textRole = "ordinary";
  expect(complete()).toBeUndefined();
  block.textRole = "sound";
  block.rotationDeg = 4;
  expect(complete()).toBeUndefined();
  block.rotationDeg = 0;
  page.blocks.push({
    ...block,
    id: "other",
    bbox: pixelsToBbox({ x: 400, y: 144, w: 120, h: 110 }, width, height),
  });
  expect(complete()).toBeUndefined();
});

it("preserves the plain logo preset and lets additional selected captions take precedence", () => {
  const logo = { speechBubble: false, masthead: true };
  expect(selectedPrintGroups("one", logo, [])).toEqual(["qwen-masthead:one"]);
  const reading = "月刊: A + B";
  const rows = selectedPrintGroups(
    "one",
    { ...logo, mastheadReading: reading },
    [],
  );
  expect(isIllustratedTitleGroup(rows)).toBe("masthead:" + reading);
  const bound = reading + "」「創刊記念";
  rows.push("qwen-masthead-lines:" + encodeURIComponent(bound) + ":one");
  expect(isIllustratedTitleGroup(rows)).toBe("masthead:" + bound);
});
