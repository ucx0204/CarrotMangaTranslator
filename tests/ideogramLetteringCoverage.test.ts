import { joinedLetteringStrokes } from "../src/main/pipeline/ideogramLetteringJoin";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { extractIdeogramLetteringLayer } from "../src/main/pipeline/ideogramLetteringLayer";
import { mismatchedLettering } from "../src/main/pipeline/ideogramLetteringCoverage";

type Box = [number, number, number, number];
const bars: Box[] = [
  [30, 42, 54, 204],
  [78, 42, 102, 204],
  [126, 42, 150, 204],
];
const dot: Box = [175, 186, 189, 200];

function sample(boxes: Box[], chroma = false) {
  const png = new PNG({ width: 256, height: 256 });
  const empty = chroma ? [0, 255, 0, 255] : [255, 255, 255, 255];
  const ink = chroma ? [255, 255, 255, 255] : [10, 10, 10, 255];
  png.data.fill(Buffer.from(empty));
  for (const [x0, y0, x1, y1] of boxes)
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) png.data.set(ink, (png.width * y + x) * 4);
  return png;
}
function frame(x: number, y: number): Box[] {
  return [
    [x, y, x + 54, y + 8],
    [x, y + 56, x + 54, y + 64],
    [x, y, x + 8, y + 64],
    [x + 46, y, x + 54, y + 64],
  ];
}

it.each([false, true])(
  "finds a lost isolated point on either matte, green=%s",
  (chroma) => {
    const guide = sample([...bars, dot], chroma),
      raw = sample(bars, chroma);
    const before = Buffer.from(guide.data),
      reply = Buffer.from(raw.data);
    const options = { invert: !chroma, chroma };
    const checked = extractIdeogramLetteringLayer(raw, options, guide);
    expect(checked.mismatch).toBe(true);
    const previous = extractIdeogramLetteringLayer(raw, options).layer;
    if (!previous) throw new Error("expected layer");
    expect(checked.layer?.data.equals(previous.data)).toBe(true);
    expect(guide.data.equals(before)).toBe(true);
    expect(raw.data.equals(reply)).toBe(true);
  },
);

it("recognizes a large duplicate but ignores an isolated speck or an adjacent stroke tip", () => {
  const guide = sample(bars);
  const check = (...extra: Box[]) =>
    extractIdeogramLetteringLayer(
      sample([...bars, ...extra]),
      { chroma: false, invert: false },
      guide,
    );
  expect(check([182, 66, 205, 186], [220, 43, 228, 99]).mismatch).toBe(true);
  expect(check([220, 43, 222, 45]).mismatch).toBeUndefined();
  expect(check([152, 40, 170, 60]).mismatch).toBeUndefined();
  expect(check().mismatch).toBeUndefined();
});

it("requires a large change of occupied area and of enclosed spaces together", () => {
  const plain = sample(bars),
    rings = sample([...frame(172, 20), ...frame(172, 125)]);
  const check = (a: PNG, b: PNG) =>
    extractIdeogramLetteringLayer(b, { chroma: false, invert: false }, a)
      .mismatch;
  expect(check(plain, rings)).toBe(true);
  expect(check(rings, plain)).toBe(true);
  expect(check(plain, sample(frame(172, 20)))).toBeUndefined();
  expect(
    check(rings, sample([...frame(28, 30), ...frame(28, 140)])),
  ).toBeUndefined();
  expect(
    check(plain, sample(bars.map(([x, y, r, b]) => [x + 10, y, r + 10, b]))),
  ).toBeUndefined();
});

it("skips small masks and a short workspace without writing either image", () => {
  const guide = sample([[50, 100, 58, 108]]);
  const model = sample([[105, 60, 118, 75]]);
  const options = { chroma: false, invert: false };
  expect(
    extractIdeogramLetteringLayer(model, options, guide).mismatch,
  ).toBeUndefined();
  const layer = extractIdeogramLetteringLayer(model, options).layer;
  if (!layer) throw new Error("expected layer");
  expect(mismatchedLettering(guide, layer, false, new Uint8Array(64))).toBe(
    false,
  );
});

