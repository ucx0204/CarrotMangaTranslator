import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import { clearedPoints } from "../src/main/pipeline/ideogramLetteringSoundClusters";
import { reviewedSoundInk } from "../src/main/pipeline/ideogramLetteringSoundInk";
import { motionSound } from "../src/main/pipeline/ideogramLetteringSoundMotion";
import {
  motionInkField,
  outlinedVerticalFrames,
} from "../src/main/pipeline/ideogramLetteringSoundVertical";
import { toPlainSoundEffectBlock } from "../src/shared/soundEffectBlocks";
import { makeBlock } from "./unifiedInpaintingUiFixtures";

type Mark = [number, number, number, number];
const target = { width: 180, height: 400 };
const upper: Mark[] = [
  [65, 40, 80, 20],
  [69, 148, 71, 18],
];
const lower: Mark[] = [
  [32, 234, 78, 18],
  [31, 343, 82, 19],
];
const gray = (value: number) => Buffer.from([value, value, value, 255]);
function stock(top = 15, bottom = 135) {
  const img = new PNG(target);
  img.data.fill(gray(top), 0, 4 * 180 * 200);
  img.data.fill(gray(bottom), 4 * 180 * 200);
  return img;
}

function paint(img: PNG, [x, y, w, h]: Mark, value: number, pad = 0) {
  for (let i = x - pad; i < x + w + pad; i++) {
    if (i < 0 || i >= img.width) continue;
    const row = y + Math.floor((i - x) * 0.17);
    for (let j = row - pad; j < row + h + pad; j++) {
      if (j < 0 || j >= img.height) continue;
      img.data.set(gray(value), 4 * (j * img.width + i));
    }
  }
}
function print(
  top: Mark[] = upper,
  bottom: Mark[] = lower,
  tone = 5,
  rim = 247,
) {
  const src = stock(),
    clean = stock();
  const marks = top.concat(bottom);
  for (const mark of marks) paint(src, mark, rim, 9);
  for (const mark of marks) paint(src, mark, tone);
  return { src, clean };
}
function frames({ src, clean }: ReturnType<typeof print>, text = "킁킁") {
  return outlinedVerticalFrames(src, clean, target, text);
}

it("reconstructs the first beat from an erased white surround despite unchanged black ink", () => {
  const pair = print(),
    { src, clean } = pair;
  const field = clearedPoints(src, clean, target);
  assert(field?.outlined);
  expect(field.points.every((p) => p.y >= 200)).toBe(true);
  const boxes = frames(pair);
  assert(boxes);
  expect(boxes).toHaveLength(2);
  expect(boxes[0]).toEqual({ x: 63, y: 40, w: 84, h: 137 });
  expect(boxes[1]).toEqual({ x: 29, y: 234, w: 86, h: 141 });
  expect(frames(pair, "두근")).toEqual(boxes);
  const inset = print(upper, [lower[0], [31, 336, 82, 19]]);
  const mapped = outlinedVerticalFrames(
    inset.src,
    inset.clean,
    { width: 90, height: 200 },
    "두근",
  );
  assert(mapped);
  expect(mapped[0].x).toBeCloseTo(((63 - 11) * 180) / 158);
  expect(mapped[1].y).toBeCloseTo(((234 - 24) * 400) / 352);
});

it.each(["와르르", "사박사박"])(
  "recovers a hidden lower syllable in a longer column of %s",
  (text) => {
    const src = stock(135, 15),
      clean = stock(135, 15);
    const pitch = src.height / text.length;
    const marks: Mark[] = Array.from(text).flatMap((_, i) =>
      [0.13, 0.62].map((ratio): Mark => [
        30 + (i % 2) * 15,
        Math.round((i + ratio) * pitch),
        74,
        12,
      ]),
    );
    for (const mark of marks) paint(src, mark, 247, 9);
    for (const mark of marks) paint(src, mark, 5);
    const boxes = frames({ src, clean }, text);
    assert(boxes);
    expect(boxes).toHaveLength(text.length);
    for (const [i, box] of boxes.entries()) {
      const center = box.y + box.h / 2;
      expect(Math.abs(center - (i + 0.5) * pitch)).toBeLessThan(pitch * 0.1);
    }
  },
);

