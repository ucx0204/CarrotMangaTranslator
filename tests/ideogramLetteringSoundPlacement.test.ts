import { PNG } from "pngjs";
import { expect, it } from "vitest";
import {
  soundGuideCells,
  placeSoundGuide,
} from "../src/main/pipeline/ideogramLetteringSoundPlacement";
import { makeBlock } from "./unifiedInpaintingUiFixtures";

function blank(width = 192, height = 384) {
  const image = new PNG({ width, height });
  image.data.fill(255);
  return image;
}
function box(p: PNG, x: number, y: number, w: number, h: number, tone = 0) {
  const pixel = Buffer.from([tone, tone, tone, 255]);
  for (let j = y; j < y + h; j++) {
    const k = (j * p.width + x) * 4;
    p.data.fill(pixel, k, k + w * 4);
  }
}
function cross(p: PNG, x: number, y: number, w = 48, h = 48, stroke = 12) {
  box(p, x - w / 2, y - stroke / 2, w, stroke, 32);
  box(p, x - stroke / 2, y - h / 2, stroke, h, 32);
}
type Point = [number, number];
const down: Point[] = [
  [52, 88],
  [96, 188],
  [140, 288],
];
const pair: Point[] = [
  [56, 90],
  [136, 294],
];
function source(points: Point[], w = 48, h = 48, stroke = 12) {
  const p = blank();
  for (const [x, y] of points) cross(p, x, y, w, h, stroke);
  return p;
}
function specimen(translatedText: string) {
  return {
    ...makeBlock(),
    textRole: "sound" as const,
    renderDirection: "vertical" as const,
    translatedText,
  };
}
// A solid upper bar and a separated lower bar share a left edge. This
// distinguishes a whole syllable from its internal horizontal strokes.
function glyph(p: PNG, x: number, y: number, w: number, h: number) {
  box(p, x, y, w, 8);
  box(p, x, y + 8, 8, h - 8);
  box(p, x, y + h - 8, w - 6, 8);
}
function column(n: number, h = 48, w = 56) {
  const p = blank();
  for (let j = 0; j < n; j++)
    glyph(
      p,
      Math.floor((p.width - w) / 2),
      Math.floor(((j + 0.5) * p.height) / n - h / 2),
      w,
      h,
    );
  return p;
}
function clusters(p: PNG) {
  const rows = [];
  let first = -1,
    l = 0,
    r = 0;
  for (let y = 0; y < p.height; y++) {
    let hasInk = false;
    for (let x = 0; x < p.width; x++) {
      if (p.data[(y * p.width + x) * 4] >= 128) continue;
      hasInk = true;
      if (first === -1) {
        first = y;
        l = x;
        r = x;
      }
      l = Math.min(l, x);
      r = Math.max(r, x);
    }
    if (!hasInk && first !== -1) {
      rows.push({
        x: (l + r + 1) / 2,
        y: (first + y) / 2,
        h: y - first,
        w: r + 1 - l,
      });
      first = -1;
    }
  }
  return rows;
}

it("places four Korean syllables along three strong source marks without copying window rails or shearing the ink", () => {
  const original = source(down),
    guide = column(4);
  const before = Buffer.from(guide.data);
  const text = specimen("허둥지둥");
  const clean = placeSoundGuide(original, guide, text);
  box(original, 173, 24, 8, 320, 30);
  box(original, 78, 25, 105, 6, 30);
  box(original, 40, 307, 3, 3);
  const ref = Buffer.from(original.data);
  const placed = placeSoundGuide(original, guide, text);
  expect(placed.data.equals(clean.data)).toBe(true);
  expect(placed).not.toBe(guide);
  const rows = clusters(placed);
  expect(rows).toHaveLength(4);
  expect(rows[0]).toEqual({ x: 52, y: 88, w: 56, h: 48 });
  expect(rows[3]).toEqual({ x: 140, y: 288, w: 56, h: 48 });
  expect(rows[1].x).toBeCloseTo(81, 0);
  expect(rows[2].x).toBeCloseTo(111, 0);
  for (let y = 0; y < 48; y++) {
    const at = 4 * ((64 + y) * 192 + 24),
      from = 4 * ((24 + y) * 192 + 68);
    expect(
      placed.data
        .subarray(at, at + 224)
        .equals(before.subarray(from, from + 224)),
    ).toBe(true);
  }
  expect(guide.data.equals(before)).toBe(true);
  expect(original.data.equals(ref)).toBe(true);
  expect(
    placeSoundGuide(
      original,
      guide,
      specimen(text.translatedText.normalize("NFD")),
    ).data.equals(placed.data),
  ).toBe(true);
});

