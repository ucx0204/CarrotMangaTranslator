import { expect, it } from "vitest";
import { erasedSoundStrokes } from "../src/main/inpainting/erasedSoundStrokes";

function title(vertical = false, colour = false, round = false) {
  const box = {
    x: 11,
    y: 17,
    w: vertical ? 138 : 282,
    h: vertical ? 282 : 138,
  };
  const width = box.w + 26;
  const before = Buffer.alloc(box.w * box.h * 4, 255),
    after = Buffer.from(before);
  const mask = new Uint8Array(width * (box.h + 31));
  const tint = colour ? [112, 72, 31] : [89, 89, 89];
  const visit = (
    x: number,
    y: number,
    w: number,
    h: number,
    put: (k: number, m: number) => void,
  ) => {
    for (let i = x; i < x + w; i++)
      for (let j = y; j < y + h; j++) {
        const a = vertical ? j : i,
          b = vertical ? i : j;
        put(4 * (b * box.w + a), (box.y + b) * width + box.x + a);
      }
  };
  const backing = (x: number, y: number, w: number, h: number) =>
    visit(x, y, w, h, (k) => {
      before.set(tint, k);
      after.set(tint, k);
    });
  if (round) {
    backing(132, 68, 100, 5);
    for (const cx of [133, 182, 231]) {
      for (let dy = -24; dy <= 24; dy++) {
        const radius = Math.floor(Math.sqrt(24 * 24 - dy * dy));
        backing(cx - radius, 70 + dy, 2 * radius + 1, 1);
      }
    }
    // Detached decorative dots are untouched when only the inverse type changes.
    for (const x of [260, 269]) backing(x, 68, 4, 4);
  } else backing(106, 47, 158, 48);
  const letter = (x: number, y: number, w: number, h: number, level = 255) =>
    visit(x, y, w, h, (k, m) => {
      before.fill(level, k, k + 3);
      mask[m] = 1;
    });
  for (let i = 0; i < 3; i++) {
    const x = 122 + 49 * i;
    letter(x, 55, 6, 30);
    letter(x, 55, 22, 5);
    letter(x, 80, 22, 5);
  }
  for (const x of [31, 69]) letter(x, 39, 18, 67, 38);
  const restore = (x: number, y: number, w: number, h: number) =>
    visit(x, y, w, h, (k, m) => {
      before.copy(after, k, k, k + 4);
      mask[m] = 0;
    });
  const check = () => erasedSoundStrokes(box, before, after, mask, width);
  return { box, mask, before, after, check, visit, restore, backing, letter };
}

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