function onPanel({ src, clean }: ReturnType<typeof print>) {
  for (const img of [src, clean]) {
    for (let y = 0; y < img.height; y++) {
      const start = y * img.width * 4;
      img.data.fill(255, start, start + 80);
      img.data.fill(255, start + 4 * (img.width - 20), start + 4 * img.width);
    }
  }
  const block = toPlainSoundEffectBlock({
    ...makeBlock(),
    textColor: "#111111",
    translatedText: "킁킁",
    sourceText: "クンクン",
    fontSizeIntent: "manual",
    outlineWidthPx: 5,
  });
  const ink = reviewedSoundInk(block, src, target);
  assert(ink);
  return { src, clean, ink };
}

it("keeps both alternate poses legible and clear of the edges", () => {
  const { src, clean, ink } = onPanel(print());
  const before = Buffer.from(src.data),
    plate = Buffer.from(clean.data);
  const style = motionSound(ink, src, src, "킁킁", target, clean);
  assert(style?.alternate);
  for (const [a, b] of [style.cells, style.alternate]) {
    expect(a.x + a.w / 2).toBeGreaterThan(b.x + b.w / 2);
    expect(a.y + a.h).toBeLessThan(b.y);
    expect(a.h).toBeGreaterThan(b.h * 0.85);
    expect(b.h).toBeGreaterThan(a.h * 0.85);
    for (const box of [a, b]) {
      const c = Math.abs(Math.cos(box.angle ?? 0)),
        s = Math.abs(Math.sin(box.angle ?? 0));
      const cx = box.x + box.w / 2,
        cy = box.y + box.h / 2;
      expect(
        Math.min(cx, src.width - cx) - (box.w * c + box.h * s) / 2,
      ).toBeGreaterThan(10);
      expect(
        Math.min(cy, src.height - cy) - (box.h * c + box.w * s) / 2,
      ).toBeGreaterThan(10);
    }
  }
  expect(before.equals(src.data)).toBe(true);
  expect(plate.equals(clean.data)).toBe(true);
});

// Different restorations of the same dark gradient reveal different fractions
// of the lower beat. The printed marks and their rims have not moved.
function partlyDark(edge: number) {
  const pair = print(upper, [
    [32, 234, 72, 18],
    [32, 343, 72, 18],
  ]);
  const { src, clean } = pair;
  const shade = gray(15);
  for (let y = 200; y < src.height; y++) {
    for (let x = edge; x < src.width; x++) {
      const p = (y * src.width + x) * 4;
      if (src.data[p] !== 135) clean.data.set(shade, p);
    }
  }
  return onPanel(pair);
}

it("accepts two visible pen strokes plus a verified hidden row without inflating pen pressure", () => {
  const { src, clean, ink } = partlyDark(64);
  const raw = clearedPoints(src, clean, target);
  assert(raw?.outlined);
  expect(raw.density).toBeGreaterThan(0.009);
  expect(raw.density).toBeLessThan(0.017);
  const field = motionInkField(src, clean, target, "킁킁");
  assert(field?.sparse);
  expect(field.frames).toEqual(frames({ src, clean }));
  expect(field.density).toBe(raw.density);
  const light = partlyDark(82);
  const solid = motionInkField(light.src, light.clean, target, "킁킁");
  assert(solid && !solid.sparse);
  expect(solid.frames).toEqual(field.frames);
  const style = motionSound(ink, src, src, "킁킁", target, clean);
  assert(style?.hand && style.alternate);
  expect(style.hand.density).toBe(raw.density);
  expect(style.cells[0].y + style.cells[0].h).toBeLessThan(style.cells[1].y);
  expect(
    motionSound(ink, src, light.src, "킁킁", target, clean, light.clean),
  ).toBeUndefined();
  expect(motionInkField(src, clean, target)).toBeUndefined();
  expect(motionInkField(src, clean, target, "킁!")).toBeUndefined();
  expect(
    motionInkField(src, clean, { width: 400, height: 180 }, "킁킁"),
  ).toBeUndefined();
});

