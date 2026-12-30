import { expect, it } from "vitest";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { completeCaptionReading } from "../src/main/inpainting/supplementaryCaptionReading";
import { expandRect } from "../src/main/inpainting/maskGeometry";
import { projectWindowMask } from "../src/main/inpainting/bubbleLayoutConstraintMask";
import type { FluxPlan } from "../src/main/inpainting/qwenSelectedPlan";

// Detector cuts the last cell. One truncated stem, one registered short stroke
// and one lower curve on white paper in the same vertical column.
function scene(direction: "horizontal" | "vertical" = "horizontal", x = 132) {
  const word = { x: 110, y: 88, w: 100, h: 114 },
    f = paperScene(word, 24);
  const { b, bitmap, page, paint, detect, selection, width, height } = f;
  b.sourceDirection = direction;
  b.sourceText = "時間はずいぶんかかった";
  b.translatedText = "시간이 꽤 걸렸다";
  const frame = expandRect(word, width, height, 16);
  const mask = plane(frame, 0),
    composite = plane(frame, 0),
    allowed = plane(frame);
  const pos = (dx: number, dy: number) =>
    (186 + dy - frame.y) * frame.w + x + dx - frame.x;
  function line(
    dx: number,
    dy: number,
    w: number,
    h: number,
    seen = h,
    write = seen,
    g = 21,
  ) {
    paint(x + dx, 186 + dy, w, h, g);
    for (let j = 0; j < h; j++)
      for (let i = 0; i < w; i++) {
        const index = pos(dx + i, dy + j);
        if (j < seen) mask.data[index] = 1;
        if (j < write) composite.data[index] = 1;
      }
  }
  for (const y of [-54, -27]) {
    line(4, y, 2, 21);
    line(0, y + 7, 17, 2);
  }
  line(3, 0, 2, 24, 8, 17);
  line(0, 4, 13, 2);
  line(13, 8, 11, 2, 1, 2);
  line(10, 16, 2, 8, 0);
  line(10, 22, 15, 2, 0);
  line(27, 18, 2, 3, 0);
  detect("text", word);
  const plan: FluxPlan = {
    constraint: allowed,
    featherPx: 16,
    modelMask: mask,
    compositeMask: composite,
    speechBubble: false,
    usesTypographySegmentation: true,
  };
  const o: Parameters<typeof completeCaptionReading>[0] = {
    ...selection,
    workflowDialogueRunId: received(page),
    blockIds: [b.id],
  };
  const run = () => completeCaptionReading(o, b, plan);
  const result = () => projectWindowMask(plan.compositeMask, frame);
  const sample = (dx: number, dy: number) => 4 * ((186 + dy) * width + x + dx);
  return {
    plan,
    o,
    b,
    bitmap,
    paint,
    pos,
    allowed,
    line,
    sample,
    word,
    detection: f.segmentation.detections[0],
    detect,
    run,
    mask,
    composite,
    result,
  };
}
it.each([
  ["vertical", 132],
  ["horizontal", 171],
] as const)(
  "completes the registered column regardless of OCR orientation %s",
  (direction, x) => {
    const f = scene(direction, x),
      was = Buffer.from(f.bitmap);
    const { plan, mask, composite, allowed, run, result, pos } = f;
    expect(composite.data[pos(3, 21)]).toBe(0);
    run();
    const actual = result();
    expect(actual[pos(3, 21)]).toBe(1);
    expect(actual[pos(22, 23)]).toBe(1);
    expect(actual[pos(27, 18)]).toBe(0);
    expect(actual[pos(4, -48)]).toBe(1);
    expect(plan.modelMask).toBe(mask);
    expect(plan.constraint).toBe(allowed);
    expect(mask.data[pos(22, 23)]).toBe(0);
    expect(f.bitmap.equals(was)).toBe(true);
    const prior = plan.compositeMask;
    run();
    expect(plan.compositeMask).toBe(prior);
  },
);
it("never crosses the approved region even when it only excludes the nearby white halo", () => {
  const f = scene();
  f.allowed.data[f.pos(5, 18)] = 0;
  f.run();
  expect(f.result()[f.pos(5, 18)]).toBe(0);
  expect(f.result()[f.pos(4, 18)]).toBe(1);
});
it("keeps an unpaired stroke with the same baseline", () => {
  const f = scene();
  for (let i = 13; i < 24; i++) f.mask.data[f.pos(i, 8)] = 0;
  f.run();
  expect(f.result()[f.pos(21, 23)]).toBe(0);
  expect(f.result()[f.pos(3, 20)]).toBe(1);
});
it("keeps the old core when only the white edging is truncated", () => {
  const f = scene();
  f.line(3, 0, 2, 24, 8, 24);
  f.line(10, 16, 2, 8);
  f.line(10, 22, 15, 2);
  f.run();
  expect(f.result()[f.pos(2, 21)]).toBe(1);
  expect(f.mask.data[f.pos(2, 21)]).toBe(0);
});
type Scene = ReturnType<typeof scene>;
const rejects: Record<string, (f: Scene) => void> = {
  noRegistration: (f) => f.mask.data.fill(0),
  singleRow: (f) => f.mask.data.fill(0, 0, f.pos(0, -31)),
  noConsent: (f) => (f.allowed.data[f.pos(4, 21)] = 0),
  peer: (f) => f.detect("bubble", { ...f.word, y: 211 }),
  weak: (f) => (f.detection.score = 0.2),
  thin: (f) => f.line(4, 21, 1, 35, 0),
  coloured: (f) => (f.bitmap[f.sample(1, 1)] = 23),
  transparent: (f) => (f.bitmap[f.sample(0, 1) + 3] = 220),
  manual: (f) => (f.o.hasProtectedMask = true),
  wrongSize: (f) => (f.b.sourceFontFacePx = 72),
  stale: (f) => (f.b.translatedText = "새 번역"),
  onTexture: (f) => f.paint(121, 180, 45, 37, 155),
  blurry: (f) => f.line(3, 0, 2, 24, 8, 17, 125),
};
it.each(Object.keys(rejects))(
  "ignores insufficient or protected evidence for %s",
  (key) => {
    const f = scene();
    rejects[key](f);
    f.run();
    expect(f.plan.compositeMask).toBe(f.composite);
  },
);
