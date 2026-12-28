import { assert, expect, it } from "vitest";
import { expandWindowMaskToPage } from "../src/main/inpainting/inpaintingWindowMask";
import { distanceToMask } from "../src/main/inpainting/pageMaskComposite";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { measureNativeBrushInk } from "../src/main/inpainting/qwenBrushInk";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

const width = 390,
  height = 268;
const index = (x: number, y: number) => y * width + x;

function crossedBrush(x: number, y: number) {
  return (
    (y >= 60 && y <= 210 && Math.abs(x - 114 - (y - 62) * 0.3) < 6) ||
    (x >= 62 &&
      x <= 196 &&
      (Math.abs(y - 106 + 0.26 * (x - 118)) < 5 ||
        Math.abs(y - 150 + 0.26 * (x - 118)) < 5))
  );
}

// Three accepted strokes and a crossed brush glyph sharing the top rule
// with a small accent. The sloping pen beside the accent is unselected.
function print() {
  const tone = new Uint8Array(width * height).fill(252);
  const owned = new Uint8Array(tone.length),
    joined = new Uint8Array(tone.length);
  for (let p = 0; p < tone.length; p++) {
    const x = p % width,
      y = Math.floor(p / width);
    const body = crossedBrush(x, y);
    const accent =
      y >= 60 && y <= 104 && Math.abs(x - 203 - (y - 62) * 0.08) < 3.5;
    const anchor =
      y >= 139 && y <= 203 && [218, 251, 286].some((a) => Math.abs(x - a) <= 4);
    const rule = y >= 56 && y < 62;
    const pen =
      y >= 85 && y <= 123 && Math.abs(x - 216 - (y - 85) * 0.35) < 1.5;
    owned[p] = Number(body || accent || anchor);
    joined[p] = Number((body || accent) && !rule);
    if (owned[p] || rule || pen) tone[p] = 17;
  }
  return { width, height, tone, owned, joined };
}
type Print = ReturnType<typeof print>;

function measure(f: Parameters<typeof measureNativeBrushInk>[0]) {
  const out = measureNativeBrushInk(f);
  assert(out);
  expect(out.measuredBrush).toBe(true);
  return out;
}

function breakRule(f: Print) {
  for (let y = 56; y < 62; y++) f.tone.fill(252, index(312, y), index(336, y));
}

it("adds the missed brush and accent without dilating any previously accepted stroke", () => {
  const f = print(),
    broken = print();
  breakRule(broken);
  const before = measure(broken),
    after = measure(f);
  // Original registered group, with no rescued strokes.
  expect(before.matte.filter(Boolean)).toHaveLength(5259);
  expect(before.composite.filter(Boolean)).toHaveLength(11468);
  const distance = distanceToMask(f.joined, width, height);
  for (const kind of ["matte", "composite"] as const) {
    const a = before[kind],
      b = after[kind];
    expect(f.joined.every((v, i) => !v || (!a[i] && b[i]))).toBe(true);
    expect(b.every((v, i) => !a[i] || !!v)).toBe(true);
    expect(b.every((v, i) => distance[i] <= 4 || v === a[i])).toBe(true);
    expect(b.slice(0, index(0, 62)).some(Boolean)).toBe(false);
    expect(b[index(206, 97)]).toBe(1);
    expect(b[index(219, 94)]).toBe(0);
  }
  expect(measureNativeBrushInk(f, true)).toBeUndefined();
});

it("leaves the normal grouped brush on white paper unchanged", () => {
  const f = print();
  f.tone.fill(252, 0, index(0, 62));
  const before = measure(f);
  expect(before.matte.filter(Boolean)).toHaveLength(20852);
  expect(before.composite.filter(Boolean)).toHaveLength(36638);
});

