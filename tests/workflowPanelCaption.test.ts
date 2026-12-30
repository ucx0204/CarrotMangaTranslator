import { strict as assert } from "node:assert";
import { nativeImage } from "electron";
import { describe, expect, it, vi } from "vitest";
import { processRenderedBubbleLayouts } from "../src/main/bubbleLayout/bubbleLayoutPageProcessor";
import type { ComicPageDetection } from "../src/main/bubbleLayout/contracts";
import {
  measurePanelCaption,
  planPanelCaption,
} from "../src/main/bubbleLayout/workflowPanelCaption";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../src/shared/blockFormat";
import { bboxToPixels } from "../src/shared/geometry";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { emptySoundEffectReview } from "../src/shared/soundEffectReview";
import {
  complete,
  height,
  uprightReadings,
  width,
} from "./workflowDialogueLayout.fixture";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

function corner(mirror = false) {
  const input = uprightReadings(1),
    page = input.page,
    block = page.blocks[0];
  const panel: ComicPageDetection = {
    label: "panel",
    labelId: 3,
    score: 0.94,
    box: mirror ? [71, 108, 293, 327] : [47, 108, 269, 327],
  };
  input.detections = [panel];
  page.maskProvenance = "actual-mask";
  page.inpaintMaskPath = "inpaint.png";
  page.soundEffectReview = emptySoundEffectReview();
  Object.assign(block, {
    bbox: pixelsToBbox(
      { x: mirror ? 80 : 200, y: 120, w: 60, h: 110 },
      width,
      height,
    ),
    sourceText: "そのとき雨が降りだした。",
    translatedText: "그때 비가 내리기 시작했다.",
    textDisplayMode: "translation-only",
    lineHeight: DEFAULT_BLOCK_FORMAT_DEFAULTS.lineHeight,
    wordBreak: "keep-all-overflow",
    sourceFontFacePx: 17,
  });
  assert(block.workflowOrigin);
  block.workflowOrigin.geometryKey = workflowRegionKey(page, block);
  page.erasedWorkflowRegions = { [block.id]: block.workflowOrigin.geometryKey };
  complete(page);
  return {
    input,
    page,
    block,
    panel,
    panels: { detections: input.detections, revision: () => "v3" },
  };
}

type Field = {
  mirror?: boolean;
  ceiling?: number;
  wall?: number;
  second?: number;
  foot?: number;
  width?: number;
  fleck?: boolean;
  colour?: number[];
};
function art(opts: Field = {}) {
  const {
    mirror = false,
    ceiling = 108,
    wall = 269,
    second = 0,
    foot = 180,
    width: stroke = 48,
    fleck,
    colour,
  } = opts;
  const pixels = Buffer.alloc(width * height * 4, 255);
  function ink(x: number, y: number) {
    if (y >= ceiling && y <= ceiling + 2) return true;
    if ((x === wall || x === second) && y >= 108) return true;
    if (fleck && y === 111 && Math.abs(x - 230) < 12) return true;
    return y >= foot && y < foot + 3 && Math.abs(x - 230) < stroke / 2;
  }
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + (mirror ? width - 1 - x : x)) * 4;
      if (ink(x, y)) pixels.fill(0, i, i + 3);
      else if (colour) pixels.set(colour, i);
    }
  return nativeImage.createFromBitmap(pixels, { width, height });
}

const run = (
  scene: ReturnType<typeof corner>,
  load: () => Promise<Electron.NativeImage>,
) =>
  processRenderedBubbleLayouts(
    scene.input,
    [scene.block.id],
    new AbortController().signal,
    async () => {
      throw Error("unexpected source read");
    },
    load,
  );

