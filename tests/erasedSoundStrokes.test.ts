import { title } from "./savedSound.fixture";
import { expect, it } from "vitest";
import { erasedSoundStrokes } from "../src/main/inpainting/erasedSoundStrokes";

it.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true],
] as const)(
  "recognizes a cleared reverse title without treating a solid backing as text (%s, %s)",
  (vertical, colour) => {
    const { check, before, after, mask } = title(vertical, colour);
    const source = Buffer.from(before),
      prior = Buffer.from(after),
      saved = mask.slice();
    expect(check()).toBe(true);
    expect(
      before.equals(source) &&
        after.equals(prior) &&
        mask.every((v, i) => v === saved[i]),
    ).toBe(true);
  },
);

it.each([true, false])(
  "accepts a run of connected round badges (%s)",
  (vertical) => {
    const subject = title(vertical, true, true);
    expect(subject.check()).toBe(true);
    subject.restore(221, 55, 19, 29);
    expect(subject.check()).toBe(false);
  },
);
type Sample = ReturnType<typeof title>;
const cases: [string, (s: Sample) => void][] = [
  ["a middle word", (s) => s.restore(164, 54, 36, 34)],
  ["the end of a stem", (s) => s.restore(123, 58, 3, 8)],
  [
    "a dot in the backing",
    (s) => s.visit(191, 69, 3, 3, (k) => s.after.fill(248, k, k + 3)),
  ],
  [
    "a pale copy",
    (s) => s.visit(122, 55, 6, 30, (k) => s.after.fill(118, k, k + 3)),
  ],
  [
    "a coloured speck",
    (s) =>
      s.visit(191, 68, 4, 4, (k) => {
        s.after[k] = 175;
      }),
  ],
  ["no record", (s) => s.mask.fill(0)],
  ["an unrelated mask covering everything", (s) => s.mask.fill(1)],
  ["a shifted mask", (s) => s.mask.copyWithin(1, 0)],
  [
    "an unrecorded letter",
    (s) =>
      s.visit(123, 60, 5, 9, (_, m) => {
        s.mask[m] = 0;
      }),
  ],
  ["another dark glyph", (s) => s.restore(69, 39, 18, 67)],
  ["a small intact mark beside the type", (s) => s.backing(159, 98, 9, 12)],
  ["a connected panel line", (s) => s.backing(187, 4, 3, 45)],
  ["a single reversed body", (s) => s.backing(160, 51, 94, 39)],
  [
    "an uncertain transparent backing",
    (s) =>
      s.visit(170, 61, 5, 6, (k) => {
        s.after[k + 3] = 82;
      }),
  ],
];
it.each(cases)("keeps the ordinary retry when there is %s", (_, change) => {
  const s = title();
  change(s);
  expect(s.check()).toBe(false);
});

it.each([false, true])(
  "recognizes a cropped title made entirely of reversed type (%s)",
  (round) => {
    const s = title(false, true, round);
    const box = { x: s.box.x + 101, y: s.box.y + 39, w: 170, h: 61 };
    const crop = (image: Buffer) => {
      const out = Buffer.alloc(box.w * box.h * 4);
      for (let y = 0; y < box.h; y++) {
        const offset = 4 * ((39 + y) * s.box.w + 101);
        image.copy(out, y * 4 * box.w, offset, offset + 4 * box.w);
      }
      return out;
    };
    const check = () =>
      erasedSoundStrokes(
        box,
        crop(s.before),
        crop(s.after),
        s.mask,
        s.box.w + 26,
      );
    expect(check()).toBe(true);
    s.restore(121, 55, 20, 20);
    expect(check()).toBe(false);
  },
);
