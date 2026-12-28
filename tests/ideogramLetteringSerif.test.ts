import {
  measureTitleEdges,
  titleCoverage,
} from "../src/main/pipeline/ideogramLetteringEffects";
import { createIdeogramLetteringGuide } from "../src/main/pipeline/ideogramLetteringGuide";
import { finishLetteringLayer } from "../src/main/pipeline/ideogramLetteringPaint";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import {
  chooseTitleFace,
  shapeTitleFace,
} from "../src/main/pipeline/ideogramLetteringSerif";
import {
  letterCells,
  titleHeights,
  placeHeight,
} from "../src/main/pipeline/ideogramLetteringWordHeight";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import { alpha, bounds } from "../src/main/pipeline/ideogramLetteringPixels";
import { letteringEnclosures } from "../src/main/pipeline/ideogramLetteringFlourish";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

const w = 768,
  h = 300,
  page = makePage();
const block = {
  ...makeBlock(),
  textRole: "sound" as const,
  textColor: "#111111",
  autoFitText: true,
  translatedText: "하늘 바람",
};
function tone(k: number, d: number, fine: boolean, s: number) {
  if (d > 0) {
    if (d < 15) return fine ? [245, 247, 249] : [41, 30, 37];
    return fine ? [155 + s, 130 + s, 155 + s] : [32 + s, 40 + s, 48 + s];
  }
  if (fine) return k < 2 ? [2, 39, 84] : [231, 121, 98];
  return k < 2 ? [250, 250, 248] : [232, 44, 38];
}
// Four synthetic frames. A narrow crossbar on each one lets the detector
// measure stem contrast independently of the background and template.
function scene(fine = false, uniform = false, bar = fine ? 1 : 6, other = bar) {
  const source = new PNG({ width: w, height: h }),
    template = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = x + y * w,
        k = Math.floor(x / 192);
      const a = Math.abs((x % 192) - 96),
        b = Math.abs(y - 150);
      const height = uniform ? 112 : [118, 86, 74, 114][k],
        deep = fine ? 8 : k < 2 ? 22 : 17;
      const d = Math.max(
        a - 82,
        b - height,
        Math.min(
          82 - deep - a,
          height - (k < 2 ? bar : other) - b,
          fine ? b - 3 : 1000,
          k < 2 ? a - Math.floor(deep * 0.5) : 1000,
        ),
      );
      const rgb = tone(k, d, fine, (x * 75 + y * 93) % 90);
      source.data[4 * i] = rgb[0];
      source.data[4 * i + 1] = rgb[1];
      source.data[4 * i + 2] = rgb[2];
      source.data[4 * i + 3] = 255;
      const t = Math.abs(x - ((k < 2 ? 94 : 132) + k * 174)),
        l = Math.abs(y - 150);
      template.data[i * 4 + 3] =
        t < 79 && l < 107 && (t >= 62 || l >= 92) ? 255 : 0;
    }
  return { source, template };
}
function shape() {
  const { source, template } = scene();
  const face = chooseTitleFace(page, block, source, "current");
  if (!face?.detail?.height)
    throw Error("expected contrasting words with measured heights");
  return {
    source,
    template,
    face,
    detail: face.detail,
    height: face.detail.height,
  };
}
function connected(mask: Uint8Array, t: number) {
  const b = mask.map((n) => (n >= t ? 255 : 0));
  return [true, false].map(
    (ink) =>
      letteringEnclosures(
        b,
        new Uint8Array(b.length),
        w,
        new Uint32Array(b.length),
        ink,
      ).count,
  );
}
it("uses the two measured stem ratios and keeps a visible word gap", () => {
  const { face, template, detail } = shape();
  expect(face.specimen).toMatchObject({
    fontFamily: "nanum-myeongjo",
    bold: true,
    fontWeight: 700,
  });
  expect(block.fontFamily).toBeUndefined();
  expect(detail.contrast).toBeGreaterThan(detail.right);
  const before = Buffer.from(template.data);
  const out = shapeTitleFace(template, block.translatedText, face);
  expect(out).not.toBe(template);
  expect(template.data.equals(before)).toBe(true);
  const m = alpha(out),
    cells = letterCells(m, w, 4);
  if (!cells) throw Error("missing separated syllables");
  const gaps = cells.slice(1).map((c, i) => c.start - cells[i].end);
  const original = letterCells(alpha(template), w, 4);
  if (!original) throw Error("incomplete original cells");
  expect(gaps[1]).toBeGreaterThan(Math.max(gaps[0], gaps[2]));
  expect(gaps[1]).toBeLessThan(original[2].start - original[1].end);
  for (const t of [90, 128, 180]) expect(connected(m, t)).toEqual([4, 4]);
  const levels = cells.map((c) =>
    bounds(
      m.map((a, i) => (i % w >= c.start && i % w < c.end ? a : 0)),
      w,
      h,
      128,
    ),
  );
  expect(levels[0].h).toBeGreaterThan(levels[1].h);
  expect(levels[3].h).toBeGreaterThan(levels[2].h);
  expect(levels[0].w).toBeGreaterThan(levels[1].w);
});
it("selects the lighter face only for separate lines of fine colored stems", () => {
  const { source, template } = scene(true);
  const b = { ...block, translatedText: "하늘\n바람" };
  const result = chooseTitleFace(page, b, source, "current");
  expect(result?.fineContrast).toBeGreaterThan(3);
  const pal = measureLetteringPalette(source);
  if (!pal || !result) throw Error("expected paired inks");
  const pair = measureTitleEdges(source, pal, true, result);
  expect(pair?.pressure).toBeGreaterThan(0);
  const single = { ...pal, inks: pal.inks.slice(0, 1) };
  expect(measureTitleEdges(source, single, true, result)?.pressure).toBe(0);
  const ambiguous = scene(true, false, 1, 8);
  expect(chooseTitleFace(page, b, ambiguous.source, "current")).toBeUndefined();
  const mixed = scene(true, false, 1, 5);
  expect(chooseTitleFace(page, b, mixed.source, "current")?.fineContrast).toBe(
    0,
  );
  expect(result?.specimen).toMatchObject({
    fontFamily: "nanum-myeongjo",
    fontWeight: 400,
    bold: false,
  });
  expect(shapeTitleFace(template, b.translatedText, result) === template).toBe(
    true,
  );
  expect(chooseTitleFace(page, block, source, "current")).toBeUndefined();
  expect(chooseTitleFace(page, b, scene().source, "current")).toBeUndefined();
  expect(
    chooseTitleFace(page, b, scene(true, false, 5).source, "current"),
  ).toBeUndefined();
});
it("preserves the explicit guide, font, weight, color, geometry and mixed lettering", () => {
  const { source } = scene();
  expect(chooseTitleFace(page, block, source, "myeongjo-bold")).toBeUndefined();
  for (const patch of [
    { fontFamily: "nanum-myeongjo" },
    { fontFamily: "user font" },
    { fontWeight: 400 },
    { bold: true },
    { italic: true },
    { textColor: "#dd66ee" },
    { outlineWidthPx: 0 },
    { textAlign: "right" as const },
    { renderDirection: "vertical" as const },
    { rotationDeg: 2 },
    { renderBbox: { ...block.bbox, x: 3 } },
    { autoFitText: false },
    { textRole: undefined },
    { textBackgroundEnabled: true },
    { translatedText: "하늘  바람" },
    { translatedText: "하늘 하늘 바람" },
    { translatedText: "하늘 2026" },
    { translatedText: "하늘 바람!" },
    { translatedText: "하늘" },
    { translatedText: "가".repeat(34) + " 별빛" },
  ]) {
    expect(
      chooseTitleFace(page, { ...block, ...patch }, source, "current"),
    ).toBeUndefined();
  }
});
it("requires enough supported ink, a matching color boundary and unlike strokes", () => {
  const { source } = scene();
  for (const input of [
    new PNG({ width: 240, height: 210 }),
    new PNG({ width: 768, height: 135 }),
    new PNG({ width: w, height: h }),
    scene(false, false, 20).source,
  ]) {
    expect(chooseTitleFace(page, block, input, "current")).toBeUndefined();
  }
  const uneven = { ...block, translatedText: "하늘 오른쪽글자" };
  expect(chooseTitleFace(page, uneven, source, "current")).toBeUndefined();
  const reversed = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h; i++) {
    const k = i - (i % w) + w - 1 - (i % w);
    reversed.data.writeUInt32LE(source.data.readUInt32LE(4 * i), 4 * k);
  }
  expect(chooseTitleFace(page, block, reversed, "current")).toBeUndefined();
});
it("leaves equal heights flat and retains a large source gap", () => {
  const { source, template } = scene(false, true);
  const face = chooseTitleFace(page, block, source, "current");
  if (!face?.detail) throw Error("expected the bold face");
  expect(face.detail.height).toBeUndefined();
  const wide = { ...face, detail: { ...face.detail, gap: 0.11 } };
  const out = shapeTitleFace(template, block.translatedText, wide);
  const cells = letterCells(alpha(out), w, 4);
  if (!cells) throw Error("incomplete pressed cells");
  expect(cells[2].start - cells[1].end).toBeGreaterThan(40);
  expect(shapeTitleFace(template, "새로운 말", face) === template).toBe(true);
  const blank = new PNG({ width: w, height: h });
  expect(shapeTitleFace(blank, block.translatedText, face) === blank).toBe(
    true,
  );
});
it("discards ambiguous or touching cells and protects thin counters", () => {
  const { template, face, height } = shape();
  const thin = new PNG({ width: w, height: h });
  for (let y = 45; y < 260; y++)
    for (let x = 10; x < 750; x++)
      if (x % 50 < 6) thin.data[(y * w + x) * 4 + 3] = 255;
  expect(shapeTitleFace(thin, block.translatedText, face) === thin).toBe(true);
  const merged = new PNG({ width: w, height: h });
  for (let y = 45; y < 260; y++)
    for (let x = 10; x < 750; x++)
      if (x % 200 < 197) merged.data[(y * w + x) * 4 + 3] = 255;
  expect(shapeTitleFace(merged, block.translatedText, face) === merged).toBe(
    true,
  );
  const mask = alpha(merged);
  expect(
    placeHeight(mask, w, block.translatedText, {
      ...height,
      levels: height.levels.slice(0, 1),
    }),
  ).toBeUndefined();
  for (let y = 42; y < 62; y++) template.data[4 * (94 + y * w) + 3] = 0;
  expect(
    shapeTitleFace(template, block.translatedText, face) === template,
  ).toBe(true);
});
it("requires evidence from every syllable before changing heights", () => {
  const { source } = scene();
  const pal = measureLetteringPalette(source);
  if (!pal) throw Error("missing two inks");
  expect(
    titleHeights(source, { ...pal, samples: [] }, "하늘 바람"),
  ).toBeUndefined();
  const empty = new PNG({ width: w, height: h });
  expect(titleHeights(empty, pal, "하늘 바람")).toBeUndefined();
  for (let y = 0; y < h; y++)
    source.data.fill(0, 4 * (y * w + 560), 4 * ((y + 1) * w));
  expect(titleHeights(source, pal, "하늘 바람")).toBeUndefined();
});
it("keeps incomplete inputs and off-color shafts out of height estimates", () => {
  const { source, height } = shape();
  const pal = measureLetteringPalette(source);
  if (!pal) throw Error("missing two inks");
  expect(titleHeights(source, pal, "하늘")).toBeUndefined();
  expect(titleHeights(source, pal, " 바람")).toBeUndefined();
  const bright = {
    ...pal,
    inks: pal.inks.map((i) => ({ ...i, surround: 0xffffff })),
  };
  expect(titleHeights(source, bright, block.translatedText)).toBeUndefined();
  for (let y = 0; y < h; y++) {
    if (y < 90 || y >= 210) source.data.fill(0, 4 * y * w, 4 * (y + 1) * w);
  }
  expect(titleHeights(source, pal, block.translatedText)).toBeUndefined();
  expect(
    placeHeight(new Uint8Array(w * h), w, block.translatedText, height),
  ).toBeUndefined();
});
it("declines pressure when the lettering has too few cells or a very tight break", () => {
  const { face } = shape();
  for (const starts of [
    [150, 240, 440],
    [160, 348, 368, 600],
  ]) {
    const tmpl = new PNG({ width: w, height: h });
    for (const start of starts)
      for (let x = start; x < start + 18; x++)
        for (let y = 45; y < 260; y++) tmpl.data[4 * (x + w * y) + 3] = 255;
    expect(shapeTitleFace(tmpl, block.translatedText, face) === tmpl).toBe(
      true,
    );
  }
});

