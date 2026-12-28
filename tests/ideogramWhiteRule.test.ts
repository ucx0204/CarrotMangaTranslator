import { expect, it } from "vitest";
import { preserveWhiteRule } from "../src/main/inpainting/ideogramWhiteRule";
import { nativeInkSampler } from "../src/main/inpainting/ideogramSoundTip";
import { createEmptyPatternMaskContext } from "../src/main/inpainting/patternMaskContext";
import {
  action,
  at,
  box,
  fixture,
  frames,
  height,
  width,
} from "./ideogramTitleRow.fixture";

const rect = frames[1],
  left = 84,
  right = 610,
  top = 302,
  bottom = 498;
const white = [251, 251, 251, 255],
  charcoal = [120, 120, 120, 255],
  ground = [135, 135, 135, 255],
  tint = [177, 142, 87, 255];

function artwork() {
  const s = fixture(1);
  s.parent.bbox = box(56, 53, 552, 204);
  s.title.box = [56, 53, 608, 257];
  s.seal();
  s.bitmap.fill(Buffer.from(charcoal));
  s.fill(0, top - 3, width, rect.y - top + 3, tint);
  s.fill(left, top, right - left, 1, white);
  s.fill(left, top + 9, right - left, 4, white);
  for (const x of [154, 237, 375, 478]) {
    s.fill(x, 346, 18, 104, white);
    s.fill(x - 9, 387, 41, 14, white);
  }
  s.fill(left, bottom - 1, right - left, 1, [150, 150, 150, 255]);
  s.fill(left, bottom, right - left, 1, [232, 232, 232, 255]);
  s.fill(left, bottom + 1, right - left, 1, [200, 200, 200, 255]);
  return s;
}

function response(
  s: ReturnType<typeof artwork>,
  c = createEmptyPatternMaskContext(width, height),
  result = Buffer.from(s.bitmap),
) {
  const make = () => ({
    bounds: { ...rect },
    data: new Uint8Array(rect.w * rect.h).fill(1),
  });
  const owner = make(),
    hard = make();
  c.inpaintCompositeMasks = [owner];
  c.validationWindowMasks = [owner];
  c.inpaintWindowMasks = [hard];
  c.inpaintWindowConstraints = [hard];
  c.inpaintCompositeFeatherPx = [8];
  c.pageMask.fill(0);
  for (let y = 330; y < 510; y++) {
    c.pageMask.fill(1, at(141, y), at(509, y));
    result.fill(Buffer.from(ground), 4 * at(141, y), 4 * at(509, y));
  }
  const read = nativeInkSampler(owner),
    permit = nativeInkSampler(hard);
  function apply() {
    preserveWhiteRule(
      { box: rect, width, height, source: s.bitmap, result, mask: c.pageMask },
      c,
      (k) =>
        !!c.pageMask[k] &&
        !!read(k % width, Math.floor(k / width)) &&
        !!permit(k % width, Math.floor(k / width)),
    );
  }
  const pixel = (x: number, y = bottom) => result[4 * at(x, y)];
  return { c, result, s, owner, hard, pixel, apply };
}
function sample() {
  const s = artwork();
  const { c, result, paste } = action(s, s.b.id);
  return { ...response(s, c, result), paste };
}
type Sample = ReturnType<typeof response>;

it("measures the three ink levels on either end, leaving no imprint of crossing letters", async () => {
  const a = sample(),
    b = sample();
  b.s.fill(346, bottom - 12, 17, 18, white);
  const mask = Buffer.from(b.c.pageMask),
    before = Buffer.from(b.s.bitmap),
    response = Buffer.from(b.result);
  await a.paste();
  await b.paste();
  expect(a.result.equals(b.result)).toBe(true);
  expect(b.pixel(355)).toBe(235);
  expect(b.pixel(355, bottom - 1)).toBe(162);
  expect(b.pixel(355, bottom + 1)).toBe(206);
  expect(b.pixel(355, bottom + 2)).toBe(135);
  expect(b.pixel(160, 378)).toBe(135);
  expect(before.equals(b.s.bitmap)).toBe(true);
  expect(mask.equals(b.c.pageMask)).toBe(true);
  const leak = b.result.some((v, k) => {
    if (response[k] === v) return false;
    const i = Math.floor(k / 4);
    return (
      k % 4 === 3 || !mask[i] || Math.abs(Math.floor(i / width) - bottom) > 1
    );
  });
  expect(leak).toBe(false);
  const once = Buffer.from(b.result);
  await b.paste();
  expect(once.equals(b.result)).toBe(true);
});

