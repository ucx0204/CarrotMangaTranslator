import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import {
  expandRect,
  bboxToPixelRect,
} from "../src/main/inpainting/maskGeometry";
import { selectedPaperGradient } from "../src/main/inpainting/qwenPaperGradient";

// The straight strips outside the reading include the curved pen and white
// artwork, so only interior samples identify the actual paper.
export function shade(horizontal = false, reverse = false) {
  const word = { x: 142, y: 92, w: 124, h: 164 };
  const scene = paperScene(word),
    { b, page, width, height, bitmap, paint, detect, selection, layout } =
      scene;
  const workflowDialogueRunId = received(page);
  const bounds = expandRect(word, width, height, 25),
    frame = expandRect(word, width, height, 14),
    owner = plane(bounds, 0);
  const o = {
    ...selection,
    mode: "flux-region" as const,
    workflowDialogueRunId,
    blockIds: [b.id],
    sourceEraseConstraintsByBlock: { [b.id]: owner },
    bubbleLayoutConstraintBlockIds: [b.id],
  };
  const at = (x: number, y: number) => y * width + x;
  const level = (x: number, y: number) => {
    const t = horizontal
      ? (x - bounds.x) / bounds.w
      : (y - bounds.y) / bounds.h;
    return Math.round(196 - 88 * (reverse ? 1 - t : t));
  };
  b.bubbleLayout = {
    ...layout,
    regions: [
      { spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }] },
    ],
    sourceImageRevision: "original",
    modelId: "balloons",
  };
  b.renderBbox = pixelsToBbox(bounds, width, height);
  b.renderBboxSpace = "normalized_1000";
  for (let y = 0; y < bounds.h; y++)
    for (let x = 0; x < bounds.w; x++) {
      const u = (2 * x + 1) / bounds.w - 1,
        v = (2 * y + 1) / bounds.h - 1,
        d = u * u + v * v;
      if (d > 1) continue;
      const xx = x + bounds.x,
        yy = y + bounds.y;
      if (d < 0.94) owner.data[y * bounds.w + x] = 1;
      paint(xx, yy, 1, 1, d < 0.94 ? level(xx, yy) : 8);
    }
  const paper = Buffer.from(bitmap);
  detect("bubble", bounds);
  const core = detect("text", word, false);
  const letter = (x: number, y: number) => {
    paint(x - 3, y - 3, 12, 23, 255);
    paint(x - 3, y + 1, 24, 11, 255);
    paint(x, y, 6, 17, 6);
    paint(x, y + 4, 18, 5, 6);
    for (let i = 0; i < 17; i++) {
      const begin = at(x, y + i);
      core.fill(10, begin, begin + (i >= 4 && i < 9 ? 18 : 6));
    }
  };
  for (const x of [163, 196, 231])
    for (const y of [112, 143, 174, 205, 225]) letter(x, y);
  const patch = () => selectedPaperGradient(o, b, word, frame, bboxToPixelRect);
  return { ...scene, o, core, paper, level, at, owner, frame, patch };
}

export function quietPair(level = 194, grain = 4) {
  const scene = paperScene({ x: 158, y: 96, w: 31, h: 77 }, 18);
  const {
    b,
    page,
    width,
    height,
    word,
    detect,
    paint,
    bitmap,
    layout,
    selection,
  } = scene;
  b.sourceText = "レンゲ";
  const other = { x: 87, y: 151, w: 36, h: 49 };
  const peer = {
    ...b,
    id: "peer",
    sourceText: "はい",
    bbox: pixelsToBbox(other, width, height),
  };
  page.blocks.push(peer);
  const workflowDialogueRunId = received(page),
    ids = page.blocks.map((b) => b.id);
  const bounds = { x: 128, y: 71, w: 96, h: 137 },
    owner = plane(bounds),
    left = plane({ x: 57, y: 126, w: 98, h: 124 });
  for (const block of page.blocks) {
    const r = block === b ? bounds : left.bounds;
    block.bubbleLayout = {
      ...layout,
      regions: [
        {
          spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }],
        },
      ],
      sourceImageRevision: "original",
      modelId: "balloons",
    };
    block.renderBbox = pixelsToBbox(r, width, height);
    block.renderBboxSpace = "normalized_1000";
    detect("bubble", r);
  }
  const o = {
    ...selection,
    mode: "flux-region" as const,
    workflowDialogueRunId,
    blockIds: ids,
    bubbleLayoutConstraintBlockIds: ids,
    sharedInpaintGroupIdsByBlock: { [b.id]: ["joined"], [peer.id]: ["joined"] },
    sourceEraseConstraintsByBlock: { [b.id]: owner, [peer.id]: left },
  };
  const at = (x: number, y: number) => y * width + x;
  for (let y = 72; y < 207; y++)
    for (let x = 130; x < 223; x++)
      paint(x, y, 1, 1, level + ((x + y) & 1 ? grain : -grain));
  paint(128, 126, 27, 82, 255);
  paint(154, 126, 1, 82, 14);
  const paper = Buffer.from(bitmap);
  const adjacent = detect("text", other, false);
  for (const top of [155, 178]) {
    paint(95, top, 12, 13, 0);
    for (let y = top; y < top + 13; y++)
      adjacent.fill(10, at(95, y), at(107, y));
  }
  const core = detect("text", word, false);
  for (const y of [100, 124, 148]) {
    paint(161, y - 3, 13, 23, 255);
    paint(166, y - 1, 17, 10, 255);
    paint(164, y, 7, 17, 6);
    paint(169, y + 2, 11, 4, 6);
    for (let i = 0; i < 17; i++) {
      const index = at(164, y + i);
      core.fill(10, index, index + (i >= 2 && i < 6 ? 16 : 7));
    }
  }
  const frame = expandRect(word, width, height, 14);
  return { ...scene, o, peer, owner, left, at, paper, frame };
}
