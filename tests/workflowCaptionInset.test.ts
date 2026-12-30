import { strict as assert } from "node:assert";
import { nativeImage } from "electron";
import { describe, expect, it, vi } from "vitest";
import type { BlockBubbleCandidate } from "../src/main/bubbleLayout/bubbleBlockAssociation";
import { processRenderedBubbleLayouts } from "../src/main/bubbleLayout/bubbleLayoutPageProcessor";
import { runBubbleLayoutPostprocess } from "../src/main/inpainting/bubbleLayoutRunner";
import {
  measureCaptionInset,
  planCaptionInset,
  printedAside,
} from "../src/main/bubbleLayout/workflowCaptionInset";
import {
  findExteriorNotes,
  measureExteriorNote,
} from "../src/main/bubbleLayout/workflowExteriorNote";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../src/shared/blockFormat";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { emptySoundEffectReview } from "../src/shared/soundEffectReview";
import { makeBlock } from "./helpers/workspacePointerFixtures";
import {
  complete,
  height,
  uprightReadings,
  width,
} from "./workflowDialogueLayout.fixture";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

const source = { x: 144, y: 130, w: 40, h: 84 };
function shout() {
  const input = uprightReadings(1),
    page = input.page,
    block = page.blocks[0];
  page.maskProvenance = "actual-mask";
  page.inpaintMaskPath = "actual.png";
  page.soundEffectReview = emptySoundEffectReview();
  block.textDisplayMode = "translation-only";
  block.lineHeight = DEFAULT_BLOCK_FORMAT_DEFAULTS.lineHeight;
  block.wordBreak = "keep-all-overflow";
  block.sourceText = "アキ様!?";
  block.translatedText = "아키 님!?";
  block.sourceFontFacePx = 19;
  block.bbox = pixelsToBbox(source, width, height);
  assert(block.workflowOrigin);
  block.workflowOrigin.geometryKey = workflowRegionKey(page, block);
  page.erasedWorkflowRegions = { [block.id]: block.workflowOrigin.geometryKey };
  complete(page);
  return { input, page, block };
}

function striped(
  spans: [number, number][] = [[127, 169]],
  color = [255, 255, 255, 255],
) {
  const pixels = Buffer.alloc(width * height * 4, Buffer.from([0, 0, 0, 255]));
  for (let row = 0; row < height; row++)
    for (const [a, b] of spans)
      pixels.fill(
        Buffer.from(color),
        (row * width + a) * 4,
        (row * width + b) * 4,
      );
  return nativeImage.createFromBitmap(pixels, { width, height });
}

function candidate(ownerCount: number, ink: number): BlockBubbleCandidate {
  return {
    bubbleDetection: {
      box: [0, 0, width, height],
      labelId: 2,
      label: "bubble",
      score: 0.96,
      mask: {
        width,
        height,
        logits: new Float32Array(width * height).fill(ink),
      },
    },
    score: 0.8,
    bubbleBox: source,
    promptBoxes: [],
    ownershipPartition: {
      gapPx: 4,
      sharedGroupId: "aside",
      scope: "full",
      clipBox: source,
      ownerBox: source,
      ownerCount,
      competingOwnerBoxes: [],
      competingBubbleBoxes: [],
    },
  };
}

function asideClaim(below = true) {
  const { page, block } = shout();
  block.sourceText = "立入先...";
  block.translatedText = "목적지...";
  block.sourceFontFacePx = 12;
  const mainBox = { x: 132, y: below ? 25 : 219, w: 50, h: 100 };
  const main = {
    ...block,
    id: "main",
    sourceText: "ねえねえ",
    translatedText: "저기 저기",
    bbox: pixelsToBbox(mainBox, width, height),
  };
  const prior = { x: 122, y: below ? 94 : 170, w: 60, h: 78 };
  const outer = candidate(2, -1);
  const {
    ownershipPartition: partition,
    bubbleDetection: { mask },
  } = outer;
  assert(partition && mask);
  for (let y = mainBox.y; y < mainBox.y + mainBox.h; y++)
    mask.logits.fill(
      5,
      y * width + mainBox.x,
      y * width + mainBox.x + mainBox.w,
    );
  const inner = {
    ...outer,
    ownershipPartition: { ...partition, ownerBox: mainBox },
  };
  const claims = new Map([
    [block, [outer]],
    [main, [inner]],
  ]);
  const bubbleLayout = makeBlock(true).bubbleLayout;
  const previous = {
    blockId: block.id,
    sharedInpaintGroupIds: ["shared-2"],
    renderBbox: pixelsToBbox(prior, width, height),
    bubbleLayout,
  };
  const patches = [
    previous,
    { blockId: main.id, renderBbox: main.bbox, bubbleLayout },
  ];
  page.blocks.push(main);
  page.blockOrder?.push(main.id);
  const find = () => findExteriorNotes(page, claims, patches, () => true);
  return { mask, page, block, mainBox, prior, previous, find };
}

