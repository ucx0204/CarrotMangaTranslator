import type { MeasuredPaperPatch } from "../src/main/inpainting/inpaintingEngine";
import { describe, expect, it } from "vitest";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import { retryDialoguePaper } from "../src/main/inpainting/qwenDialoguePaperRetry";
import {
  expandRect,
  type PixelRect,
} from "../src/main/inpainting/maskGeometry";
import {
  selectedPaperGradient,
  pasteQwenPaperGradient,
} from "../src/main/inpainting/qwenPaperGradient";

const size = 128;
const word = { x: 32, y: 20, w: 60, h: 80 };
const at = (x: number, y: number) => y * size + x;
const index = (r: PixelRect, x: number, y: number) => (y - r.y) * r.w + x - r.x;

function patch(margin: number, shade: number) {
  const bounds = expandRect(word, size, size, margin);
  const area = bounds.w * bounds.h;
  return {
    bounds,
    data: new Uint8Array(area),
    pixels: new Uint8Array(3 * area).fill(shade),
  };
}

function paper() {
  const page = { ...makePage(), width: size, height: size };
  const block = page.blocks[0];
  block.bboxSpace = "pixels";
  block.bbox = { ...word };
  block.textRole = "ordinary";
  block.sourceText = "え…";
  block.workflowOrigin = {
    initialFontSize: 20,
    geometryKey: workflowRegionKey(page, block),
  };
  block.bubbleLayout = {
    version: 1,
    origin: "detected",
    direction: "vertical",
    regions: [],
    insetRatio: 0,
    confidence: 1,
  };
  const wide = patch(14, 226);
  const near = patch(8, 255);
  const owner = {
    bounds: wide.bounds,
    data: new Uint8Array(wide.data.length).fill(1),
  };
  const bitmap = Buffer.alloc(4 * size * size, 255);
  const segmentation = {
    imageWidth: size,
    imageHeight: size,
    detections: [makeFilledDetection("text", 0, [52, 24, 66, 65])],
  };
  const options: Parameters<typeof selectedPaperGradient>[0] = {
    page,
    bitmap,
    width: size,
    height: size,
    mode: "flux-region",
    conditionOnTypography: true,
    typographySegmentation: segmentation,
    sourceEraseConstraintsByBlock: { [block.id]: owner },
  };
  const ink = (x: number, y: number, w: number, h: number, prior: boolean) => {
    for (let v = y; v < y + h; v++)
      for (let u = x; u < x + w; u++) {
        const pos = 4 * at(u, v);
        bitmap.fill(25, pos, pos + 3);
        near.data[index(near.bounds, u, v)] = 1;
        if (prior) wide.data[index(wide.bounds, u, v)] = 1;
      }
  };
  ink(54, 25, 11, 12, true);
  for (const y of [42, 51, 60]) ink(58, y, 3, 3, y < 60);
  const frames: PixelRect[] = [];
  const retry = (alternative: MeasuredPaperPatch | null = near) =>
    retryDialoguePaper(wide, options, block, word, (r) => {
      frames.push(r);
      return alternative ?? undefined;
    });
  return {
    page,
    block,
    layout: block.bubbleLayout,
    wide,
    near,
    owner,
    bitmap,
    segmentation,
    options,
    ink,
    frames,
    retry,
  };
}

