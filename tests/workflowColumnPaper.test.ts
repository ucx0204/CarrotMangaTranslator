import { expect, it } from "vitest";
import { makePage } from "./helpers/workspacePointerFixtures";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { measureColumnPaper } from "../src/main/inpainting/workflowColumnPaper";
import type { PaperSelection } from "../src/main/inpainting/qwenAutomaticDialogue";
import {
  createEmptyPatternMaskContext,
  finalizeMeasuredPaper,
  pasteMeasuredPaper,
  collectPaperGradient,
} from "../src/main/inpainting/patternMaskContext";

function fixture(framed = true) {
  const word = framed
    ? { x: 46, y: 120, w: 40, h: 750 }
    : { x: 550, y: 170, w: 120, h: 280 };
  const page = makePage({
    blockPatch: {
      textRole: "ordinary",
      sourceText: "◆最後まで戦おう",
      translatedText: "◆마지막까지 싸우자",
      sourceDirection: "vertical",
      bbox: word,
    },
  });
  const b = page.blocks[0];
  b.workflowOrigin = {
    geometryKey: workflowRegionKey(page, b),
    initialFontSize: b.fontSizePx,
    printEvidence: framed ? "margin" : { clippedInk: [630, 180, 655, 205] },
  };
  const { width, height } = page;
  const bitmap = Buffer.alloc(4 * width * height, 255);
  const o: PaperSelection = {
    page,
    bitmap,
    width,
    height,
    mode: "flux-region",
    conditionOnTypography: true,
    workflowPrintBlockIds: [b.id],
    blockIds: [b.id],
    measureIdeogramOutline: true,
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections: [],
    },
  };
  const context = createEmptyPatternMaskContext(width, height);
  const mark = (x: number, y: number, w: number, h: number, value = 0) => {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) {
        const k = 4 * (j * width + i);
        bitmap.fill(value, k, k + 3);
      }
  };
  if (framed) {
    mark(42, 115, 1, 762);
    mark(89, 115, 1, 762);
    mark(42, 115, 48, 1);
    mark(42, 876, 48, 1);
    for (let y = 126; y < 850; y += 35) {
      mark(51, y, 29, 6);
      mark(51, y + 21, 29, 6);
      mark(63, y, 6, 27);
    }
    // A colour illustration just outside the rule is not part of the caption.
    bitmap[4 * (width * 221 + 95)] = 0;
  } else {
    mark(630, 180, 25, 5);
    mark(639, 180, 6, 25);
    mark(630, 200, 25, 5);
    mark(575, 310, 20, 30);
  }
  const measure = () => measureColumnPaper(o, b, word, context);
  return { b, page, word, o, context, bitmap, mark, measure };
}

it("removes proven ink inside an enclosed caption and leaves all rules outside the mask", async () => {
  const { b, word, o, context, bitmap } = fixture();
  expect(collectPaperGradient(o, b, word, context)).toBe(true);
  finalizeMeasuredPaper(context, o.width);
  await pasteMeasuredPaper(context, bitmap, o.width);
  expect(context.validationBlockIds).toEqual([b.id]);
  expect(context.blocksErased).toBe(1);
  for (const [x, y] of [
    [42, 220],
    [89, 642],
    [59, 115],
    [57, 876],
    [95, 221],
  ]) {
    const i = y * o.width + x;
    expect(context.pageMask[i]).toBe(0);
    expect(bitmap[i * 4]).toBe(0);
  }
  expect(bitmap[4 * (128 * o.width + 52)]).toBe(255);
});

it("declines open frames, coloured art and user-selected or stale readings", () => {
  const { o, b, word, bitmap, mark, measure } = fixture();
  expect(measure()).toBeDefined();
  o.blockId = b.id;
  expect(measure()).toBeUndefined();
  delete o.blockId;
  o.hasProtectedMask = true;
  expect(measure()).toBeUndefined();
  delete o.hasProtectedMask;
  b.bbox = { ...word, x: 47 };
  expect(measure()).toBeUndefined();
  b.bbox = word;
  bitmap[4 * (o.width * 470 + 53)] = 51;
  expect(measure()).toBeUndefined();
  mark(53, 470, 1, 1, 255);
  mark(42, 876, 48, 1, 255);
  expect(measure()).toBeUndefined();
});

it("adds just the missing prefix without claiming completion for the rest of the text", async () => {
  const { context, o, bitmap, measure } = fixture(false);
  expect(measure()).toBeUndefined();
  expect(context.supplementalPaper).toHaveLength(1);
  finalizeMeasuredPaper(context, o.width);
  await pasteMeasuredPaper(context, bitmap, o.width);
  expect(context.blocksErased).toBe(0);
  expect(bitmap[4 * (o.width * 183 + 635)]).toBe(255);
  expect(bitmap[4 * (o.width * 311 + 580)]).toBe(0);
});
it("does not extend a clipped glyph into connected line art", () => {
  const { context, mark, measure } = fixture(false);
  mark(618, 182, 15, 2);
  measure();
  expect(context.supplementalPaper).toBeUndefined();
});

it("protects a neighbouring block and rejects a faded, sparse or solid ink crop", () => {
  const { page, b, mark, context, measure } = fixture(false);
  page.blocks.push({ ...b, id: "peer" });
  measure();
  page.blocks.pop();
  mark(628, 178, 29, 29, 201);
  measure();
  mark(628, 178, 29, 29, 255);
  mark(639, 180, 2, 3);
  measure();
  mark(630, 180, 25, 25);
  measure();
  expect(context.supplementalPaper).toBeUndefined();
});

it("requires both side rules and a registered vertical crop at a page edge", () => {
  const { b, mark, measure, word, page } = fixture();
  b.sourceDirection = "horizontal";
  expect(measure()).toBeUndefined();
  b.sourceDirection = "vertical";
  if (!b.workflowOrigin) throw new Error("missing registration");
  const initial = b.bbox;
  b.bbox = { ...initial, x: 3 };
  b.workflowOrigin.geometryKey = workflowRegionKey(page, b);
  word.x = 3;
  expect(measure()).toBeUndefined();
  word.x = 46;
  b.bbox = initial;
  b.workflowOrigin.geometryKey = workflowRegionKey(page, b);
  mark(42, 115, 1, 762, 255);
  expect(measure()).toBeUndefined();
});

it("does not add off-page or unbound ink even if it looks like a letter", () => {
  const { b, measure, context } = fixture(false);
  if (!b.workflowOrigin) throw new Error("missing registration");
  b.workflowOrigin.printEvidence = { clippedInk: [-8, 180, 655, 205] };
  measure();
  b.translatedText = "";
  measure();
  expect(context.supplementalPaper).toBeUndefined();
});
