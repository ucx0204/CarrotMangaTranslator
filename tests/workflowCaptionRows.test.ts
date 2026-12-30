import { strict as assert } from "node:assert";
import { describe, expect, it, vi } from "vitest";
import {
  completeWorkflowReceipt,
  workflowStageComplete,
} from "../src/main/application/pageWorkflowReceipts";
import { fitWorkflowCaptionColumns } from "../src/main/bubbleLayout/workflowDialogueLayout";
import { layoutWorkflowCaptionColumns } from "../src/main/pageWorkflow/pageWorkflowCaptionColumns";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../src/shared/blockFormat";
import {
  bboxOverlapRatio,
  resolveEffectiveRenderBbox,
} from "../src/shared/geometry";
import { ChapterSnapshotSchema } from "../src/shared/ipcLibrarySchemas";
import {
  workflowRegionKey,
  workflowTargetBlocks,
} from "../src/shared/pageWorkflowPolicy";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import type { BBox, TranslationBlock } from "../src/shared/textTypes";
import { makeChapter } from "./fixtures/linkedWorkspace";
import {
  complete,
  uprightReadings,
  width,
  height,
  type Input,
} from "./workflowDialogueLayout.fixture";

type Page = Input["page"];
const right = { x: 115, y: 76, w: 95, h: 108 };
const left = { x: 90, y: 75, w: 33, h: 118 };
const runId = "44444444-4444-4444-8444-444444444444";

function captionPair(a: BBox = right, b: BBox = left) {
  const { page } = uprightReadings();
  for (const [index, item] of page.blocks.entries()) {
    Object.assign(item, {
      type: "nonsolid",
      bbox: pixelsToBbox(index ? b : a, width, height),
      sourceText: index ? "できなかった" : "約束を守ることは",
      translatedText: index ? "할 수 없었다" : "그 약속을 지키는 건",
      sourceDirection: index ? "vertical" : "horizontal",
      lineHeight: DEFAULT_BLOCK_FORMAT_DEFAULTS.lineHeight,
      wordBreak: "keep-all-overflow",
      textDisplayMode: "translation-only",
      fontFamily: "nanum-myeongjo",
      fontWeight: 700,
    });
    assert(item.workflowOrigin && page.erasedWorkflowRegions);
    item.workflowOrigin.geometryKey = workflowRegionKey(page, item);
    item.workflowOrigin.initialFontStyle = {
      textColor: item.textColor,
      outlineColor: item.outlineColor,
    };
    page.erasedWorkflowRegions[item.id] = item.workflowOrigin.geometryKey;
  }
  return issue(page);
}
function issue(page: Page) {
  complete(page);
  assert(page.pageWorkflow);
  page.pageWorkflow.runId = runId;
  return page;
}
function arrange(
  page: Page,
  output = page,
  ids = page.blocks.map((b) => b.id),
) {
  return fitWorkflowCaptionColumns(page, output, ids, runId);
}
function visible(page: Page) {
  const [a, b] = page.blocks.map((block) =>
    resolveEffectiveRenderBbox(block, page, block.translatedText),
  );
  return bboxOverlapRatio(a, b);
}

type Column = [BBox, string];
const columns: Column[] = [
  [{ x: 184, y: 48, w: 58, h: 162 }, "바람이 불면 다시 떠날 수 있을까"],
  [{ x: 117, y: 98, w: 55, h: 134 }, "그때와 같은 바람이 불고 있어"],
];
const remarks: Column[] = [
  [{ x: 190, y: 45, w: 38, h: 95 }, "맞잖아"],
  [{ x: 155, y: 64, w: 42, h: 102 }, "그 사람은"],
  [{ x: 119, y: 74, w: 42, h: 109 }, "단원이라고"],
];

function independent(entries: Column[] = columns) {
  const page = captionPair();
  page.blocks = entries.map(([box, text], i) => {
    const block: TranslationBlock = {
      ...structuredClone(page.blocks[1]),
      id: "caption-" + i,
      bbox: pixelsToBbox(box, width, height),
      sourceDirection: "vertical",
      sourceText: "ある日のこと。",
      translatedText: text,
      sourceFontFacePx: 21,
    };
    assert(block.workflowOrigin);
    block.workflowOrigin.geometryKey = workflowRegionKey(page, block);
    return block;
  });
  page.blockOrder = page.blocks.map((b) => b.id);
  page.erasedWorkflowRegions = Object.fromEntries(
    page.blocks.map((b) => [b.id, workflowRegionKey(page, b)]),
  );
  return issue(page);
}

