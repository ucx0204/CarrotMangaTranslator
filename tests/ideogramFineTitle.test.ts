import { expect, it } from "vitest";
import { nativeInkSampler } from "../src/main/inpainting/ideogramSoundTip";
import {
  fixture,
  action,
  at,
  width,
  box,
  type Fixture,
} from "./ideogramTitleRow.fixture";

const sky = [241, 224, 211, 255],
  rule = [104, 145, 158, 255],
  copper = [64, 90, 142, 255],
  purple = [142, 69, 185, 255];
const upper = { x: 120, y: 90, w: 300, h: 92 },
  lower = { x: 100, y: 182, w: 450, h: 110 };

function fine(which = 1) {
  const s = fixture(which);
  const { a, b, parent, title, bitmap, bits, seal, review, fill } = s;
  bitmap.fill(Buffer.from(sky));
  bits.fill(-1);
  parent.bbox = box(87, 82, 472, 332);
  parent.sourceText = "物語の続き、ララルルナです。次の行です。";
  title.box = [94, 84, 520, 402];
  a.sourceText = "物語の続き、";
  b.sourceText = "ララ・ルルナです。";
  [a, b].forEach((t, i) => {
    const { x, y, w, h } = [upper, lower][i];
    t.bbox = box(x, y, w, h);
    review.manualRegions[i].bbox = { ...t.bbox };
    for (let j = 0; j < t.sourceText.length; j++) {
      fill(x + 50 * j + 11, y + 12, 17, h - 28, j % 2 ? purple : copper, true);
    }
  });
  fill(127, 190, 337, 2, rule);
  fill(136, 279, 300, 2, rule);
  fill(541, 250, 6, 6, copper, true);
  fill(105, 321, 342, 48, copper, true);
  seal();
  return s;
}
it.each([0, 1])(
  "keeps both gold rules, adjacent text and the third OCR row when starting with row %i",
  async (start) => {
    const s = fine(start);
    let prior: Uint8Array | undefined;
    for (const index of [start, 1 - start]) {
      const { c, result, paste } = action(s, [s.a, s.b][index].id, prior);
      const frame = [upper, lower][index];
      expect(c.titleRow?.bounds).toEqual(frame);
      const owned = nativeInkSampler(c.inpaintCompositeMasks[0]);
      expect(owned(543, 252)).toBe(index);
      expect(owned(526, 222)).toBe(index);
      expect(owned(132, 125)).toBe(1 - index);
      expect(owned(254, 341)).toBe(0);
      result.fill(231);
      c.pageMask.fill(1);
      await paste();
      expect(c.pageMask[at(frame.x + 18, frame.y + 28)]).toBe(1);
      for (const y of [190, 191, 279, 280, 341]) {
        const start = at(151, y);
        expect(c.pageMask.subarray(start, start + 278).some(Boolean)).toBe(
          false,
        );
        expect(
          result
            .subarray(4 * start, 4 * (start + 278))
            .equals(s.bitmap.subarray(4 * start, 4 * (start + 278))),
        ).toBe(true);
      }
      if (prior) expect(c.pageMask.some((v, j) => v && prior?.[j])).toBe(false);
      prior = c.pageMask;
      result.copy(s.bitmap);
      Object.assign(s.page, {
        inpaintMaskPath: "first.png",
        inpaintedImagePath: "proof.png",
        maskProvenance: "actual-mask",
      });
    }
  },
);
it("rolls back a remaining detached dot even when the rest of its pitch changed", async () => {
  const s = fine();
  const { c, result, paste } = action(s, s.b.id);
  expect(c.titleRow?.bounds).toEqual(lower);
  result.fill(224);
  for (let y = 250; y < 256; y++) {
    const off = 4 * at(541, y);
    s.bitmap.copy(result, off, off, off + 24);
  }
  await paste();
  expect(result.equals(s.bitmap)).toBe(true);
  expect(c.pageMask.some(Boolean)).toBe(false);
});
it("reserves a detached thin frame even if included in the text logits", () => {
  const s = fine();
  s.fill(127, 190, 337, 2, rule, true);
  const { c } = action(s, s.b.id);
  expect(c.titleRow?.bounds).toEqual(lower);
  expect(nativeInkSampler(c.inpaintCompositeMasks[0])(205, 190)).toBe(0);
});
const negatives: [string, (s: Fixture) => void][] = [
  ["an internal name typo", (s) => (s.b.sourceText = "ララ・ルレナです。")],
  ["a different separator", (s) => (s.b.sourceText = "ララ、ルルナです。")],
  ["a missing terminal", (s) => (s.b.sourceText = "ララ・ルルナです")],
  [
    "an interpunct between scripts",
    (s) => (s.b.sourceText = "ララルルナ・です。"),
  ],
  [
    "the same name elsewhere",
    (s) => {
      s.parent.sourceText += "ララ・ルルナです。";
      s.seal();
    },
  ],
  ["a larger detection gap", (s) => (s.title.box[2] = 495)],
  [
    "missing final logits",
    (s) => {
      for (let y = 195; y < 278; y++) s.bits.fill(-1, at(520, y), at(550, y));
    },
  ],
  ["a cut glyph", (s) => s.fill(100, 230, 12, 4, copper, true)],
  ["disconnected dark art", (s) => s.fill(132, 212, 10, 26, copper)],
  ["an unmeasured light selection", (s) => s.fill(100, 182, 450, 110, sky)],
  [
    "single ink",
    (s) => {
      for (let z = 0; z < 9; z++) s.fill(111 + z * 50, 194, 17, 82, copper);
    },
  ],
  ["a transparent entry", (s) => (s.bitmap[4 * at(125, 255) + 3] = 0)],
  ["dark ground", (s) => s.fill(100, 182, 450, 110, [132, 128, 125, 255])],
  [
    "barely detected strips",
    (s) => {
      for (let y = 194; y < 276; y++)
        for (let x = 111; x <= 511; x += 50)
          s.bits.fill(-1, y * width + x, y * width + x + 14);
    },
  ],
];
it.each(negatives)("declines %s", (_, mutate) => {
  const s = fine();
  mutate(s);
  const { plan, reserve, context, mask } = s.proof();
  expect(context.titleRow).toBeUndefined();
  expect(plan.modelMask).toBe(mask);
  expect(plan.compositeMask).toBe(mask);
  expect(reserve).toBeUndefined();
});