it("follows a left-sloping phrase and moves its three punctuation dots as one", () => {
  const p = source([
    [148, 70],
    [112, 154],
    [76, 238],
  ]);
  const guide = blank();
  for (const y of [24, 120, 216]) glyph(guide, 68, y, 56, 48);
  for (const y of [310, 332, 354]) box(guide, 91, y, 10, 10);
  const moved = placeSoundGuide(p, guide, specimen("도도도…"));
  const rows = clusters(moved);
  expect(rows.map(({ x }) => x)).toEqual([148, 112, 76, 40, 40, 40]);
  expect(rows.slice(3).map(({ y }) => y)).toEqual([300, 322, 344]);
});

it("separates two diagonal clusters, fitting their original centers, even with edge intrusions", () => {
  const original = source(pair, 64, 84),
    guide = column(2);
  const text = specimen("덥석");
  const first = placeSoundGuide(original, guide, text);
  expect(clusters(first)).toEqual([
    { x: 56, y: 90, w: 56, h: 48 },
    { x: 136, y: 294, w: 56, h: 48 },
  ]);
  box(original, 6, 232, 32, 110);
  box(original, 50, 180, 96, 4);
  box(original, 16, 16, 12, 10);
  expect(placeSoundGuide(original, guide, text).data.equals(first.data)).toBe(
    true,
  );
});

it("tightens a two-plus-two run around a wide central gap with a common scale for each pair", () => {
  const ink = source(pair, 64, 84),
    guide = column(4);
  const placed = placeSoundGuide(ink, guide, specimen("우당탕탕"));
  const [a, b, c, d] = clusters(placed);
  expect(a.x).toBe(b.x);
  expect(c.x).toBe(d.x);
  expect(a.x).toBeLessThan(c.x);
  expect(b.y - a.y).toBeLessThan(60);
  expect(c.y - b.y).toBeGreaterThan(130);
  expect(d.y - c.y).toBeCloseTo(b.y - a.y, 0);
  expect((a.y + b.y) / 2).toBeCloseTo(90, 0);
  expect((c.y + d.y) / 2).toBeCloseTo(294, 0);
  expect(a.w / a.h).toBeCloseTo(56 / 48, 1);
});

it("keeps an oversized model glyph within the approved canvas without clipping", () => {
  const guide = column(2, 100, 155);
  const placed = placeSoundGuide(source(pair, 64, 84), guide, specimen("뜨끔"));
  const rows = clusters(placed);
  expect(rows[0].x - rows[0].w / 2).toBeGreaterThan(6);
  expect(rows[1].x + rows[1].w / 2).toBeLessThan(186);
  expect(rows[0].w).toBeCloseTo(121, 0);
  expect(rows[0].h).toBeCloseTo(78, 0);
});

it("leaves other scripts, ordinary text, explicit axes and mismatched rasters untouched", () => {
  const guide = column(2),
    p = source(pair, 64, 84);
  const sound = specimen("덥석");
  for (const translatedText of [
    "덥",
    "...",
    "ダッ",
    "Bang",
    "다가나다라",
    "덥 석",
    "덥석!",
  ])
    expect(placeSoundGuide(p, guide, specimen(translatedText))).toBe(guide);
  expect(placeSoundGuide(p, guide, { ...sound, textRole: "ordinary" })).toBe(
    guide,
  );
  expect(
    placeSoundGuide(p, guide, { ...sound, renderDirection: "horizontal" }),
  ).toBe(guide);
  expect(placeSoundGuide(blank(190), guide, sound)).toBe(guide);
  expect(placeSoundGuide(blank(192, 380), guide, sound)).toBe(guide);
});

it("keeps a joined guide, a possible jamo gap, oversized letters and ambiguous ellipsis intact", () => {
  const original = source(pair, 64, 84),
    sound = specimen("덥석");
  const joined = blank(),
    narrow = blank(),
    uneven = blank();
  glyph(joined, 66, 60, 60, 256);
  glyph(narrow, 66, 60, 60, 100);
  glyph(narrow, 66, 166, 60, 100);
  glyph(uneven, 66, 60, 60, 40);
  glyph(uneven, 66, 240, 60, 80);
  for (const g of [blank(), joined, narrow, uneven, column(2, 60, 182)])
    expect(placeSoundGuide(original, g, sound)).toBe(g);
  const four = column(4);
  expect(placeSoundGuide(source(down), four, specimen("도도도…"))).toBe(four);
});