describe("ellipses in one narrow printed column", () => {
  const box = { x: 52, y: 35, w: 29, h: 140 };
  function ending(change: Partial<TranslationBlock> = {}, region = box) {
    const page = independent([[region, "아니요..."]]);
    const b = page.blocks[0];
    assert(b.workflowOrigin);
    b.workflowOrigin.initialFontSize = b.fontSizePx;
    Object.assign(b, { sourceText: "いいえ...", ...change });
    return issue(page);
  }

  it.each(["아니요...", "이름…", "그 아이..."])(
    "preserves ink scope, punctuation and spacing for %s",
    (translatedText) => {
      const page = ending({ translatedText }),
        before = structuredClone(page);
      const result = arrange(page);
      expect(result.blocks).toEqual([
        { ...before.blocks[0], renderDirection: "vertical", autoFitText: true },
      ]);
      expect(result.erasedWorkflowRegions).toEqual(
        before.erasedWorkflowRegions,
      );
      expect(workflowRegionKey(result, result.blocks[0])).toEqual(
        workflowRegionKey(before, before.blocks[0]),
      );
      expect(page).toEqual(before);
      expect(arrange(result)).toBe(result);
    },
  );

  it("keeps a small ending in its printed strip if the minimum horizontal width spills over the art", () => {
    const reading = { sourceText: "だけど...", sourceFontFacePx: 10.5 };
    const strip = { ...box, w: 27, h: 63 };
    const page = ending(reading, strip);
    const [original] = page.blocks;
    expect(
      resolveEffectiveRenderBbox(original, page, original.translatedText).w,
    ).toBeGreaterThan(original.bbox.w * 1.5);
    const result = arrange(page);
    const [fitted] = result.blocks;
    expect(fitted).toEqual({
      ...original,
      renderDirection: "vertical",
      autoFitText: true,
    });
    expect(
      resolveEffectiveRenderBbox(fitted, result, fitted.translatedText),
    ).toEqual(original.bbox);
    expect(arrange(result)).toBe(result);

    for (const size of [{ w: 34, h: 81 }, { h: 50 }, { w: 17, h: 56 }]) {
      const unchanged = ending(reading, { ...strip, ...size });
      expect(arrange(unchanged)).toBe(unchanged);
    }
  });

  it("uses a confirmed outline above a clipped column without moving the erase or OCR rectangle", () => {
    const box = { x: 127, y: 100, w: 44, h: 139 };
    const raw = ending(
      {
        sourceText: "しゅん...",
        translatedText: "시무룩...",
        sourceFontFacePx: 39,
      },
      box,
    );
    const source = issue({
      ...raw,
      maskProvenance: "actual-mask",
      inpaintMaskPath: "mask.png",
    });
    const original = structuredClone(source);
    const block = source.blocks[0];
    const outline = { x: 120, y: 55, w: 56, h: 184 };
    const apply = (page: Page, rect = outline) =>
      fitWorkflowCaptionColumns(
        page,
        page,
        [block.id],
        runId,
        new Map([[block.id, rect]]),
      );
    expect(arrange(source)).toBe(source);
    const result = apply(source);
    expect(result.blocks[0]).toEqual({
      ...original.blocks[0],
      renderDirection: "vertical",
      renderBbox: pixelsToBbox({ x: 127, y: 59, w: 44, h: 160 }, width, height),
      renderBboxSpace: "normalized_1000",
      autoFitText: true,
    });
    expect(result.erasedWorkflowRegions).toEqual(
      original.erasedWorkflowRegions,
    );
    expect(workflowRegionKey(result, result.blocks[0])).toBe(
      workflowRegionKey(source, block),
    );
    expect(source).toEqual(original);
    expect(apply(result)).toBe(result);
    for (const rect of [
      box,
      { ...outline, w: 7 },
      { ...outline, y: -1 },
      { ...outline, y: 75, h: 164 },
    ])
      expect(apply(source, rect)).toBe(source);
    const unproven = issue({ ...source, inpaintMaskPath: undefined });
    expect(apply(unproven)).toBe(unproven);
    const adjacent = structuredClone(source);
    adjacent.blocks.push({
      ...block,
      id: "effect",
      textRole: "sound",
      bbox: pixelsToBbox({ x: 121, y: 56, w: 50, h: 18 }, width, height),
    });
    expect(apply(issue(adjacent))).toBe(adjacent);
  });

  it.each(["윽...", "헉…"])(
    "keeps %s in a tall one-glyph strip inside the artwork",
    (translatedText) => {
      const change = {
        translatedText,
        sourceText: "うう…",
        sourceFontFacePx: 39,
      };
      const area = { ...box, w: 44, h: 139 };
      const page = ending(change, area);
      const output = arrange(page);
      expect(output.blocks[0]).toEqual({
        ...page.blocks[0],
        renderDirection: "vertical",
        autoFitText: true,
      });
      expect(output.erasedWorkflowRegions).toEqual(page.erasedWorkflowRegions);
      expect(arrange(output)).toBe(output);
      for (const preserve of [
        ending(change, { ...area, w: 54 }),
        ending(change, { ...area, h: 119 }),
        ending({ ...change, textRole: "sound" }, area),
        ending({ ...change, fontSizeIntent: "manual" }, area),
      ])
        expect(arrange(preserve)).toBe(preserve);
    },
  );

  it("leaves isolated sounds, unpaired marks, wide or edited readings intact", () => {
    for (const change of [
      { translatedText: "톡..." },
      { translatedText: "정말..?" },
      { translatedText: "다음에\n보자..." },
      { sourceText: "いいえ!" },
      { sourceDirection: "horizontal" },
      { textRole: "sound" },
      { fontSizePx: 47 },
      { lineHeight: 1.37 },
      { letterSpacing: 0.04 },
      { fontSizeIntent: "manual" },
      { sourceFontSizeConfidence: 0.4 },
    ] satisfies Partial<TranslationBlock>[]) {
      const page = ending(change);
      expect(arrange(page), JSON.stringify(change)).toBe(page);
    }
    for (const size of [{ w: 16 }, { w: 45 }, { h: 76 }]) {
      const page = ending({}, { ...box, ...size });
      expect(arrange(page)).toBe(page);
    }
    const page = ending();
    const edited = structuredClone(page);
    edited.blocks[0].translatedText = "바꿨어...";
    expect(arrange(page, edited)).toBe(edited);
    page.blocks.push({ ...page.blocks[0], id: "other", textRole: "sound" });
    issue(page);
    expect(arrange(page)).toBe(page);
  });
});

