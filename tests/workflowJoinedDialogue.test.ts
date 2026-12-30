import { strict as assert } from "node:assert";
import { describe, expect, it, vi } from "vitest";
import type { BlockBubbleCandidate } from "../src/main/bubbleLayout/bubbleBlockAssociation";
import { fitWorkflowDialogue } from "../src/main/bubbleLayout/workflowDialogueLayout";
import {
  joinedDialogueGroups,
  joinedPair,
} from "../src/main/bubbleLayout/workflowJoinedDialogue";
import type { BubbleLayoutBlockPatch } from "../src/main/inpainting/bubbleLayoutRunnerPatches";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../src/shared/blockFormat";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { emptySoundEffectReview } from "../src/shared/soundEffectReview";
import type { BBox, TranslationBlock } from "../src/shared/textTypes";
import {
  complete,
  height,
  uprightReadings,
  width,
} from "./workflowDialogueLayout.fixture";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

function contour(
  x: number,
  w: number,
): BlockBubbleCandidate["bubbleDetection"] {
  const logits = new Float32Array(width * height).fill(-5);
  for (let y = 50; y < 300; y++)
    logits.fill(5, y * width + x, y * width + x + w);
  return {
    box: [x, 50, x + w, 300],
    label: "bubble",
    labelId: 2,
    score: 0.9,
    mask: { logits, width, height },
  };
}

function claim(
  bubbleDetection: BlockBubbleCandidate["bubbleDetection"],
  ownerBox: BBox,
): BlockBubbleCandidate {
  const [x, y, right, bottom] = bubbleDetection.box;
  const bubbleBox = { x, y, w: right - x, h: bottom - y };
  return {
    bubbleDetection,
    bubbleBox,
    score: 0.9,
    promptBoxes: [ownerBox],
    ownershipPartition: {
      scope: "full",
      sharedGroupId: "contact",
      gapPx: 4,
      ownerCount: 5,
      clipBox: bubbleBox,
      ownerBox,
      competingOwnerBoxes: [],
      competingBubbleBoxes: [],
    },
  };
}

function patch(b: TranslationBlock): BubbleLayoutBlockPatch {
  return {
    blockId: b.id,
    renderBbox: b.bbox,
    renderBboxSpace: b.bboxSpace,
    bubbleLayout: {
      version: 1,
      direction: "horizontal",
      confidence: 0.9,
      modelId: "initial",
      sourceImageRevision: "original",
      insetRatio: 0,
      regions: [
        {
          spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }],
        },
      ],
    },
  };
}

function touching() {
  const options = uprightReadings(4),
    page = options.page;
  const first = contour(18, 129),
    second = contour(142, 181);
  const claims = new Map<TranslationBlock, BlockBubbleCandidate[]>();
  const boxes = [
    { x: 104, y: 72, w: 20, h: 100 },
    { x: 55, y: 100, w: 42, h: 164 },
    { x: 275, y: 81, w: 20, h: 104 },
    { x: 226, y: 101, w: 45, h: 158 },
    { x: 154, y: 180, w: 63, h: 97 },
  ];
  const texts = [
    "그렇지만 그렇지만",
    "이 아이는 이렇게 작고 귀여운데",
    "아니, 잠깐만",
    "방금 사라진 용이 이 아이의 부모라면",
    "언젠가 자라면",
  ];
  page.blocks.push({ ...structuredClone(page.blocks[1]), id: "last" });
  page.blockOrder = page.blocks.map((b) => b.id);
  page.maskProvenance = "actual-mask";
  page.inpaintMaskPath = "mask.png";
  page.soundEffectReview = emptySoundEffectReview();
  page.erasedWorkflowRegions = {};
  for (const [i, block] of page.blocks.entries()) {
    block.textDisplayMode = "translation-only";
    block.lineHeight = DEFAULT_BLOCK_FORMAT_DEFAULTS.lineHeight;
    block.wordBreak = "keep-all-overflow";
    block.bbox = pixelsToBbox(boxes[i], width, height);
    block.translatedText = texts[i];
    assert(block.workflowOrigin);
    block.workflowOrigin.geometryKey = workflowRegionKey(page, block);
    page.erasedWorkflowRegions[block.id] = block.workflowOrigin.geometryKey;
    claims.set(block, [claim(i < 2 ? first : second, boxes[i])]);
  }
  complete(page);
  const patches = page.blocks.map(patch);
  const load = vi.fn<() => Promise<Electron.NativeImage>>();
  const start = (selected?: string[]) =>
    fitWorkflowDialogue(
      options,
      patches,
      claims,
      selected,
      new AbortController().signal,
      load,
      () => "original",
      load,
    );
  const candidates = [...claims.values()].map((a) => a[0]);
  return {
    start,
    load,
    patches,
    claims,
    page,
    blocks: page.blocks,
    candidates,
    boxes,
  };
}

