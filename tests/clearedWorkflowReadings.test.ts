import { expect, it, vi } from "vitest";
import { editPendingReadings } from "../src/main/inpainting/patternPageChanges";
import {
  completeWorkflowReceipt,
  workflowReceipt,
} from "../src/main/application/pageWorkflowReceipts";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { makePage } from "./helpers/workspacePointerFixtures";

function repeated(mixed = false) {
  const page = makePage({ blockPatch: { textRole: "ordinary" } });
  const [b] = page.blocks,
    ids = [b.id];
  const key = workflowRegionKey(page, b);
  page.inpaintedImagePath = "prior.png";
  page.inpaintMaskPath = "mask.png";
  page.maskProvenance = "actual-mask";
  b.workflowOrigin = { geometryKey: key, initialFontSize: 20 };
  page.erasedWorkflowRegions = { "old-reading": key };
  if (mixed)
    page.blocks.push(
      { ...b, id: "other", bbox: { ...b.bbox, x: 440 } },
      { ...b, id: "pending", bbox: { ...b.bbox, x: 710 }, textRole: "sound" },
    );
  const blank = { ...page, blocks: [{ ...b, id: "old-reading" }] };
  const receipt = workflowReceipt(
    { runId: "new", plan: createPageWorkflowPlan(["detect", "ocr", "erase"]) },
    blank,
  );
  page.pageWorkflow = completeWorkflowReceipt(
    receipt,
    blank,
    page,
    "detect",
  ).pageWorkflow;
  const working = {
    width: 1000,
    height: 1000,
    assetPath: "prior.png",
    bitmap: Buffer.alloc(4_000_000, 255),
  };
  const options = {
    preserveExistingInpainting: true,
    workflowPrintBlockIds: ids,
    blockIds: ids,
  };
  const edit = vi.fn(async () => ({
    page,
    blocksErased: 0,
    incompleteBlockIds: ids,
  }));
  const run = () => editPendingReadings(page, ids, options, working, edit);
  return { b, page, working, run, edit, ids, options };
}
it("reuses only an already blank copy of exactly the same automatic reading under a new ID", async () => {
  const { run, edit, ids, working } = repeated();
  expect(await run()).toMatchObject({ blocksErased: 1, erasedBlockIds: ids });
  expect(edit).not.toHaveBeenCalled();
  working.bitmap[4 * (155 * 1000 + 180)] = 0;
  expect(await run()).toMatchObject({
    blocksErased: 0,
    incompleteBlockIds: ids,
  });
  expect(edit).toHaveBeenCalledOnce();
});
it("reuses a blank margin or clipped reading only when all its ink was actually cleared", async () => {
  const { b, working, run, edit, ids } = repeated();
  const origin = b.workflowOrigin;
  if (!origin) throw new Error("missing registration");
  origin.printEvidence = "margin";
  expect(await run()).toMatchObject({ erasedBlockIds: ids });
  origin.printEvidence = { clippedInk: [272, 151, 300, 200] };
  expect(await run()).toMatchObject({ erasedBlockIds: ids });
  expect(edit).not.toHaveBeenCalled();
  working.bitmap[4 * (199 * 1000 + 299) + 1] = 32;
  expect(await run()).toMatchObject({ incompleteBlockIds: ids });
  working.bitmap.fill(255);
  origin.printEvidence = { clippedInk: [272, 151, 301, 200] };
  expect(await run()).toMatchObject({ incompleteBlockIds: ids });
  origin.printEvidence = "pending";
  expect(await run()).toMatchObject({ incompleteBlockIds: ids });
  expect(edit).toHaveBeenCalledTimes(3);
});
it("edits only pending IDs on mixed pages and preserves individual failures", async () => {
  const { page, working, options, ids } = repeated(true);
  const selected = [...ids, "pending"];
  const edit = vi.fn(async () => ({
    page,
    blocksErased: 0,
    incompleteBlockIds: ["pending"],
  }));
  const result = await editPendingReadings(
    page,
    selected,
    { ...options, blockIds: selected },
    working,
    edit,
  );
  expect(edit).toHaveBeenCalledWith(["pending"], {
    ...options,
    blockIds: ["pending"],
    workflowPrintBlockIds: [],
  });
  expect(result).toMatchObject({
    blocksErased: 1,
    erasedBlockIds: ids,
    incompleteBlockIds: ["pending"],
  });
});
it.each([
  "manual",
  "curved",
  "active-id",
  "different-image",
  "stale-box",
  "wrong-key",
  "replacement",
  "protected",
] as const)("never carries a previous clearance through %s", async (kind) => {
  const { b, page, working, run, edit, ids, options } = repeated();
  if (kind === "manual") b.textRole = "sound";
  if (kind === "curved")
    b.curveLayout = {
      version: 1,
      path: {
        type: "quadratic",
        start: { x: 0, y: 500 },
        control: { x: 500, y: 0 },
        end: { x: 1000, y: 500 },
      },
      alignment: "center",
      offsetEm: 0,
      orientation: "tangent",
    };
  if (kind === "active-id")
    page.erasedWorkflowRegions = { [b.id]: workflowRegionKey(page, b) };
  if (kind === "different-image") working.assetPath = page.imagePath;
  if (kind === "stale-box") b.bbox.x++;
  if (kind === "wrong-key") page.erasedWorkflowRegions = { old: "other" };
  if (kind === "replacement")
    Object.assign(options, { requireCompleteOutput: true });
  if (kind === "protected")
    Object.assign(options, { protectedMask: new Uint8Array(1_000_000) });
  expect(await run()).toMatchObject({
    blocksErased: 0,
    incompleteBlockIds: ids,
  });
  expect(edit).toHaveBeenCalledOnce();
});
