import { assert, expect, it } from "vitest";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { overhangingDialoguePaper } from "../src/main/inpainting/overhangingDialoguePaper";
type Options = Parameters<typeof buildPatternPageMask>[0];

function scene(mirror = false) {
  const word = { x: 150, y: 97, w: 72, h: 164 };
  const s = paperScene(word, 20);
  const { page, b, bitmap, width, height, layout, segmentation, detect } = s;
  const box = { x: 105, y: 19, w: 70, h: 56 };
  const other = {
    ...b,
    id: "neighbour",
    bbox: pixelsToBbox(box, width, height),
  };
  b.sourceText = "あの子…";
  page.blocks.push(other);
  const run = received(page);
  other.bubbleLayout = layout;
  b.bubbleLayout = layout;
  const x0 = (x: number) => (mirror ? 2 * word.x + word.w - 1 - x : x);
  const at = (x: number, y: number) => y * width + x0(x);
  const pen = (x: number, y: number, g: number) =>
    bitmap.fill(g, 4 * at(x, y), 4 * at(x, y) + 3);
  const bubble = detect("bubble", { x: 60, y: 10, w: 291, h: 251 }, false);
  const ink = detect("text", word, false);
  detect("text", box);
  segmentation.detections[1].score = 0.31;
  const edge = (y: number) => 202 - 0.53 * (y - 130) - 0.004 * (y - 130) ** 2;
  for (let y = 11; y < 250; y++) {
    const cx = edge(y);
    for (let x = 68; x < 303; x++) {
      if (x < cx) bubble[at(x, y)] = 10;
      if (y > 114 && y < 169) continue;
      const d = Math.abs(cx - x) / Math.hypot(1, 0.53 + 0.008 * (y - 130));
      if (d < 2.3) pen(x, y, Math.round(255 - 250 * Math.min(1, 2.3 - d)));
    }
  }
  function bar(x: number, y: number, w: number, h: number) {
    for (let v = y; v < y + h; v++)
      for (let u = x; u < x + w; u++) {
        pen(u, v, 8);
        ink[at(u, v)] = 10;
      }
  }
  for (let y = 120; y < 163; y += 9) bar(Math.round(edge(y + 2)) - 8, y, 16, 5);
  bar(186, 174, 15, 7);
  bar(176, 190, 24, 5);
  bar(172, 204, 18, 12);
  bar(173, 232, 16, 5);
  pen(229, 156, 0);
  const owner = plane({ x: 140, y: 88, w: 91, h: 48 }),
    peer = plane(box),
    ids = [b.id, other.id];
  const o: Options = {
    page,
    width,
    height,
    bitmap,
    mode: "flux-region",
    blockIds: ids,
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    measureQwenBrush: false,
    workflowDialogueRunId: run,
    bubbleLayoutConstraintBlockIds: ids,
    sourceEraseConstraintsByBlock: { [b.id]: owner, [other.id]: peer },
    sharedInpaintGroupIdsByBlock: {
      [b.id]: ["common"],
      [other.id]: ["common"],
    },
    typographySegmentation: segmentation,
  };
  return { ...s, o, at, owner, peer, pen, ink, bubble, edge, other };
}

type Stage = ReturnType<typeof scene>;
it.each(["ideogram", "qwen", "flux"] as const)(
  "recognizes a separate, white-rimmed column crossing the end of the balloon for %s",
  (model) => {
    const s = scene(model !== "ideogram"),
      { o, b, word, at, bitmap, width, edge } = s;
    o.conditionOnTypography = model !== "flux";
    o.measureIdeogramOutline = model === "ideogram";
    o.measureQwenBrush = model === "qwen";
    const original = Buffer.from(bitmap),
      oldOwner = s.owner.data.slice();
    const ctx = buildPatternPageMask(o),
      patch = ctx.measuredPaper?.find((m) => m.blockId === b.id)?.patch;
    assert.isDefined(patch);
    const result = Buffer.from(bitmap);
    pasteQwenPaperGradient(patch, result, width);
    let escaped = 0;
    for (let i = 0; i < patch.data.length; i++) {
      if (!patch.data[i]) continue;
      const x = patch.bounds.x + (i % patch.bounds.w),
        y = patch.bounds.y + Math.floor(i / patch.bounds.w);
      if (
        x < word.x ||
        x >= word.x + word.w ||
        y < word.y ||
        y >= word.y + word.h ||
        !ctx.pageMask[y * width + x]
      )
        escaped++;
    }
    expect(escaped).toBe(0);
    for (let y = 112; y < 174; y++) {
      const cx = Math.round(edge(y)),
        row = [];
      for (let dx = -6; dx <= 6; dx++)
        if (result[4 * at(cx + dx, y)] < 115) row.push(dx);
      expect(row.length).toBeGreaterThanOrEqual(2);
      expect(row.length).toBeLessThanOrEqual(6);
      expect(Math.abs(row[0] + row[row.length - 1])).toBeLessThanOrEqual(6);
    }
    expect(result[4 * at(178, 210)]).toBe(255);
    expect(result[4 * at(175, 234)]).toBe(255);
    expect(result[4 * at(229, 156)]).toBe(0);
    const once = Buffer.from(result);
    pasteQwenPaperGradient(patch, result, width);
    expect(result.equals(once)).toBe(true);
    expect(bitmap.equals(original)).toBe(true);
    expect(Buffer.from(s.owner.data).equals(oldOwner)).toBe(true);
  },
);

