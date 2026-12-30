import { strict as assert } from "node:assert";
import { nativeImage } from "electron";
import { describe, expect, it, vi } from "vitest";
import {
  processDetectedBubbleLayouts,
  processRenderedBubbleLayouts,
} from "../src/main/bubbleLayout/bubbleLayoutPageProcessor";
import { planCaptionEnding } from "../src/main/bubbleLayout/workflowCaptionRows";
import { findExteriorNotes } from "../src/main/bubbleLayout/workflowExteriorNote";
import { runBubbleLayoutPostprocess } from "../src/main/inpainting/bubbleLayoutRunner";
import { DEFAULT_BLOCK_FORMAT_DEFAULTS } from "../src/shared/blockFormat";
import { resolveEffectiveRenderBbox } from "../src/shared/geometry";
import { emptySoundEffectReview } from "../src/shared/soundEffectReview";
import {
  complete,
  height,
  uprightReadings,
  width,
  type Input,
} from "./workflowDialogueLayout.fixture";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

function column(count = 1) {
  const input = uprightReadings(count, 132);
  const { page } = input;
  page.maskProvenance = "actual-mask";
  page.inpaintMaskPath = "actual-mask.png";
  page.soundEffectReview = emptySoundEffectReview();
  for (const [i, b] of page.blocks.entries()) {
    b.lineHeight = DEFAULT_BLOCK_FORMAT_DEFAULTS.lineHeight;
    b.textDisplayMode = "translation-only";
    b.wordBreak = "keep-all-overflow";
    b.sourceText = i ? "涙が......" : "夜明けに...?";
    b.translatedText = i ? "눈물이......" : "새벽에...?";
    b.sourceFontFacePx = 14;
  }
  complete(page);
  return input;
}

function paper(tone = 255, mark?: number[]) {
  const pixels = Buffer.alloc(
    width * height * 4,
    Buffer.from([tone, tone, tone, 255]),
  );
  if (mark) pixels.set(mark, (50 * width + 251) * 4);
  return nativeImage.createFromBitmap(pixels, { width, height });
}

const run = (
  input: Input,
  read: () => Promise<Electron.NativeImage>,
  targets?: string[],
) =>
  processRenderedBubbleLayouts(
    input,
    targets,
    new AbortController().signal,
    async () => {
      throw Error("unexpected extra original read");
    },
    read,
  );

