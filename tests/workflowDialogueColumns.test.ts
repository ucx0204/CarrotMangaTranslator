import { strict as assert } from "node:assert";
import { describe, expect, it } from "vitest";
import { bboxOverlapRatio } from "../src/shared/geometry";
import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../src/shared/blockFormat";
import type { TranslationBlock } from "../src/shared/textTypes";
import { fitWorkflowCaptionColumns } from "../src/main/bubbleLayout/workflowDialogueLayout";
import {
  processDetectedBubbleLayouts,
  processRenderedBubbleLayouts,
} from "../src/main/bubbleLayout/bubbleLayoutPageProcessor";
import {
  complete,
  compactClaims,
  marginTitle,
  stackedAside,
  type Input,
} from "./workflowDialogueLayout.fixture";

const render = (o: Input, ids = o.page.blocks.map((b) => b.id)) =>
  processRenderedBubbleLayouts(
    o,
    ids,
    new AbortController().signal,
    async () => {
      throw Error("unexpected original read");
    },
  );

describe("stacked dialogue next to an independent voice", () => {
  it.each([false, true])(
    "keeps the neighbouring voice and source masks intact, mirrored=%s",
    async (mirror) => {
      const input = stackedAside(mirror),
        before = structuredClone(input.page);
      const raw = processDetectedBubbleLayouts(input);
      const [kept, main, aside] = await render(input);
      expect(kept).toEqual(raw[0]);
      assert(
        kept.renderBbox &&
          main.renderBbox &&
          aside.renderBbox &&
          raw[2].renderBbox,
      );
      expect(main.bubbleLayout?.modelId).toContain("dialogue-rows");
      expect(main.renderBbox.y + main.renderBbox.h).toBeLessThan(
        aside.renderBbox.y,
      );
      expect(aside.renderBbox.h).toBeGreaterThan(raw[2].renderBbox.h * 1.2);
      expect(bboxOverlapRatio(kept.renderBbox, main.renderBbox)).toBe(0);
      expect(bboxOverlapRatio(kept.renderBbox, aside.renderBbox)).toBe(0);
      const erase = {
        ...input,
        sourceEraseMask: true,
        sharedOwnershipGapPx: 0,
      };
      expect(await render(erase)).toEqual(processDetectedBubbleLayouts(erase));
      expect(input.page).toEqual(before);
    },
  );
  it("requires all owners in a fresh run, including the neighbour outside the new rows", async () => {
    const input = compactClaims(stackedAside),
      { page } = input;
    const old = processDetectedBubbleLayouts(input);
    expect((await render(input))[2].bubbleLayout?.modelId).toContain(
      "dialogue-rows",
    );
    assert(page.blockOrder);
    for (const skip of page.blockOrder)
      expect(
        await render(
          input,
          page.blockOrder.filter((id) => id !== skip),
        ),
      ).toEqual(old);
    const detection = page.pageWorkflow?.steps.detect;
    assert(detection);
    detection.inputKey = detection.outputKey;
    expect(await render(input)).toEqual(old);
    for (const change of [
      { fontSizeIntent: "manual" as const },
      { sourceFontSizeConfidence: 0.2 },
    ]) {
      const changed = compactClaims(stackedAside);
      Object.assign(changed.page.blocks[0], change);
      complete(changed.page);
      expect(await render(changed)).toEqual(
        processDetectedBubbleLayouts(changed),
      );
    }
  });
  it("preserves initial ownership for a brief aside", async () => {
    const input = stackedAside();
    input.page.blocks[2].translatedText = "그래!";
    complete(input.page);
    expect(await render(input)).toEqual(processDetectedBubbleLayouts(input));
  });
});

function arrange({ page }: Input) {
  return fitWorkflowCaptionColumns(
    page,
    page,
    page.blocks.map((b) => b.id),
    "first",
  );
}
describe("an isolated exterior printed column", () => {
  it("fits the same editorial mark after a measured re-detection only", () => {
    const input = marginTitle(),
      { page } = input;
    const block = page.blocks[0];
    assert(block.workflowOrigin);
    block.sourceText = "◆さあ、最後まで戦おう！";
    block.translatedText = "◆마지막까지 싸워 보자!";
    block.workflowOrigin.printEvidence = "margin";
    complete(page);
    const step = page.pageWorkflow?.steps.detect;
    assert(step);
    step.inputKey = "old-blocks";
    expect(arrange(input).blocks[0].renderDirection).toBe("vertical");
    step.inputKey = step.outputKey;
    expect(arrange(input)).toBe(page);
    step.inputKey = "old-blocks";
    delete block.workflowOrigin.printEvidence;
    expect(arrange(input)).toBe(page);
  });
  it("leaves an ordinary unmarked margin unchanged when rebuilding an edited page", () => {
    const input = marginTitle(),
      { page } = input;
    complete(page);
    expect(arrange(input).blocks[0].renderDirection).toBe("vertical");
    const step = page.pageWorkflow?.steps.detect;
    assert(step);
    step.inputKey = "previous-blocks";
    expect(arrange(input)).toBe(page);
  });
  it.each([8, 301])(
    "keeps the original caption as one upright reading at x=%i",
    (x) => {
      const input = marginTitle({ x });
      const original = structuredClone(input.page);
      const result = arrange(input);
      expect(result.blocks).toEqual(
        original.blocks.map((b) => ({
          ...b,
          renderDirection: "vertical",
          autoFitText: true,
        })),
      );
      expect(result.erasedWorkflowRegions).toEqual(
        original.erasedWorkflowRegions,
      );
      expect(input.page).toEqual(original);
      expect(
        fitWorkflowCaptionColumns(input.page, input.page, [], "first"),
      ).toBe(input.page);
    },
  );
  it("does not infer direction from a short, wide, or central source", () => {
    for (const change of [{ w: 54 }, { h: 158 }, { x: 124 }]) {
      const o = marginTitle(change);
      expect(arrange(o)).toBe(o.page);
    }
  });
  it("respects custom placement, direction, size, and insufficient evidence", () => {
    for (const change of [
      { fontSizeIntent: "manual" },
      { layoutIntentSuppressed: true },
      { layoutIntent: "horizontal" },
      { letterSpacing: 0.1 },
      { sourceFontSizeConfidence: 0.2 },
      { translatedText: "그렇지!" },
      { textRole: "sound" },
    ]) {
      const input = marginTitle();
      Object.assign(input.page.blocks[0], change);
      complete(input.page);
      expect(arrange(input)).toBe(input.page);
    }
    const input = marginTitle();
    input.page.blocks[0].translatedText += "새 문구";
    expect(arrange(input)).toBe(input.page);
  });
});

