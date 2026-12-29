import { expect, it } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import {
  measureIdeogramSoundPaper,
  revealSoundPaper,
} from "../src/main/inpainting/ideogramSoundPaper";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import {
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import { backgroundSoundScene } from "./fixtures/backgroundSoundInk";
import { backgroundLineScene } from "./fixtures/backgroundSoundLines";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";

function selection(
  raw: { width: number; height: number; data: Buffer },
  frame: { x: number; y: number; w: number; h: number },
) {
  const { width, height, data: bitmap } = raw;
  const page = { ...makePage(), width, height };
  const block = page.blocks[0];
  block.textRole = "sound";
  block.bbox = pixelsToBbox(frame, width, height);
  return {
    page,
    width,
    height,
    bitmap,
    blockIds: [block.id],
    mode: "flux-region" as const,
    conditionOnTypography: true,
    measureIdeogramOutline: true,
  };
}

it.each([{ dialogue: true }, { mirror: true }, { lines: true }])(
  "fills only repeated ink behind unselected foreground art %j",
  (variation) => {
    const { raw, frame, art, expected, paper } =
      "lines" in variation
        ? backgroundLineScene(variation)
        : backgroundSoundScene(variation);
    const o = selection(raw, frame);
    const before = Buffer.from(o.bitmap);
    const context = buildPatternPageMask(o);
    expect(context.inpaintWindows).toHaveLength(0);
    expect(context.blocksErased).toBe(1);
    expect(context.validationBlockIds).toEqual(o.blockIds);
    expect(context.measuredPaper).toHaveLength(1);
    expect(o.bitmap.equals(before)).toBe(true);
    const result = Buffer.from(before);
    pasteMeasuredPaper(context, result, o.width);
    let outside = 0,
      damaged = 0,
      visible = 0,
      covered = 0,
      error = 0;
    for (let i = 0; i < o.width * o.height; i++) {
      const x = (i % o.width) - frame.x,
        y = Math.floor(i / o.width) - frame.y;
      const changed = before.readUInt32LE(i * 4) !== result.readUInt32LE(i * 4);
      if (x < 0 || y < 0 || x >= frame.w || y >= frame.h) {
        if (changed) outside++;
        continue;
      }
      const j = y * frame.w + x;
      if (changed && (art[j] || !context.pageMask[i])) damaged++;
      if (!expected[j]) continue;
      visible++;
      if (changed) {
        covered++;
        error += Math.abs(result[i * 4] - paper[j]);
      }
    }
    expect({ outside, damaged }).toEqual({ outside: 0, damaged: 0 });
    expect(covered / visible).toBeGreaterThan(0.92);
    expect(error / covered).toBeLessThan(13);
  },
);

function brush() {
  const width = 116,
    height = 116;
  const frame = { x: 18, y: 18, w: 80, h: 80 };
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const primary = makeFilledDetection("onomatopoeia", 1, [18, 18, 98, 98]);
  const logits = new Float32Array(width * height).fill(-10);
  primary.mask = { width, height, logits };
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (y === 20 && x >= 63) bitmap.fill(0, 4 * i, 4 * i + 3);
      if (y < 29 || y >= 90) continue;
      if ((x >= 29 && x <= 41) || (x >= 62 && x <= 74)) {
        logits[i] = 10;
        bitmap.fill(20, 4 * i, 4 * i + 3);
      }
    }
  // A pale JPEG fringe in a printed cell, outside the three-pixel rim.
  bitmap.fill(247, (54 * width + 46) * 4, (54 * width + 46) * 4 + 3);
  const o = selection({ width, height, data: bitmap }, frame);
  return {
    ...o,
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections: [primary],
    },
  };
}

it("removes an entire heavy brush and its JPEG fringe, preserving the crossing speed line", () => {
  const o = brush();
  const context = buildPatternPageMask(o);
  expect(context.measuredPaper).toHaveLength(1);
  expect(context.inpaintWindows).toHaveLength(0);
  pasteMeasuredPaper(context, o.bitmap, o.width);
  const expected = Buffer.alloc(o.bitmap.length, 255);
  for (let x = 63; x < o.width; x++)
    expected.fill(0, 4 * (20 * o.width + x), 4 * (20 * o.width + x) + 3);
  expect(o.bitmap.equals(expected)).toBe(true);
});

it("repairs a single missed stroke even on a previously processed page", () => {
  const o = brush();
  o.page.inpaintedImagePath = "existing.png";
  for (let y = 29; y < 90; y++)
    o.bitmap.fill(255, 4 * (y * o.width + 62), 4 * (y * o.width + 75));
  const context = buildPatternPageMask(o);
  expect(context.measuredPaper).toHaveLength(1);
  expect(context.pageMask[35 * o.width + 33]).toBe(1);
  expect(context.pageMask[35 * o.width + 65]).toBe(0);
});

it("uses normal planning on ambiguous, coloured, connected or unapproved lettering", () => {
  const o = brush();
  const b = o.page.blocks[0];
  const measure = (
    extra: Partial<Parameters<typeof measureIdeogramSoundPaper>[0]>,
  ) => measureIdeogramSoundPaper({ ...o, ...extra }, b);
  expect(measure({ measureIdeogramOutline: false })).toBeUndefined();
  expect(measure({ blockIds: undefined })).toBeUndefined();
  expect(measure({ bubbleLayoutConstraintBlockIds: [b.id] })).toBeUndefined();
  expect(
    measure({
      sourceEraseConstraintsByBlock: {
        [b.id]: {
          bounds: { x: 28, y: 31, w: 1, h: 1 },
          data: Uint8Array.of(1),
        },
      },
    }),
  ).toBeUndefined();
  expect(measure({ typographySegmentation: undefined })).toBeUndefined();
  const altered = Buffer.from(o.bitmap);
  altered[4 * (40 * o.width + 35)] = 200;
  expect(measure({ bitmap: altered })).toBeUndefined();
  const joined = Buffer.from(o.bitmap);
  for (let y = 0; y < 31; y++)
    joined.fill(0, 4 * (y * o.width + 34), 4 * (y * o.width + 34) + 3);
  expect(measure({ bitmap: joined })).toBeUndefined();
  const peer = { ...b, id: "reserved" };
  expect(measure({ page: { ...o.page, blocks: [b, peer] } })).toBeUndefined();
});