function mixedCaptions(mirror = false) {
  const columns: Column[] = [
    [{ x: 155, y: 55, w: 80, h: 168 }, "모두가 그 사실을 이미 알고 있겠지"],
    [{ x: 30, y: 119, w: 120, h: 142 }, "바람은 벌써 그쳤으니까"],
  ];
  if (mirror) {
    for (const [box] of columns) box.x = width - box.x - box.w;
    columns.reverse();
  }
  const page = independent(columns);
  page.blocks[mirror ? 0 : 1].sourceDirection = "horizontal";
  return issue(page);
}

describe("independent unboxed vertical captions", () => {
  it("keeps useful expansion and separates only colliding readings without decoding", async () => {
    const page = independent();
    const prior = structuredClone(page);
    assert(page.pageWorkflow?.stages);
    const plan = createPageWorkflowPlan(page.pageWorkflow.stages);
    const decodeImage = vi.fn(async () => Buffer.of(0));
    const output = await layoutWorkflowCaptionColumns(
      { runId, plan, signal: new AbortController().signal, decodeImage },
      page,
      structuredClone(page),
      page.blocks.map((b) => b.id),
    );
    const [a, b] = output.blocks;
    assert(a.renderBbox && b.renderBbox);
    expect(visible(page)).toBeGreaterThan(0.05);
    expect(visible(output)).toBe(0);
    expect(a.renderBbox.w).toBeGreaterThan(a.bbox.w);
    expect(b.renderBbox.w).toBeGreaterThan(b.bbox.w);
    expect(
      ((a.renderBbox.x - b.renderBbox.x - b.renderBbox.w) * width) / 1000,
    ).toBeCloseTo(5);
    for (const [index, block] of output.blocks.entries()) {
      const old = page.blocks[index];
      const box = resolveEffectiveRenderBbox(old, page, old.translatedText);
      const target = block.renderBbox;
      assert(target);
      expect(target.x).toBeGreaterThanOrEqual(box.x);
      expect(target.x + target.w).toBeLessThanOrEqual(box.x + box.w + 1e-8);
      expect(target.y).toBeCloseTo(old.bbox.y);
      expect(target.h).toBeCloseTo(old.bbox.h);
      expect(block).toEqual({
        ...old,
        renderBbox: target,
        renderBboxSpace: "normalized_1000",
      });
    }
    expect(page).toEqual(prior);
    expect(decodeImage).not.toHaveBeenCalled();
    const saved = completeWorkflowReceipt(
      page.pageWorkflow,
      page,
      output,
      "layout",
    );
    const loaded = ChapterSnapshotSchema.parse({
      ...makeChapter(),
      pages: [saved],
    }).pages[0];
    assert(loaded.pageWorkflow);
    expect(workflowStageComplete(loaded.pageWorkflow, loaded, "layout")).toBe(
      true,
    );
    expect(workflowTargetBlocks(loaded, "erase", plan)).toEqual([]);
    expect(arrange(loaded)).toBe(loaded);
  });
  it("applies both limits to the middle of staggered handwritten remarks", () => {
    const page = independent(remarks);
    page.blocks.reverse();
    issue(page);
    const [a, b, c] = arrange(page).blocks.map((block) => block.renderBbox);
    assert(a && b && c);
    expect(a.x + a.w).toBeLessThan(b.x);
    expect(b.x + b.w).toBeLessThan(c.x);
    expect((c.w * width) / 1000).toBeCloseTo(1.25 * 21);
    expect((b.w * width) / 1000).toBeCloseTo(1.25 * 21);
  });
  it.each([false, true])(
    "retains the gap when only one column expands into a wider neighbour (mirror %s)",
    (mirror) => {
      const page = mixedCaptions(mirror);
      const before = structuredClone(page);
      const output = arrange(page);
      const moving = mirror ? 1 : 0;
      const fixed = 1 - moving;
      const prior = page.blocks[moving];
      const expanded = resolveEffectiveRenderBbox(
        prior,
        page,
        prior.translatedText,
      );
      const box = output.blocks[moving].renderBbox;
      assert(box);
      expect(visible(page)).toBeGreaterThan(0);
      expect(visible(page)).toBeLessThan(0.05);
      expect(visible(output)).toBe(0);
      expect(output.blocks[fixed]).toBe(page.blocks[fixed]);
      expect(output.blocks[moving]).toEqual({
        ...prior,
        renderBbox: box,
        renderBboxSpace: "normalized_1000",
      });
      expect(box.x).toBeCloseTo(mirror ? expanded.x : prior.bbox.x);
      const end = mirror ? prior.bbox : expanded;
      expect(box.x + box.w).toBeCloseTo(end.x + end.w);
      expect(box.w).toBeGreaterThan(prior.bbox.w);
      expect(page).toEqual(before);
    },
  );
  it("keeps overlapping margins, edited neighbours, and partially targeted captions", () => {
    const margins = independent([
      [{ x: 155, y: 55, w: 80, h: 168 }, "모두가 그 사실을 이미 알고 있겠지"],
      [{ x: 65, y: 119, w: 80, h: 142 }, "저기에서 다시 기다리겠다는 거였어"],
    ]);
    expect(visible(margins)).toBeGreaterThan(0);
    expect(arrange(margins)).toBe(margins);
    const page = mixedCaptions();
    const edited = structuredClone(page);
    edited.blocks[1].translatedText = "편집된 주석";
    expect(arrange(page, edited)).toBe(edited);
    expect(arrange(page, page, [page.blocks[0].id])).toBe(page);
    page.blocks[0].sourceDirection = "horizontal";
    issue(page);
    expect(arrange(page)).toBe(page);
  });
  it("keeps unrelated expanded columns and rejects unresolvable cuts as a unit", () => {
    for (const page of [
      independent([columns[0], [{ ...columns[1][0], x: 59 }, columns[1][1]]]),
      independent([columns[0], [{ ...columns[1][0], y: 155 }, columns[1][1]]]),
      independent([remarks[0], remarks[1], remarks[1]]),
      independent([[columns[0][0], "너무 긴 원문".repeat(20)], columns[1]]),
      independent([
        [{ x: 145, y: 107, w: 10, h: 24 }, "첫째다"],
        [{ x: 134, y: 107, w: 10, h: 24 }, "둘째다"],
      ]),
    ])
      expect(arrange(page)).toBe(page);
    const page = independent();
    page.blockOrder?.reverse();
    issue(page);
    expect(arrange(page)).toBe(page);
  });
  it("keeps explicit breaks, untargeted neighbours and edits made after detection", () => {
    const page = independent(remarks);
    const changed = structuredClone(page);
    changed.blocks[1].translatedText = "편집한 문구";
    expect(arrange(page, changed)).toBe(changed);
    expect(
      arrange(
        page,
        page,
        page.blocks.slice(1).map((b) => b.id),
      ),
    ).toBe(page);
    for (const change of [
      { translatedText: "한\n글" },
      { fontSizeIntent: "manual" },
      { letterSpacing: 0.1 },
    ]) {
      const edited = independent();
      Object.assign(edited.blocks[0], change);
      issue(edited);
      expect(arrange(edited)).toBe(edited);
    }
  });
});

