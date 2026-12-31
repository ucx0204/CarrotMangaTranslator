import { it, expect } from "vitest";
import { compare } from "./nativeRasterCompare.fixture";
import { ringingPaper } from "./fixtures/dialoguePaper";
import {
  bboxToPixelRect,
  expandRect,
} from "../src/main/inpainting/maskGeometry";
import { registerDialoguePaperInk } from "../src/main/inpainting/qwenDialoguePaperRetry";
import { measureQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { isRestoredWhitePrint } from "../src/main/inpainting/qwenOverlappingPrint";

function registered(peerX?: number) {
  const page = ringingPaper();
  const { width, height, bitmap } = page;
  const block = page.page.blocks[0];
  const word = bboxToPixelRect(block.bbox, page.page);
  const bounds = expandRect(word, width, height, 14);
  const peer = {
    bounds: { x: peerX ?? 0, y: 29, w: 1, h: 1 },
    data: Uint8Array.of(1),
  };
  const options = {
    ...page,
    blockIds: [block.id],
    sourceEraseConstraintsByBlock: {
      ...page.sourceEraseConstraintsByBlock,
      peer,
    },
  };
  const result: boolean[] = [];
  measureQwenPaperGradient(bitmap, width, bounds, word, true, (sample) => {
    const reading = registerDialoguePaperInk(options, block, {
      bitmap,
      width,
      word,
      sample,
    });
    if (!reading) throw new Error("No letter owner");
    result.push(reading.owns(32, 32), reading.owns(31, 32), reading.owns(0, 0));
    for (let y = 0; y < height; y += 8)
      for (let x = 0; x < width; x += 8) result.push(reading.owns(x, y));
  });
  return result;
}

export function verifyPaperChecksStages() {
  it("gates JPEG cells with the exact three-pixel gutter and honours partial peer masks", () => {
    for (const x of [0, 28, 29, 42, 43]) {
      const result = compare(["paperSupport", "paperOwners"], () =>
        registered(x),
      );
      expect(result[0]).toBe(x < 29 || x > 42);
    }
  });
  it("retains late conflicting strokes in either working copy after enough erased ink", () => {
    const width = 32;
    const sourceBitmap = Buffer.alloc(width * 24 * 4, 255);
    const bitmap = Buffer.from(sourceBitmap);
    const contextBitmap = Buffer.from(sourceBitmap);
    const localMask = new Uint8Array(20 * 14);
    const validationMask = localMask.slice();
    const page = { width, bitmap, sourceBitmap, contextBitmap };
    const crop = {
      paddedBounds: { x: 4, y: 5, w: 20, h: 14 },
      localMask,
      validationMask,
    };
    const mask = {
      bounds: { x: 5, y: 6, w: 8, h: 1 },
      data: new Uint8Array(8).fill(1),
    };
    const pixel = (x: number, y: number) => 4 * (y * width + x);
    const evidence = (original = true) =>
      compare(["restoredWhite"], () =>
        isRestoredWhitePrint(page, crop, original ? mask : undefined),
      );
    for (let i = 0; i < 6; i++) {
      expect(evidence()).toBe(false);
      const start = pixel(i + 5, 6);
      sourceBitmap.fill(171, start, start + 3);
    }
    expect(evidence()).toBe(true);
    expect(evidence(false)).toBe(false);
    localMask.fill(1, 21, 27);
    expect(evidence(false)).toBe(true);
    validationMask[279] = 1;
    const edge = pixel(23, 18);
    contextBitmap[edge + 1] = 252;
    expect(evidence()).toBe(false);
    contextBitmap[edge + 1] = 253;
    expect(evidence()).toBe(true);
    bitmap[edge + 3] = 254;
    expect(evidence()).toBe(false);
  });
}
