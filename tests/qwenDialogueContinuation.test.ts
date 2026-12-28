import { describe, expect, it } from "vitest";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import type { BubbleLayoutBlockPatch } from "../src/main/inpainting/bubbleLayoutRunnerPatches";
import type { InpaintingWindowMask } from "../src/main/inpainting/inpaintingEngine";
import { completeDetectedQwenPrintEdges } from "../src/main/inpainting/qwenDetectedPrintEdge";
import { expandWindowMaskToPage } from "../src/main/inpainting/inpaintingWindowMask";

const size = 128;
const at = (x: number, y: number) => y * size + x;

function column(tone = 180, rim = 250) {
  const page = { ...makePage(), width: size, height: size };
  const block = page.blocks[0];
  block.bboxSpace = "pixels";
  block.bbox = { x: 32, y: 8, w: 56, h: 112 };
  block.textRole = "ordinary";
  block.sourceFontFacePx = 20;
  block.workflowOrigin = {
    geometryKey: workflowRegionKey(page, block),
    initialFontSize: 20,
  };
  const detected: InpaintingWindowMask = {
    bounds: { x: 28, y: 4, w: 64, h: 72 },
    data: new Uint8Array(64 * 72).fill(1),
  };
  const layout = {
    version: 1 as const,
    origin: "detected" as const,
    direction: "vertical" as const,
    regions: [],
    confidence: 1,
    insetRatio: 0,
  };
  const patch: BubbleLayoutBlockPatch = {
    blockId: block.id,
    bubbleLayout: layout,
    sourceEraseConstraint: detected,
  };
  const controller = new AbortController();
  const bitmap = Buffer.alloc(4 * size * size, 255);
  const segmentation = {
    imageWidth: size,
    imageHeight: size,
    detections: [makeFilledDetection("text", 0, [48, 52, 68, 111])],
  };
  const paint = (x: number, y: number, w: number, h: number, level: number) => {
    for (let v = y; v < y + h; v++)
      for (let u = x; u < x + w; u++) {
        const pos = at(u, v) * 4;
        bitmap.fill(level, pos, pos + 3);
      }
  };
  paint(0, 76, size, 52, tone);
  paint(49, 57, 16, 16, 23);
  paint(48, 77, 18, 18, rim);
  paint(49, 78, 16, 16, 23);
  paint(54, 98, 8, 10, rim);
  paint(55, 99, 6, 8, 23);
  const run = (targets?: string[], patches = [patch]) =>
    completeDetectedQwenPrintEdges(
      page,
      patches,
      segmentation,
      bitmap,
      controller.signal,
      targets,
    )[0];
  const pixels = () => {
    const mask = run().sourceEraseConstraint;
    if (!mask) throw new Error("Expected a detected boundary");
    return expandWindowMaskToPage(mask, size, size);
  };
  return {
    page,
    block,
    patch,
    layout,
    segmentation,
    bitmap,
    detected,
    paint,
    run,
    pixels,
    controller,
  };
}