describe("dialogue from touching balloons", () => {
  it("uses the contours independently, keeps the third voice and only changes displayed bounds", async () => {
    const { page, load, start, patches } = touching(),
      initial = structuredClone(page);
    const result = await start();
    for (const i of [0, 2]) {
      const a = result[i].renderBbox,
        b = result[i + 1].renderBbox;
      assert(a && b);
      expect(a.w).toBeGreaterThan(page.blocks[i].bbox.w * 2);
      expect(a.y + a.h).toBeLessThan(b.y);
      expect(result[i].bubbleLayout?.modelId).toMatch(/dialogue-rows/);
    }
    const [first, , second, , third] = result.map((b) => b.renderBbox);
    assert(first && second && third);
    expect(first.x + first.w).toBeLessThan(second.x);
    expect(third.x + third.w).toBeLessThan(second.x);
    expect(result[4]).toEqual(patches[4]);
    expect(page).toEqual(initial);
    expect(load).not.toHaveBeenCalled();
  });

  it("skips partial selections, previous edits, changed text and incomplete erasure receipts", async () => {
    const { page, blocks, start, patches } = touching();
    expect(await start(blocks.slice(0, 4).map((b) => b.id))).toEqual(patches);
    const saved = structuredClone(blocks[4]);
    for (const edit of [
      { letterSpacing: 1 },
      { fontSizePx: 17 },
      { translatedText: "완전히 다른 대사" },
      { sourceFontSizeConfidence: 0.48 },
      { renderBbox: saved.bbox },
      { textRole: "sound" as const },
    ]) {
      Object.assign(blocks[4], edit);
      expect(await start()).toEqual(patches);
      for (const key of Object.keys(edit))
        Reflect.deleteProperty(blocks[4], key);
      Object.assign(blocks[4], saved);
    }
    assert(page.erasedWorkflowRegions);
    delete page.erasedWorkflowRegions[blocks[0].id];
    expect(await start()).toEqual(patches);
  });

  it("requires all owners, masks, distinct detections and a fresh source", () => {
    const { page, claims, candidates, blocks } = touching();
    const groups = (fresh = true) =>
      joinedDialogueGroups(
        page,
        claims,
        () => true,
        () => fresh,
      );
    expect(groups().map((g) => g.length)).toEqual([2, 3]);
    expect(groups(false)).toEqual([]);
    page.inpaintMaskPath = undefined;
    expect(groups()).toEqual([]);
    page.inpaintMaskPath = "clean.png";
    page.maskProvenance = undefined;
    expect(groups()).toEqual([]);
    page.maskProvenance = "actual-mask";
    const [a, , b] = candidates;
    assert(a.ownershipPartition);
    const keep = a.ownershipPartition;
    a.ownershipPartition = undefined;
    expect(groups()).toEqual([]);
    a.ownershipPartition = { ...keep, gapPx: 0 };
    expect(groups()).toEqual([]);
    a.ownershipPartition = { ...keep, ownerCount: 3 };
    expect(groups()).toEqual([]);
    a.ownershipPartition = keep;
    claims.set(blocks[0], [a, b]);
    expect(groups()).toEqual([]);
    claims.set(blocks[0], [a]);
    const old = a.bubbleDetection;
    a.bubbleDetection = { ...old, mask: undefined };
    expect(groups()).toEqual([]);
    a.bubbleDetection = b.bubbleDetection;
    expect(groups()).toEqual([]);
    candidates[1].bubbleDetection = b.bubbleDetection;
    expect(groups()).toEqual([]);
  });

  it("reserves the actual area of a third reading and never expands over a manual effect", () => {
    const { page, patches, candidates, blocks, boxes } = touching();
    const owners = blocks.map((block, i) => ({
      block,
      source: boxes[i],
      area: boxes[i].w * boxes[i].h,
      length: block.translatedText.replaceAll(" ", "").length,
    }));
    const [, , aside, body, neighbour] = owners;
    const shared = candidates[2];
    const byId = new Map(patches.map((b) => [b.blockId, b]));
    const pair = (items = owners.slice(2)) =>
      joinedPair(page, items, shared, byId, 4);
    expect(pair()?.readings).toEqual([aside, body]);
    expect(pair(owners)).toBeUndefined();
    expect(pair([])).toBeUndefined();
    expect(pair([aside, body])).toBeUndefined();
    neighbour.source.y = body.source.y;
    expect(pair()).toBeUndefined();
    neighbour.source.y += 30;
    patches[4].renderBbox = body.block.bbox;
    expect(pair()).toBeUndefined();
    byId.delete(neighbour.block.id);
    expect(pair()).toBeUndefined();
    byId.set(neighbour.block.id, patch(neighbour.block));
    const sfx = page.soundEffectReview;
    assert(sfx);
    sfx.manualRegions.push({
      id: "added",
      bbox: body.block.bbox,
      detectorConfidence: 1,
      createdAt: "2026-01-01T00:00:00Z",
    });
    expect(pair()).toBeUndefined();
  });

  it("leaves short replies, equal voices, roomy cells and separated or misaligned columns in place", () => {
    const { page, patches, candidates, blocks, boxes } = touching();
    const byId = new Map(patches.map((b) => [b.blockId, b]));
    const [aside, body] = blocks.map((block, i) => ({
      block,
      source: boxes[i],
      area: boxes[i].w * boxes[i].h,
      length: block.translatedText.replaceAll(" ", "").length,
    }));
    const shared = candidates[0];
    const pair = () => joinedPair(page, [body, aside], shared, byId, 4);
    expect(pair()?.readings).toEqual([aside, body]);
    for (const change of [
      { x: 90 },
      { x: 115 },
      { y: 100 },
      { w: 35 },
      { h: 30 },
      { h: 171 },
    ]) {
      aside.source = { ...boxes[0], ...change };
      expect(pair()).toBeUndefined();
    }
    aside.source = boxes[0];
    const area = aside.area;
    aside.area = body.area;
    expect(pair()).toBeUndefined();
    aside.area = area;
    aside.length = 4;
    expect(pair()).toBeUndefined();
    aside.length = 9;
    body.length = 7;
    expect(pair()).toBeUndefined();
    body.length = 18;
    aside.block.translatedText = "글자들이랑 나란히";
    expect(pair()).toBeUndefined();
    aside.block.translatedText = "그렇지만 그렇지만";
    shared.bubbleBox.h = 100;
    expect(pair()).toBeUndefined();
    shared.bubbleBox.h = 250;
    shared.bubbleBox.w = 50;
    expect(pair()).toBeUndefined();
    shared.bubbleBox.w = 129;
    patches[0].renderBbox = { ...aside.block.bbox, h: 50 };
    expect(pair()).toBeUndefined();
    byId.delete(aside.block.id);
    expect(pair()).toBeUndefined();
  });
});
