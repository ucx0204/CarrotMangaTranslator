import { pixelsToBbox } from "../../src/shared/bboxNormalization";
import { createEmptyPatternMaskContext } from "../../src/main/inpainting/patternMaskContext";
import { plane, paperScene, received } from "./dialoguePaper";

export function splitReading(sourceText = "なんだっけ") {
  const scene = paperScene({ x: 157, y: 75, w: 48, h: 137 }, 16);
  const { b, word, selection, page, width, height, layout, detect, paint } =
    scene;
  b.sourceText = "そうじゃない…";
  const lower = { x: 140, y: 182, w: 47, h: 96 };
  const other = {
    ...b,
    id: "second",
    sourceText,
    bbox: pixelsToBbox(lower, width, height),
  };
  page.blocks.push(other);
  const ids = [b.id, other.id],
    bounds = { x: 109, y: 40, w: 140, h: 260 };
  const first = plane(bounds, 0),
    second = plane(bounds, 0);
  const at = (x: number, y: number) => (y - bounds.y) * bounds.w + x - bounds.x;
  selection.workflowDialogueRunId = received(page);
  selection.selectedDialogue = new Set(ids);
  selection.blockIds =
    selection.bubbleLayoutConstraintBlockIds =
    selection.workflowPrintBlockIds =
      ids;
  selection.sourceEraseConstraintsByBlock = {
    [b.id]: first,
    [other.id]: second,
  };
  selection.sharedInpaintGroupIdsByBlock = { [b.id]: ["g"], [other.id]: ["g"] };
  for (const item of page.blocks) {
    item.bubbleLayout = {
      ...layout,
      regions: [
        {
          spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }],
        },
      ],
      sourceImageRevision: "original",
      modelId: "balloons",
    };
    item.renderBbox = pixelsToBbox(bounds, width, height);
    item.renderBboxSpace = "normalized_1000";
  }
  detect("bubble", bounds);
  const main = detect("text", word, false),
    aside = detect("text", lower, false);
  const white = { ...plane(bounds, 0), pixels: Uint8Array.of(255, 255, 255) };
  for (let i = 0; i < first.data.length; i++) {
    const y = bounds.y + Math.floor(i / bounds.w);
    const x = bounds.x + (i % bounds.w);
    first.data[i] = Number(y < 191);
    second.data[i] = Number(y >= 191 && (y < 232 || x > 164));
    white.data[i] = Number(y < 191 && x >= 162 && x <= 193);
  }
  for (const y of [85, 106, 127, 148]) {
    paint(171, y, 14, 13, 14);
    for (let j = y; j < y + 13; j++)
      main.fill(10, j * width + 171, j * width + 185);
  }
  for (const y of [186, 195, 204]) paint(177, y, 4, 4, 8);
  for (const y of [196, 213, 230, 247, 264]) {
    paint(144, y, 10, 10, 12);
    paint(154, y, 1, 10, 230);
    for (let j = y; j < y + 10; j++)
      aside.fill(10, j * width + 144, j * width + 154);
  }
  paint(156, 213, 1, 30, 13);
  const context = createEmptyPatternMaskContext(width, height);
  context.measuredPaper = [{ blockId: b.id, patch: white }];
  return { ...scene, context, first, second, other, white, lower, aside, at };
}
