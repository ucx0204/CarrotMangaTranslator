import { strict as assert } from "node:assert";
import { nativeImage } from "electron";
import { describe, expect, it, vi } from "vitest";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { createWorkflowImages } from "../src/main/pageWorkflow/pageWorkflowImages";
import type { PageWorkflowRuntimeContext } from "../src/main/pageWorkflow/pageWorkflowRuntimeTypes";
import { fitWorkflowCaptionColumns } from "../src/main/bubbleLayout/workflowDialogueLayout";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import {
  bboxOverlapRatio,
  resolveEffectiveRenderBbox,
} from "../src/shared/geometry";
import {
  processDetectedBubbleLayouts,
  processRenderedBubbleLayouts,
} from "../src/main/bubbleLayout/bubbleLayoutPageProcessor";
import { runBubbleLayoutPostprocess } from "../src/main/inpainting/bubbleLayoutRunner";
import { isUsableBubbleLayout } from "../src/shared/bubbleLayout";
import {
  captionWarnings,
  complete,
  compactClaims,
  exteriorPair,
  exteriorPaper,
  tallPair,
  uprightReadings,
  original,
  title,
  width,
  height,
  type Input,
} from "./workflowDialogueLayout.fixture";
vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

const run = (
  input: Input,
  read = async () => original(),
  targets?: string[],
  signal = new AbortController().signal,
) => processRenderedBubbleLayouts(input, targets, signal, read);