describe("punctuated Korean captions on plain paper", () => {
  it.each([0, 255])(
    "reuses one measured background (%i) and changes only the horizontal display frame",
    async (tone) => {
      const o = column(2),
        { page } = o,
        before = structuredClone(page);
      const read = vi.fn(async () => paper(tone));
      const output = await runBubbleLayoutPostprocess({
        page,
        signal: new AbortController().signal,
        config: { policy: "balanced", overwriteManual: false },
        runner: {
          runPage: async (request) => ({
            patches: await run({ ...o, page: request.page }, read),
          }),
        },
      });
      expect(read).toHaveBeenCalledOnce();
      expect(page).toEqual(before);
      for (const [i, b] of output.page.blocks.entries()) {
        const prev = page.blocks[i],
          old = resolveEffectiveRenderBbox(prev, page, prev.translatedText);
        const { renderBbox: box, renderBboxSpace, ...rest } = b;
        assert(box);
        expect(renderBboxSpace).toBe("normalized_1000");
        expect(box.x + box.w / 2).toBeCloseTo(old.x + old.w / 2);
        expect(box.w).toBeGreaterThan(old.w);
        expect(box.y).toBeCloseTo(old.y);
        expect(box.h).toBeCloseTo(old.h);
        expect(rest).toEqual(prev);
      }
      expect(output.page.erasedWorkflowRegions).toEqual(
        before.erasedWorkflowRegions,
      );
    },
  );
  it("requires every sampled pixel, including the guard band, to be neutral, near-solid and opaque", async () => {
    const input = column(),
      raw = processDetectedBubbleLayouts(input);
    const invalid = paper();
    vi.spyOn(invalid, "crop").mockReturnValueOnce(paper());
    for (const image of [
      paper(238),
      paper(16, [17, 17, 17, 255]),
      paper(255, [245, 255, 255, 255]),
      paper(255, [255, 255, 255, 254]),
      invalid,
    ])
      expect(await run(input, async () => image)).toEqual(raw);
    const note = planCaptionEnding(input.page, input.page.blocks[0]);
    assert(note);
    const pixels = paper().toBitmap();
    pixels[(note.sample.y * width + note.sample.x) * 4] = 0;
    expect(
      await run(input, async () =>
        nativeImage.createFromBitmap(pixels, { width, height }),
      ),
    ).toEqual(raw);
  });
  it("preserves manually placed text, unread sources, non-targets and review regions, even if moved during decoding", async () => {
    const o = column(),
      b = o.page.blocks[0],
      bbox = b.bbox;
    const blocked = vi.fn(async () => paper());
    const original = processDetectedBubbleLayouts(o);
    expect(await run(o, blocked, [])).toEqual(original);
    const region = {
      id: "manual",
      detectorConfidence: 1 as const,
      bbox,
      createdAt: "now",
    };
    expect(
      await run(o, async () => {
        o.page.soundEffectReview?.manualRegions.push(region);
        return paper();
      }),
    ).toEqual(original);
    for (const change of [
      (i: Input) => {
        i.page.inpaintMaskPath = undefined;
      },
      (i: Input) => {
        i.page.maskProvenance = undefined;
      },
      (i: Input) => {
        i.page.soundEffectReview?.manualRegions.push(region);
      },
      (i: Input) => {
        i.page.soundEffectReview?.regions.push(region);
      },
      (i: Input) => {
        i.page.soundEffectReview?.regionOverrides.push({
          regionId: "id",
          bbox,
          updatedAt: "now",
        });
      },
      (i: Input) => {
        i.page.blocks[0].renderBbox = bbox;
      },
      (i: Input) => {
        i.page.blocks[0].letterSpacing = 0.1;
      },
      (i: Input) => {
        i.page.blocks[0].fontSizePx = 17;
      },
      (i: Input) => {
        i.page.blocks[0].translatedText = "우리\n새벽에...?";
      },
      (i: Input) => {
        i.page.blocks[0].sourceText = "夜明けに…";
      },
      (i: Input) => {
        i.page.blocks[0].sourceText = "夜明けに";
      },
      (i: Input) => {
        i.page.blocks[0].sourceFontSizeConfidence = 0.55;
      },
      (i: Input) => {
        i.page.blocks[0].sourceDirection = "horizontal";
      },
      (i: Input) => {
        i.page.blocks[0].sourceFontFacePx = 9;
      },
      (i: Input) => {
        i.page.blocks[0].translatedText = "가".repeat(126) + "...?";
      },
      (i: Input) => {
        i.page.blocks[0].wordBreak = "break-all";
      },
    ]) {
      const input = column();
      change(input);
      complete(input.page);
      expect(await run(input, blocked)).toEqual(
        processDetectedBubbleLayouts(input),
      );
    }
    expect(blocked).not.toHaveBeenCalled();
  });
  it("protects neighbouring source, render and transformed bounds", () => {
    const { page } = column(2),
      [a, b] = page.blocks;
    expect(planCaptionEnding(page, a)).toBeDefined();
    expect(
      findExteriorNotes(
        page,
        new Map([[a, []]]),
        [{ blockId: a.id, renderBbox: a.bbox }],
        () => true,
      ),
    ).toEqual([]);
    b.renderBboxSpace = "normalized_1000";
    b.renderBbox = { x: 540, y: 150, w: 20, h: 360 };
    expect(planCaptionEnding(page, a)).toBeDefined();
    b.rotationDeg = 90;
    expect(planCaptionEnding(page, a)).toBeUndefined();
    b.rotationDeg = 0;
    b.renderBbox = a.bbox;
    expect(planCaptionEnding(page, a)).toBeUndefined();
    b.renderBbox = b.bbox;
    b.bbox = a.bbox;
    expect(planCaptionEnding(page, a)).toBeUndefined();
  });
  it("does not widen margins, fit a word that is too long or sample outside the page", () => {
    const { page } = column(),
      b = page.blocks[0];
    for (const delta of [
      { bbox: { ...b.bbox, x: 50 } },
      { bbox: { ...b.bbox, h: 120 } },
      { bbox: { ...b.bbox, x: 350, w: 210 } },
      { bbox: { ...b.bbox, y: 0 } },
      { bbox: { ...b.bbox, y: 520 } },
      { translatedText: "우리 맞아!?", sourceText: "いたよ!?" },
      { translatedText: "오래오래오래...?" },
    ]) {
      const block = { ...b, ...delta };
      expect(
        planCaptionEnding({ ...page, blocks: [block] }, block),
      ).toBeUndefined();
    }
    const mark = { ...b, translatedText: "새벽에…!", sourceText: "夜明けに…!" };
    expect(planCaptionEnding({ ...page, blocks: [mark] }, mark)).toBeDefined();
  });
});
