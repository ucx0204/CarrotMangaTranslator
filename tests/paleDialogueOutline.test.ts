import { assert, expect, it } from "vitest";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import {
  selectedPaperGradient,
  pasteQwenPaperGradient,
  measureQwenPaperGradient,
} from "../src/main/inpainting/qwenPaperGradient";
import { readWindowMaskPixel as read } from "../src/main/inpainting/koharuTypographyMask";
import { expandRect } from "../src/main/inpainting/maskGeometry";
import { distances } from "../src/main/inpainting/dialogueRingingEvidence";
import { paleDialogueOutline } from "../src/main/inpainting/paleDialogueOutline";
import type { InkSample } from "../src/main/inpainting/qwenAutomaticDialogue";

const level = 235;
function sheet() {
  const s = paperScene({ x: 102, y: 72, w: 132, h: 181 });
  const { b, page, word, selection, paint, detect, width, height } = s;
  const frame = expandRect(word, width, height, 14),
    owner = plane(expandRect(word, width, height, 24));
  selection.workflowDialogueRunId = received(page);
  selection.bubbleLayoutConstraintBlockIds = [b.id];
  selection.blockIds = [b.id];
  selection.sourceEraseConstraintsByBlock = { [b.id]: owner };
  b.bubbleLayout = s.layout;
  const shape = detect("bubble", owner.bounds);
  const text = detect("text", word);
  paint(0, 0, width, height, level);
  const tips: number[][] = [];
  for (const y of [88, 119, 150, 181, 212])
    for (const x of [118, 148, 178, 208]) {
      paint(x - 2, y - 2, 14, 18, 248);
      paint(x, y, 10, 14, 15);
      // Lower-contrast white edge beyond the existing antialiased margin.
      const xx = x - 4,
        yy = y + 2 + ((x + y) % 5);
      paint(xx, yy, 1, 3, 246);
      tips.push([xx, yy]);
    }
  const at = (x: number, y: number) => 4 * (y * width + x);
  const k = (x: number, y: number) => (y - frame.y) * frame.w + x - frame.x;
  const run = () => selectedPaperGradient(selection, b, word, frame);
  return { ...s, frame, owner, shape, text, run, tips, at, k };
}

it("replaces only the thin light fringe on matte paper and keeps the two adjacent pen lines", () => {
  const s = sheet(),
    { bitmap, width, paint, owner, at, tips } = s;
  paint(128, 233, 79, 1, 194);
  paint(128, 236, 79, 1, 194);
  const original = Buffer.from(bitmap),
    guard = owner.data.slice();
  const patch = s.run();
  assert.isDefined(patch);
  const result = Buffer.from(bitmap);
  pasteQwenPaperGradient(patch, result, width);
  for (const [x, y] of tips) {
    expect(read(patch, x, y)).toBe(1);
    expect(result[at(x, y)]).toBe(level);
    expect(read(patch, x - 2, y)).toBe(0);
  }
  for (const y of [233, 236]) expect(result[at(135, y)]).toBe(194);
  expect(result[at(118, 88)]).toBe(level);
  expect(bitmap.equals(original)).toBe(true);
  expect(Buffer.from(owner.data).equals(guard)).toBe(true);
});
function proof() {
  const s = sheet(),
    { bitmap, width, word, frame, b, selection } = s;
  let sample: InkSample | undefined;
  measureQwenPaperGradient(bitmap, width, frame, word, true, (v) => {
    sample = v;
  });
  assert.isDefined(sample);
  const raw = { sample, word, width, bitmap };
  const before = Buffer.from(sample.data);
  const recover = () => paleDialogueOutline(selection, b, raw, distances);
  return { ...s, sample, before, recover };
}
type Example = ReturnType<typeof proof>;
const unsafe: [string, (s: Example) => void][] = [
  [
    "previous run",
    (s) => {
      s.page.inpaintedImagePath = "clean.png";
    },
  ],
  [
    "manual selection",
    (s) => {
      s.selection.blockId = s.b.id;
    },
  ],
  [
    "unregistered detection",
    (s) => {
      s.text.fill(-10);
    },
  ],
  [
    "disjoint image",
    (s) => {
      s.shape.fill(-10);
    },
  ],
  [
    "owner clipped",
    (s) => {
      s.owner.data.fill(0);
    },
  ],
  [
    "dark paper",
    (s) => {
      s.sample.pixels.fill(130);
    },
  ],
  [
    "white paper",
    (s) => {
      s.sample.pixels.fill(255);
    },
  ],
  [
    "unrelated bright art",
    (s) => {
      s.bitmap.fill(255);
    },
  ],
  [
    "coloured stroke",
    (s) => {
      s.bitmap[s.at(118, 88)] = 0;
    },
  ],
  [
    "transparent source",
    (s) => {
      s.bitmap[s.at(118, 88) + 3] = 0;
    },
  ],
  [
    "repeated screen",
    (s) => {
      for (let y = 61; y < 265; y++)
        for (let x = 90; x < 245; x += 2)
          if (!s.sample.data[s.k(x, y)]) s.paint(x, y, 1, 1, 225);
    },
  ],
  [
    "uneven shade",
    (s) => {
      for (let y = 61; y < 148; y++)
        for (let x = 90; x < 168; x++)
          if (!s.sample.data[s.k(x, y)]) s.paint(x, y, 1, 1, 225);
    },
  ],
  [
    "already clean",
    (s) => {
      for (const [x, y] of s.tips) s.paint(x, y, 1, 3, level);
    },
  ],
];
it.each(unsafe)("keeps the first mask on %s", (_, change) => {
  const z = proof();
  change(z);
  z.recover();
  expect(z.before.equals(z.sample.data)).toBe(true);
});
it("does not cut through a thin white line or a dark bank running into the print", () => {
  const s = proof(),
    { tips, paint, k, sample } = s;
  const [[x, y], [u, v], [a, d]] = tips;
  paint(x - 6, y, 6, 1, 250);
  paint(u - 1, v, 1, 4, 219);
  s.shape[d * s.width + a] = -10;
  s.recover();
  for (const [x, y] of tips.slice(0, 3)) expect(sample.data[k(x, y)]).toBe(0);
  expect(sample.data[k(tips[4][0], tips[4][1])]).toBe(1);
});
