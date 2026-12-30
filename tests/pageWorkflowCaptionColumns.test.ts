import { strict as assert } from "node:assert";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeImage } from "electron";
import { PNG } from "pngjs";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  completeWorkflowReceipt,
  workflowStageComplete,
} from "../src/main/application/pageWorkflowReceipts";
import { layoutWorkflowCaptionColumns } from "../src/main/pageWorkflow/pageWorkflowCaptionColumns";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import {
  captionWarnings,
  complete,
  height,
  uprightReadings,
  width,
} from "./workflowDialogueLayout.fixture";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

function print(ink: "dark" | "mixed" | "alpha" | "color") {
  const scan = new PNG({ width, height });
  scan.data.fill(255);
  for (let y = 35; y < 260; y++) {
    for (let i = 0; i < 3; i++) {
      if (ink === "mixed" && (i === 1 || (i === 2 && y === 140))) continue;
      const left = 237 - 36 * i;
      for (let x = left; x < left + 30; x++) {
        const pos = 4 * (y * width + x);
        scan.data.fill(5, pos, pos + 3);
        if (ink === "alpha") scan.data[pos + 3] = 90;
        if (ink === "color") scan.data[pos] = 54;
      }
    }
  }
  return PNG.sync.write(scan);
}

async function sample() {
  const root = await mkdtemp(join(tmpdir(), "mgt-caption-"));
  const path = join(root, "clean.png");
  await writeFile(path, Buffer.of(0));
  onTestFinished(async () => {
    await unlink(path);
    await rmdir(root);
  });
  const { page } = uprightReadings(3);
  page.inpaintedImagePath = path;
  for (const block of page.blocks) {
    assert(block.workflowOrigin);
    block.workflowOrigin.initialFontStyle = {
      textColor: block.textColor,
      outlineColor: block.outlineColor,
    };
  }
  complete(page);
  assert(page.pageWorkflow?.stages);
  const ctl = new AbortController();
  const decodeImage = vi.fn(async () => print("dark"));
  const context = {
    runId: "first",
    plan: createPageWorkflowPlan(page.pageWorkflow.stages),
    signal: ctl.signal,
    decodeImage,
  };
  const ids = page.blocks.map((block) => block.id);
  const run = () => layoutWorkflowCaptionColumns(context, page, page, ids);
  return { run, page, path, context, ctl };
}

describe("contrast of parallel captions in the final erased image", () => {
  it("changes only the clean black column and keeps the committed run resumable", async () => {
    const { run, context, page, path } = await sample();
    context.decodeImage.mockResolvedValueOnce(print("mixed"));
    const after = await run();
    expect(context.decodeImage).toHaveBeenCalledOnce();
    expect(context.decodeImage).toHaveBeenCalledWith(path);
    expect(
      after.blocks.map((b) => [b.renderDirection, b.textColor, b.outlineColor]),
    ).toEqual([
      ["vertical", "#f7f7f2", "#141414"],
      ["vertical", "#111111", "#ffffff"],
      ["vertical", "#111111", "#ffffff"],
    ]);
    assert(page.pageWorkflow);
    expect(page.blocks[0].textColor).toBe("#111111");
    const completed = completeWorkflowReceipt(
      page.pageWorkflow,
      page,
      after,
      "layout",
    );
    const receipt = completed.pageWorkflow;
    assert(receipt?.stages);
    expect(receipt.steps.typography?.outputKey).toBe(
      page.pageWorkflow.steps.typography?.outputKey,
    );
    for (const stage of receipt.stages)
      expect(workflowStageComplete(receipt, completed, stage)).toBe(true);
    const replay = await layoutWorkflowCaptionColumns(
      context,
      completed,
      completed,
      completed.blocks.map((block) => block.id),
    );
    expect(replay).toBe(completed);
    expect(context.decodeImage).toHaveBeenCalledOnce();
  });
  it.each(["alpha", "color"] as const)(
    "preserves colors on %s backgrounds",
    async (ink) => {
      const { run, context } = await sample();
      context.decodeImage.mockResolvedValueOnce(print(ink));
      expect((await run()).blocks.every((b) => b.textColor === "#111111")).toBe(
        true,
      );
    },
  );
  it("skips the image for locked colors, explicit effects and disabled matching", async () => {
    const { run, page, context } = await sample();
    context.plan.autoSize = false;
    expect(await run()).toBe(page);
    context.plan.autoSize = true;
    context.plan.autoFont = false;
    expect((await run()).blocks[0].textColor).toBe("#111111");
    context.plan.autoFont = true;
    page.blocks[0].textColor = "#202020";
    page.blocks[1].outlineWidthPx = 3;
    page.blocks[2].textBackgroundEnabled = true;
    complete(page);
    const after = await run();
    expect(after.blocks[0].textColor).toBe("#202020");
    expect(after.blocks[1].textColor).toBe("#111111");
    expect(after.blocks[2].textColor).toBe("#111111");
    expect(context.decodeImage).not.toHaveBeenCalled();
  });
  it("does not infer a dark strip from an incomplete native crop on an older page", async () => {
    const { run, page } = await sample();
    delete page.blocks[0].outlineWidthScale;
    complete(page);
    const image = nativeImage.createFromBuffer(print("dark"));
    const crop = vi
      .spyOn(image, "crop")
      .mockReturnValue(
        nativeImage.createFromBitmap(Buffer.alloc(4), { width: 1, height: 1 }),
      );
    const load = vi
      .spyOn(nativeImage, "createFromPath")
      .mockReturnValueOnce(image);
    try {
      const fitted = await run();
      expect(crop).toHaveBeenCalled();
      expect(fitted.blocks.every((b) => b.textColor === "#111111")).toBe(true);
    } finally {
      crop.mockRestore();
      load.mockRestore();
    }
  });
  it("ignores a missing or resized background and cancels without changing the page", async () => {
    const { run, context, page, ctl } = await sample();
    const before = structuredClone(page);
    const readWarnings = await captionWarnings();
    context.decodeImage.mockRejectedValueOnce(new Error("not readable"));
    expect((await run()).blocks[0].textColor).toBe("#111111");
    const warning = await readWarnings();
    expect(warning).toContain(
      "Could not sample the caption image during layout",
    );
    expect(warning).toContain('"stage":"background"');
    expect(warning).toContain("not readable");
    context.decodeImage.mockResolvedValueOnce(
      PNG.sync.write(new PNG({ width: 20, height: 20 })),
    );
    expect((await run()).blocks[0].textColor).toBe("#111111");
    context.decodeImage.mockImplementationOnce(async () => {
      ctl.abort();
      return print("dark");
    });
    await expect(run()).rejects.toMatchObject({ name: "AbortError" });
    expect(await readWarnings()).toBe(warning);
    expect(page).toEqual(before);
  });
});
