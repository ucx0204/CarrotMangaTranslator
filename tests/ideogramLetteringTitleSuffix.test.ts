import { PNG } from "pngjs";
import { expect, it } from "vitest";
import {
  chooseTitleFace,
  shapeTitleFace,
} from "../src/main/pipeline/ideogramLetteringSerif";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import {
  letterCells,
  sourceGap,
} from "../src/main/pipeline/ideogramLetteringWordHeight";
import {
  titleSuffix,
  placeSuffix,
} from "../src/main/pipeline/ideogramLetteringTitleSuffix";
import { alpha, bounds } from "../src/main/pipeline/ideogramLetteringPixels";
import { letteringEnclosures } from "../src/main/pipeline/ideogramLetteringFlourish";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

const block = {
  ...makeBlock(),
  textRole: "sound" as const,
  textColor: "#111111",
  sourceText: "",
  translatedText: "고요 푸른별",
  autoFitText: true,
};
const page = { ...makePage(), blocks: [block] };
const text = block.translatedText;
const width = 744,
  height = 208;

function shade(d: number, ink: number[], x: number, y: number) {
  const n = ((x * 173) ^ (y * 53)) % 96;
  return d <= 0 ? ink : d < 11 ? [239, 235, 240] : [n + 80, n + 32, n + 118];
}
function bodyInk(tint: boolean) {
  return tint ? [4, 83, 172] : [20, 20, 20];
}
function printed({
  horizontal = 4,
  radius = 41,
  side = 41,
  tint = true,
  center = 105,
  accent = true,
  reverse = false,
} = {}) {
  const src = new PNG({ width, height });
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const u = reverse ? width - 1 - x : x;
      const last = u >= 638,
        rx = last ? side : 62,
        ry = last ? radius : 81;
      const a = Math.abs(last ? u - 689 : (u % 161) - 80),
        b = Math.abs(y - (last ? center : 104));
      const w = last ? 11 : 19,
        h = last ? 10 : horizontal;
      const d = Math.max(a - rx, b - ry, Math.min(rx - w - a, ry - h - b));
      const ink = last && accent ? [12, 10, 11] : bodyInk(tint);
      const rgb = shade(d, ink, x, y);
      src.data.set([...rgb, 255], (x + width * y) * 4);
    }
  return src;
}
function raw({
  space = 42,
  gap = 14,
  final = 80,
  small = false,
  bar = 5,
} = {}) {
  const t = new PNG({ width, height });
  for (let j = 0; j < 5; j++) {
    const x = 97 + j * (80 + gap) + (j >= 2 ? space : 0),
      y0 = small ? 85 : 54,
      y1 = small ? 123 : 154,
      end = x + (j === 4 ? final : 80);
    for (let y = y0; y < y1; y++)
      for (let i = x; i < end; i++) {
        const fill = i < x + 9 || i >= end - 9 || y < y0 + bar || y >= y1 - 5;
        if (fill) t.data[(i + y * width) * 4 + 3] = 255;
      }
  }
  return t;
}
function topology(mask: Uint8Array) {
  const seen = new Uint8Array(mask.length),
    queue = new Uint32Array(mask.length);
  return [90, 128, 180].map((t) => {
    const field = mask.map((a) => (a >= t ? 255 : 0));
    return [true, false].map(
      (ink) => letteringEnclosures(field, seen, width, queue, ink).count,
    );
  });
}
function picked() {
  const face = chooseTitleFace(page, block, printed(), "current");
  if (!face?.suffix) throw Error("Expected compact ending");
  return face;
}
it("uses both inks and stem contrast without requiring source text", () => {
  const face = picked();
  expect(face.specimen).toMatchObject({
    ...block,
    fontFamily: "nanum-myeongjo",
    fontWeight: 700,
    bold: true,
  });
  expect(face.suffix?.contrast).toBeGreaterThan(3.5);
  const before = raw(),
    saved = Buffer.from(before.data);
  const next = shapeTitleFace(before, text, face);
  expect(next).not.toBe(before);
  expect(before.data.equals(saved)).toBe(true);
  const a = alpha(before),
    b = alpha(next);
  expect(topology(b)).toEqual(topology(a));
  const cells = letterCells(b, width, 5);
  if (!cells) throw Error("Missing letters");
  const shapes = cells.map((c) =>
    bounds(
      b.map((v, i) => (i % width < c.start || i % width >= c.end ? 0 : v)),
      width,
      height,
      128,
    ),
  );
  expect(shapes[4].h).toBeLessThan(0.62 * shapes[0].h);
  expect(shapes[4].w).toBeLessThan(0.75 * shapes[0].w);
  expect(shapes[4].y + shapes[4].h / 2).toBeCloseTo(height * 0.5);
  const gaps = cells.slice(1).map((c, i) => c.start - cells[i].end);
  expect(Math.min(...gaps)).toBeGreaterThan(6);
  expect(gaps[1]).toBeGreaterThan(gaps[2] * 2);
  expect(a[width * 105 + 96]).toBe(0);
  expect(b[width * 105 + 96]).toBeGreaterThan(128);
  expect(a[width * 54 + 130]).toBe(255);
  expect(b[width * 54 + 130]).toBeLessThan(128);
});