it("ignores fine rules, solid fills and a full-height frame", () => {
  const src = blank(),
    guide = column(2);
  box(src, 26, 54, 106, 76, 11);
  box(src, 58, 250, 84, 84, 11);
  box(src, 155, 32, 20, 320, 11);
  box(src, 46, 168, 90, 26, 16);
  box(src, 48, 170, 86, 22, 255);
  box(src, 40, 200, 86, 40, 16);
  box(src, 44, 204, 78, 32, 255);
  expect(placeSoundGuide(src, guide, specimen("뚜둑"))).toBe(guide);
});

it("does not treat two isolated, thick window frames as a pair of syllables", () => {
  const src = blank(),
    guide = column(2);
  for (const [x, y] of pair) {
    box(src, x - 32, y - 42, 64, 84, 32);
    box(src, x - 24, y - 34, 48, 68, 255);
  }
  expect(placeSoundGuide(src, guide, specimen("덥석"))).toBe(guide);
});

it("keeps the initial layout for a tiny, weak, central or one-sided pair", () => {
  const guide = column(2);
  const unbalanced = blank();
  cross(unbalanced, 94, 88, 138, 92, 32);
  cross(unbalanced, 130, 300, 48, 60, 8);
  for (const ref of [
    blank(),
    source(pair, 36, 80),
    source(pair, 66, 40),
    source(
      [
        [60, 158],
        [134, 300],
      ],
      64,
      72,
    ),
    source(
      [
        [60, 70],
        [134, 212],
      ],
      64,
      72,
    ),
    source(
      [
        [64, 140],
        [134, 240],
      ],
      64,
      72,
    ),
    unbalanced,
  ])
    expect(placeSoundGuide(ref, guide, specimen("덥석"))).toBe(guide);
});

it("rejects vertical, too steep, reversed, off-axis and crowded runs", () => {
  const guide = column(3);
  const sound = specimen("도도도");
  for (const points of [
    [
      [50, 80],
      [70, 160],
      [80, 250],
    ],
    [
      [50, 114],
      [90, 174],
      [130, 234],
    ],
    [
      [38, 96],
      [96, 176],
      [154, 256],
    ],
    [
      [50, 70],
      [42, 170],
      [132, 270],
    ],
    [
      [50, 70],
      [66, 170],
      [132, 270],
    ],
    [
      [40, 70],
      [90, 80],
      [138, 270],
    ],
  ] satisfies Point[][]) {
    expect(placeSoundGuide(source(points, 40, 40), guide, sound)).toBe(guide);
  }
  const numerous = source(
    [
      [48, 52],
      [66, 104],
      [80, 156],
      [98, 208],
      [120, 260],
      [140, 312],
    ],
    36,
    36,
  );
  expect(placeSoundGuide(numerous, guide, sound)).toBe(guide);
  const big = column(3, 110);
  expect(
    placeSoundGuide(
      source([
        [52, 100],
        [96, 180],
        [140, 260],
      ]),
      big,
      sound,
    ),
  ).toBe(big);
  const tail = blank();
  for (const y of [18, 110, 202]) glyph(tail, 66, y, 60, 68);
  box(tail, 92, 294, 8, 68);
  expect(
    placeSoundGuide(
      source([
        [50, 100],
        [90, 200],
        [130, 300],
      ]),
      tail,
      specimen("도도도…"),
    ),
  ).toBe(tail);
});

it("tracks the centers of isolated beats, interpolates a missing beat and respects parallel reading order", () => {
  const repeated = ["둥", "둥"];
  const direct = soundGuideCells(source(pair), repeated, false);
  expect(direct[0].x).toBeLessThan(direct[1].x);
  expect(direct[0].w).toBeGreaterThan(direct[0].h);
  expect(direct.map((c) => Math.round(c.y + c.h / 2))).toEqual([90, 294]);
  const inferred = soundGuideCells(
    source([
      [70, 92],
      [126, 164],
    ]),
    repeated,
    false,
  );
  expect(inferred[0].y + inferred[0].h).toBeLessThan(inferred[1].y);
  const partial = soundGuideCells(source([[52, 72]]), ["사각", "사각"], false);
  expect(partial[0].x).toBeLessThan(partial[2].x);
  const cols = soundGuideCells(blank(), ["소곤…", "소곤…"], true);
  expect(cols[0].x).toBeGreaterThan(cols[3].x);
  expect(cols[2].angle).toBeCloseTo(Math.PI / 2);
  expect(cols[5].w).toBeLessThan(cols[4].w);
  for (const b of [...cols, ...direct, ...inferred, ...partial]) {
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.y).toBeGreaterThanOrEqual(0);
    expect(b.x + b.w).toBeLessThanOrEqual(192);
    expect(b.y + b.h).toBeLessThanOrEqual(384);
  }
});