it("preserves a separated point that moved while all the surrounding ink stayed in place", () => {
  const before = sample([...bars, dot]);
  const after = sample([...bars, [209, 180, 223, 194]]);
  expect(
    extractIdeogramLetteringLayer(
      after,
      { chroma: false, invert: false },
      before,
    ).mismatch,
  ).toBeUndefined();
});

it("does not treat a pinhole or a narrow gap in a thick stroke as a new large opening", () => {
  const compressed = sample([
    ...frame(172, 20),
    ...frame(172, 124),
    [180, 28, 218, 72],
    [180, 132, 218, 176],
    [184, 176, 218, 180],
  ]);
  expect(
    extractIdeogramLetteringLayer(
      compressed,
      { chroma: false, invert: false },
      sample(bars),
    ).mismatch,
  ).toBeUndefined();
});

it.each([
  { invert: false, chroma: false },
  { invert: true, chroma: false },
  { invert: false, chroma: true },
])(
  "checks attached ink and missing marks before compositing on %o",
  (style) => {
    const guide = sample([...bars, dot], style.chroma);
    const original = Buffer.from(guide.data);
    const check = (boxes: Box[]) => {
      const reply = sample(boxes, style.chroma);
      const before = Buffer.from(reply.data);
      const result = extractIdeogramLetteringLayer(reply, style, guide, true);
      expect(reply.data.equals(before)).toBe(true);
      return result;
    };
    expect(check(bars)).toEqual({ issue: "coverage" });
    expect(check([...bars, dot, [132, 56, 220, 70]])).toEqual({
      issue: "coverage",
    });
    const shifted: Box[] = bars.map(([x, y, r, b]) => [
      x - 3,
      y + 2,
      r - 3,
      b + 2,
    ]);
    const updated: Box[] = [...shifted, dot, [216, 48, 218, 50]];
    const previous = extractIdeogramLetteringLayer(
      sample(updated, style.chroma),
      style,
    );
    if (!previous.layer) throw new Error("Expected the shifted ink");
    expect(check(updated).layer?.data.equals(previous.layer.data)).toBe(true);
    expect(guide.data.equals(original)).toBe(true);
  },
);

it("distinguishes split dots from a light antialiased edge in either orientation", () => {
  const options = { invert: false, chroma: false };
  for (const vertical of [false, true]) {
    const box = (x: number, y: number, r: number, b: number): Box =>
      vertical ? [y, x, b, r] : [x, y, r, b];
    const dots = [40, 108, 176];
    const guide = sample(dots.map((x) => box(x, 108, x + 40, 148)));
    const split = sample(
      dots.flatMap((x) => [
        box(x, 108, x + 19, 148),
        box(x + 22, 108, x + 40, 148),
      ]),
    );
    expect(extractIdeogramLetteringLayer(split, options, guide, true)).toEqual({
      issue: "coverage",
    });
    const shaded = sample(dots.map((x) => box(x, 108, x + 40, 148)));
    for (const x of dots)
      for (let y = 108; y < 148; y++) {
        const p = 4 * (vertical ? y + x * 256 : x + y * 256);
        shaded.data.fill(167, p, p + 3);
      }
    expect(
      extractIdeogramLetteringLayer(shaded, options, guide, true).layer,
    ).toBeDefined();
  }
});

it("distinguishes the shaft and hook of two marks that share the same dot", () => {
  const point: Box = [116, 192, 140, 216];
  const straight = sample([[120, 40, 136, 166], point]);
  const hook = sample([
    [82, 40, 173, 56],
    [157, 56, 173, 119],
    [120, 103, 157, 119],
    [120, 119, 136, 166],
    point,
  ]);
  const style = { invert: false, chroma: false };
  expect(extractIdeogramLetteringLayer(straight, style, hook, true).issue).toBe(
    "coverage",
  );
  expect(extractIdeogramLetteringLayer(hook, style, straight, true).issue).toBe(
    "coverage",
  );
  expect(
    extractIdeogramLetteringLayer(hook, style, hook, true).layer,
  ).toBeDefined();
});

