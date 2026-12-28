import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { brushLettering } from "../src/main/pipeline/ideogramLetteringBrushLayout";
import { composeHangul } from "../src/main/pipeline/ideogramLetteringHangul";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import { descendingPanelInk } from "../src/main/pipeline/ideogramLetteringPanel";
import { panelRun } from "../src/main/pipeline/ideogramLetteringPanelRun";
import { contain } from "../src/main/pipeline/ideogramLetteringPlacement";

const width = 640,
  height = 352,
  scale = { x: 1, y: 1 };
function paper(depth = 190) {
  const source = new PNG({ width, height });
  function fill(x: number, y: number, w: number, h: number, n: number) {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++)
        source.data.set([n, n, n, 255], (j * width + i) * 4);
  }
  source.data.fill(255);
  for (let x = 0; x < width; x++)
    for (let y = 0; y < height; y++)
      if (
        Math.min(x, y, width - x - 1, height - y - 1) < 20 &&
        (x + 2 * y) % 5 < 2
      )
        fill(x, y, 1, 1, 120);
  fill(0, depth, width, 3, 0);
  fill(0, depth + 3, width, 12, 255);
  fill(0, depth + 15, width, 3, 0);
  fill(274, depth + 18, width - 274, height - depth - 18, 0);
  fill(476, depth + 20, 70, 110, 110);
  for (let d = 0; d < 7; d++)
    for (let j = 0; j < 114; j++)
      fill(54 + 30 * d + Math.floor((114 - j) / 4), 42 + j, 12, 1, 0);
  for (let d = 0; d < 4; d++)
    for (let j = 0; j < 140; j++) {
      const x = 314 + 32 * d + Math.floor((140 - j) / 4);
      fill(x - 4, 110 + j, 20, 1, 255);
      fill(x, 110 + j, 12, 1, 0);
    }
  for (let j = 0; j < 84; j++) {
    const x = 557 + Math.floor((84 - j) / 2);
    fill(x - 4, 232 + j, 20, 1, 255);
    fill(x, 232 + j, 12, 1, 0);
  }
  const p = measureLetteringPalette(source);
  if (!p) throw Error("No ink");
  const prior = Array.from({ length: 5 }, (_, i) => ({
    x: 120 + 96 * i,
    y: 125 + 26 * i,
    w: 88,
    h: 125,
  }));
  return { p, prior, fill, source };
}

it.each([175, 190, 206])(
  "keeps the lifted sounds and the detached mark on their own side of the gutter at %d",
  (depth) => {
    const { source, p, prior } = paper(depth);
    const before = Buffer.from(source.data),
      saved = structuredClone(p.samples);
    for (const text of ["과앙", "두두다닥", "아아아아악", "콰르릉！"]) {
      const slots = prior.slice(-text.length);
      const count = text.replace("！", "").length;
      const boxes = panelRun(source, p, scale, slots, [], 0.22, count);
      if (!boxes) throw Error("Missing panel run");
      expect(boxes).toHaveLength(text.length);
      const [first] = boxes,
        last = boxes[boxes.length - 1];
      expect(first.y + first.h / 2).toBeLessThanOrEqual(depth);
      if (text.length === 2) expect(last.x).toBeLessThan(470);
      else {
        expect(last.x).toBeGreaterThan(540);
        expect(last.y - last.h / 2).toBeGreaterThan(depth + 12);
        expect(last.w < 30).toBe(count < text.length);
      }
      const cells = slots.map((b) =>
        contain(
          p.frame,
          b.x - width / 2,
          b.y - height / 2,
          0,
          { width: b.w, height: b.h },
          { x: 0, y: 0, w: 100, h: 100 },
          0.5,
        ),
      );
      const mask = new Uint8Array(width * height);
      const result = brushLettering(
        source,
        p,
        {
          title: true,
          text,
          vertical: false,
          brush: { auto: true, panelGuards: [] },
        },
        { cells, angle: 0.22 },
        scale,
        mask,
      );
      expect(result?.vertical).toBe(false);
      const ink = mask.filter((a, i) => a > 128 && i % width > 550);
      expect(ink.length > 400).toBe(text.length > 2);
    }
    expect(source.data.equals(before)).toBe(true);
    expect(p.samples).toEqual(saved);
  },
);