it.each([
  [true, false],
  [false, true],
  [true, true],
])(
  "keeps the same stencil when transposed %s and reflected %s",
  (transpose, flip) => {
    const f = print();
    const map = (input: Uint8Array) => {
      const output = new Uint8Array(input.length);
      input.forEach((v, i) => {
        const x = i % width,
          y = flip ? height - 1 - Math.floor(i / width) : Math.floor(i / width);
        output[transpose ? x * height + y : y * width + x] = v;
      });
      return output;
    };
    const result = measure({
      tone: map(f.tone),
      owned: map(f.owned),
      width: transpose ? height : width,
      height: transpose ? width : height,
    });
    const ref = measure(f);
    for (const key of ["matte", "composite"] as const)
      expect(Buffer.from(result[key]).equals(map(ref[key]))).toBe(true);
  },
);

function skip(edit: (f: Print) => void) {
  const f = print();
  edit(f);
  const result = measure(f);
  for (const mask of [result.matte, result.composite]) {
    expect(mask[index(118, 106)]).toBe(0);
    expect(mask[index(206, 97)]).toBe(0);
    expect(mask[index(218, 180)]).toBe(1);
  }
}
it("declines broken or ambiguous rims and weakly owned or faint lettering", () => {
  skip(breakRule);
  skip((f) => {
    f.owned[0] = 1;
  });
  skip((f) => f.tone.fill(25, index(0, 62), index(0, 67)));
  skip((f) =>
    f.joined.forEach((v, i) => {
      if (v && i % 3 === 1) f.owned[i] = 0;
    }),
  );
  skip((f) =>
    f.joined.forEach((v, i) => {
      if (v) f.tone[i] = 86;
    }),
  );
});

it("declines letters merged with the drawing or too close to an independent pen", () => {
  skip((f) => {
    for (let y = 78; y < 95; y++) f.tone.fill(23, index(0, y), index(130, y));
  });
  skip((f) => {
    for (let y = 63; y <= 77; y++)
      f.tone.fill(18, index(127, y), index(130, y));
  });
});

function maskOptions() {
  const f = print(),
    bitmap = Buffer.alloc(width * height * 4, 255);
  f.tone.forEach((v, i) => bitmap.fill(v, 4 * i, 4 * i + 3));
  const block = {
    ...makeBlock(),
    textRole: "sound" as const,
    sourceText: "ギャア",
    bbox: { x: 155, y: 216, w: 605, h: 590 },
  };
  const page = { ...makePage(), width, height, blocks: [block] };
  const options: Parameters<typeof buildPatternPageMask>[0] = {
    page,
    width,
    height,
    bitmap,
    blockIds: [block.id],
    mode: "flux-region",
    conditionOnTypography: true,
    measureQwenBrush: true,
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections: [
        {
          label: "onomatopoeia",
          labelId: 1,
          score: 0.98,
          box: [0, 0, width, height],
          mask: {
            width,
            height,
            logits: Float32Array.from(f.owned, (v) => (v ? 10 : -10)),
          },
        },
      ],
    },
  };
  return { options, block };
}

it("preserves unselected neighboring text in the model, validation and write masks", () => {
  const { options, block } = maskOptions();
  const before = buildPatternPageMask(options);
  const peer = {
    ...makeBlock(),
    id: "peer",
    bbox: { x: 280, y: 360, w: 72, h: 62 },
  };
  const after = buildPatternPageMask({
    ...options,
    page: { ...options.page, blocks: [block, peer] },
  });
  for (const key of [
    "inpaintWindowMasks",
    "inpaintCompositeMasks",
    "validationWindowMasks",
    "inpaintWindowConstraints",
  ] as const) {
    const unprotected = before[key][0],
      protectedMask = after[key][0];
    assert(unprotected && protectedMask);
    const original = expandWindowMaskToPage(unprotected, width, height);
    const kept = expandWindowMaskToPage(protectedMask, width, height);
    expect(original[index(118, 106)]).toBe(1);
    expect(kept[index(118, 106)]).toBe(0);
    expect(kept[index(143, 143)]).toBe(1);
    expect(kept[index(111, 59)]).toBe(0);
    expect(kept[index(219, 94)]).toBe(0);
  }
});
