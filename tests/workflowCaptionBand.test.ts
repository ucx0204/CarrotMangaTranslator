import { strict as assert } from "node:assert";
import { nativeImage } from "electron";
import { describe, expect, it, vi } from "vitest";
import { processRenderedBubbleLayouts } from "../src/main/bubbleLayout/bubbleLayoutPageProcessor";
import {
  planCaptionBand,
  measureCaptionBand,
} from "../src/main/bubbleLayout/workflowCaptionBand";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { bboxToPixels } from "../src/shared/geometry";
import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../src/shared/blockFormat";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { emptySoundEffectReview } from "../src/shared/soundEffectReview";
import type { TranslationBlock } from "../src/shared/textTypes";
import {
  complete,
  height,
  uprightReadings,
  width,
} from "./workflowDialogueLayout.fixture";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

const original = { x: 140, y: 148, w: 60, h: 80 };
function annotation(ending = false) {
  const input = uprightReadings(1),
    page = input.page,
    block = page.blocks[0];
  input.detections = [];
  page.maskProvenance = "actual-mask";
  page.inpaintMaskPath = "actual.png";
  page.soundEffectReview = emptySoundEffectReview();
  Object.assign(block, {
    textDisplayMode: "translation-only",
    lineHeight: DEFAULT_BLOCK_FORMAT_DEFAULTS.lineHeight,
    wordBreak: "keep-all-overflow",
    sourceDirection: ending ? "vertical" : "horizontal",
    sourceText: ending ? "なんか痛い..." : "いいね〜（きれいですね）",
    translatedText: ending ? "조금 아프다고..." : "그렇네~ (예쁘네요)",
    sourceFontFacePx: 20,
    bbox: pixelsToBbox(original, width, height),
  });
  assert(block.workflowOrigin);
  block.workflowOrigin.geometryKey = workflowRegionKey(page, block);
  page.erasedWorkflowRegions = { [block.id]: block.workflowOrigin.geometryKey };
  complete(page);
  return { input, page, block };
}

function paper(
  level: (x: number, y: number) => number = () => 255,
  style?: "tint" | "alpha",
) {
  const pixels = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4,
        light = level(x, y);
      pixels[i] = style === "tint" ? 143 : light;
      pixels[i + 1] = pixels[i + 2] = light;
      if (style === "alpha") pixels[i + 3] = 172;
    }
  return nativeImage.createFromBitmap(pixels, { width, height });
}

function apply(
  f: ReturnType<typeof annotation>,
  read: () => Promise<Electron.NativeImage>,
  signal = new AbortController().signal,
) {
  return processRenderedBubbleLayouts(
    f.input,
    [f.block.id],
    signal,
    async () => {
      throw Error("unexpected original read");
    },
    read,
  );
}