it("allows a long attached fringe without losing a small separate dot", () => {
  const style = { invert: false, chroma: true };
  const guide = sample([...bars, dot], true);
  const fringe: Box = [150, 68, 159, 120];
  const layer = sample([...bars, dot, fringe], true);
  expect(
    extractIdeogramLetteringLayer(layer, style, guide, true).issue,
  ).toBeUndefined();
  const missing = sample([...bars, fringe], true);
  expect(extractIdeogramLetteringLayer(missing, style, guide, true).issue).toBe(
    "coverage",
  );
  expect(extractIdeogramLetteringLayer(guide, style, missing, true).issue).toBe(
    "coverage",
  );
});

const repeated: Box[] = [
  [42, 36, 54, 126],
  [72, 42, 84, 132],
];
const steady: Box[] = [
  [143, 40, 162, 98],
  [92, 162, 187, 174],
];
const crossing: Box = [18, 60, 84, 99];
it("withholds only an expanded accidental join in measured inverted lettering", () => {
  const strokes = [...repeated, ...steady];
  const guide = sample(strokes),
    reply = sample([...strokes, crossing]);
  const source = Buffer.from(guide.data),
    model = Buffer.from(reply.data);
  const read = (invert: boolean, count?: number) =>
    extractIdeogramLetteringLayer(
      reply,
      { invert, chroma: false },
      guide,
      false,
      count,
    );
  expect(read(true, 4)).toEqual({ issue: "coverage" });
  expect(read(true).layer).toBeDefined();
  expect(read(false, 4).layer).toBeDefined();
  expect(read(true, 5).layer).toBeDefined();
  expect(source.equals(guide.data)).toBe(true);
  expect(model.equals(reply.data)).toBe(true);
});
it("retains attached tips, deliberate ligatures and global changes of style", () => {
  const strokes = [...repeated, ...steady];
  const keep = (marks: Box[], count = 4) =>
    extractIdeogramLetteringLayer(
      sample(marks),
      { invert: true, chroma: false },
      sample(strokes),
      false,
      count,
    );
  for (const more of [
    [],
    [[42, 60, 84, 69]],
    [[42, 36, 84, 132]],
    [crossing, [125, 60, 153, 99]],
    [[18, 60, 156, 99]],
  ] as Box[][])
    expect(keep([...strokes, ...more]).layer).toBeDefined();
  expect(keep([...strokes, crossing], 3).layer).toBeDefined();
  expect(keep([...strokes, crossing], 33).layer).toBeDefined();
});
it("skips an ambiguous stroke map or a scratch allocation too small for both masks", () => {
  const strokes = [...repeated, ...steady],
    guide = sample(strokes);
  const check = (src: Box[], plotted: Box[], n: number) => {
    const raw = sample(plotted),
      layer = extractIdeogramLetteringLayer(raw, {
        invert: true,
        chroma: false,
      }).layer;
    if (!layer) throw Error("Missing layer");
    const scratch = new Uint8Array(guide.width * guide.height);
    return joinedLetteringStrokes(sample(src), layer, scratch, n);
  };
  const small = new PNG({ width: 12, height: 12 });
  expect(joinedLetteringStrokes(guide, small, new Uint8Array(12), 4)).toBe(
    false,
  );
  expect(joinedLetteringStrokes(guide, guide, new Uint8Array(12), 4)).toBe(
    false,
  );
  expect(check(strokes, [...repeated, steady[0], crossing], 4)).toBe(false);
  expect(check(strokes, [...strokes, crossing, [199, 180, 216, 200]], 4)).toBe(
    false,
  );
  expect(
    check(
      strokes,
      [
        ...repeated,
        [143, 40, 162, 78],
        [143, 84, 162, 98],
        steady[1],
        crossing,
      ],
      4,
    ),
  ).toBe(false);
  expect(
    check(
      [...strokes, [180, 180, 186, 186], [201, 190, 210, 202]],
      [...strokes, crossing],
      4,
    ),
  ).toBe(false);
  expect(
    check(
      [...strokes, [180, 180, 183, 183]],
      [...strokes, crossing, [201, 180, 204, 183]],
      4,
    ),
  ).toBe(true);
});