describe("upright captions across separate panels", () => {
  function row(change: Partial<TranslationBlock> = {}) {
    const input = marginTitle();
    const { page } = input;
    page.blocks = [8, 108, 202, 302].map((x, i) => {
      const [block] = marginTitle({ x, w: 28, h: i === 1 ? 210 : 260 }).page
        .blocks;
      block.id = "strip-" + i;
      block.translatedText = "이 길을 따라 걷고 싶어!";
      block.fontFamily = "nanum-barun-gothic";
      block.lineHeight = DEFAULT_BLOCK_FORMAT_DEFAULTS.lineHeight;
      block.textDisplayMode = "translation-only";
      if (i === 1) {
        assert(block.workflowOrigin);
        delete block.workflowOrigin.sizeApplied;
        delete block.sourceFontSizeMethod;
        delete block.fontSizeIntent;
        delete block.sourceFontSizeConfidence;
        delete block.sourceFontFacePx;
        block.autoFitText = true;
        Object.assign(block, change);
      }
      return block;
    });
    page.blockOrder = page.blocks.map((b) => b.id);
    page.erasedWorkflowRegions = Object.fromEntries(
      page.blocks.map((b) => {
        assert(b.workflowOrigin);
        return [b.id, b.workflowOrigin.geometryKey];
      }),
    );
    complete(page);
    return input;
  }

  it("only aligns the direction of a shaded, unmeasured strip between measured peers", () => {
    const input = row();
    const before = structuredClone(input.page);
    const actual = arrange(input);
    expect(actual.blocks).toEqual(
      before.blocks.map((b) => ({
        ...b,
        renderDirection: "vertical",
        autoFitText: true,
      })),
    );
    expect(actual.erasedWorkflowRegions).toEqual(before.erasedWorkflowRegions);
    expect(input.page).toEqual(before);
    const ids = before.blocks.map((b) => b.id);
    const subset = (targets: string[]) =>
      fitWorkflowCaptionColumns(input.page, input.page, targets, "first")
        .blocks;
    expect(subset(ids.slice(0, 3)).slice(1)).toEqual(before.blocks.slice(1));
    expect(subset(ids.filter((_, i) => i !== 1))[1]).toEqual(before.blocks[1]);
  });

  it("keeps the centre horizontal after an edit or a change of source", () => {
    const { page } = row();
    for (const version of [
      { imagePath: "other.png" },
      { inpaintedImagePath: "new.png" },
      { blockOrder: [...(page.blockOrder ?? [])].reverse() },
    ]) {
      const result = fitWorkflowCaptionColumns(
        page,
        { ...page, ...version },
        page.blocks.map((b) => b.id),
        "first",
      );
      expect(result.blocks.slice(1, 3)).toEqual(page.blocks.slice(1, 3));
    }
    const edited = structuredClone(page);
    edited.blocks[1].translatedText = "나도 이 길을 걸어 볼까?";
    const result = fitWorkflowCaptionColumns(
      page,
      edited,
      page.blocks.map((b) => b.id),
      "first",
    );
    expect(result.blocks[1]).toEqual(edited.blocks[1]);
  });

  it("rejects independent short remarks, mismatched type, and manual settings", () => {
    for (const change of [
      { translatedText: "사실이야?" },
      { translatedText: "세로로 쓰기에 너무 긴 글이 여기까지 이어지면 안 돼" },
      { sourceDirection: "horizontal" },
      { autoFitText: false },
      { textRole: "sound" },
      { fontFamily: "nanum-myeongjo" },
      { fontSizePx: 22 },
      { fontSizeIntent: "manual" },
      { lineHeight: 1.35 },
      { layoutIntent: "horizontal" },
      { letterSpacing: 0.1 },
      { fontWidthScale: 0.9 },
      { layoutIntentSuppressed: true },
    ] satisfies Partial<TranslationBlock>[]) {
      const input = row(change);
      expect(arrange(input).blocks[1], JSON.stringify(change)).toEqual(
        input.page.blocks[1],
      );
    }
  });

  it("keeps an expressive short outer caption from expanding over the panel", () => {
    const input = row();
    const first = input.page.blocks[0];
    first.translatedText = "어... 사라져 버렸어!?";
    complete(input.page);
    const result = arrange(input);
    expect(result.blocks[0].renderDirection).toBe("vertical");
    // The newly placed caption cannot in turn request a change in its neighbours.
    expect(result.blocks.slice(1, 3)).toEqual(input.page.blocks.slice(1, 3));
  });
});
