import { expect, it } from "vitest";
import {
  selectedPaperGradient,
  pasteQwenPaperGradient,
} from "../src/main/inpainting/qwenPaperGradient";
import { readWindowMaskPixel as read } from "../src/main/inpainting/koharuTypographyMask";
import { expandRect } from "../src/main/inpainting/maskGeometry";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";

function halo() {
  const s = paperScene({ x: 112, y: 64, w: 152, h: 236 });
  const { b, page, word, selection, paint, detect } = s;
  const frame = expandRect(word, s.width, s.height, 14);
  const owner = plane(expandRect(word, s.width, s.height, 24));
  selection.workflowDialogueRunId = received(page);
  selection.bubbleLayoutConstraintBlockIds = [b.id];
  selection.blockIds = [b.id];
  selection.sourceEraseConstraintsByBlock = { [b.id]: owner };
  b.bubbleLayout = s.layout;
  detect("bubble", owner.bounds);
  detect("text", word);
  // The rim lies just beyond the caption. Current paper samples retain
  // a pure white centre despite a short segment at the top right.
  paint(261, 119, 16, 4, 6);
  for (let y = 76; y < 284; y += 24)
    for (let x = 131; x < 255; x += 28) {
      paint(x, y, 7, 14, 18);
      for (const [u, v] of [
        [-4, 2],
        [10, 9],
        [2, -4],
        [3, 17],
      ])
        paint(x + u, y + v, 1, 1, 242 + ((x + y + v) % 5));
    }
  // Only the intersection is classified as aligned. It should stay
  // protected while the same reading's unrelated ringing disappears.
  for (const u of [127, 155, 183, 239]) paint(u, 78, 1, 1, 235);
  for (const v of [102, 174, 222]) paint(127, v, 1, 1, 235);
  const run = () => selectedPaperGradient(selection, b, word, frame);
  return { ...s, frame, owner, run };
}
it("keeps a coincident printed dot, and cleans adjacent ringing in the verified paper", () => {
  const s = halo(),
    { bitmap, width } = s;
  const original = Buffer.from(bitmap),
    mask = s.owner.data.slice();
  const patch = s.run();
  expect(patch).toBeDefined();
  if (!patch) return;
  const out = Buffer.from(bitmap);
  pasteQwenPaperGradient(patch, out, width);
  const at = (x: number, y: number) => out[4 * (y * width + x) + 1];
  expect(at(127, 78)).toBe(235);
  expect(read(patch, 127, 78)).toBe(0);
  expect(at(261, 119)).toBe(6);
  expect(at(137, 77)).toBe(255);
  expect(at(141, 85)).toBe(255);
  expect(at(183, 126)).toBe(255);
  expect(bitmap.equals(original)).toBe(true);
  expect(s.owner.data).toEqual(mask);
});
type Sample = ReturnType<typeof halo>;
const guarded: [string, (s: Sample) => void][] = [
  [
    "manual region",
    ({ b }) => {
      if (b.bubbleLayout) b.bubbleLayout.origin = "manual";
    },
  ],
  [
    "missing job",
    ({ selection }) => {
      selection.workflowDialogueRunId = undefined;
    },
  ],
  [
    "edited page",
    ({ page }) => {
      page.inpaintedImagePath = "previous.png";
    },
  ],
  [
    "selected on its own",
    ({ selection, b }) => {
      selection.blockId = b.id;
    },
  ],
  [
    "unselected dialogue",
    ({ selection }) => {
      selection.selectedDialogue = new Set();
    },
  ],
  [
    "old detector",
    ({ selection }) => {
      selection.width += 1;
    },
  ],
  [
    "protected region",
    ({ selection }) => {
      Object.assign(selection, { hasProtectedMask: true });
    },
  ],
  [
    "duplicate detector",
    ({ detect, word }) => {
      detect("text", word);
    },
  ],
  [
    "ordinary flat block",
    ({ selection }) => {
      selection.conditionOnTypography = false;
    },
  ],
  [
    "blank bank is not clean",
    ({ paint }) => {
      paint(176, 110, 1, 1, 240);
    },
  ],
  [
    "unassigned sheet",
    ({ segmentation }) => {
      segmentation.detections.shift();
    },
  ],
  [
    "single dark point",
    ({ paint }) => {
      paint(127, 78, 1, 1, 132);
    },
  ],
  [
    "dot matrix",
    ({ paint }) => {
      for (const x of [155, 183])
        for (const y of [102, 174, 222]) paint(x, y, 1, 1, 235);
    },
  ],
  [
    "dashed rule",
    ({ paint }) => {
      for (const x of [127, 155, 183, 239]) paint(x - 1, 78, 3, 1, 232);
    },
  ],
  [
    "paired dashes",
    ({ paint }) => {
      for (const x of [127, 155, 183, 239]) paint(x, 78, 2, 1, 232);
    },
  ],
  [
    "occupied gutter",
    ({ owner }) => {
      const { bounds: r } = owner;
      owner.data[(80 - r.y) * r.w + 135 - r.x] = 0;
    },
  ],
  [
    "bubble mask hole",
    ({ segmentation, width }) => {
      const mask = segmentation.detections[0].mask;
      if (mask) mask.logits[85 * width + 141] = -10;
    },
  ],
  [
    "shade under dot",
    ({ paint }) => {
      paint(141, 85, 1, 1, 216);
    },
  ],
  [
    "colored dust",
    ({ bitmap, width }) => {
      bitmap[4 * (85 * width + 141)] = 222;
    },
  ],
  [
    "faint different reading",
    ({ paint }) => {
      paint(141, 85, 1, 1, 246);
      paint(142, 85, 1, 1, 204);
    },
  ],
];
it.each(guarded)(
  "does not authorize the isolated dot under %s",
  (_, change) => {
    const s = halo();
    change(s);
    const original = Buffer.from(s.bitmap);
    const patch = s.run();
    expect(patch && read(patch, 141, 85)).not.toBe(1);
    expect(s.bitmap.equals(original)).toBe(true);
  },
);
it("keeps an independent reading inside the same bubble outside the narrow guard", () => {
  const s = halo();
  s.paint(141, 85, 1, 1, 216);
  const patch = s.run();
  expect(patch && read(patch, 141, 85)).toBe(0);
  expect(patch && read(patch, 141, 109)).toBe(1);
});