describe("layout after automatic erasure", () => {
  it("keeps two vertical readings in their original balloon, with a horizontal gutter in reading order", async () => {
    const options = tallPair(),
      before = structuredClone(options.page);
    const load = vi.fn(async () => original());
    const legacy = processDetectedBubbleLayouts(options);
    const [first, last] = await run(options, load);
    assert(first.renderBbox && last.renderBbox && legacy[1].renderBbox);
    expect(first.renderBbox.y + first.renderBbox.h).toBeLessThan(
      last.renderBbox.y,
    );
    expect(last.renderBbox.w).toBeGreaterThan(legacy[1].renderBbox.w * 1.25);
    expect(first.bubbleLayout?.sourceImageRevision).toBe(
      legacy[0].bubbleLayout?.sourceImageRevision,
    );
    expect(isUsableBubbleLayout(last.bubbleLayout)).toBe(true);
    expect(options.page).toEqual(before);
    expect(load).not.toHaveBeenCalled();
    const erase = {
      ...options,
      sourceEraseMask: true,
      sharedOwnershipGapPx: 0,
    };
    expect(await run(erase, load)).toEqual(processDetectedBubbleLayouts(erase));
    expect(await run(options, load, [options.page.blocks[0].id])).toEqual(
      legacy,
    );
    expect(load).not.toHaveBeenCalled();
  });
  it("limits an unmeasured short exclamation to a single row comparable to the measured neighbour", async () => {
    const options = tallPair(true);
    const [a, b] = await run(options);
    assert(a.renderBbox && b.renderBbox);
    expect(a.renderBbox.y + a.renderBbox.h).toBeLessThan(b.renderBbox.y);
    expect((a.renderBbox.h * height) / 1000).toBeLessThan(72);
    expect(a.renderBbox.w).toBeGreaterThan(a.renderBbox.h);
  });
  it("scales a short lower reply against the upper speaker and declines to guess when evidence is weak", async () => {
    const options = tallPair();
    const [first, last] = options.page.blocks;
    last.translatedText = "응!";
    last.autoFitText = true;
    delete last.fontSizeIntent;
    delete last.sourceFontFacePx;
    first.sourceFontFacePx = 34;
    complete(options.page);
    const [a, b] = await run(options);
    assert(a.renderBbox && b.renderBbox);
    expect(b.bubbleLayout?.modelId).toContain("dialogue-rows");
    expect(a.renderBbox.y + a.renderBbox.h).toBeLessThan(b.renderBbox.y);
    expect((b.renderBbox.h * height) / 1000).toBeLessThan(72);
    for (const [size, text] of [
      [34, "너무 긴 문장"],
      [11, "응"],
      [84, "응"],
    ] as const) {
      first.sourceFontFacePx = size;
      last.translatedText = text;
      complete(options.page);
      expect(await run(options)).toEqual(processDetectedBubbleLayouts(options));
    }
  });
  it("keeps a narrow connection and a missing mask on the detector's original path", async () => {
    const narrow = tallPair(false, true);
    expect(await run(narrow)).toEqual(processDetectedBubbleLayouts(narrow));
    const noMask = tallPair();
    delete noMask.detections[0].mask;
    expect(await run(noMask)).toEqual(processDetectedBubbleLayouts(noMask));
  });
  it("requires both original receipts, intact formatting, an automatic target and an unchanged text pass", async () => {
    const changes: Array<(o: Input) => void> = [
      (o) => {
        delete o.page.erasedWorkflowRegions;
      },
      (o) => {
        o.page.blocks[0].translatedText = "직접 쓴 문구";
      },
      (o) => {
        o.page.blocks[1].renderBbox = { ...o.page.blocks[1].bbox };
      },
      (o) => {
        o.page.blocks[1].fontSizeIntent = "manual";
      },
      (o) => {
        o.page.blocks[0].rotationDeg = 12;
      },
      (o) => {
        o.page.blocks[0].textRole = "sound";
      },
      (o) => {
        o.page.blocks[1].fontSizePx++;
      },
      (o) => {
        o.page.blocks[1].bbox.x += 5;
      },
      (o) => {
        o.page.blocks[1].translatedText += "\n끝";
      },
      (o) => {
        delete o.page.inpaintedImagePath;
      },
      (o) => {
        o.page.inpaintedImagePath = "replacement-after-erasure.png";
      },
      (o) => {
        delete o.page.pageWorkflow?.steps.erase;
      },
      (o) => {
        const steps = o.page.pageWorkflow?.steps;
        assert(steps?.erase);
        steps.erase.status = "failed";
      },
      (o) => {
        const steps = o.page.pageWorkflow?.steps;
        assert(steps?.erase);
        steps.layout = { ...steps.erase };
      },
      (o) => {
        delete o.page.pageWorkflow;
      },
      (o) => {
        o.page.blocks.push({
          ...o.page.blocks[1],
          id: "untouched",
          bbox: { x: 435, y: 620, w: 45, h: 30 },
          inpaintExcluded: true,
        });
        complete(o.page);
      },
      (o) => {
        const steps = o.page.pageWorkflow?.steps;
        assert(steps?.translate);
        steps.translate.outputKey = "stale";
      },
    ];
    const reference = compactClaims(tallPair);
    expect((await run(reference)).map((p) => p.bubbleLayout?.modelId)).toEqual([
      expect.stringContaining("dialogue-rows"),
      expect.stringContaining("dialogue-rows"),
    ]);
    for (const edit of changes) {
      const options = { ...reference, page: structuredClone(reference.page) };
      edit(options);
      expect(await run(options), edit.toString()).toEqual(
        processDetectedBubbleLayouts(options),
      );
    }
  });
});
describe("parallel lettering outside balloons", () => {
  it.each([2, 3, 4])(
    "fits %i close columns after automatic layout without rewriting text, masks or fonts",
    async (count) => {
      const { page } = uprightReadings(count);
      const copy = structuredClone(page);
      const plan = createPageWorkflowPlan([
        "detect",
        "ocr",
        "translate",
        "typography",
        "erase",
        "layout",
      ]);
      plan.bubbleLayout = true;
      const context: Partial<PageWorkflowRuntimeContext> = {
        runId: "first",
        plan,
        signal: new AbortController().signal,
        settings: resolveDefaultAppSettings({}, null),
        paths: { dataRoot: "unused" } as PageWorkflowRuntimeContext["paths"],
      };
      const images = createWorkflowImages(
        context as PageWorkflowRuntimeContext,
        {
          createProductionBubbleLayoutRunner: () => ({
            runPage: async () => ({ patches: [] }),
          }),
          acquireInpaintingEngine: vi.fn(),
          acquireCodexInpaintingEngine: vi.fn(),
        },
      );
      const regions = (value: Input["page"]) =>
        value.blocks.map((b) =>
          resolveEffectiveRenderBbox(b, value, b.translatedText),
        );
      try {
        const after = await images.layout(page),
          old = regions(page),
          now = regions(after);
        for (let i = 1; i < count; i++) {
          expect(bboxOverlapRatio(old[i - 1], old[i])).toBeGreaterThan(0.2);
          expect(bboxOverlapRatio(now[i - 1], now[i])).toBe(0);
        }
        expect(after.blocks).toEqual(
          page.blocks.map((b) => ({
            ...b,
            renderDirection: "vertical",
            autoFitText: true,
          })),
        );
        expect(after.erasedWorkflowRegions).toEqual(page.erasedWorkflowRegions);
        expect(page).toEqual(copy);
      } finally {
        await images.dispose();
      }
    },
  );
  it("does not redirect previously placed columns after resuming or reprocessing", () => {
    const { page } = uprightReadings();
    const ids = page.blocks.map((b) => b.id);
    const steps = page.pageWorkflow?.steps;
    assert(steps?.detect && steps.ocr);
    const detect = steps.detect;
    for (const change of [
      { inputKey: detect.outputKey },
      { resumeKey: "changed" },
      { status: "failed" as const },
    ]) {
      steps.detect = { ...detect, ...change };
      expect(fitWorkflowCaptionColumns(page, page, ids, "first")).toBe(page);
    }
    steps.detect = detect;
    delete steps.ocr;
    expect(fitWorkflowCaptionColumns(page, page, ids, "first")).toBe(page);
  });
  it("leaves selected, manually locked, unrelated, stale or already placed columns alone", () => {
    const { page } = uprightReadings();
    const ids = page.blocks.map((b) => b.id);
    expect(fitWorkflowCaptionColumns(page, page, ids.slice(1), "first")).toBe(
      page,
    );
    expect(fitWorkflowCaptionColumns(page, page, ids, "another")).toBe(page);
    for (const spacing of [16, 108]) {
      const { page: q } = uprightReadings(2, spacing);
      expect(fitWorkflowCaptionColumns(q, q, ids, "first")).toBe(q);
    }
    for (const patch of [
      { layoutIntentSuppressed: true },
      { layoutIntent: "horizontal" as const },
      { fontSizeIntent: "manual" as const },
      { translatedText: "끝" },
      { translatedText: "가".repeat(28) },
      { translatedText: "해외 명작 ABC" },
      { renderBbox: { ...page.blocks[0].bbox } },
      { letterSpacing: 0.2 },
    ]) {
      const { page: q } = uprightReadings();
      Object.assign(q.blocks[0], patch);
      complete(q);
      expect(fitWorkflowCaptionColumns(q, q, ids, "first")).toBe(q);
    }
    page.inpaintedImagePath = "changed.png";
    expect(fitWorkflowCaptionColumns(page, page, ids, "first")).toBe(page);
    delete page.pageWorkflow?.steps.erase;
    expect(fitWorkflowCaptionColumns(page, page, ids, "first")).toBe(page);
  });
});
describe("measured dark caption without a balloon", () => {
  it.each([54, 88, 117])(
    "centres a four-sided title measured at radius %i and retains the user's padding",
    async (radius) => {
      const o = title(radius),
        before = structuredClone(o.page);
      expect(processDetectedBubbleLayouts(o)).toEqual([]);
      const load = vi.fn(async () => original(radius));
      const [patch] = await run(o, load);
      expect(load).toHaveBeenCalledOnce();
      assert(patch?.renderBbox);
      expect(isUsableBubbleLayout(patch.bubbleLayout)).toBe(true);
      expect(
        ((patch.renderBbox.x + patch.renderBbox.w / 2) * width) / 1000,
      ).toBeCloseTo(161.5, 0);
      expect(
        ((patch.renderBbox.y + patch.renderBbox.h / 2) * height) / 1000,
      ).toBeCloseTo(184.5, 0);
      const [padded] = await run({ ...o, paddingRatio: 0.25 }, load);
      assert(padded?.renderBbox);
      expect(padded.renderBbox.w).toBeLessThan(patch.renderBbox.w);
      expect(o.page).toEqual(before);
      expect(patch.sourceEraseConstraint).toBeUndefined();
    },
  );
  it("passes the ordinary application and natural-layout path with the same selected source and translation", async () => {
    const input = title(),
      { page } = input;
    const { page: out } = await runBubbleLayoutPostprocess({
      page,
      blockIds: page.blockOrder,
      signal: new AbortController().signal,
      config: {
        policy: "balanced",
        overwriteManual: false,
        naturalTextLayout: { locale: "ko" },
      },
      runner: {
        runPage: async (r) => ({
          patches: await run(
            { ...input, page: r.page, paddingRatio: r.paddingRatio },
            undefined,
            r.targetBlockIds ? [...r.targetBlockIds] : undefined,
            r.signal,
          ),
        }),
      },
    });
    expect(out.blocks[0].bubbleLayout?.modelId).toContain("printed-plate");
    expect(out.blocks[0].translatedText).toBe(page.blocks[0].translatedText);
    expect(out.blocks[0].bbox).toEqual(page.blocks[0].bbox);
    expect(out.inpaintedImagePath).toBe(page.inpaintedImagePath);
  });
  it.each(["plain", "cut", "empty", "alpha"] as const)(
    "rejects an unsupported %s background",
    async (shape) => {
      expect(await run(title(), async () => original(88, shape))).toEqual([]);
    },
  );
  it("skips image reads for missing text evidence, erasure, other selections, and blocked or edited pages", async () => {
    const read = vi.fn(async () => original());
    const o = title();
    expect(await run({ ...o, sourceEraseMask: true }, read)).toEqual([]);
    expect(await run({ ...o, detections: [] }, read)).toEqual([]);
    expect(await run(o, read, [])).toEqual([]);
    o.detections[0].mask?.logits.fill(-1);
    expect(await run(o, read)).toEqual([]);
    o.page.blocks[0].textColor = "#111111";
    expect(await run(o, read)).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });
  it("does not replace an old page after failing or cancelling a source read", async () => {
    expect(
      await run(title(), async () =>
        nativeImage.createFromBitmap(Buffer.alloc(12 * 16 * 4, 255), {
          width: 12,
          height: 16,
        }),
      ),
    ).toEqual([]);
    const readWarnings = await captionWarnings();
    expect(
      await run(title(), async () => {
        throw new Error("not readable");
      }),
    ).toEqual([]);
    const warning = await readWarnings();
    expect(warning).toContain(
      "Could not sample the caption image during layout",
    );
    expect(warning).toContain('"stage":"original"');
    expect(warning).toContain("not readable");
    const ctl = new AbortController();
    await expect(
      run(
        title(),
        async () => {
          ctl.abort();
          return original();
        },
        undefined,
        ctl.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(await readWarnings()).toBe(warning);
  });
});

describe("handwritten notes outside a shared balloon", () => {
  const apply = (
    input: Input,
    read: () => Promise<Electron.NativeImage>,
    targets?: string[],
    signal = new AbortController().signal,
  ) =>
    processRenderedBubbleLayouts(
      input,
      targets,
      signal,
      async () => original(),
      read,
    );
  it.each([false, true])(
    "uses the clear side of the printed boundary and preserves the main reading (left=%s)",
    async (left) => {
      const o = exteriorPair(left),
        before = processDetectedBubbleLayouts(o);
      const read = vi.fn(async () => exteriorPaper(left));
      const result = await apply(o, read);
      expect(read).toHaveBeenCalledTimes(1);
      const [outer, inside] = result;
      expect(inside).toEqual(before[1]);
      expect(outer.bubbleLayout?.modelId).toContain("exterior-note");
      assert(outer.renderBbox && inside.renderBbox);
      expect(bboxOverlapRatio(inside.renderBbox, outer.renderBbox)).toBe(0);
      expect(bboxOverlapRatio(o.page.blocks[1].bbox, outer.renderBbox)).toBe(0);
      const center = outer.renderBbox.x + outer.renderBbox.w / 2;
      expect(left ? 1000 - center : center).toBeGreaterThan(600);
      expect(isUsableBubbleLayout(outer.bubbleLayout)).toBe(true);
    },
  );
  it("never overwrites another block that has been moved onto the paper", async () => {
    const o = exteriorPair();
    const other = {
      ...o.page.blocks[0],
      id: "elsewhere",
      bbox: { x: 900, y: 820, w: 40, h: 40 },
      renderBbox: { x: 620, y: 260, w: 28, h: 60 },
      renderBboxSpace: "normalized_1000" as const,
      fontSizeIntent: "manual" as const,
    };
    o.page.blocks.push(other);
    o.page.blockOrder?.push(other.id);
    complete(o.page);
    const read = vi.fn(async () => exteriorPaper());
    expect(await apply(o, read)).toEqual(processDetectedBubbleLayouts(o));
    expect(read).toHaveBeenCalledOnce();
  });
  it("requires a physical edge, clear paper and the same image geometry", async () => {
    const o = exteriorPair(),
      before = processDetectedBubbleLayouts(o);
    const incomplete = exteriorPaper();
    vi.spyOn(incomplete, "crop").mockReturnValueOnce(
      nativeImage.createFromBitmap(Buffer.alloc(4), { width: 1, height: 1 }),
    );
    for (const img of [
      exteriorPaper(false, false),
      exteriorPaper(false, true, true),
      nativeImage.createFromBitmap(Buffer.alloc(width * height * 4), {
        width,
        height,
      }),
      incomplete,
      nativeImage.createFromBitmap(Buffer.alloc(8 * 8 * 4, 255), {
        width: 8,
        height: 8,
      }),
    ]) {
      expect(await apply(o, async () => img)).toEqual(before);
    }
  });
  it("does not reuse a detector result without its original and current geometry", async () => {
    const o = exteriorPair(),
      read = vi.fn(async () => exteriorPaper());
    const detect = o.page.pageWorkflow?.steps.detect;
    assert(detect);
    delete detect.resumeKey;
    detect.outputKey = "stale";
    expect(await apply(o, read)).toEqual(processDetectedBubbleLayouts(o));
    expect(read).not.toHaveBeenCalled();
  });
  it("retains source mask geometry, manual spacing and single-owner selections without loading the background", async () => {
    const o = exteriorPair(),
      read = vi.fn(async () => exteriorPaper());
    const source = { ...o, sourceEraseMask: true };
    expect(await apply(source, read)).toEqual(
      processDetectedBubbleLayouts(source),
    );
    expect(await apply(o, read, [o.page.blocks[0].id])).toEqual(
      processDetectedBubbleLayouts(o),
    );
    for (const patch of [
      { layoutIntentSuppressed: true },
      { fontSizeIntent: "manual" },
      { letterSpacing: 0.1 },
      { sourceFontSizeConfidence: 0.2 },
      { lineHeight: 1.7 },
    ]) {
      const input = exteriorPair();
      Object.assign(input.page.blocks[0], patch);
      complete(input.page);
      expect(await apply(input, read)).toEqual(
        processDetectedBubbleLayouts(input),
      );
    }
    expect(read).not.toHaveBeenCalled();
  });
  it("does not apply a sampled note if the user cancels or changes the page during the read", async () => {
    const o = exteriorPair(),
      before = processDetectedBubbleLayouts(o),
      controller = new AbortController();
    await expect(
      apply(
        o,
        async () => {
          controller.abort();
          throw Error("not readable");
        },
        undefined,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
    const result = await apply(o, async () => {
      o.page.blocks[1].translatedText = "다른 대사";
      return exteriorPaper();
    });
    expect(result).toEqual(before);
  });
});
