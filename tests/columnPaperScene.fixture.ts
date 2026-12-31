import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import type { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { clippedBalloonPrint } from "../src/main/inpainting/clippedBalloonPrint";
import { guardDialogueArt } from "../src/main/inpainting/dialoguePaperArt";

export function clipped(offset = 12, count = 7) {
  const s = paperScene({ x: 111, y: 70, w: 93, h: 192 });
  const { b, page, word, width, height, selection, layout, paint, detect } = s;
  const bounds = { x: 70, y: 36, w: 180, h: 264 };
  const owner = plane(bounds);
  const at = (x: number, y: number) => y * width + x;
  const local = (x: number, y: number) =>
    (y - bounds.y) * bounds.w + x - bounds.x;
  selection.workflowDialogueRunId = received(page);
  selection.bubbleLayoutConstraintBlockIds = [b.id];
  selection.sourceEraseConstraintsByBlock = { [b.id]: owner };
  selection.blockIds = [b.id];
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
  const box = { ...word, y: word.y + offset, h: word.h - offset };
  detect("bubble", bounds);
  const logits = detect("text", box, false);
  paint(70, 36, 180, 264, 10);
  paint(73, 39, 174, 258, 255);
  // A panel rule beyond the paper, and a tiny island of screentone.
  paint(65, 197, 5, 4, 22);
  paint(251, 112, 1, 1, 25);
  function ink(x: number, y: number, w: number, h: number) {
    paint(x, y, w, h, 12);
    for (let j = y; j < y + h; j++)
      if (j >= box.y) logits.fill(10, at(x, j), at(x + w, j));
  }
  ink(180, 74, 4, 22);
  ink(180, 76, 16, 3);
  ink(180, 90, 16, 3);
  for (let i = 0; i < count; i++) ink(148, 83 + i * 24, 9, 15);
  ink(185, 119, 3, 5);
  const run = () => clippedBalloonPrint(selection, b, word);
  return { ...s, owner, run, logits, at, local, ink };
}

export function sharedColumn() {
  const s = paperScene({ x: 110, y: 76, w: 36, h: 196 });
  const { selection, b, word, layout, width, height, paint, detect, page } = s;
  const other = { x: 162, y: 85, w: 55, h: 150 };
  const peer = {
    ...b,
    id: "other",
    bbox: pixelsToBbox(other, width, height),
    sourceText: "あれかな",
  };
  page.blocks.push(peer);
  const ids = [b.id, peer.id];
  selection.blockIds = ids;
  selection.bubbleLayoutConstraintBlockIds = ids;
  selection.sharedInpaintGroupIdsByBlock = {
    [b.id]: ["pair"],
    [peer.id]: ["pair"],
  };
  selection.selectedDialogue = new Set(ids);
  const left = { x: 104, y: 49, w: 48, h: 258 };
  const right = { x: 152, y: 49, w: 94, h: 258 };
  const owner = plane(left);
  selection.sourceEraseConstraintsByBlock = {
    [b.id]: owner,
    [peer.id]: plane(right),
  };
  selection.workflowDialogueRunId = received(page);
  for (const block of page.blocks) {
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
    block.renderBbox = pixelsToBbox(
      block.id === b.id ? left : right,
      width,
      height,
    );
    block.renderBboxSpace = "normalized_1000";
  }
  detect("bubble", { x: 103, y: 35, w: 145, h: 280 });
  const print = detect("text", word, false);
  detect("text", other);
  const at = (x: number, y: number) => y * width + x;
  paint(162, 98, 20, 13, 12);
  for (let y = 57; y < 290; y++)
    paint(108 + Math.floor((y - 160) ** 2 / 2000), y, 2, 1, 19);
  paint(103, 91, 4, 2, 33);
  for (let y = 84; y < 259; y += 23) {
    paint(119, y, 13, 12, 4);
    for (let j = y; j < y + 12; j++) print.fill(10, at(119, j), at(132, j));
  }
  paint(117, 88, 1, 4, 236);
  paint(116, 88, 1, 4, 240);
  const run = () => clippedBalloonPrint(selection, b, word);
  return { ...s, peer, owner, print, at, run };
}

type Options = Parameters<typeof buildPatternPageMask>[0];
export function denseColumn(mirror = false, source = "今年は雪が降りますか…") {
  const word = { x: 81, y: 70, w: 82, h: 214 };
  const g = paperScene(word, 22),
    { width, height, b, page, bitmap, detect, selection, layout } = g;
  const x0 = (x: number) => (mirror ? 243 - x : x);
  const at = (x: number, y: number) => width * y + x0(x);
  const outer = (y: number) => Math.round(78 + 0.0009 * (y - 184) ** 2);
  b.sourceText = source;
  const owner = plane({ x: mirror ? 72 : 95, y: 52, w: 77, h: 252 });
  const ids = [b.id];
  const run = received(page);
  selection.workflowDialogueRunId = run;
  selection.blockIds = selection.bubbleLayoutConstraintBlockIds = ids;
  selection.sourceEraseConstraintsByBlock = { [b.id]: owner };
  b.renderBbox = pixelsToBbox(owner.bounds, width, height);
  b.renderBboxSpace = "normalized_1000";
  b.bubbleLayout = {
    ...layout,
    sourceImageRevision: "first",
    modelId: "lettering",
    regions: [
      { spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }] },
    ],
  };
  const balloon = detect("bubble", { x: 60, y: 33, w: 144, h: 282 });
  const print = detect("text", word, false);
  function draw(
    x: number,
    y: number,
    w: number,
    h: number,
    tone = 18,
    hits = w,
  ) {
    for (let i = 0; i < w; i++)
      for (let j = 0; j < h; j++) {
        const n = at(x + i, y + j);
        bitmap.fill(tone, 4 * n, 4 * n + 3);
        print[n] = i < hits ? 10 : -10;
      }
  }
  for (let y = 40; y < 307; y++) {
    const x = outer(y);
    draw(x, y, 2, 1, 19, 0);
    draw(x + 2, y, 1, 1, 222, 0);
  }
  for (let y = 73; y <= 249; y += 22) {
    for (const x of [103, 132]) {
      draw(x + 4, y, 5, 14);
      draw(x, y + 4, 14, 5);
    }
  }
  draw(149, 122, 6, 8, 19, 2);
  draw(152, 141, 5, 7, 27, 2);
  draw(108, 264, 4, 4);
  draw(108, 271, 4, 4, 19, 0);
  draw(108, 278, 4, 4);
  draw(99, 126, 1, 1, 231, 0);
  const o: Options = {
    page,
    bitmap,
    width,
    height,
    conditionOnTypography: true,
    mode: "flux-region",
    blockIds: ids,
    measureIdeogramOutline: true,
    measureQwenBrush: false,
    typographySegmentation: g.segmentation,
    sourceEraseConstraintsByBlock: selection.sourceEraseConstraintsByBlock,
    bubbleLayoutConstraintBlockIds: ids,
    workflowDialogueRunId: run,
  };
  const execute = () => clippedBalloonPrint(selection, b, word);
  return { ...g, owner, o, at, outer, draw, print, balloon, execute };
}

export function shadedRibbon() {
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
