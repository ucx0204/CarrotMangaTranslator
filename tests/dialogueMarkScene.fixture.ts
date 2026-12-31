import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import {
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import type { PaperEdit } from "../src/main/inpainting/qwenPaperStops";
import type { InpaintingEngine } from "../src/main/inpainting/inpaintingEngine";

export const width = 144,
  height = 150;
export const index = (x: number, y: number) => y * width + x;
const word = { x: 32, y: 24, w: 80, h: 96 };

export function printedBalloon(
  model: InpaintingEngine["model"] = "ideogram-4.6-q4",
) {
  const page = { ...makePage(), width, height };
  const block = page.blocks[0];
  block.textRole = "ordinary";
  block.sourceText = "ほんとだ!";
  block.bbox = pixelsToBbox(word, width, height);
  block.sourceFontFacePx = 20;
  block.bubbleLayout = {
    version: 1,
    origin: "detected",
    direction: "vertical",
    insetRatio: 0,
    regions: [],
    confidence: 1,
  };
  const owner = {
    bounds: { x: 0, y: 0, w: width, h: height },
    data: new Uint8Array(width * height).fill(1),
  };
  const logits = new Float32Array(width * height).fill(-10);
  const text = makeFilledDetection("text", 0, [31, 22, 113, 127]);
  text.mask = { width, height, logits };
  const source = Buffer.alloc(4 * width * height, 255);
  const result = Buffer.from(source);
  const context = createEmptyPatternMaskContext(width, height);
  context.validationBlockIds = [block.id];
  const mark = (
    x: number,
    y: number,
    w: number,
    h: number,
    kept: boolean,
    detected = true,
  ) => {
    for (let dy = 0; dy < h; dy++)
      for (let dx = 0; dx < w; dx++) {
        const i = index(x + dx, y + dy);
        source.fill(24, 4 * i, 4 * i + 3);
        if (kept) result.fill(24, 4 * i, 4 * i + 3);
        else context.pageMask[i] = 1;
        if (detected) logits[i] = 10;
      }
  };
  for (const y of [35, 55, 75, 94]) mark(40, y, 14, 11, false);
  mark(40, 111, 3, 8, true);
  mark(40, 122, 3, 3, true);
  mark(79, 34, 12, 14, false);
  mark(81, 52, 8, 3, true, false);
  const edit: PaperEdit = {
    page,
    working: { assetPath: page.imagePath, width, height, bitmap: source },
    options: {
      inpaintingEngine: { model },
      bubbleLayoutConstraintBlockIds: [block.id],
      sourceEraseConstraintsByBlock: { [block.id]: owner },
      typographySegmentation: {
        imageWidth: width,
        imageHeight: height,
        detections: [text],
      },
    },
    runner: { illustratedTitleOptions: () => ({}) },
  };
  const erase = () => pasteMeasuredPaper(context, result, width, edit);
  return { page, block, owner, context, source, result, edit, erase, mark };
}

export function straddlingStroke() {
  const sample = printedBalloon();
  const { block, page, owner, mark, context, edit, result, source } = sample;
  const peer = structuredClone(block);
  peer.id = "lower";
  peer.bbox = pixelsToBbox({ x: 56, y: 67, w: 26, h: 69 }, width, height);
  page.blocks.push(peer);
  const lower = { bounds: owner.bounds, data: new Uint8Array(width * height) };
  for (let y = 78; y < 135; y++)
    for (let x = 56; x < 82; x++) {
      lower.data[index(x, y)] = 1;
      owner.data[index(x, y)] = 0;
    }
  const options = edit.options;
  options.sharedInpaintGroupIdsByBlock = {
    [block.id]: ["connected"],
    lower: ["connected"],
  };
  options.bubbleLayoutConstraintBlockIds = [block.id, "lower"];
  options.sourceEraseConstraintsByBlock = { [block.id]: owner, lower };
  context.validationBlockIds.push("lower");
  mark(62, 54, 14, 13, false);
  mark(63, 86, 12, 12, false);
  mark(64, 70, 9, 3, true, false);
  mark(62, 75, 13, 3, true, false);
  mark(68, 78, 5, 5, true, false);
  for (let i = 0; i < context.pageMask.length; i++)
    if (context.pageMask[i] && i % 3 !== 0) source[4 * i] += 8;
  result[4 * index(64, 71)] += 7;
  return { ...sample, lower, options, peer };
}