function printedEdge(below: boolean, pattern = "dark") {
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const draw = (x: number, dy: number, w: number, ink = 0) => {
    const y = below ? source.y + dy : source.y + source.h - 1 - dy;
    bitmap.fill(
      Buffer.from([ink, ink, ink, pattern === "alpha" ? 128 : 255]),
      4 * (y * width + x),
      4 * (y * width + x + w),
    );
  };
  if (
    pattern === "dark" ||
    pattern === "blocked" ||
    pattern === "alpha" ||
    pattern === "faint"
  ) {
    draw(source.x, 38, 24);
    draw(source.x, 39, 16);
  } else if (pattern === "dust") draw(source.x + 6, 39, 24);
  if (pattern === "blocked") draw(source.x, 69, 3);
  if (pattern === "faint") draw(source.x, 61, 1, 238);
  return nativeImage.createFromBitmap(bitmap, { width, height });
}

describe("a short aside wrongly pulled across a balloon edge", () => {
  it("applies the display rectangle without trying to clear a saved layout that never existed", async () => {
    const { page, block, find } = asideClaim();
    const [note] = find();
    const shape = measureExteriorNote(page, note, printedEdge(true));
    assert(shape?.renderBbox);
    const result = await runBubbleLayoutPostprocess({
      page,
      blockIds: [block.id],
      signal: new AbortController().signal,
      config: {
        policy: "balanced",
        overwriteManual: false,
        naturalTextLayout: { locale: "ko" },
      },
      runner: {
        runPage: async () => ({ patches: [{ ...note.previous, ...shape }] }),
      },
    });
    expect(result.page.blocks[0].renderBbox).toEqual(shape.renderBbox);
    expect(result.page.blocks[0].bbox).toEqual(block.bbox);
    expect(result.page.blocks[0].workflowOrigin).toEqual(block.workflowOrigin);
    expect(result.page.blocks[0].bubbleLayout).toBeUndefined();
    expect(result.sharedInpaintGroupIdsByBlock?.[block.id]).toEqual([
      "shared-2",
    ]);
    expect(result.page.blocks[1]).toEqual(page.blocks[1]);
  });
  it("leaves supported or ambiguous balloon contours and absent profiles alone", () => {
    const { mask, find, previous } = asideClaim();
    const saved = mask.logits.slice();
    mask.logits.fill(5);
    expect(find()).toHaveLength(0);
    mask.logits.fill(-5);
    expect(find()).toHaveLength(0);
    mask.logits.set(saved);
    expect(find()).toHaveLength(1);
    previous.bubbleLayout = undefined;
    expect(find()).toHaveLength(0);
  });
  it.each([true, false])(
    "restores only the free end of a vertical note, below=%s",
    (below) => {
      const { page, block, find, previous } = asideClaim(below),
        before = structuredClone(page);
      const notes = find();
      expect(notes).toHaveLength(1);
      expect(notes[0].previous).toEqual({
        blockId: block.id,
        renderBbox: previous.renderBbox,
        sharedInpaintGroupIds: ["shared-2"],
      });
      expect(previous.bubbleLayout).toBeDefined();
      const invalid = printedEdge(below);
      vi.spyOn(invalid, "crop").mockReturnValueOnce(printedEdge(!below));
      expect(measureExteriorNote(page, notes[0], invalid)).toBeUndefined();
      expect(measureExteriorNote(page, notes[0], printedEdge(below))).toEqual({
        renderBboxSpace: "normalized_1000",
        renderBbox: pixelsToBbox(
          { x: 147, y: below ? 173 : 133, w: 34, h: 38 },
          width,
          height,
        ),
      });
      expect(page).toEqual(before);
      expect(block.bbox).toEqual(pixelsToBbox(source, width, height));
      for (const bad of ["blocked", "alpha", "dust", "blank", "faint"])
        expect(
          measureExteriorNote(page, notes[0], printedEdge(below, bad)),
          bad,
        ).toBeUndefined();
      block.sourceFontFacePx = 19;
      expect(
        measureExteriorNote(page, notes[0], printedEdge(below)),
      ).toBeUndefined();
      block.fontSizePx = 27;
      expect(
        measureExteriorNote(page, notes[0], printedEdge(below)),
      ).toBeUndefined();
    },
  );
  it("keeps the existing registration if another owner, manual formatting or source evidence intervenes", () => {
    const { page, block, mainBox, prior, previous, find } = asideClaim();
    for (const box of [
      { ...source, x: 211 },
      { ...source, y: 180 },
      { ...source, w: 16 },
      { ...source, h: 44 },
      { ...source, y: 104 },
    ]) {
      expect(
        printedAside(page, block, box, mainBox, prior, previous),
      ).toBeUndefined();
    }
    expect(
      printedAside(page, block, source, mainBox, source, previous),
    ).toBeUndefined();
    for (const update of [
      { italic: true },
      { sourceFontSizeConfidence: 0.55 },
      { workflowOrigin: undefined },
      { translatedText: "목적지" },
      { sourceText: "...." },
    ]) {
      expect(
        printedAside(
          page,
          { ...block, ...update },
          source,
          mainBox,
          prior,
          previous,
        ),
      ).toBeUndefined();
    }
    const [note] = find();
    assert(page.soundEffectReview);
    page.soundEffectReview.manualRegions.push({
      id: "edited",
      bbox: block.bbox,
      detectorConfidence: 1,
      createdAt: "2026-05-10T00:00:00.000Z",
    });
    expect(find()).toEqual([]);
    expect(measureExteriorNote(page, note, printedEdge(true))).toBeUndefined();
  });
});