function cloud(which = 1) {
  const s = fine(which);
  for (const [i, r] of [upper, lower].entries()) {
    for (let j = 0; j < [s.a, s.b][i].sourceText.length; j++) {
      const x = r.x + 50 * j;
      s.fill(x + 4, r.y + 5, 31, r.h - 14, [250, 249, 252, 255]);
      s.fill(x + 11, r.y + 12, 17, r.h - 28, j % 2 ? purple : copper, true);
    }
  }
  s.fill(127, 190, 337, 2, rule);
  s.fill(136, 279, 300, 2, rule);
  s.fill(134, 201, 1, 60, [165, 209, 221, 255]);
  s.fill(184, 201, 1, 60, [198, 198, 198, 255]);
  s.fill(154, 95, 1, 80, [170, 209, 223, 255]);
  s.fill(230, 230, 1, 1, [195, 188, 181, 255]);
  s.fill(541, 250, 6, 6, copper, true);
  return s;
}
function boundary(bitmap: Buffer, mask: Uint8Array) {
  let total = 0,
    hard = 0;
  for (let p = 0; p < mask.length; p++) {
    if (!mask[p]) continue;
    for (const dir of [-1, 1, -width, width]) {
      if (mask[p + dir]) continue;
      const q = 4 * (p + dir),
        i = 4 * p;
      const delta = Math.max(
        ...[0, 1, 2].map((k) => Math.abs(bitmap[i + k] - bitmap[q + k])),
      );
      total += delta;
      hard += Number(delta >= 15);
    }
  }
  return { total, hard };
}
it.each([0, 1])(
  "removes a luminous rim across touching frames in order %i, retaining the measured paper texture and gold",
  async (start) => {
    const s = cloud(start);
    let previous: Uint8Array | undefined;
    for (const i of [start, 1 - start]) {
      const { c, result, paste } = action(s, [s.a, s.b][i].id, previous);
      const owner = nativeInkSampler(c.inpaintCompositeMasks[0]);
      expect(c.titleRow?.paperHalo).toBe(true);
      expect(owner(230, 230)).toBe(i);
      expect(owner(238, 230)).toBe(i);
      for (const [x, y] of [
        [134, 222],
        [184, 222],
        [154, 124],
        [127, 190],
        [463, 191],
        [136, 280],
        [435, 279],
      ]) {
        expect(owner(x, y)).toBe(0);
      }
      const expected = c.pageMask.map((_, j) =>
        owner(j % width, Math.floor(j / width)),
      );
      const p = at(i ? 316 : 336, i ? 225 : 127);
      for (let k = 0; k < expected.length; k++)
        if (expected[k]) result.fill(208, 4 * k, 4 * k + 3);
      result[4 * p] += 7;
      const before = boundary(result, expected);
      c.pageMask.fill(1);
      await paste();
      const after = boundary(result, c.pageMask);
      expect(after.hard).toBeLessThan(before.hard / 3);
      expect(after.total).toBeLessThan(before.total / 2);
      expect(result[4 * p] - result[4 * p + 4]).toBeGreaterThanOrEqual(5);
      expect(c.pageMask.every((v, j) => v === expected[j])).toBe(true);
      expect(
        result.every((v, j) => c.pageMask[j >> 2] || v === s.bitmap[j]),
      ).toBe(true);
      if (previous)
        expect(c.pageMask.some((v, j) => v && previous?.[j])).toBe(false);
      previous = c.pageMask;
      result.copy(s.bitmap);
      Object.assign(s.page, {
        inpaintMaskPath: "mask.png",
        inpaintedImagePath: "image.png",
        maskProvenance: "actual-mask",
      });
    }
  },
);
it("only expands for a measured light shoulder, keeping flat sky and plain pale paper narrow", () => {
  for (const color of [sky, [255, 255, 255, 255]]) {
    const s = fine();
    for (let j = 0; j < s.bits.length; j++)
      if (s.bits[j] === -1) s.bitmap.set(color, 4 * j);
    const { c } = action(s, s.b.id);
    expect(c.titleRow?.paperHalo).toBe(false);
    expect(nativeInkSampler(c.inpaintCompositeMasks[0])(238, 230)).toBe(0);
  }
});
it("never widens through an explicit restriction or a missing composite pixel", async () => {
  const s = cloud();
  const { c, result, paste } = action(s, s.b.id);
  const mask = c.inpaintWindowConstraints[0];
  if (!mask) throw new Error("missing title constraint");
  const { bounds: r } = mask,
    data = mask.data.slice();
  data[(230 - r.y) * r.w + 238 - r.x] = 0;
  c.inpaintWindowConstraints[0] = { bounds: r, data };
  c.pageMask.fill(1);
  c.pageMask[at(237, 230)] = 0;
  result.fill(209);
  await paste();
  for (const x of [237, 238]) {
    expect(c.pageMask[at(x, 230)]).toBe(0);
    expect(result.readUInt32LE(at(x, 230) * 4)).toBe(
      s.bitmap.readUInt32LE(at(x, 230) * 4),
    );
  }
  expect(c.pageMask[at(221, 230)]).toBe(1);
});
it("does not use the tone correction to hide a failed glyph or overwrite previous work", async () => {
  for (const prior of [true, false]) {
    const s = cloud(),
      history = new Uint8Array(s.bits.length);
    if (prior) {
      history[at(238, 230)] = 1;
      Object.assign(s.page, {
        inpaintMaskPath: "m",
        inpaintedImagePath: "i",
        maskProvenance: "actual-mask",
      });
    }
    const { c, result, paste } = action(s, s.b.id, history);
    result.fill(210);
    c.pageMask.fill(1);
    if (!prior)
      for (let y = 250; y < 256; y++) {
        const p = 4 * at(541, y);
        s.bitmap.copy(result, p, p, p + 24);
      }
    await paste();
    expect(result.equals(s.bitmap)).toBe(true);
    expect(c.pageMask.some(Boolean)).toBe(false);
  }
});
it("cancels correction without applying a partial shift", async () => {
  const s = cloud();
  const { edit, c, result, paste } = action(s, s.b.id);
  const abort = new AbortController();
  Object.assign(edit.options, { signal: abort.signal });
  c.pageMask.fill(1);
  result.fill(207);
  abort.abort(new Error("cancel halo"));
  await expect(paste()).rejects.toThrow("cancel halo");
  expect(result[4 * at(221, 230)]).toBe(207);
});
it("keeps the narrow mask when only one side of the title has an unusually bright background", () => {
  const s = cloud();
  for (let p = 0; p < s.bits.length; p++)
    if (p % width > 310 && s.bits[p] === -1) s.bitmap.set(sky, p * 4);
  const { c } = action(s, s.b.id);
  expect(c.titleRow?.paperHalo).toBe(false);
  expect(nativeInkSampler(c.inpaintCompositeMasks[0])(238, 230)).toBe(0);
});
it("keeps a dark generated detail and skips the pale-ground correction", async () => {
  const s = cloud();
  const { c, result, paste } = action(s, s.b.id);
  expect(c.titleRow?.paperHalo).toBe(true);
  c.pageMask.fill(1);
  result.fill(208);
  result.set([84, 74, 89, 255], 4 * at(238, 230));
  await paste();
  expect(result[4 * at(238, 230)]).toBe(84);
  expect(result[4 * at(221, 230)]).toBe(208);
});