describe("a shadow sampled outside white dialogue", () => {
  it("verifies a missing dot on owned paper before replacing the wide gradient", () => {
    const f = paper();
    f.options.sharedInpaintGroupIdsByBlock = { [f.block.id]: ["pair"] };
    f.page.blocks.push({
      ...f.block,
      id: "peer",
      bbox: { x: 96, y: 21, w: 25, h: 80 },
    });
    const target = f.retry();
    expect(target).toBe(f.near);
    expect(f.frames).toEqual([f.near.bounds]);
    const output = Buffer.from(f.bitmap);
    pasteQwenPaperGradient(f.near, output, size);
    expect(f.bitmap[4 * at(59, 61)]).toBe(25);
    expect(output[4 * at(59, 61)]).toBe(255);
    expect(f.wide.data[index(f.wide.bounds, 59, 61)]).toBe(0);
    f.page.blocks[1].bbox.x = 94;
    expect(f.retry()).toBe(f.wide);
    expect(f.frames).toHaveLength(1);
  });

  it("does not retry pale or coloured stock, transparency, a faint mismatch or unchanged paper", () => {
    const f = paper();
    f.wide.pixels.fill(239);
    expect(f.retry()).toBe(f.wide);
    f.wide.pixels.fill(225);
    f.bitmap[4 * at(50, 50) + 3] = 249;
    expect(f.retry()).toBe(f.wide);
    f.bitmap.fill(242);
    for (let p = 3; p < f.bitmap.length; p += 4) f.bitmap[p] = 255;
    expect(f.retry()).toBe(f.wide);
    f.bitmap.fill(255);
    for (let p = 0; p < f.bitmap.length; p += 4) f.bitmap[p] = 216;
    expect(f.retry()).toBe(f.wide);
    expect(f.frames).toHaveLength(0);
  });

  it("requires original geometry, detected authorship, a constraint and segmentation", () => {
    const f = paper();
    f.block.bbox.x++;
    expect(f.retry()).toBe(f.wide);
    f.block.bbox.x--;
    f.block.inpaintExcluded = true;
    expect(f.retry()).toBe(f.wide);
    f.block.inpaintExcluded = false;
    f.layout.origin = "manual";
    expect(f.retry()).toBe(f.wide);
    f.layout.origin = "detected";
    delete f.options.typographySegmentation;
    expect(f.retry()).toBe(f.wide);
    f.options.typographySegmentation = f.segmentation;
    delete f.options.sourceEraseConstraintsByBlock;
    expect(f.retry()).toBe(f.wide);
    expect(f.frames).toHaveLength(0);
  });

  it("keeps the original eight and ten pixel probe order when the first fit is missing", () => {
    const f = paper();
    const frames: PixelRect[] = [];
    expect(
      retryDialoguePaper(undefined, f.options, f.block, word, (r) => {
        frames.push(r);
        return frames.length === 2 ? f.near : undefined;
      }),
    ).toBe(f.near);
    expect(frames).toEqual([f.near.bounds, expandRect(word, size, size, 10)]);
    expect(
      retryDialoguePaper(undefined, f.options, f.block, word, () => f.near),
    ).toBe(f.near);
    expect(
      retryDialoguePaper(undefined, f.options, f.block, word, () => undefined),
    ).toBeUndefined();
  });

  it("retains the first patch when narrowing leaves a shadow, loses ink or adds a mark outside", () => {
    const f = paper();
    expect(f.retry(null)).toBe(f.wide);
    f.near.pixels.fill(226);
    expect(f.retry()).toBe(f.wide);
    f.near.pixels.fill(246);
    expect(f.retry()).toBe(f.wide);
    f.near.pixels.fill(255);
    f.near.data[index(f.near.bounds, 56, 29)] = 0;
    expect(f.retry()).toBe(f.wide);
    f.near.data[index(f.near.bounds, 56, 29)] = 1;
    f.near.data[index(f.near.bounds, word.x - 1, word.y)] = 1;
    expect(f.retry()).toBe(f.wide);
    f.near.data[index(f.near.bounds, word.x - 1, word.y)] = 0;
    f.near.data[index(f.near.bounds, word.x, word.y)] = 1;
    f.wide.data[index(f.wide.bounds, word.x + 1, word.y)] = 1;
    expect(f.retry()).toBe(f.near);
  });

  it("preserves stray pale dots and marks lacking a corroborated text instance", () => {
    const f = paper();
    f.block.sourceText = "え";
    expect(f.retry()).toBe(f.wide);
    f.block.sourceText = "え...";
    f.segmentation.detections = [
      makeFilledDetection("onomatopoeia", 1, [52, 24, 66, 65]),
    ];
    expect(f.retry()).toBe(f.wide);
    f.segmentation.detections = [
      makeFilledDetection("text", 0, [52, 24, 66, 65]),
    ];
    f.owner.data[index(f.owner.bounds, 59, 61)] = 0;
    expect(f.retry()).toBe(f.wide);
    f.owner.data[index(f.owner.bounds, 59, 61)] = 1;
    expect(f.retry()).toBe(f.near);
    const pos = 4 * at(42, 78);
    f.bitmap.fill(225, pos, pos + 3);
    f.near.data[index(f.near.bounds, 42, 78)] = 1;
    expect(f.retry()).toBe(f.wide);
  });

  it("leaves flat dialogue first in the production chain and respects a manual layout", () => {
    const f = paper();
    f.ink(39, 28, 8, 13, true);
    f.ink(74, 46, 11, 18, true);
    const measure = () =>
      selectedPaperGradient(f.options, f.block, word, f.wide.bounds);
    const flat = measure();
    expect(flat?.pixels.length).toBe(3);
    f.layout.origin = "manual";
    expect(measure()).toBeUndefined();
  });
});