describe("captions in an upper panel corner", () => {
  it.each([false, true])(
    "uses continuous paper above art on either side (mirror %s), retaining source and mask receipts",
    async (mirror) => {
      const context = corner(mirror),
        saved = structuredClone(context.page);
      const read = vi.fn(async () => art({ mirror, fleck: true }));
      const patches = await run(context, read);
      expect(read).toHaveBeenCalledOnce();
      expect(patches).toHaveLength(1);
      const patch = patches[0];
      assert(patch.renderBbox);
      const box = bboxToPixels(patch.renderBbox, width, height);
      expect(box.y).toBeGreaterThan(110);
      expect(box.y + box.h).toBeLessThan(180);
      expect(box.w).toBeGreaterThan(60);
      if (mirror) expect(box.x).toBeGreaterThan(71);
      else expect(box.x + box.w).toBeLessThan(269);
      expect(patch.bubbleLayout).toMatchObject({
        direction: "horizontal",
        origin: "detected",
        modelId: "koharu-text+panel-caption-v1",
      });
      expect(patch.bubbleLayout?.sourceImageRevision).toBeTruthy();
      expect(patch).not.toHaveProperty("sourceEraseConstraint");
      expect(context.page).toStrictEqual(saved);
    },
  );

  it("honours custom clearance and rechecks protected regions after the background read", async () => {
    const scene = corner(),
      { page, block, panels } = scene;
    const source = art();
    const small = measurePanelCaption(page, block, source, panels);
    const larger = measurePanelCaption(page, block, source, panels, 0.28);
    assert(small && larger);
    expect(larger.renderBbox.w).toBeLessThan(small.renderBbox.w);
    const result = await run(scene, async () => {
      page.soundEffectReview?.manualRegions.push({
        id: "sfx",
        bbox: block.bbox,
        detectorConfidence: 1,
        createdAt: "now",
      });
      return source;
    });
    expect(result).toEqual([]);
    expect(measurePanelCaption(page, block, source, panels)).toBeUndefined();
  });

  it("does not read for a manual or stale page or fall through an existing crop", async () => {
    for (const change of ["manual", "crop", "stale", "translated"]) {
      const scene = corner(),
        { block, page } = scene;
      if (change === "manual") block.fontSizeIntent = "manual";
      if (change === "crop") block.renderBbox = block.bbox;
      if (change === "stale") page.erasedWorkflowRegions = {};
      if (change === "translated")
        block.translatedText = "나중에 바뀐 대사입니다.";
      const read = vi.fn(async () => art());
      expect(await run(scene, read)).toEqual([]);
      expect(read).not.toHaveBeenCalled();
    }
  });

  it("requires a matching complete corner and the original multi-word typography", () => {
    const { page, block, panel, panels } = corner();
    const plan = (b = block) => planPanelCaption(page, b, panels);
    expect(plan()).toBeDefined();
    for (const diff of [
      { sourceDirection: "horizontal" as const },
      { fontSizePx: 22 },
      { sourceFontSizeConfidence: 0.64 },
      { sourceFontFacePx: 10 },
      { sourceFontFacePx: 11.5 },
      { sourceFontFacePx: 25 },
      { outlineWidthPx: 3 },
      { translatedText: "한줄" },
      { translatedText: "제가 도와드릴까요\n괜찮아요?" },
      { translatedText: "짧은 글" },
      {
        translatedText:
          "이렇게 아니면 어떻게 해야 할지 아무래도 모르겠어요 다른 생각은 없나요?",
      },
      { bbox: pixelsToBbox({ x: 200, y: 120, w: 60, h: 70 }, width, height) },
      { bbox: pixelsToBbox({ x: 200, y: 120, w: 60, h: 160 }, width, height) },
      { bbox: pixelsToBbox({ x: 140, y: 120, w: 110, h: 140 }, width, height) },
    ]) {
      const copy = { ...block, ...diff };
      expect(
        planPanelCaption({ ...page, blocks: [copy] }, copy, panels),
      ).toBeUndefined();
    }
    for (const box of [
      [47, 82, 269, 327],
      [47, 125, 269, 327],
      [47, 108, 269, 181],
      [47, 108, 290, 327],
      [210, 108, 269, 327],
      [47, 108, 252, 327],
    ]) {
      panel.box = box as ComicPageDetection["box"];
      expect(plan()).toBeUndefined();
    }
    panel.box = [47, 108, 269, 327];
    panel.score = 0.5;
    expect(plan()).toBeUndefined();
    panel.score = 0.92;
    panel.label = "text";
    expect(plan()).toBeUndefined();
    page.inpaintMaskPath = undefined;
    expect(plan()).toBeUndefined();
    page.maskProvenance = undefined;
    expect(plan()).toBeUndefined();
  });

  it("rejects incomplete edge evidence, ambiguous art, faint specks and non-paper backgrounds", () => {
    const { page, block, panels } = corner();
    const edits: Field[] = [
      { ceiling: 0 },
      { ceiling: 97 },
      { wall: 0 },
      { wall: 276 },
      { second: 185 },
      { foot: 0 },
      { foot: 130 },
      { foot: 220 },
      { width: 7 },
      { width: 14 },
      { foot: 159, width: 40 },
      { colour: [255, 255, 255, 155] },
      { colour: [255, 155, 255, 255] },
    ];
    for (const edit of edits)
      expect(
        measurePanelCaption(page, block, art(edit), panels),
        JSON.stringify(edit),
      ).toBeUndefined();
    const image = art();
    const crop = image.crop({ x: 0, y: 0, width: 1, height: 1 });
    vi.spyOn(image, "crop").mockReturnValue(crop);
    expect(measurePanelCaption(page, block, image, panels)).toBeUndefined();
  });
});
