import { expect, it } from "vitest";
import { guardDialogueArt } from "../src/main/inpainting/dialoguePaperArt";
import { sharedColumn } from "./columnPaperScene.fixture";
import { plane } from "./fixtures/dialoguePaper";

function shadedRibbon() {
  const { selection, b, word, owner, paint, at, print } = sharedColumn();
  selection.workflowPrintBlockIds = [b.id];
  const patch = {
    ...plane(owner.bounds),
    pixels: new Uint8Array(3 * owner.data.length).fill(248),
  };
  const read = () =>
    guardDialogueArt(
      selection,
      b,
      { ...word, x: word.x - 2, w: word.w + 4 },
      patch,
    );
  // Three strokes under a shared translucent balloon, just beyond the ink mask.
  for (const y of [111, 159, 207]) {
    for (let i = 0; i < 38; i++)
      paint(134 + Math.floor(i / 3), y + i, 2, 1, 172);
  }
  return { selection, read, b, patch, paint, at, print, owner };
}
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