const reasons: [string, (s: Stage) => void][] = [
  [
    "already painted",
    (s) => {
      s.page.inpaintedImagePath = "existing.png";
    },
  ],
  [
    "a different starting page",
    (s) => {
      s.o.width++;
    },
  ],
  [
    "missing evidence",
    (s) => {
      s.o.typographySegmentation = undefined;
    },
  ],
  [
    "stale segmentation",
    (s) => {
      s.segmentation.imageHeight--;
    },
  ],
  [
    "contextual handwriting",
    (s) => {
      s.o.typographySegmentation = {
        ...s.segmentation,
        contextualText: new Map([[s.b.id, s.owner]]),
      };
    },
  ],
  [
    "user layout",
    (s) => {
      s.b.bubbleLayout = { ...s.layout, origin: "manual" };
    },
  ],
  [
    "no grouping",
    (s) => {
      s.o.sharedInpaintGroupIdsByBlock = undefined;
    },
  ],
  [
    "another group",
    (s) => {
      s.o.sharedInpaintGroupIdsByBlock = {
        [s.b.id]: ["common"],
        [s.other.id]: ["other"],
      };
    },
  ],
  [
    "unselected",
    (s) => {
      s.o.blockIds = [s.other.id];
    },
  ],
  [
    "owner covers the entire column",
    (s) => {
      s.o.sourceEraseConstraintsByBlock = {
        [s.b.id]: plane(s.word),
        [s.other.id]: s.peer,
      };
    },
  ],
  [
    "no usable source mark",
    (s) => {
      s.o.sourceEraseConstraintsByBlock = { [s.b.id]: s.owner };
    },
  ],
  [
    "overlap with another text",
    (s) => {
      s.other.bbox = { ...s.b.bbox };
    },
  ],
  [
    "unassigned art",
    (s) => {
      s.detect("text", { x: 178, y: 202, w: 4, h: 6 });
    },
  ],
  [
    "protected peer",
    (s) => {
      s.o.sourceEraseConstraintsByBlock = {
        [s.b.id]: s.owner,
        [s.other.id]: plane({ x: 178, y: 208, w: 5, h: 6 }),
      };
    },
  ],
  [
    "a detached screen",
    (s) => {
      s.segmentation.detections[0].score = 0.4;
    },
  ],
  [
    "offset source",
    (s) => {
      s.segmentation.detections[1].box[0] -= 10;
    },
  ],
  [
    "weak text",
    (s) => {
      s.segmentation.detections[1].score = 0.2;
    },
  ],
  [
    "missing strokes",
    (s) => {
      s.ink.fill(-10);
    },
  ],
  [
    "colour",
    (s) => {
      s.bitmap[4 * s.at(171, 178)] = 195;
    },
  ],
  [
    "a printed background",
    (s) => {
      s.pen(183, 187, 181);
    },
  ],
  [
    "a curve interrupted by a neighbouring stroke",
    (s) => {
      s.pen(188, 154, 145);
    },
  ],
  [
    "a blank source",
    (s) => {
      s.bitmap.fill(255);
    },
  ],
  [
    "no contour",
    (s) => {
      for (let y = 0; y < 114; y++)
        for (let x = 150; x < 222; x++) s.pen(x, y, 255);
    },
  ],
  [
    "one ambiguous side",
    (s) => {
      s.bubble.fill(10);
    },
  ],
  [
    "dissimilar ink under the same box",
    (s) => {
      for (let y = 174; y < 240; y++)
        for (let x = 181; x < 187; x++) s.ink[s.at(x, y)] = -10;
    },
  ],
];
it.each(reasons)("leaves the original untouched for %s", (_, change) => {
  const s = scene();
  change(s);
  const before = Buffer.from(s.bitmap);
  expect(Boolean(overhangingDialoguePaper(s.o, s.b))).toBe(false);
  expect(before.equals(s.bitmap)).toBe(true);
});
