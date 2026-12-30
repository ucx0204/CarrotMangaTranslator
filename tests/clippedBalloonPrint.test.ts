import { expect, it } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { clippedBalloonPrint } from "../src/main/inpainting/clippedBalloonPrint";
import { readWindowMaskPixel as read } from "../src/main/inpainting/koharuTypographyMask";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";

function clipped(offset = 12, count = 7) {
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
it("uses the verified interior only for the clipped cap and registered print", () => {
  const s = clipped();
  const patch = s.run();
  expect(patch).toBeDefined();
  if (!patch) return;
  expect([...patch.pixels]).toEqual([255, 255, 255]);
  for (const [x, y] of [
    [192, 76],
    [181, 88],
    [152, 90],
    [186, 121],
  ])
    expect(read(patch, x, y)).toBe(1);
  for (const [x, y] of [
    [68, 198],
    [70, 81],
    [226, 36],
    [251, 112],
    [173, 212],
    [216, 297],
  ])
    expect(read(patch, x, y)).toBe(0);
  expect(s.bitmap[4 * s.at(192, 76)]).toBe(12);
});
it("requires a clipped first glyph and independent print remaining inside", () => {
  expect(clipped(2).run()).toBeUndefined();
  expect(clipped(22).run()).toBeUndefined();
  expect(clipped(12, 3).run()).toBeUndefined();
});
type Scene = ReturnType<typeof clipped>;
const excluded: [string, (s: Scene) => void][] = [
  [
    "changed text",
    (s) => {
      s.b.translatedText += " 확인";
    },
  ],
  [
    "unselected reading",
    (s) => {
      s.selection.selectedDialogue = undefined;
    },
  ],
  [
    "shared reading",
    (s) => {
      s.selection.sharedInpaintGroupIdsByBlock = { [s.b.id]: ["pair"] };
    },
  ],
  [
    "manual job",
    (s) => {
      s.selection.workflowDialogueRunId = undefined;
    },
  ],
  [
    "mismatched sizes",
    (s) => {
      s.selection.width--;
    },
  ],
  [
    "missing scale",
    (s) => {
      s.b.sourceFontFacePx = undefined;
    },
  ],
  [
    "oversize print",
    (s) => {
      s.b.sourceFontFacePx = 70;
    },
  ],
  [
    "undetected label",
    (s) => {
      s.selection.typographySegmentation = undefined;
    },
  ],
  [
    "absent owner",
    (s) => {
      s.selection.sourceEraseConstraintsByBlock = undefined;
    },
  ],
  [
    "prior work",
    (s) => {
      s.page.inpaintMaskPath = "stored-mask";
    },
  ],
  [
    "neighbor",
    (s) => {
      s.page.blocks.push({ ...s.b, id: "neighbor" });
    },
  ],
  [
    "second detection",
    (s) => {
      s.detect("text", { x: 114, y: 96, w: 22, h: 46 });
    },
  ],
  [
    "unowned stroke",
    (s) => {
      s.owner.data[s.local(150, 88)] = 0;
    },
  ],
  [
    "rectangular marker",
    (s) => {
      s.logits.fill(10);
    },
  ],
  [
    "faded letters",
    (s) => {
      s.paint(145, 82, 14, 164, 237);
    },
  ],
  [
    "sparse text",
    (s) => {
      s.logits.fill(-10);
    },
  ],
  [
    "colour tint",
    (s) => {
      s.bitmap[4 * s.at(145, 78)] = 180;
    },
  ],
  [
    "open contour",
    (s) => {
      s.paint(70, 174, 4, 24, 255);
    },
  ],
  [
    "unregistered art",
    (s) => {
      s.paint(175, 150, 11, 18, 45);
    },
  ],
  [
    "unregistered cue",
    (s) => {
      s.paint(134, 146, 1, 1, 24);
    },
  ],
  [
    "extra dialogue",
    (s) => {
      s.paint(118, 179, 8, 9, 65);
    },
  ],
  [
    "outside original selection",
    (s) => {
      s.paint(116, 263, 4, 5, 11);
    },
  ],
  [
    "unregistered first glyph",
    (s) => {
      s.logits.fill(-10, s.at(177, 82), s.at(199, 97));
    },
  ],
  [
    "another clipped glyph",
    (s) => {
      s.ink(122, 75, 8, 21);
    },
  ],
  [
    "short noise",
    (s) => {
      s.paint(180, 74, 16, 8, 255);
      s.paint(180, 81, 4, 1, 10);
    },
  ],
  [
    "ruling through text",
    (s) => {
      s.ink(115, 145, 84, 2);
    },
  ],
  [
    "textured paper",
    (s) => {
      for (let y = 56; y < 259; y += 2) s.paint(79, y, 36, 1, 241);
    },
  ],
  [
    "registered shape at margin",
    (s) => {
      s.paint(180, 74, 16, 22, 10);
    },
  ],
  [
    "another speech balloon",
    (s) => {
      s.detect("bubble", { x: 67, y: 38, w: 149, h: 264 });
    },
  ],
];
it.each(excluded)("keeps the ordinary erasure route with %s", (_, mutate) => {
  const s = clipped();
  mutate(s);
  expect(!!s.run()).toBe(false);
});

function sharedColumn() {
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

it("separates a full-height pen line from a narrow shared reading, including light ringing", () => {
  const s = sharedColumn();
  const patch = s.run();
  expect(patch).toBeDefined();
  if (!patch) return;
  expect([...patch.pixels]).toEqual([255, 255, 255]);
  for (let y = 84; y < 259; y += 23) expect(read(patch, 124, y)).toBe(1);
  for (let y = 76; y < 272; y++)
    expect(read(patch, 108 + Math.floor((y - 160) ** 2 / 2000), y)).toBe(0);
  expect(read(patch, 116, 89)).toBe(1);
  expect(read(patch, 104, 92)).toBe(0);
  expect(read(patch, 163, 98)).toBe(0);
  expect(s.bitmap[4 * s.at(124, 84)]).toBe(4);
});
it("keeps an isolated pen point and its own pale fringe next to the column", () => {
  const s = sharedColumn();
  s.paint(134, 87, 1, 1, 110);
  s.paint(133, 87, 1, 1, 233);
  const patch = s.run();
  expect(patch).toBeDefined();
  if (!patch) return;
  expect(read(patch, 134, 87)).toBe(0);
  expect(read(patch, 133, 87)).toBe(0);
  expect(read(patch, 131, 87)).toBe(1);
});
it("accepts an independently registered accent above a supported column", () => {
  const s = sharedColumn();
  s.paint(119, 78, 3, 4, 17);
  for (let y = 78; y < 82; y++) s.print.fill(10, s.at(119, y), s.at(122, y));
  s.paint(118, 85, 1, 6, 174);
  const patch = s.run();
  expect(patch).toBeDefined();
  if (patch) expect(read(patch, 119, 79)).toBe(1);
});
it("leaves a clipped cap on the normal route if another reading enters its balloon", () => {
  const s = clipped();
  s.page.blocks.push({ ...s.b, id: "neighbour" });
  expect(!!s.run()).toBe(false);
});
type SharedColumn = ReturnType<typeof sharedColumn>;
const unsafeColumns: [string, (s: SharedColumn) => void][] = [
  ["a broken outline", (s) => s.paint(104, 100, 14, 4, 255)],
  [
    "a conflicting owner",
    (s) => {
      s.peer.bbox = s.b.bbox;
    },
  ],
  [
    "unknown letter scale",
    (s) => {
      s.b.sourceFontFacePx = undefined;
    },
  ],
  [
    "detector support on otherwise blank paper",
    (s) => {
      s.print[s.at(136, 193)] = 10;
    },
  ],
  [
    "only four body strokes",
    (s) => {
      s.paint(119, 175, 13, 88, 255);
      s.print.fill(-10, s.at(119, 175));
    },
  ],
  ["an actual contact", (s) => s.paint(109, 133, 12, 2, 5)],
  [
    "a weakly registered letter",
    (s) => s.print.fill(-10, s.at(119, 84), s.at(132, 93)),
  ],
  ["a secondary mark", (s) => s.paint(135, 129, 4, 4, 11)],
  ["a solid detector", (s) => s.print.fill(10)],
  [
    "a neighbouring owner",
    (s) => {
      s.owner.data.fill(
        0,
        (84 - s.owner.bounds.y) * s.owner.bounds.w,
        (87 - s.owner.bounds.y) * s.owner.bounds.w,
      );
    },
  ],
  ["a pen point inside the required gap", (s) => s.paint(133, 87, 1, 1, 110)],
  [
    "a dark halo",
    (s) => {
      for (let y = 84; y < 259; y += 23) s.paint(132, y, 2, 12, 221);
    },
  ],
  [
    "a coloured strip",
    (s) => {
      s.bitmap[4 * s.at(131, 89) + 1] = 240;
    },
  ],
  [
    "a stale receipt",
    (s) => {
      s.peer.translatedText += "!";
    },
  ],
  [
    "a moved column",
    (s) => {
      s.b.sourceDirection = "horizontal";
    },
  ],
  [
    "a missing owner",
    (s) => {
      s.selection.sourceEraseConstraintsByBlock = undefined;
    },
  ],
  [
    "a different source",
    (s) => {
      s.page.inpaintedImagePath = "erased.png";
    },
  ],
  [
    "no shared grouping",
    (s) => {
      s.selection.sharedInpaintGroupIdsByBlock = {};
    },
  ],
  [
    "a doubtful balloon",
    (s) => {
      s.segmentation.detections[0].score = 0.22;
    },
  ],
  [
    "incomplete segmentation",
    (s) => {
      s.selection.typographySegmentation = undefined;
    },
  ],
  ["an ambiguous second detection", (s) => s.detect("text", s.word)],
];
it.each(unsafeColumns)(
  "does not infer a narrow white column over %s",
  (_, change) => {
    const s = sharedColumn();
    change(s);
    expect(!!s.run()).toBe(false);
  },
);