describe("room for two short phrases outside speech contours", () => {
  it("keeps the actual geometry, text and erasure while using a verified band inside the side margins", async () => {
    const f = annotation(),
      { page, block } = f;
    const before = structuredClone(page);
    const read = vi.fn(async () =>
      paper((x, y) => (x < 112 || x >= 216 || y <= 153 ? 0 : 255)),
    );
    const patched = await apply(f, read);
    expect(read).toHaveBeenCalledOnce();
    expect(patched).toHaveLength(1);
    const [r] = patched;
    expect(r.blockId).toBe(block.id);
    expect(r.renderBboxSpace).toBe("normalized_1000");
    assert(r.renderBbox);
    const area = bboxToPixels(r.renderBbox, width, height);
    expect(area.w).toBeGreaterThanOrEqual(90);
    expect(area.x + area.w).toBeLessThanOrEqual(213.001);
    expect(area.y).toBeGreaterThanOrEqual(original.y);
    expect(area.y + area.h).toBeLessThanOrEqual(original.y + original.h);
    expect(page).toStrictEqual(before);
  });
  it("recognizes a complete dot screen at the same pitch in two directions", async () => {
    const f = annotation(true);
    const screen = paper((x, y) => (x % 9 < 2 && y % 9 < 2 ? 112 : 255));
    const [result] = await apply(f, async () => screen);
    assert(result?.renderBbox);
    const area = bboxToPixels(result.renderBbox, width, height);
    expect(area.w).toBeCloseTo(80);
    expect(area.h).toBeCloseTo(68);
    expect(area.x + area.w / 2).toBeCloseTo(170);
    expect(area.y + area.h / 2).toBeCloseTo(188);
  });
  it("refuses ink strands, tints, transparency, dense fields, isolated marks and one-axis texture", () => {
    const { page, block } = annotation();
    for (const image of [
      paper(() => 0),
      paper(() => 180),
      paper(() => 255, "tint"),
      paper(() => 255, "alpha"),
      paper((x) => (x < 140 || x >= 200 ? 0 : 255)),
      paper((x) => (x === 147 ? 104 : 255)),
      paper((_, y) => (y === 188 ? 104 : 255)),
      paper((x, y) => (x === 150 && y === 190 ? 107 : 255)),
      paper((x, y) => (x % 9 < 2 && y === 190 ? 105 : 255)),
      paper((x, y) => (x % 8 < 2 && y % 13 < 2 ? 100 : 255)),
      paper((x, y) => (x % 6 < 2 && y % 6 < 2 ? 100 : 255)),
    ])
      expect(measureCaptionBand(page, block, image)).toBeUndefined();
  });
  it("retains a little light decoration inside the old artwork and ignores undecodable data", () => {
    const { page, block } = annotation();
    const marked = paper((x, y) =>
      x > 168 && x < 174 && y > 187 && y < 198 ? 172 : 255,
    );
    expect(measureCaptionBand(page, block, marked)?.renderBbox).toBeDefined();
    const incomplete = nativeImage.createFromBuffer(Buffer.alloc(1));
    expect(measureCaptionBand(page, block, incomplete)).toBeUndefined();
  });
  it("rejects an extreme sideways move and a reading with no predicted word split", () => {
    const { page, block } = annotation();
    block.translatedText = "이런 주의사항입니다";
    const side = paper((x) => (x >= 201 ? 0 : 255));
    expect(measureCaptionBand(page, block, side)).toBeUndefined();
    block.translatedText = "이런 상황이";
    expect(planCaptionBand(page, block)).toBeUndefined();
  });
  it("will not open a new strip for moved, manually sized, stale or manually spaced text", async () => {
    for (const value of [
      { letterSpacing: 0.01 },
      { fontSizePx: 16 },
      { sourceFontSizeConfidence: 0.42 },
      { sourceFontSizeMethod: undefined },
      { fontWidthScale: 0.94 },
      { fontSizeIntent: "manual" },
      { italic: true },
      { outlineWidthPx: 3 },
      { renderDirection: "vertical" },
      { renderBbox: pixelsToBbox(original, width, height) },
      { rotationDeg: 1 },
      { textDisplayMode: undefined },
      { layoutIntentSuppressed: true },
      { translatedText: "좋네~\n(예쁘네요)" },
      { translatedText: "좋네~ 예쁘네요)" },
      { sourceText: "いいね〜きれい" },
      { sourceText: "Sounds great (thanks)" },
      { translatedText: "심각할만큼 긴말이네" },
    ] satisfies Partial<TranslationBlock>[]) {
      const f = annotation();
      Object.assign(f.block, value);
      complete(f.page);
      const read = vi.fn(async () => paper());
      expect(await apply(f, read)).toEqual([]);
      expect(read).not.toHaveBeenCalled();
    }
  });
  it("does not erase or lay text over any reviewed or reserved effect, including a later adjustment", async () => {
    const f = annotation(),
      { page, block } = f;
    assert(page.soundEffectReview);
    const stamp = (x: number) => ({
      id: "manual",
      bbox: pixelsToBbox({ x, y: 174, w: 10, h: 12 }, width, height),
      detectorConfidence: 1 as const,
      createdAt: "2026-05-10T00:00:00.000Z",
    });
    page.soundEffectReview.manualRegions.push(stamp(150));
    expect(planCaptionBand(page, block)).toBeUndefined();
    page.soundEffectReview.manualRegions.splice(0);
    expect(planCaptionBand(page, block)).toBeDefined();
    page.soundEffectReview.manualRegions.push(stamp(125));
    expect(measureCaptionBand(page, block, paper())).toBeUndefined();
    page.soundEffectReview.manualRegions.splice(0);
    const stale = vi.fn(async () => {
      block.translatedText = "현재 번역";
      return paper();
    });
    expect(await apply(f, stale)).toEqual([]);
    expect(stale).toHaveBeenCalledOnce();
  });
  it("requires a real erasure and unchanged text before and after the optional image read", async () => {
    const f = annotation();
    f.page.inpaintMaskPath = undefined;
    expect(measureCaptionBand(f.page, f.block, paper())).toBeUndefined();
    expect(planCaptionBand(f.page, f.block)).toBeUndefined();
    const cancelled = annotation();
    const c = new AbortController();
    const read = vi.fn(async () => {
      c.abort();
      return paper();
    });
    await expect(apply(cancelled, read, c.signal)).rejects.toThrow();
    expect(cancelled.block.renderBbox).toBeUndefined();
  });
});