describe("automatic asides with emphatic punctuation beside printed art", () => {
  it("keeps the selected source and translation intact and insets only the display on either side", async () => {
    const { input, page, block } = shout(),
      before = structuredClone(page);
    for (const start of [127, 159]) {
      const read = vi.fn(async () => striped([[start, start + 42]]));
      const patches = await processRenderedBubbleLayouts(
        input,
        [block.id],
        new AbortController().signal,
        async () => {
          throw Error("unexpected source read");
        },
        read,
      );
      expect(read).toHaveBeenCalledOnce();
      expect(patches).toEqual([
        {
          blockId: block.id,
          renderBboxSpace: "normalized_1000",
          renderBbox: pixelsToBbox(
            { x: start + 3, y: 148, w: 36, h: 48 },
            width,
            height,
          ),
        },
      ]);
      expect(page).toStrictEqual(before);
    }
  });

  it("requires weak contour ownership and never overrides a resolved layout", () => {
    const { page, block } = shout();
    const find = (owners: number, ink: number, resolved = false) =>
      findExteriorNotes(
        page,
        new Map([[block, [candidate(owners, ink)]]]),
        resolved ? [{ blockId: block.id, renderBbox: block.bbox }] : [],
        () => true,
      );
    for (const owners of [2, 3]) {
      expect(find(owners, 1)).toEqual([]);
      expect(find(owners, -1, true)).toEqual([]);
      const notes = find(owners, -1);
      expect(notes).toHaveLength(1);
      expect(measureExteriorNote(page, notes[0], striped())).toEqual(
        measureCaptionInset(page, block, striped()),
      );
    }
    expect(find(4, -1)).toEqual([]);
  });

  it("rejects other source shapes, unmatched endings, manual styling and changed review regions", () => {
    const { page, block } = shout();
    for (const change of [
      { sourceText: "アキ様!" },
      { sourceText: "Sir!?" },
      { translatedText: "어!?" },
      { translatedText: "우리 아빠야!?" },
      { sourceDirection: "horizontal" as const },
      { fontSizePx: 10 },
      { sourceFontSizeConfidence: 0.55 },
      { sourceFontFacePx: 12 },
      { sourceFontFacePx: 30 },
      { textBackgroundEnabled: true },
      { bbox: { ...block.bbox, x: 0 } },
      { bbox: { ...block.bbox, h: 120 } },
      { bbox: { ...block.bbox, h: 340 } },
    ]) {
      const current = { ...block, ...change };
      expect(
        planCaptionInset({ ...page, blocks: [current] }, current),
      ).toBeUndefined();
    }
    expect(
      planCaptionInset({ ...page, maskProvenance: undefined }, block),
    ).toBeUndefined();
    expect(
      planCaptionInset({ ...page, inpaintMaskPath: undefined }, block),
    ).toBeUndefined();
    page.soundEffectReview?.regionOverrides.push({
      bbox: block.bbox,
      regionId: "reserved",
      updatedAt: "now",
    });
    expect(measureCaptionInset(page, block, striped())).toBeUndefined();
  });

  it("refuses dust, duplicate or narrow strips, unsafe paper, insufficient overlap and invalid crops", () => {
    const { page, block } = shout();
    const invalid = striped();
    vi.spyOn(invalid, "crop").mockReturnValueOnce(striped());
    for (const image of [
      invalid,
      striped([[0, width]]),
      striped([[112, 155]]),
      striped([[116, 155]]),
      striped([
        [120, 158],
        [170, 210],
      ]),
      striped([[130, 151]]),
      striped([[144, 181]]),
      striped([[120, 172]]),
      striped(undefined, [227, 227, 227, 255]),
      striped(undefined, [245, 255, 255, 255]),
      striped(undefined, [255, 255, 255, 253]),
    ])
      expect(measureCaptionInset(page, block, image)).toBeUndefined();
  });

  it("rechecks a newly reserved area against the final frame on a page with no review yet", () => {
    const { page, block } = shout();
    page.soundEffectReview = undefined;
    const image = striped();
    const crop = image.crop.bind(image);
    vi.spyOn(image, "crop").mockImplementationOnce((rect) => {
      page.soundEffectReview = emptySoundEffectReview();
      page.soundEffectReview.regionOverrides.push({
        bbox: block.bbox,
        regionId: "reviewed",
        updatedAt: "now",
      });
      return crop(rect);
    });
    expect(measureCaptionInset(page, block, image)).toBeUndefined();
    expect(image.crop).toHaveBeenCalledOnce();
  });
});