describe("continuous unboxed Japanese captions", () => {
  it("keeps the reading order, masks and text, then reopens with valid receipts", async () => {
    const page = captionPair();
    assert(page.pageWorkflow?.stages);
    const before = structuredClone(page),
      plan = createPageWorkflowPlan(page.pageWorkflow.stages);
    const decodeImage = vi.fn(async () => Buffer.of(0));
    const output = await layoutWorkflowCaptionColumns(
      { runId, plan, signal: new AbortController().signal, decodeImage },
      page,
      structuredClone(page),
      workflowTargetBlocks(page, "layout", plan).map((b) => b.id),
    );
    expect(decodeImage).not.toHaveBeenCalled();
    expect(visible(page)).toBeGreaterThan(0.2);
    expect(visible(output)).toBe(0);
    const [upper, lower] = output.blocks.map((b) => b.renderBbox);
    assert(upper && lower);
    expect(upper.y + upper.h).toBeLessThan(lower.y);
    expect(upper.h).toBeGreaterThan(lower.h);
    expect(upper.x).toBeCloseTo((1000 * left.x) / width);
    expect(lower.x + lower.w).toBeCloseTo((1000 * (right.x + right.w)) / width);
    expect(upper.y).toBeCloseTo((1000 * right.y) / height);
    expect(lower.y + lower.h).toBeCloseTo(
      (1000 * (right.y + right.h)) / height,
    );
    expect(output).toEqual({
      ...page,
      blocks: page.blocks.map((b, i) => ({
        ...b,
        renderBbox: i ? lower : upper,
        renderBboxSpace: "normalized_1000",
      })),
    });
    expect(page).toEqual(before);
    const result = completeWorkflowReceipt(
      page.pageWorkflow,
      page,
      output,
      "layout",
    );
    const saved = JSON.parse(
      JSON.stringify({ ...makeChapter(), pages: [result] }),
    ) as unknown;
    const loaded = ChapterSnapshotSchema.parse(saved).pages[0];
    assert(loaded.pageWorkflow);
    for (const stage of page.pageWorkflow.stages)
      expect(workflowStageComplete(loaded.pageWorkflow, loaded, stage)).toBe(
        true,
      );
    expect(workflowTargetBlocks(loaded, "erase", plan)).toEqual([]);
    expect(arrange(loaded)).toBe(loaded);
    loaded.blocks[0].translatedText = "다시 번역한 대사";
    expect(
      workflowStageComplete(loaded.pageWorkflow, loaded, "translate"),
    ).toBe(false);
    expect(workflowStageComplete(loaded.pageWorkflow, loaded, "layout")).toBe(
      false,
    );
    expect(workflowTargetBlocks(loaded, "erase", plan)).toEqual([]);
    expect(arrange(loaded)).toBe(loaded);
  });
  it("keeps physical and explicit reading order even with unrelated entries", () => {
    const page = captionPair(
      { x: 123, y: 78, w: 90, h: 119 },
      { x: 61, y: 76, w: 88, h: 114 },
    );
    delete page.blocks[0].outlineWidthScale;
    const other = {
      ...page.blocks[1],
      id: "other",
      bbox: { x: 800, y: 710, w: 100, h: 120 },
      textRole: "sound" as const,
    };
    page.blocks.reverse();
    page.blocks.push(other);
    assert(page.blockOrder);
    page.blockOrder.splice(1, 0, other.id);
    issue(page);
    const [below, above, kept] = arrange(page).blocks;
    assert(above.renderBbox && below.renderBbox);
    expect(above.renderBbox.y).toBeLessThan(below.renderBbox.y);
    expect(kept).toBe(other);
    page.blockOrder.reverse();
    issue(page);
    expect(arrange(page)).toBe(page);
  });
  it("leaves bodies, styles and explicit breaks outside automatic placement", () => {
    const changes: Partial<TranslationBlock>[] = [
      { translatedText: "다른\n문구" },
      { translatedText: "끝." },
      { translatedText: "음" },
      { sourceText: "Text" },
      { sourceText: "おしまい。" },
      { textRole: "sound" },
      { textDisplayMode: undefined },
      { bubbleLayoutPaddingRatio: 0.05 },
      { lineHeight: 1.7 },
      { wordBreak: undefined },
      { wordBreak: "keep-all" },
      { letterSpacing: 0.02 },
      { fontWidthScale: 0.9 },
      { italic: true },
      { fontSizeIntent: "manual" },
      { layoutIntentSuppressed: true },
      { renderBbox: { x: 0, y: 100, w: 100, h: 50 } },
      { textBackgroundEnabled: true },
      { outlineWidthPx: 3 },
      { outlineWidthScale: 0.7 },
      { outerOutlineWidthPx: 2 },
      { sourceFontSizeConfidence: 0.4 },
      { sourceFontFacePx: undefined },
    ];
    for (const change of changes) {
      const page = captionPair();
      Object.assign(page.blocks[0], change);
      issue(page);
      expect(arrange(page), JSON.stringify(change)).toBe(page);
    }
  });
  it("rejects stale stages and mismatched or incomplete output", () => {
    const page = captionPair(),
      output = structuredClone(page);
    assert(output.blockOrder && output.erasedWorkflowRegions);
    expect(arrange(page, output, [output.blocks[0].id])).toBe(output);
    for (const change of [
      { imagePath: "other" },
      { inpaintedImagePath: "other" },
      { blockOrder: undefined },
      { blockOrder: [...output.blockOrder].reverse() },
    ]) {
      const edited = { ...output, ...change };
      expect(arrange(page, edited)).toBe(edited);
    }
    output.blocks[0].translatedText = "다른 번역문";
    expect(arrange(page, output)).toBe(output);
    page.blocks[0].translatedText = "새로 편집한 내용";
    expect(arrange(page)).toBe(page);
    for (const order of [[], [page.blocks[0].id]]) {
      page.blockOrder = order;
      issue(page);
      expect(arrange(page)).toBe(page);
    }
  });
  it("never crosses a gap, an unrelated neighbour, a strong overlap or a short shared band", () => {
    for (const b of [
      { ...left, x: 70 },
      { ...left, x: 107 },
      { ...left, y: 103 },
      { ...left, h: 52 },
      { ...left, x: 85, w: 31 },
    ]) {
      const page = captionPair(right, b);
      expect(arrange(page)).toBe(page);
    }
    for (const b of [
      { bbox: left },
      { bbox: { ...left, x: 8 }, renderBbox: left },
    ]) {
      const page = captionPair();
      page.blocks.push({
        ...page.blocks[1],
        id: "other",
        textRole: "sound",
        bbox: pixelsToBbox(b.bbox, width, height),
        renderBbox: b.renderBbox && pixelsToBbox(b.renderBbox, width, height),
      });
      page.blockOrder?.push("other");
      issue(page);
      expect(arrange(page)).toBe(page);
    }
    for (const index of [0, 1]) {
      const page = captionPair();
      page.blocks[index].translatedText = "표시할 공간이 부족한 "
        .repeat(18)
        .trim();
      issue(page);
      expect(arrange(page)).toBe(page);
    }
  });
});
