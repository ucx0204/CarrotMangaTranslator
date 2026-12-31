import { expect, it, vi } from "vitest";
import * as workflowPrint from "../src/main/runtimeSupport/nativeWorkflowPrint";
import { shadedRibbon } from "./columnPaperScene.fixture";

it("defers a gradient that would flatten line art behind joined dialogue to its shared crop", () => {
  const { read, patch } = shadedRibbon();
  const original = patch.data.slice();
  expect(read()).toBeUndefined();
  expect(patch.data).toEqual(original);
});
it.each([
  "single",
  "small",
  "black",
  "registered",
  "unowned",
  "colour",
  "manual",
  "old",
  "outside",
  "no bubble",
  "invalid",
] as const)(
  "retains the measured paper when the line-art evidence is %s",
  (kind) => {
    const { selection, read, b, patch, paint, at, print, owner } =
      shadedRibbon();
    switch (kind) {
      case "single":
        selection.sharedInpaintGroupIdsByBlock = { [b.id]: ["solo"] };
        break;
      case "small":
        paint(134, 111, 14, 38, 255);
        break;
      case "black":
        paint(134, 111, 2, 1, 24);
        break;
      case "registered":
        print.fill(10, at(134, 111), at(136, 111));
        break;
      case "unowned":
        owner.data.fill(0);
        break;
      case "colour":
        patch.pixels[3] = 195;
        break;
      case "manual":
        selection.blockId = b.id;
        break;
      case "old":
        selection.workflowDialogueRunId = undefined;
        break;
      case "outside":
        patch.data.fill(0);
        break;
      case "no bubble":
        selection.typographySegmentation?.detections.shift();
        break;
      case "invalid":
        selection.sourceEraseConstraintsByBlock = undefined;
        break;
    }
    expect(read()).toBe(patch);
  },
);

it.each([true, false])(
  "rechecks line art if the second native pass is unavailable (ribbon %s)",
  (intact) => {
    const { read, patch, paint } = shadedRibbon();
    if (!intact) paint(134, 111, 14, 38, 255);
    const expected = read();
    const probe = vi
      .spyOn(workflowPrint, "tryPaperDrawing")
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(undefined);
    try {
      expect(read()).toBe(expected);
      expect(probe).toHaveBeenCalledTimes(2);
      expect(expected).toBe(intact ? undefined : patch);
    } finally {
      probe.mockRestore();
    }
  },
);