it("rejects a weakly exposed beat and insufficient hidden ink", () => {
  const pair = partlyDark(55);
  const raw = clearedPoints(pair.src, pair.clean, target);
  assert(raw?.outlined);
  expect(frames(pair)).toHaveLength(2);
  expect(motionInkField(pair.src, pair.clean, target, "킁킁")).toBeUndefined();
  const tiny = print([
    [65, 40, 24, 11],
    [117, 148, 24, 11],
  ]);
  expect(frames(tiny)).toHaveLength(2);
  expect(
    outlinedVerticalFrames(tiny.src, tiny.clean, target, "킁킁", 0.008),
  ).toBeUndefined();
});

it("ignores nonvertical, punctuated or unmatched samples and incomplete white borders", () => {
  const { src, clean } = print();
  for (const text of ["킁", "킁킁!", "하늘하늘한", "クンクン"])
    expect(frames({ src, clean }, text)).toBeUndefined();
  expect(
    outlinedVerticalFrames(src, clean, { width: 350, height: 400 }, "킁킁"),
  ).toBeUndefined();
  for (const wrong of [
    new PNG({ width: 180, height: 401 }),
    new PNG({ width: 181, height: 400 }),
  ])
    expect(frames({ src, clean: wrong })).toBeUndefined();
  expect(frames({ src, clean: src })).toBeUndefined();
  expect(frames({ src, clean: stock(140, 140) })).toBeUndefined();
  expect(frames({ src, clean: stock(14, 14) })).toBeUndefined();
  expect(frames(print(upper, lower, 88))).toBeUndefined();
  expect(frames(print(upper, lower, 160, 160))).toBeUndefined();
  expect(frames(print(upper, lower, 5, 160))).toBeUndefined();
});

it("does not promote an edge, a fleck or a single stroke into a word", () => {
  expect(frames(print(upper.slice(1)))).toBeUndefined();
  for (const stray of [
    [78, 50, 20, 24],
    [66, 43, 35, 5],
    [2, 35, 73, 20],
    [105, 35, 74, 20],
    [65, 2, 68, 20],
  ] as Mark[])
    expect(frames(print([stray, upper[1]]))).toBeUndefined();
  expect(frames(print(upper, [lower[0], [62, 369, 53, 21]]))).toBeUndefined();
  const { src, clean } = print();
  for (const x of [15, 161]) paint(src, [x, 7, 6, 350], 8);
  expect(frames({ src, clean })).toEqual(frames(print()));
});

it("preserves intentional height changes, merged rows and very narrow groups", () => {
  const small = [
    [73, 40, 30, 16],
    [72, 143, 29, 20],
  ] as Mark[];
  expect(frames(print(small))).toBeUndefined();
  expect(frames(print([[9, 35, 159, 15], upper[1]]))).toBeUndefined();
  expect(frames(print([[63, 83, 68, 22], upper[1]]))).toBeUndefined();
  expect(
    frames(
      print(
        [[66, 61, 72, 12], upper[1]],
        [
          [29, 210, 75, 19],
          [33, 360, 70, 21],
        ],
      ),
    ),
  ).toBeUndefined();
  expect(
    frames(
      print([
        [60, 9, 60, 16],
        [65, 179, 65, 18],
      ]),
    ),
  ).toBeUndefined();
  expect(
    frames(
      print([upper[0], [107, 172, 49, 22]], [[22, 198, 56, 22], lower[1]]),
    ),
  ).toBeUndefined();
});
