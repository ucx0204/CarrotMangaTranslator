import { measureDetachedDialogue } from "../src/main/inpainting/detachedDialoguePaper";
import type { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import {
  automaticQwenPaper,
  makeFilledDetection,
} from "./koharuTypographyMask.fixture";

export function printedLabel(reverse: boolean) {
  const scene = paperScene({ x: 80, y: 90, w: 148, h: 98 });
  const {
    b,
    word,
    paint,
    page,
    width,
    height,
    bitmap,
    segmentation,
    selection,
  } = scene;
  const index = (x: number, y: number) => y * width + x;
  const text = scene.detect("text", word, false);
  const owner = plane({ x: 70, y: 80, w: 172, h: 118 });
  const paper = reverse ? 0 : 255,
    ink = 255 - paper;
  const effect = makeFilledDetection("onomatopoeia", 1, [69, 143, 94, 212]);
  if (reverse) {
    paint(76, 81, 161, 122, paper);
    // White decoration on the dark background, outside the reading.
    paint(77, 110, 3, 6, ink);
    b.sourceDirection = "horizontal";
    b.sourceText = "月刊コミックス、発売開始";
  } else {
    b.bubbleLayout = scene.layout;
    selection.bubbleLayoutConstraintBlockIds = [b.id];
    selection.sourceEraseConstraintsByBlock = { [b.id]: owner };
    segmentation.detections.push(effect);
    // A partly overlapping sound has its own native detector.
    paint(83, 150, 6, 34, ink);
    paint(72, 160, 19, 4, ink);
  }
  const expected = Buffer.from(bitmap);
  for (const x of [103, 139, 175, 206])
    for (const y of [102, 131, 160]) {
      paint(x, y, 12, 15, ink);
      for (let j = y; j < y + 15; j++)
        text.fill(10, index(x, j), index(x + 12, j));
    }
  if (reverse) {
    paint(220, 111, 6, 6, ink);
    text[index(220, 111)] = 10;
  }
  b.sourceFontSizeConfidence = 0.92;
  b.workflowOrigin = {
    geometryKey: workflowRegionKey(page, b),
    initialFontSize: 20,
  };
  automaticQwenPaper({ page, width, height, bitmap });
  const measure = () => measureDetachedDialogue(selection, b, word);
  return { ...scene, measure, expected, owner, index, effect, text };
}

type Options = Parameters<typeof buildPatternPageMask>[0];

export function decoratedColumn(
  model = "ideogram",
  count = 1,
  question = true,
) {
  const word = { x: 110, y: 54, w: 52, h: 84 + 20 * count };
  const s = paperScene(word, 20);
  const {
    b,
    page,
    detect,
    layout,
    paint,
    bitmap,
    width,
    height,
    segmentation,
  } = s;
  b.sourceText = "あ".repeat(count) + (question ? "？" : "！");
  b.sourceDirection = "horizontal";
  const workflowDialogueRunId = received(page);
  b.bubbleLayout = layout;
  const box = { x: 100, y: 65, w: 80, h: word.h };
  const bubble = detect("bubble", box);
  const text = detect("text", word, false);
  const draw = (x: number, y: number, w: number, h: number, mark = true) => {
    paint(x, y, w, h, 12);
    if (mark)
      for (let j = y; j < y + h; j++)
        text.fill(10, width * j + x, width * j + x + w);
  };
  draw(100, 90, 2, 52, false);
  draw(121, 64, 24, 4);
  draw(121, 65, 4, 17);
  draw(141, 65, 4, 17);
  draw(121, 80, 24, 4);
  draw(129, 73, 3, 3);
  draw(135, 73, 3, 3);
  draw(131, 87, 3, 3);
  const clean = Buffer.from(bitmap);
  for (let k = 0; k < count; k++) {
    const y = 98 + 20 * k;
    draw(132, y, 16, 3);
    draw(132, y, 4, 16);
    draw(132, y + 13, 16, 3);
  }
  const y = 98 + 20 * count;
  if (question) {
    draw(134, y, 12, 3);
    draw(143, y, 3, 9);
    draw(138, y + 6, 8, 3);
  }
  draw(138, y + (question ? 6 : 0), 4, question ? 5 : 11);
  draw(138, y + 13, 4, 4);
  const o: Options = {
    page,
    width,
    height,
    bitmap,
    mode: "flux-region",
    conditionOnTypography: model !== "flux",
    measureIdeogramOutline: model === "ideogram",
    measureQwenBrush: model === "qwen",
    workflowDialogueRunId,
    blockIds: [b.id],
    bubbleLayoutConstraintBlockIds: [b.id],
    typographySegmentation: segmentation,
    sourceEraseConstraintsByBlock: {
      [b.id]: { ...plane(box), outlinedReading: plane(word) },
    },
  };
  return { ...s, clean, bubble, text, y, o };
}