describe("dialogue continuing below a detected balloon", () => {
  it.each(["vertical", "horizontal"] as const)(
    "keeps the selected column and its rim with %s OCR metadata",
    (direction) => {
      const f = column();
      f.block.sourceDirection = direction;
      f.block.renderDirection = "horizontal";
      f.block.fontSizePx = 52;
      f.paint(46, 82, 1, 10, 50);
      const before = Buffer.from(f.bitmap);
      const mask = f.pixels();
      expect(mask[at(54, 60)]).toBe(1);
      expect(mask[at(54, 82)]).toBe(1);
      expect(mask[at(56, 100)]).toBe(1);
      expect(mask[at(47, 85)]).toBe(1);
      expect(mask[at(46, 85)]).toBe(0);
      expect(mask[at(45, 85)]).toBe(0);
      expect(mask[at(69, 82)]).toBe(0);
      expect(f.bitmap.equals(before)).toBe(true);
      expect(f.patch.sourceEraseConstraint).toBe(f.detected);
      expect(f.detected.bounds.h).toBe(72);
    },
  );

  it("honors unselected, shared, manual and overlapping owners before extending", () => {
    const f = column();
    expect(f.run(["other"])).toBe(f.patch);
    f.patch.sharedInpaintGroupIds = ["pair"];
    expect(f.run()).toBe(f.patch);
    delete f.patch.sharedInpaintGroupIds;
    const peer = { ...f.patch, blockId: "other" };
    expect(f.run([f.block.id], [f.patch, peer])).toBe(f.patch);
    f.page.blocks.push({ ...f.block, id: "other" });
    expect(f.run([f.block.id])).toBe(f.patch);
    f.page.blocks.pop();
    f.block.bubbleLayout = { ...f.layout, origin: "manual" };
    expect(f.run()).toBe(f.patch);
    delete f.block.bubbleLayout;
    f.controller.abort();
    expect(() => f.run()).toThrow();
  });

  it("keeps old boundaries for excluded, modified, unrelated or unverified text", () => {
    const f = column();
    for (const fields of [
      { textRole: "sound" },
      { confidence: 0.79 },
      { sourceText: " " },
      { inpaintExcluded: true },
      { workflowOrigin: undefined },
      { bbox: { ...f.block.bbox, x: 33 } },
      { sourceFontFacePx: undefined },
      { sourceFontFacePx: 73 },
    ]) {
      const sample = column();
      Object.assign(sample.block, fields);
      expect(sample.pixels()[at(57, 102)]).toBe(0);
    }
    f.detected.outlinedReading = { ...f.detected };
    expect(f.pixels()[at(57, 102)]).toBe(0);
    delete f.detected.outlinedReading;
    f.segmentation.detections.push(
      makeFilledDetection("text", 0, [48, 52, 68, 111]),
    );
    expect(f.pixels()[at(57, 102)]).toBe(0);
    f.segmentation.detections = [
      makeFilledDetection("onomatopoeia", 1, [48, 52, 68, 111]),
    ];
    expect(f.pixels()[at(57, 102)]).toBe(0);
    f.segmentation.detections = [
      makeFilledDetection("text", 0, [49, 52, 56, 111]),
    ];
    expect(f.pixels()[at(57, 102)]).toBe(0);
    f.segmentation.detections = [];
    expect(f.run()).toBe(f.patch);
  });

  it("rejects transparency, chromatic drawings, grey symbols and plain white margins", () => {
    const f = column();
    f.bitmap[4 * at(47, 90) + 3] = 254;
    expect(f.pixels()[at(57, 102)]).toBe(0);
    f.bitmap[4 * at(47, 90) + 3] = 255;
    f.bitmap[4 * at(47, 90) + 1] = 80;
    expect(f.pixels()[at(57, 102)]).toBe(0);
    expect(column(181, 183).pixels()[at(57, 102)]).toBe(0);
    expect(column(255, 255).pixels()[at(57, 102)]).toBe(0);
    const striped = column();
    for (let y = 77; y < 112; y += 2) striped.paint(32, y, 56, 1, 72);
    expect(striped.pixels()[at(57, 102)]).toBe(0);
  });

  it("keeps holes in ink and nearby marks outside the text instance", () => {
    const f = column();
    f.paint(53, 82, 8, 8, 255);
    f.paint(73, 81, 5, 6, 52);
    f.segmentation.detections.push(
      makeFilledDetection("onomatopoeia", 1, [1, 100, 6, 108]),
    );
    const mask = f.pixels();
    expect(mask[at(57, 86)]).toBe(0);
    expect(mask[at(73, 85)]).toBe(0);
    expect(mask[at(56, 100)]).toBe(1);
  });

  it("requires a whole preceding glyph, a body outside and a close aligned ending", () => {
    const f = column();
    f.paint(49, 57, 16, 16, 255);
    expect(f.pixels()[at(57, 102)]).toBe(0);
    const stray = column();
    stray.paint(55, 99, 6, 8, 180);
    expect(stray.pixels()[at(55, 85)]).toBe(0);
    stray.paint(55, 106, 5, 4, 23);
    expect(stray.pixels()[at(55, 85)]).toBe(0);
    const dots = column();
    dots.paint(49, 78, 16, 16, 180);
    dots.paint(55, 81, 4, 4, 23);
    expect(dots.pixels()[at(57, 102)]).toBe(0);
    const crowded = column();
    for (let y = 10; y < 118; y += 4)
      for (let x = 34; x < 85; x += 5) crowded.paint(x, y, 3, 2, 21);
    expect(crowded.pixels()[at(57, 102)]).toBe(0);
  });
});