it("retains a narrow aperture instead of thickening across it", () => {
  const t = raw();
  for (let y = 68; y < 143; y++)
    for (let x = 111; x < 121; x++) t.data[(x + y * width) * 4 + 3] = 255;
  const r = shapeTitleFace(t, text, picked());
  expect(r).not.toBe(t);
  const a = alpha(t),
    b = alpha(r);
  expect(topology(b)).toEqual(topology(a));
  for (let x = 105; x <= 111; x++)
    expect(b[width * 105 + x]).toBe(a[width * 105 + x]);
});
it("declines ambiguous templates and rejects a severed crossbar", () => {
  const face = picked();
  for (const t of [
    raw({ space: 0 }),
    raw({ gap: 5 }),
    raw({ small: true }),
    raw({ final: 44 }),
    raw({ bar: 1 }),
    new PNG({ width, height }),
  ]) {
    const copy = Buffer.from(t.data);
    expect(shapeTitleFace(t, text, face)).toBe(t);
    expect(t.data.equals(copy)).toBe(true);
  }
  const t = raw();
  expect(shapeTitleFace(t, "가을 낙엽", face)).toBe(t);
  const a = alpha(t);
  expect(
    placeSuffix(a, width, text, { width: 0.33, height: 0.52, contrast: 3.8 }),
  ).toBeUndefined();
  expect(
    placeSuffix(a, width, text, { width: 0.55, height: 1.2, contrast: 3.8 }),
  ).toBeUndefined();
  expect(
    placeSuffix(a, width, text, { width: 0.55, height: 0.3, contrast: 3.8 }),
  ).toBeUndefined();
});
it("keeps reversals, uniform weights and misaligned or full-height endings unchanged", () => {
  for (const opts of [
    { radius: 72 },
    { horizontal: 18 },
    { side: 22 },
    { center: 52 },
    { accent: false },
    { tint: false },
    { reverse: true },
  ]) {
    expect(
      chooseTitleFace(page, block, printed(opts), "current"),
    ).toBeUndefined();
  }
});
it("preserves authored fonts, ink, size, position and non-title text", () => {
  const src = printed();
  expect(chooseTitleFace(page, block, src, "myeongjo-bold")).toBeUndefined();
  for (const patch of [
    { fontFamily: "custom" },
    { fontFamily: "nanum-myeongjo" },
    { bold: true },
    { autoFitText: false },
    { autoFitText: undefined },
    { fontSizeIntent: "manual" as const },
    { sourceDirection: "vertical" as const },
    { textRole: "ordinary" as const },
    { textColor: "#115588" },
    { rotationDeg: 5 },
    { renderBbox: { ...block.bbox, x: 2 } },
    { translatedText: "무지개 색깔 칠하기" },
  ]) {
    expect(
      chooseTitleFace(page, { ...block, ...patch }, src, "current"),
    ).toBeUndefined();
  }
});
it("requires both scan directions, clean edges, a plausible break and independent stem widths", () => {
  const p = measureLetteringPalette(printed());
  if (!p) throw Error("Missing ink");
  const [a, b] = p.inks;
  const measure = () => ({ ratio: 4, vertical: { width: 19, thin: 0 } });
  for (const change of [
    { inks: [a] },
    { inks: [a, { ...b, color: a.color }] },
    { inks: [a, { ...b, rim: 0.2 }] },
    { inks: [a, { ...b, surround: 0x333333 }] },
    { samples: p.samples.filter((s) => s.step === 1) },
    { samples: p.samples.filter((s) => s.hue === a.hue) },
    { frame: { ...p.frame, h: 132 } },
    { inks: [{ ...a, samples: a.samples.slice(0, 18) }, b] },
  ]) {
    expect(titleSuffix(block, { ...p, ...change }, measure)).toBeUndefined();
  }
  for (const vertical of [
    { width: 9, thin: 0 },
    { width: 20, thin: 0.25 },
  ]) {
    expect(
      titleSuffix(block, p, () => ({ ratio: 4, vertical })),
    ).toBeUndefined();
  }
  expect(
    titleSuffix({ ...block, translatedText: "하늘 물빛 세계" }, p, measure),
  ).toBeUndefined();
  expect(
    titleSuffix({ ...block, translatedText: "완전히 새로운" }, p, measure),
  ).toBeUndefined();
});
it("preserves the original inner word gap, including overshooting ink", () => {
  const p = measureLetteringPalette(printed());
  if (!p) throw Error("Missing measured gap");
  expect(sourceGap(p, 0.85)).toBeCloseTo(60 / width, 8);
  expect(sourceGap(p, 0.2)).toBeUndefined();
  const samples = p.samples.map((s) => ({ ...s, x: Math.round(s.x * 0.7) }));
  const [first, last] = p.inks;
  const spurs = [
    { ...first.samples[0], x: width - 30 },
    { ...last.samples[0], x: 25 },
    { ...last.samples[0], x: 2, step: 1, width: 12 },
  ];
  expect(sourceGap({ ...p, samples }, 0.6)).toBeCloseTo(40 / width, 8);
  expect(sourceGap({ ...p, samples: [...samples, ...spurs] }, 0.6)).toBeCloseTo(
    40 / width,
    8,
  );
});
