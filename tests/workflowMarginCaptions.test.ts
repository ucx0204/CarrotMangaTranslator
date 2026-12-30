import { strict as assert } from "node:assert";
import { nativeImage } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  completeWorkflowReceipt,
  workflowStageComplete,
} from "../src/main/application/pageWorkflowReceipts";
import { layoutWorkflowCaptionColumns } from "../src/main/pageWorkflow/pageWorkflowCaptionColumns";
import { outlinedMarginAxis } from "../src/main/pageWorkflow/outlinedMarginAxis";
import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../src/shared/blockFormat";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import {
  bboxToPixels,
  resolveBlockSelectionBounds,
} from "../src/shared/geometry";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { emptySoundEffectReview } from "../src/shared/soundEffectReview";
import type { BBox, TranslationBlock } from "../src/shared/textTypes";
import {
  complete,
  height,
  marginTitle,
  width,
} from "./workflowDialogueLayout.fixture";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));
afterEach(() => vi.restoreAllMocks());

const left = { x: 6, y: 40, w: 68, h: 312 };
const plain = { ...left, w: 37 };
const face = 26;
type Ink =
  | "solid"
  | "plain"
  | "exposed"
  | "open"
  | "one"
  | "blank"
  | "tinted"
  | "clear"
  | "bent"
  | "weak"
  | "shaded"
  | "partial";
function letter(x: number, y: number, ink: Ink) {
  if (ink === "blank") return 255;
  if (ink === "shaded" && Math.abs(x) >= 13) return 123;
  if (ink === "partial" && y >= face * 9) return 255;
  if (ink === "one")
    return Math.abs(x) <= 8 &&
      y >= 3 &&
      y < left.h - 3 &&
      !(Math.abs(x) <= 4 && y >= 8 && y < left.h - 8)
      ? 5
      : 255;
  const j = y % face;
  if (ink === "plain") return j >= 3 && j <= 22 && Math.abs(x) <= 4 ? 5 : 255;
  return enclosed(x, j, ink);
}

function enclosed(x: number, j: number, ink: Ink) {
  if (j === 0 || j === 25 || Math.abs(x) > 8) return 255;
  if (ink === "open" && j === 12 && x > 0) return 255;
  if (ink === "exposed" && x > 5 && j > 3 && j <= 21) return 255;
  if (ink === "weak" && j > 3 && j <= 21 && Math.abs(x) > 5) return 255;
  return Math.abs(x) <= 4 && j >= 4 && j <= 21 ? 245 : 5;
}

function scan(box: BBox, ink: Ink = "solid", slope = 0.12) {
  const pixels = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < box.h; y++) {
    const wave = ink === "bent" ? Math.round(10 * Math.sin(y / 32)) : 0;
    const center = Math.round(box.w / 2 + slope * (y - box.h / 2)) + wave;
    for (let x = 0; x < box.w; x++) {
      const pos = ((box.y + y) * width + box.x + x) * 4;
      const value = letter(x - center, y, ink);
      pixels.fill(value, pos, pos + 3);
      if (ink === "tinted") pixels[pos] = 160;
      if (ink === "clear") pixels[pos + 3] = 200;
    }
  }
  return nativeImage.createFromBitmap(pixels, { width, height });
}

function job(box: BBox = left, ink: Ink = "solid", slope = 0.12) {
  const { page } = marginTitle(box);
  const block = page.blocks[0];
  Object.assign(block, {
    sourceText: "☆扉の向こうには何が？",
    translatedText: "☆문 너머엔 무엇이?",
    lineHeight: DEFAULT_BLOCK_FORMAT_DEFAULTS.lineHeight,
    wordBreak: "keep-all-overflow",
    textDisplayMode: "translation-only",
    sourceFontFacePx: face,
    rotationDeg: 0,
    outlineColor: "#ffffff",
    outlineWidthScale: 1,
  });
  assert(block.workflowOrigin);
  block.workflowOrigin.initialFontStyle = {
    textColor: block.textColor,
    outlineColor: block.outlineColor,
  };
  page.maskProvenance = "actual-mask";
  page.inpaintMaskPath = "actual.png";
  complete(page);
  assert(page.pageWorkflow?.stages);
  const ctl = new AbortController();
  const context = {
    runId: "first",
    plan: createPageWorkflowPlan(page.pageWorkflow.stages),
    signal: ctl.signal,
    decodeImage: vi.fn(async () => Buffer.alloc(0)),
  };
  const image = scan(box, ink, slope);
  const load = vi.spyOn(nativeImage, "createFromPath").mockReturnValue(image);
  const run = (output = page, ids = [block.id]) =>
    layoutWorkflowCaptionColumns(context, page, output, ids);
  return { run, page, block, image, load, ctl, context };
}