it("observes mask holes, hard ownership, exact feather distance and unchanged pixels", async () => {
  const { c, result, owner, hard, s, paste, pixel } = sample();
  const slot = (x: number, y: number) => (y - rect.y) * rect.w + x - rect.x;
  for (let v = bottom - 10; v <= bottom + 10; v++)
    owner.data.fill(0, slot(300, v), slot(341, v));
  c.pageMask[at(220, bottom)] = 0;
  hard.data[slot(242, bottom)] = 0;
  s.bitmap.copy(
    result,
    4 * at(265, bottom),
    4 * at(265, bottom),
    4 * at(266, bottom),
  );
  const mask = Buffer.from(c.pageMask),
    core = Buffer.from(owner.data),
    constraint = Buffer.from(hard.data);
  await paste();
  for (const x of [299, 306, 334, 341]) expect(pixel(x)).toBe(235);
  for (const x of [220, 242, 307, 321, 333]) expect(pixel(x)).toBe(135);
  expect(pixel(265)).toBe(232);
  expect(
    mask.equals(c.pageMask) &&
      core.equals(owner.data) &&
      constraint.equals(hard.data),
  ).toBe(true);
});

const reject: ((q: Sample) => void)[] = [
  (q) => q.s.fill(left, top, right - left, 1, tint),
  (q) => q.s.fill(left, top - 7, right - left, 1, white),
  (q) => q.s.fill(300, top, 1, 1, tint),
  (q) => q.s.fill(left, top + 9, right - left, 4, tint),
  (q) => q.s.fill(left, top + 10, right - left, 1, tint),
  (q) => q.s.fill(0, top + 10, width, 1, white),
  (q) => q.s.fill(left, top + 4, 1, 1, [100, 120, 140, 0]),
  (q) => q.s.fill(left, bottom - 1, right - left, 3, charcoal),
  (q) => q.s.fill(left, bottom, 24, 1, charcoal),
  (q) => q.s.fill(left - 6, bottom, 8, 1, white),
  (q) => q.s.fill(249, bottom, 1, 1, charcoal),
  (q) => q.s.fill(242, bottom, 1, 1, [25, 255, 255, 255]),
  (q) => q.s.fill(241, bottom - 1, 1, 1, [150, 150, 150, 0]),
  (q) => q.s.fill(150, bottom + 1, 260, 1, white),
  (q) => q.s.fill(210, 340, 85, 118, charcoal),
  (q) => q.s.fill(80, 338, 480, 132, white),
  (q) => {
    q.c.pageMask[at(left + 10, bottom)] = 1;
  },
  (q) => {
    q.result[4 * at(right - 30, bottom)] = 10;
  },
  (q) => {
    q.result[4 * at(344, bottom) + 3] = 0;
  },
  (q) => {
    q.c.inpaintWindowMasks.push(q.hard);
  },
  (q) => {
    q.c.inpaintWindowConstraints[0] = null;
  },
  (q) => {
    q.hard.bounds.x++;
  },
  (q) => {
    q.owner.data = q.owner.data.slice(0, -1);
  },
  (q) => {
    q.hard.data = q.hard.data.slice(0, -1);
  },
  (q) => {
    q.c.inpaintCompositeFeatherPx[0] = 0;
  },
];
it("rejects unpaired or broken rules, fragments, missing letters, opacity and geometry conflicts", () => {
  for (const invalidate of reject) {
    const q = response(artwork());
    invalidate(q);
    const old = Buffer.from(q.result);
    q.apply();
    expect(q.result.equals(old), invalidate.toString()).toBe(true);
  }
});

it.each([65, 121, 210, 255])(
  "requires matching translucent ink on two quiet flanks with a bank at %i",
  (value) => {
    const q = response(artwork());
    const y = value === 65 || value === 210 ? bottom - 2 : bottom;
    const p = 4 * at(left, y),
      end = 4 * at(left + 50, y);
    const color = Buffer.from([value, value, value, 255]);
    for (const image of [q.result, q.s.bitmap]) image.fill(color, p, end);
    const old = Buffer.from(q.result);
    q.apply();
    expect(q.result.equals(old)).toBe(true);
  },
);
