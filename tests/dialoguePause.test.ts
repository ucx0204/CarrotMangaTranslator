import { expect, it } from "vitest";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import {
  appendPatternValidationBinding,
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import type { PaperEdit } from "../src/main/inpainting/qwenPaperStops";

function line(kind: "short" | "long" | "columns" = "short") {
  const word =
    kind === "short"
      ? { x: 140, y: 70, w: 64, h: 170 }
      : kind === "long"
        ? { x: 140, y: 70, w: 28, h: 63 }
        : { x: 140, y: 70, w: 110, h: 115 };
  const scene = paperScene(word),
    { b, page, bitmap, width, height, detect, paint, segmentation } = scene;
  b.sourceText = "気付いて…";
  b.translatedText = "눈치채 줘…";
  if (kind === "columns") b.sourceDirection = "horizontal";
  const workflowDialogueRunId = received(page);
  const at = (x: number, y: number) => width * y + x;
  const x = kind === "short" ? 168 : 151;
  const top = kind === "short" ? 197 : 114;
  const pitch = kind === "short" ? 17 : 7;
  const size = kind === "short" ? 6 : 3;
  const detection =
    kind === "short"
      ? { ...word, h: 129 }
      : kind === "long"
        ? { ...word, h: 90 }
        : word;
  detect("text", detection);
  if (kind === "long") segmentation.detections[0].score = 0.25;
  const context = createEmptyPatternMaskContext(width, height);
  const owner = plane({
    ...word,
    h: top - word.y + (kind === "short" ? -7 : 4),
  });
  appendPatternValidationBinding(context, b.id, owner, undefined);
  paint(
    x - 3,
    top - (kind === "short" ? 48 : 21),
    11,
    kind === "short" ? 31 : 15,
    7,
  );
  const dots = Array.from(
    { length: kind === "short" ? 3 : 6 },
    (_, j) => top + pitch * j,
  );
  for (const y of dots) paint(x, y, size, size, 4);
  const result = Buffer.from(bitmap);
  for (let i = 0; i < owner.data.length; i++) {
    const q = at(word.x + (i % word.w), word.y + Math.floor(i / word.w));
    result.fill(255, q * 4, q * 4 + 3);
    context.pageMask[q] = 1;
  }
  const edit: PaperEdit = {
    page,
    options: {
      workflowDialogueRunId,
      blockIds: [b.id],
      typographySegmentation: segmentation,
      inpaintingEngine: { model: "ideogram-4.6-q4" },
    },
    working: { assetPath: page.imagePath, width, height, bitmap },
    runner: { illustratedTitleOptions: () => ({}) },
  };
  const apply = () => pasteMeasuredPaper(context, result, width, edit);
  return { ...scene, at, owner, result, context, edit, apply, dots, x, top };
}
it.each(["short", "long", "columns"] as const)(
  "finishes %s pauses only on supporting paper",
  (kind) => {
    const s = line(kind);
    const original = Buffer.from(s.result);
    s.apply();
    for (const y of s.dots) {
      const i = s.at(s.x + 1, y + 1);
      expect(s.result[i * 4]).toBe(255);
      expect(s.context.pageMask[i]).toBe(1);
      expect(s.bitmap[i * 4]).toBe(4);
    }
    expect(s.result.equals(original)).toBe(false);
    const first = Buffer.from(s.result);
    s.apply();
    expect(s.result.equals(first)).toBe(true);
  },
);
it("keeps a nearby hand contour and never clears a stroke redrawn through a stop", () => {
  const s = line();
  const [a, b, c] = s.dots;
  const point = s.at(s.x - 2, b + 3);
  s.result.fill(0, point * 4, point * 4 + 3);
  s.apply();
  expect(s.result[4 * point]).toBe(0);
  expect(s.result[4 * s.at(s.x, b)]).toBe(4);
  for (const y of [a, c]) expect(s.result[4 * s.at(s.x, y)]).toBe(255);
});
type S = ReturnType<typeof line>;
const reject: [string, (s: S) => void][] = [
  [
    "prior erasure",
    (s) => {
      s.page.inpaintedImagePath = "previous.png";
    },
  ],
  [
    "protection",
    (s) => {
      s.edit.options.protectedMask = new Uint8Array(s.width * s.height);
    },
  ],
  [
    "manual crop",
    (s) => {
      s.edit.options.blockId = s.b.id;
    },
  ],
  [
    "no binding",
    (s) => {
      s.context.validationWindowMasks = [];
    },
  ],
  [
    "exclusion",
    (s) => {
      s.edit.options.excludedBlockIds = ["peer"];
    },
  ],
  [
    "new recognition",
    (s) => {
      s.b.sourceText = "そうだね…";
    },
  ],
  [
    "original without pause",
    (s) => {
      s.b.sourceText = "そうだね";
    },
  ],
  [
    "selected sound",
    (s) => {
      s.b.textRole = "sound";
    },
  ],
  [
    "untouched body",
    (s) => {
      s.result.set(s.bitmap);
    },
  ],
  [
    "invalidated mask",
    (s) => {
      s.owner.data.fill(0);
    },
  ],
  [
    "colour art",
    (s) => {
      s.bitmap[s.at(s.x + 1, s.top) * 4] = 220;
    },
  ],
  [
    "unmatched detector",
    (s) => {
      s.segmentation.detections = [];
    },
  ],
  [
    "second reading",
    (s) => {
      s.detect("text", s.word);
    },
  ],
  [
    "unequal pitch",
    (s) => {
      s.paint(s.x, s.dots[1], 6, 6, 255);
      s.paint(s.x, s.dots[1] + 8, 6, 6, 0);
    },
  ],
  [
    "missing stop",
    (s) => {
      s.paint(s.x, s.top, 6, 6, 255);
    },
  ],
];
it.each(reject)("skips %s", (label, mutate) => {
  const s = line();
  mutate(s);
  const before = Buffer.from(s.result);
  s.apply();
  expect(s.result.equals(before), label).toBe(true);
});
it("requires a verified leading stop and a detector spanning an extended pause", () => {
  const fresh = line("long");
  fresh.owner.data.fill(0, 42 * fresh.owner.bounds.w);
  const weak = line("long");
  weak.segmentation.detections[0].score = 0.14;
  const drift = line("long");
  drift.segmentation.detections[0].box[0] -= 18;
  const moved = line("long");
  moved.segmentation.detections[0].box[3] += 35;
  for (const s of [fresh, weak, drift, moved]) {
    const before = Buffer.from(s.result);
    s.apply();
    expect(s.result.equals(before)).toBe(true);
  }
});
