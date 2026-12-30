import { expect, it } from "vitest";
import { makeFilledDetection } from "./koharuTypographyMask.fixture";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { crossedBalloonPaper } from "../src/main/inpainting/crossedBalloonPaper";
import { pasteQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";

function exposedPaper(u: number, v: number, at: number) {
  const rail = 28;
  let g = u < rail && u > at && v < 51 ? 198 : 255;
  if ((v <= 7 || v >= 194) && Math.abs(u - rail) <= 1)
    g = u === rail ? 6 : u < rail ? 114 : 74;
  if (v <= 17 || (v >= 157 && v <= 194)) {
    const radius = v <= 17 ? 0.96 : 0.56;
    const alpha = Math.max(0, Math.min(1, radius + 0.5 - Math.abs(u - at)));
    g = Math.round(g + (5 - g) * alpha);
  }
  return g;
}
function dividerScene(mirror = false, invert = false) {
  const word = { x: 134, y: 76, w: 74, h: 174 };
  const s = paperScene(word, 22);
  const { b, width, height, bitmap, detect, layout, segmentation } = s;
  s.selection.blockIds = [b.id];
  s.selection.workflowDialogueRunId = received(s.page);
  b.bubbleLayout = layout;
  const X = (u: number) => word.x + (mirror ? word.w - 1 - u : u);
  const Y = (v: number) => word.y + (invert ? word.h - 1 - v : v);
  const index = (u: number, v: number) => Y(v) * width + X(u);
  const panel = makeFilledDetection("panel", 3, [
    mirror ? 0 : X(28),
    0,
    mirror ? X(28) : width,
    height,
  ]);
  segmentation.detections.push(panel);
  const balloon = detect("bubble", { x: 0, y: 0, w: width, h: height }, false);
  const text = detect("text", word, false);
  for (let v = -52; v < 230; v++)
    for (let u = -50; u < 100; u++) {
      const i = index(u, v);
      const first = 12 + 0.95 * (v - 17),
        last = 39 - 0.16 * (v - 157);
      const at =
        v <= 17
          ? first
          : v >= 157
            ? last
            : Math.min(first, 31 + 0.35 * (v - 37), last, 44);
      if (u < at) balloon[i] = 10;
      let g = exposedPaper(u, v, at);
      const center = v < 34 ? 26 : v < 49 ? 33 : 43;
      if (v >= 9 && v <= 155 && Math.abs(u - center) < 8 && v % 8 < 4) {
        g = 0;
        text[i] = 10;
      }
      bitmap.fill(g, 4 * i, 4 * i + 3);
    }
  return { ...s, mask: plane(word), index, balloon, text, panel };
}

function render(s: ReturnType<typeof dividerScene>) {
  const { selection, b, mask, index, width, bitmap } = s;
  const patch = crossedBalloonPaper(selection, b, mask);
  if (!patch) throw Error("Expected a measured rim and panel");
  const result = Buffer.from(bitmap);
  pasteQwenPaperGradient(patch, result, width);
  return (x: number, y: number) => result[4 * index(x, y)];
}

it.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true],
])(
  "connects the thin rim without painting the divider inside (mirror=%s, invert=%s)",
  (mirror, invert) => {
    const scene = dividerScene(mirror, invert);
    const at = render(scene);
    expect(at(20, 17)).toBe(198);
    expect(at(28, 19)).toBe(6);
    expect(at(28, 60)).toBe(255);
    expect(at(44, 66)).toBe(255);
    const minima = [],
      widths = [];
    for (let y = 14; y <= 161; y++) {
      const row = Array.from({ length: 50 }, (_, i) => at(i + 5, y));
      minima.push(Math.min(...row));
      if (y > 46) widths.push(row.filter((v) => v < 145).length);
    }
    expect(Math.max(...minima)).toBeLessThan(135);
    expect(Math.max(...widths)).toBeLessThanOrEqual(2);
  },
);

it("keeps the native ownership mask, unselected pen and shoulder unchanged", () => {
  const scene = dividerScene(),
    { word, mask, bitmap, index } = scene;
  const original = Buffer.from(bitmap);
  mask.data[17 * word.w + 20] = 0;
  const before = mask.data.slice();
  const at = render(scene);
  expect(at(20, 17)).toBe(0);
  expect(at(22, 17)).toBe(198);
  for (const [x, y] of [
    [28, -4],
    [7, 12],
    [38, 166],
    [28, 209],
  ])
    expect(at(x, y)).toBe(original[4 * index(x, y)]);
  expect(mask.data).toEqual(before);
  expect(original.equals(bitmap)).toBe(true);
});

const negative: Record<
  string,
  (s: ReturnType<typeof dividerScene>) => unknown
> = {
  "duplicate divider": (s) => s.segmentation.detections.push(s.panel),
  "two plausible balloons": (s) =>
    s.segmentation.detections.push(s.segmentation.detections[1]),
  "overlapping reading": (s) => s.page.blocks.push({ ...s.b, id: "neighbor" }),
  "manual layout": (s) => {
    s.b.bubbleLayout = { ...s.layout, origin: "manual" };
  },
  "no letter scale": (s) => {
    delete s.b.sourceFontFacePx;
  },
  "empty ownership": (s) => s.mask.data.fill(0),
  "drawing on the exterior bank": (s) => s.paint(189, 96, 18, 130, 156),
  "interrupted opposite rail": (s) =>
    s.bitmap.fill(255, 4 * s.index(28, 209), 4 * s.index(28, 209) + 3),
  "arm belongs to text": (s) => {
    for (let i = 2; i < 10; i++) s.text[s.index(12 - i, 17 - i)] = 10;
  },
  "empty native print": (s) => s.text.fill(-10),
  "unmeasured print": (s) => s.segmentation.detections.pop(),
  "both banks inside": (s) => s.balloon.fill(10),
  "uncertain wedge": (s) => {
    for (let y = 0; y < 17; y++)
      for (let x = 13; x < 26; x++) {
        const k = 4 * s.index(x, y);
        if (s.bitmap[k] === 198) s.bitmap.fill(250, k, k + 3);
      }
  },
  "unreliable detection": (s) => {
    s.panel.score = 0.52;
  },
  "editor selection": (s) => {
    s.selection.workflowDialogueRunId = undefined;
  },
  "prior work": (s) => {
    s.page.inpaintedImagePath = "saved.png";
  },
  "existing mask": (s) => {
    s.page.inpaintMaskPath = "image-mask.png";
  },
  "protected page": (s) => {
    Object.assign(s.selection, { hasProtectedMask: true });
  },
  "colored surface": (s) => {
    s.bitmap[4 * s.index(23, 17) + 2] = 85;
  },
};
it.each(Object.entries(negative))(
  "does not reconstruct a split rim with %s",
  (_why, change) => {
    const scene = dividerScene();
    change(scene);
    expect(
      crossedBalloonPaper(scene.selection, scene.b, scene.mask),
    ).toBeUndefined();
  },
);