describe("printed captions in ordinary translation", () => {
  it("recovers the stroke and the printed axis without changing region or words", async () => {
    const { run, page, block, load, context } = job();
    const before = structuredClone(page);
    const after = await run(),
      b = after.blocks[0];
    expect(page).toEqual(before);
    expect(load).toHaveBeenCalledExactlyOnceWith(page.imagePath);
    expect(b).toMatchObject({
      bbox: block.bbox,
      sourceText: block.sourceText,
      translatedText: block.translatedText,
      fontSizePx: block.fontSizePx,
      sourceFontFacePx: block.sourceFontFacePx,
      textColor: "#f7f7f2",
      outlineColor: "#141414",
      renderDirection: "vertical",
      autoFitText: true,
      renderBboxSpace: "normalized_1000",
    });
    expect(b.rotationDeg).toBeCloseTo(-6.84, 0);
    expect(b.outlineWidthScale).toBeGreaterThan(2);
    expect(b.outlineWidthPx).toBeUndefined();
    expect(workflowRegionKey(after, b)).toBe(block.workflowOrigin?.geometryKey);
    const frame = bboxToPixels(
      resolveBlockSelectionBounds(b, page),
      width,
      height,
    );
    expect(frame.x).toBeGreaterThanOrEqual(left.x);
    expect(frame.x + frame.w).toBeLessThanOrEqual(left.x + left.w);
    expect(frame.y).toBeGreaterThanOrEqual(left.y);
    expect(frame.y + frame.h).toBeLessThanOrEqual(left.y + left.h);
    assert(page.pageWorkflow);
    const saved = completeWorkflowReceipt(
      page.pageWorkflow,
      page,
      after,
      "layout",
    );
    const copy = JSON.parse(JSON.stringify(saved)) as typeof page;
    const receipt = copy.pageWorkflow;
    assert(receipt?.stages);
    for (const stage of receipt.stages)
      expect(workflowStageComplete(receipt, copy, stage)).toBe(true);
    expect(
      await layoutWorkflowCaptionColumns(context, copy, copy, [b.id]),
    ).toBe(copy);
    expect(load).toHaveBeenCalledOnce();
  });
  it("uses a narrow plain one-column reading without forcing reversed ink", async () => {
    const { run, page, block } = job(plain, "plain", 0);
    block.sourceText = "◆理想とは逆へ...";
    block.translatedText = "◆ 이상과는 반대로...";
    complete(page);
    expect((await run()).blocks[0]).toMatchObject({
      renderDirection: "vertical",
      rotationDeg: 0,
      textColor: block.textColor,
      outlineColor: block.outlineColor,
      outlineWidthScale: 1,
      translatedText: "◆ 이상과는 반대로...",
    });
  });
  it.each([true, false])(
    "leaves room for a balloon contour at the end of a plain column (right %s)",
    async (right) => {
      const { image, load, block, run, page } = job(plain, "plain", 0);
      const crop = image.toBitmap();
      for (let y = 0; y < 2 * face; y++) {
        const x = 7 - Math.floor(y / 13);
        const start =
          (plain.y + plain.h - 1 - y) * width +
          plain.x +
          (right ? plain.w - 1 - x : x);
        crop.fill(65, start * 4, start * 4 + 3);
      }
      load.mockReturnValue(
        nativeImage.createFromBitmap(crop, { width, height }),
      );
      const before = structuredClone(page);
      const out = await run();
      const b = out.blocks[0];
      assert(b.renderBbox);
      const frame = bboxToPixels(b.renderBbox, width, height);
      expect(frame.y).toBeCloseTo(plain.y + 1);
      expect(frame.h).toBe(plain.h - 17);
      expect(frame.x + frame.w / 2).toBeCloseTo(
        plain.x + plain.w / 2 + (right ? -2 : 2),
      );
      expect(frame.x).toBeGreaterThanOrEqual(plain.x);
      expect(frame.x + frame.w).toBeLessThanOrEqual(plain.x + plain.w);
      expect(b.renderDirection).toBe("vertical");
      expect(workflowRegionKey(out, b)).toBe(workflowRegionKey(page, block));
      expect(page).toEqual(before);
      expect(load).toHaveBeenCalledOnce();
    },
  );
  it.each(["wide", "short", "broken", "both", "color", "outside"])(
    "holds the axis against a %s side mark",
    (mode) => {
      const data = scan(plain, "plain", 0).toBitmap();
      for (let y = 0; y < (mode === "short" ? face : face * 2); y++) {
        const row = (plain.y + plain.h - 1 - y) * width + plain.x;
        const x = mode === "outside" ? 1 : mode === "broken" && y % 2 ? 9 : 5;
        for (let i = 0; i < (mode === "wide" ? 5 : 1); i++) {
          const at = (row + x + i) * 4;
          data.fill(54, at, at + 3);
          if (mode === "color") data[at] = 153;
          if (mode === "both") {
            const other = (row + plain.w - 1 - x) * 4;
            data.fill(54, other, other + 3);
          }
        }
      }
      const src = nativeImage.createFromBitmap(data, { width, height });
      expect(outlinedMarginAxis(src, plain, face)).toMatchObject({
        center: plain.w / 2,
        bottom: 0,
        rotationDeg: 0,
      });
    },
  );
  it("keeps the upright source when both sides support white printing", async () => {
    const { run } = job(plain, "solid", 0);
    expect((await run()).blocks[0]).toMatchObject({
      renderDirection: "vertical",
      rotationDeg: 0,
      textColor: "#f7f7f2",
    });
  });
  it("accepts an internal musical mark only when both readings preserve it", async () => {
    const { run, page, block, load } = job(plain, "plain", 0);
    block.sourceText = "先へ♪まだ続くよ...";
    for (const next of [
      "♪앞으로 계속됩니다...",
      "앞으로♫ 계속됩니다...",
      "앞으로♪♪ 계속됩니다...",
      "앞으로♪ 계속<계속>",
    ]) {
      block.translatedText = next;
      complete(page);
      expect(await run()).toBe(page);
    }
    expect(load).not.toHaveBeenCalled();
    block.translatedText = "앞으로♪ 계속됩니다...";
    complete(page);
    expect((await run()).blocks[0]).toMatchObject({
      renderDirection: "vertical",
      translatedText: block.translatedText,
      sourceText: block.sourceText,
      textColor: block.textColor,
    });
  });

  it.each([
    "plain",
    "open",
    "one",
    "blank",
    "exposed",
    "tinted",
    "clear",
    "bent",
    "weak",
    "shaded",
    "partial",
  ] as const)(
    "does not infer a slanted inverse print from %s artwork",
    async (ink) => {
      const { run, page } = job(left, ink);
      expect(await run()).toBe(page);
    },
  );
  it("requires the right native crop dimensions and uniform evidence on both sides", () => {
    const image = scan(left);
    vi.spyOn(image, "crop").mockReturnValueOnce(
      nativeImage.createFromBitmap(Buffer.alloc(4), { width: 1, height: 1 }),
    );
    expect(outlinedMarginAxis(image, left, face)).toBeUndefined();
    expect(
      outlinedMarginAxis(scan(plain, "shaded", 0), plain, face),
    ).toBeUndefined();
    expect(
      outlinedMarginAxis(scan(left, "solid", 0.11), left, face)?.rotationDeg,
    ).toBeLessThan(-5);
    const tilted = scan(left, "solid", -0.1);
    expect(outlinedMarginAxis(tilted, left, face)?.rotationDeg).toBeGreaterThan(
      4,
    );
  });
  it("rejects partial printing, gray interiors, thick halos and a shaded edge", () => {
    const edit = (
      change: (x: number, y: number, dx: number) => number | undefined,
    ) => {
      const data = scan(left, "solid", 0).toBitmap();
      for (let y = 0; y < left.h; y++)
        for (let x = 0; x < left.w; x++) {
          const pos = ((left.y + y) * width + left.x + x) * 4;
          const value = change(x, y, Math.abs(x - left.w / 2));
          if (value !== undefined) data.fill(value, pos, pos + 3);
        }
      const image = nativeImage.createFromBitmap(data, { width, height });
      return outlinedMarginAxis(image, left, face);
    };
    // The last quarter of the reading is missing. A strong centre alone
    // cannot justify continuing an angle to both ends of the lettering.
    const partial = edit((_x, y, dx) => {
      if (y >= 9 * face) return 255;
      if (dx <= 4 && y % face >= 2 && y % face <= 23) return 248;
    });
    expect(partial?.outlineWidthScale).toBeUndefined();
    // Keep the outline intact and tint only its interior. A three-pixel
    // gray shoulder disconnects a bright centre from the apparent rim.
    for (const gap of [0, 2]) {
      const axis = edit((_x, y, dx) =>
        y % face >= 4 && y % face <= 21 && dx >= gap && dx <= 4
          ? 145
          : undefined,
      );
      expect(axis?.outlineWidthScale).toBeUndefined();
    }
    expect(
      edit((_x, _y, dx) => (dx <= 4 || dx > 13 ? 122 : undefined)),
    ).toBeUndefined();
    const glints = edit((_x, y, dx) =>
      dx === 1 && y % face === 8 ? 135 : undefined,
    );
    expect(glints?.outlineWidthScale).toBeGreaterThan(2);
  });
  it("leaves central, too short, overfull and extreme tilted text on the default path", async () => {
    for (const box of [
      { ...left, x: 135 },
      { ...left, h: 205 },
      { ...left, w: 90 },
      { ...left, w: 23 },
    ]) {
      const { run, page } = job(box);
      expect(await run()).toBe(page);
    }
    const { run, page, block } = job(left, "solid", 0.16);
    expect(await run()).toBe(page);
    block.translatedText =
      "☆이렇게 작은 칸에 이만큼 긴 글자를 모두 넣을 수 있을까요?";
    complete(page);
    expect(await run()).toBe(page);
  });
  it("protects custom text, geometry, colors, size or an explicit layout decision", async () => {
    const { run, page, block, load } = job();
    const base = structuredClone(block);
    const choices: Partial<TranslationBlock>[] = [
      { sourceText: "扉の向こうには何が？" },
      { translatedText: "◇문 너머엔 무엇이?" },
      { translatedText: "☆다음은?" },
      { translatedText: "☆가나다라\n마바사" },
      { translatedText: "☆abcdefgh" },
      { sourceDirection: "horizontal" },
      { sourceText: "☆The following scene" },
      { textRole: "sound" },
      { textColor: "#fff000" },
      { outlineColor: "#334455" },
      { outlineWidthPx: 4 },
      { outlineWidthScale: 2 },
      { textOpacity: 0.8 },
      { fontSizePx: base.fontSizePx + 1 },
      { fontSizeIntent: "manual" },
      { rotationDeg: 5 },
      { lineHeight: 1.1 },
      { letterSpacing: 1 },
      { renderBbox: base.bbox },
      { textAlign: "left" },
      { layoutIntentSuppressed: true },
      { fontWidthScale: 0.9 },
      { inpaintExcluded: true },
      { sourceFontSizeConfidence: 0.08 },
    ];
    for (const choice of choices) {
      page.blocks[0] = { ...base, ...choice };
      complete(page);
      expect(await run(), JSON.stringify(choice)).toBe(page);
    }
    page.blocks[0] = base;
    complete(page);
    load.mockClear();
    const output = structuredClone(page);
    output.blocks[0].fontFamily = "dohyeon";
    expect(await run(output)).toBe(output);
    expect(load).not.toHaveBeenCalled();
  });
  it("checks both completed captions and the final tilted envelope against other blocks and SFX", async () => {
    const { run, page, block } = job();
    page.soundEffectReview = emptySoundEffectReview();
    const area = (x: number) =>
      pixelsToBbox({ x, y: left.y + 3, w: 2, h: 25 }, width, height);
    // The corner overlaps the rotated result but not the horizontal box at the pivot.
    page.soundEffectReview.manualRegions.push({
      id: "manual",
      bbox: area(12),
      createdAt: "2026-08-14T00:00:00.000Z",
      detectorConfidence: 1,
    });
    expect(await run()).toBe(page);
    page.soundEffectReview.manualRegions.splice(0);
    const peer = {
      ...block,
      id: "other",
      bbox: area(18),
      renderBbox: area(250),
      rotationDeg: 2,
    };
    page.blocks.push(peer);
    page.blockOrder?.push(peer.id);
    complete(page);
    expect(await run()).toBe(page);
    const output = structuredClone(page);
    output.blocks[1].bbox = area(290);
    output.blocks[1].renderBbox = area(11);
    expect(await run(output)).toBe(output);
  });
  it("trims only spare width when a neighbour's frame occupies a corner", async () => {
    const { run, page } = job({ ...plain, w: 46 }, "solid", 0);
    page.soundEffectReview = emptySoundEffectReview();
    page.soundEffectReview.manualRegions.push({
      id: "manual",
      bbox: pixelsToBbox({ x: 10, y: 70, w: 5, h: 35 }, width, height),
      createdAt: "2026-08-14T00:00:00.000Z",
      detectorConfidence: 1,
    });
    const result = await run();
    const b = result.blocks[0];
    assert(b.renderBbox);
    const box = bboxToPixels(b.renderBbox, width, height);
    expect(box.x).toBeGreaterThanOrEqual(15);
    expect(box.h).toBeGreaterThanOrEqual(left.h - 3);
  });
  it("keeps pages without a workflow on their original rendering path", async () => {
    const { run, page, load } = job();
    delete page.pageWorkflow;
    expect(await run()).toBe(page);
    expect(load).not.toHaveBeenCalled();
  });
  it("requires a real erase, original receipt and selected block", async () => {
    const { run, page, block, load, context } = job();
    context.plan.autoFont = false;
    expect(await run()).toBe(page);
    context.plan.autoFont = true;
    context.plan.autoSize = false;
    expect(await run()).toBe(page);
    context.plan.autoSize = true;
    expect(await run(page, [])).toBe(page);
    context.runId = "other";
    expect(await run()).toBe(page);
    context.runId = "first";
    const changed = structuredClone(page);
    changed.imagePath = "different.png";
    expect(await run(changed)).toBe(changed);
    const mismatch = structuredClone(page);
    mismatch.inpaintedImagePath = "different.png";
    expect(await run(mismatch)).toBe(mismatch);
    page.maskProvenance = undefined;
    expect(await run()).toBe(page);
    expect(load).not.toHaveBeenCalled();
    page.maskProvenance = "actual-mask";
    page.erasedWorkflowRegions = {};
    complete(page);
    expect(await run()).toBe(page);
    page.erasedWorkflowRegions = { [block.id]: workflowRegionKey(page, block) };
    complete(page);
    block.translatedText = "☆다음 장면에는 무슨 일이?";
    expect(await run()).toBe(page);
  });
  it("stops if the approved source, layout or translation changes during the read", async () => {
    const { run, page, load, image, ctl } = job();
    const output = structuredClone(page);
    load.mockImplementationOnce(() => {
      output.blocks[0].translatedText = "☆사용자가 직접 수정한 글";
      return image;
    });
    expect(await run(output)).toBe(output);
    const replacement = structuredClone(page);
    load.mockImplementationOnce(() => {
      replacement.inpaintedImagePath = "other-erase.png";
      return image;
    });
    expect(await run(replacement)).toBe(replacement);
    load.mockReturnValueOnce(
      nativeImage.createFromBitmap(Buffer.alloc(4), { width: 1, height: 1 }),
    );
    expect(await run()).toBe(page);
    load.mockImplementationOnce(() => {
      ctl.abort();
      return image;
    });
    await expect(run()).rejects.toMatchObject({ name: "AbortError" });
    expect(page.blocks[0].renderBbox).toBeUndefined();
  });
});