it("adds half a nib only above the crossbar of an open compound with room before the onset", () => {
  const glyph = (s: string, extend = false) =>
    composeHangul(s, 12, false, extend)[0];
  const original = glyph("과"),
    longer = glyph("과", true);
  const [before] = original.strokes.filter(
    (s) => s.xy[0] === 32 && s.xy[2] === 32,
  );
  expect(before).toBeDefined();
  const expected = structuredClone(original);
  expected.strokes[original.strokes.indexOf(before)].xy[1] -= 6;
  expect(longer).toEqual(expected);
  for (const syllable of ["놔", "관", "역", "고", "귀", "요", "가"])
    expect(glyph(syllable, true)).toEqual(glyph(syllable));
});

it("declines unverified positions and leaves a clearer prior arrangement alone", () => {
  const { source, p, prior, fill } = paper();
  const run = (angle: number, w = 1, h = 1) =>
    panelRun(source, p, { x: w, y: h }, prior, [], angle, 5);
  expect(
    panelRun(source, p, scale, prior.slice(0, 3), [], 0.2, 3),
  ).toBeUndefined();
  for (const angle of [-0.1, 0, 0.34]) expect(run(angle)).toBeUndefined();
  expect(run(0.2, 0.85)).toBeUndefined();
  expect(run(0.2, 1, 0.85)).toBeUndefined();
  expect(
    panelRun(
      source,
      p,
      scale,
      prior,
      [{ x: 0.88, y: 0.66, w: 0.07, h: 0.18 }],
      0.2,
      5,
    ),
  ).toBeUndefined();
  const clear = prior.map((b, i) => ({
    ...b,
    x: 54 + i * 62,
    y: 28,
    w: 28,
    h: 10,
  }));
  expect(panelRun(source, p, scale, clear, [], 0.2, 5)).toBeUndefined();
  fill(551, 214, 86, 116, 128);
  expect(run(0.2)).toBeUndefined();
  fill(0, 190, width, 16, 255);
  expect(run(0.2)).toBeUndefined();
});

type Fixture = ReturnType<typeof paper>;
const rejected: [string, (fixture: Fixture) => void][] = [
  [
    "missing end",
    ({ p }) => {
      p.samples = p.samples.filter((s) => s.x < 550);
    },
  ],
  [
    "lead below",
    ({ p }) => {
      for (const s of p.samples) if (s.x < 300) s.y = 250;
    },
  ],
  [
    "end above",
    ({ p }) => {
      for (const s of p.samples) if (s.x > 550) s.y = 110;
    },
  ],
  [
    "missing crossing",
    ({ p }) => {
      p.samples = p.samples.filter((s) => s.y < 190 || s.y > 205);
    },
  ],
  [
    "faint lead",
    ({ p }) => {
      for (const s of p.samples) if (s.x < 300) s.weight *= 0.1;
    },
  ],
  [
    "faint center",
    ({ p }) => {
      for (const s of p.samples) if (s.x > 300 && s.x < 510) s.weight *= 0.08;
    },
  ],
  [
    "rising center",
    ({ p }) => {
      for (const s of p.samples) if (s.x < 300) s.y = 189;
    },
  ],
  [
    "rising ending",
    ({ p }) => {
      for (const s of p.samples)
        if (s.x > 300 && s.x < 510 && s.y > 205) s.y = 330;
        else if (s.x > 300 && s.x < 510 && s.y < 190) s.y = 311;
    },
  ],
];
it.each(rejected)(
  "declines a descending panel guess with a %s",
  (_name, change) => {
    const fixture = paper();
    change(fixture);
    expect(descendingPanelInk(fixture.source, fixture.p)).toBeUndefined();
  },
);