it("matches the edge of each printed ink without changing model input, counters, or the glow", () => {
  const { source, template, face } = shape();
  const text = block.translatedText;
  const shaped = shapeTitleFace(template, text, face);
  const layout = { title: true, text, vertical: false };
  const render = (match?: boolean) =>
    createIdeogramLetteringGuide(
      source,
      shaped,
      true,
      layout,
      undefined,
      match ? { serif: {}, plain: false } : undefined,
    );
  const before = render(),
    after = render(true);
  expect(before.paint?.edges).toBeUndefined();
  expect(after.paint?.edges?.colors).toHaveLength(2);
  expect(after.guide.data.equals(before.guide.data)).toBe(true);
  const original = Buffer.from(shaped.data);
  for (const [a, b] of [
    [before.layer, after.layer],
    [
      finishLetteringLayer(shaped, before.paint),
      finishLetteringLayer(shaped, after.paint),
    ],
  ]) {
    let changed = 0,
      outside = 0;
    for (let i = 0; i < a.data.length; i += 4) {
      if (a.data.readUInt32LE(i) === b.data.readUInt32LE(i)) continue;
      changed++;
      if (a.data[i + 3] !== 255 || b.data[i + 3] !== 255) outside++;
    }
    expect(changed).toBeGreaterThan(100);
    expect(outside).toBe(0);
  }
  expect(shaped.data.equals(original)).toBe(true);
});
it("requires repeated transitions near the body of the stroke", () => {
  const { source } = scene();
  const p = measureLetteringPalette(source);
  if (!p) throw Error("missing palette");
  expect(measureTitleEdges(source, p, false)).toBeUndefined();
  const few = { ...p, samples: p.samples.slice(0, 20) };
  expect(measureTitleEdges(source, few, true)).toBeUndefined();
  const ray = p.samples[0];
  const samples = [
    { ...ray, width: 3 },
    { ...ray, weight: 0 },
  ];
  expect(measureTitleEdges(source, { ...p, samples }, true)).toBeUndefined();
  source.data.fill(64);
  expect(measureTitleEdges(source, p, true)).toBeUndefined();
});
it("retains half coverage, unmeasured hues and isolated detail", () => {
  const a = new Uint8Array(49),
    i = 24;
  const rgb = new Float64Array([255, 255, 250]);
  const cover = (v: number, j = i, rise = 0.8) =>
    titleCoverage(
      { colors: [{ color: [255, 255, 247], rise }], pressure: 0 },
      v,
      rgb,
      a,
      j,
      7,
    );
  expect(cover(0.25)).toBe(0.25);
  a.fill(255);
  expect(cover(0.75)).toBe(0.75);
  a[i - 2] = 0;
  for (const j of [3, 21, 27, 45]) expect(cover(0.25, j)).toBe(0.25);
  for (let k = 0; k <= 255; k++) {
    const ink = k / 255;
    const value = cover(ink);
    expect(value >= 0.5).toBe(ink >= 0.5);
    expect(value).toBeCloseTo(1 - cover(1 - ink));
  }
  expect(cover(0.25)).toBeLessThan(0.25);
  expect(cover(0.75)).toBeGreaterThan(0.75);
  a[i - 1] = a[i - 7] = 0;
  expect(cover(0.75, i, 0.5)).toBe(0.75);
  rgb[2] = 10;
  expect(cover(0.25)).toBe(0.25);
});