function burst(partial: boolean, textured = true) {
  const width = 166,
    height = 330;
  const frame = { x: 12, y: 14, w: 140, h: 300 };
  const bitmap = Buffer.alloc(4 * width * height, 255);
  const logits = new Float32Array(width * height).fill(-10);
  const detection = makeFilledDetection(
    "onomatopoeia",
    1,
    partial ? [47, 143, 146, 333] : [8, 8, 154, 320],
  );
  detection.mask = { width, height, logits };
  const draw = (x: number, y: number, v: number) => {
    const j = 4 * (y * width + x);
    bitmap.fill(v, j, j + 3);
  };
  // The frame includes both sides of a jagged balloon and other art.
  for (let y = 0; y < height; y++) {
    for (let dx = 0; dx < 10; dx++) {
      draw(22 + Math.floor(y * 0.03) + dx, y, 0);
      draw(132 + Math.floor(y * 0.02) + dx, y, 0);
    }
  }
  const clean = Buffer.from(bitmap);
  const starts = partial ? [159, 245] : [34, 117, 200];
  for (const top of starts)
    for (let y = top; y < top + 49; y++)
      for (let x = 55; x < 114; x++) {
        if (y - top >= 16 && x > 74) continue;
        draw(x, y, !textured || x % 3 ? 8 : 102);
        logits[y * width + x] = 10;
      }
  const input = selection({ width, height, data: bitmap }, frame);
  return {
    o: {
      ...input,
      typographySegmentation: {
        imageWidth: width,
        imageHeight: height,
        detections: [detection],
      },
    },
    clean,
  };
}

it.each([true, false])(
  "keeps both balloon edges when the detector covers only part of the selected frame (%s)",
  (partial) => {
    const { o, clean } = burst(partial);
    const context = buildPatternPageMask(o);
    expect(context.measuredPaper).toHaveLength(1);
    expect(context.inpaintWindows).toHaveLength(0);
    const result = Buffer.from(o.bitmap);
    pasteMeasuredPaper(context, result, o.width);
    expect(result.equals(clean)).toBe(true);
  },
);

it("does not identify solid shapes in a panel as swept brushwork", () => {
  const { o } = burst(true, false);
  expect(measureIdeogramSoundPaper(o, o.page.blocks[0])).toBeUndefined();
});

it("redetects the background stroke exposed by an independently erased sound before pasting it", async () => {
  const { raw, frame } = backgroundSoundScene();
  const o = selection(raw, frame);
  const result = Buffer.from(o.bitmap);
  const body = o.page.blocks[0];
  const bounds = { x: frame.x + 92, y: frame.y + 29, w: 22, h: 28 };
  const small = {
    ...body,
    id: "front",
    bbox: pixelsToBbox(bounds, o.width, o.height),
  };
  const centre = (frame.y + 41) * o.width + frame.x + 103;
  const local = 41 * frame.w + 103;
  const data = new Uint8Array(bounds.w * bounds.h).fill(1);
  // The front lettering hides a section of a larger repeated glyph. The
  // model's correct result for just the front is the unbroken rear stroke.
  for (let i = 0; i < data.length; i++) {
    const x = bounds.x + (i % bounds.w),
      y = bounds.y + Math.floor(i / bounds.w);
    const j = 4 * (y * o.width + x);
    o.bitmap.fill(i % 6 < 2 ? 5 : 255, j, j + 3);
  }
  o.page.blocks.push(small);
  const alone = measureIdeogramSoundPaper(o, body);
  expect(alone?.foreground).toBeUndefined();
  expect(alone?.data[local]).toBe(0);
  o.blockIds.push(small.id);
  const layer = measureIdeogramSoundPaper(o, body);
  if (!layer) throw new Error("missing background");
  expect(layer.data[local]).toBe(0);
  const checks = createEmptyPatternMaskContext(o.width, o.height);
  checks.validationWindowMasks = [{ bounds, data }, layer];
  checks.validationBlockIds = [small.id, body.id];
  checks.measuredPaper = [{ blockId: body.id, patch: layer }];
  const input = { page: o.page, working: o };
  revealSoundPaper(input, o.bitmap, checks, body.id, layer);
  expect(checks.pageMask[centre]).toBe(0);
  expect(layer.data[local]).toBe(0);
  const before = Buffer.from(o.bitmap);
  await pasteMeasuredPaper(checks, result, o.width, {
    page: o.page,
    working: { ...o, assetPath: o.page.imagePath },
    options: {
      inpaintingEngine: { model: "ideogram-4.6-q4" },
      blockIds: o.blockIds,
    },
    runner: { illustratedTitleOptions: () => ({}) },
  });
  expect(checks.pageMask[centre]).toBe(1);
  expect(layer.data[local]).toBe(1);
  expect(layer.pixels[3 * local]).toBeGreaterThan(175);
  expect(result[4 * centre]).toBe(layer.pixels[3 * local]);
  expect(o.bitmap.equals(before)).toBe(true);
});
