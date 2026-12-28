import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { letteringDistances } from "../src/main/pipeline/ideogramLetteringEffects";
import { letteringLayout } from "../src/main/pipeline/ideogramLetteringGuide";
import {
  finishLetteringLayer,
  prepareLetteringPaint,
} from "../src/main/pipeline/ideogramLetteringPaint";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import { alpha, bounds } from "../src/main/pipeline/ideogramLetteringPixels";
import {
  chooseTitleFace,
  shapeTitleFace,
} from "../src/main/pipeline/ideogramLetteringSerif";
import {
  measureTitleSlope,
  slopingColumn,
  sharpenColumn,
} from "../src/main/pipeline/ideogramLetteringTitleSlope";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

const w = 215,
  h = 400,
  page = makePage(),
  block = {
    ...makeBlock(),
    textRole: "sound" as const,
    textColor: "#111111",
    autoFitText: true,
    translatedText: "빛난 아침",
  };
function stems(angle: number, bulk: number) {
  const mask = new Uint8Array(w * h),
    a = (angle * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a);
  for (let i = 0; i < mask.length; i++) {
    const x = (i % w) - w / 2,
      y = Math.floor(i / w) - h / 2;
    const u = Math.abs(x * c + y * s),
      v = 200 + y * c - x * s;
    const z = Math.abs(((v - 6 + 388) % 97) - 48.5);
    if (
      v > 4 &&
      v < 396 &&
      u < 43 &&
      z < 40 &&
      (u > 43 - bulk || z > 38 || u < bulk * 0.5)
    )
      mask[i] = 255;
  }
  return mask;
}
// Four tilted frames with thin crossbars. Reversing the slope keeps
// the dark offset on the lower-right side, independent of the text angle.
function art(angle = -20, bulk = 12, halo = true, shadow = true) {
  const src = new PNG({ width: w, height: h }),
    mask = stems(angle, bulk);
  const ds = letteringDistances(mask, w);
  for (let i = 0; i < mask.length; i++) {
    const x = i % w,
      y = Math.floor(i / w),
      k = 4 * i,
      d = ds[i] / 12;
    const level = (x * 79 + y * 57) % 119;
    const bg = [127 + level, 58 + level, 26 + level];
    const mix = halo ? Math.min(1, Math.max(0, (11 - d) / 4)) : 0;
    const color = mask[i]
      ? [233, 207, 43]
      : shadow && mask[i - 1 - w]
        ? [31, 24, 15]
        : bg.map((n) => Math.round(n + (251 - n) * mix));
    for (let j = 0; j < 3; j++) src.data[k + j] = color[j];
    src.data[k + 3] = 255;
  }
  return src;
}
function guide() {
  const out = new PNG({ width: w, height: h });
  for (const y0 of [35, 110, 213, 288])
    for (let y = y0; y < y0 + 60; y++)
      for (let x = 80; x < 136; x++)
        if (x < 88 || x > 127 || y < y0 + 6 || y > y0 + 54)
          out.data[(x + y * w) * 4 + 3] = 255;
  return out;
}
function plan(deg = -20) {
  const src = art(deg),
    pal = measureLetteringPalette(src);
  const chosen = chooseTitleFace(page, block, src, "current");
  if (!chosen?.slope || !pal) throw Error("missing measured slope");
  return { src, pal, chosen, slope: chosen.slope };
}
it("places both words on the measured column without rotating the saved block", () => {
  for (const d of [-20, 20]) {
    const { chosen, slope } = plan(d);
    expect(chosen.specimen).toMatchObject({
      renderDirection: "vertical",
      fontFamily: "nanum-myeongjo",
      fontWeight: 700,
      bold: true,
    });
    expect(block.renderDirection).toBe("horizontal");
    expect(block.fontFamily).toBeUndefined();
    expect(Math.abs((slope.angle * 180) / Math.PI - d)).toBeLessThan(3);
    const box = { x: 80, y: 35, w: 56, h: 313 };
    const rows = new Uint32Array(box.h).fill(1);
    rows.fill(0, 135, 178);
    const { cells } = slopingColumn(slope, box, rows, block.translatedText);
    expect(cells).toHaveLength(2);
    const actual = (cells[1].x - cells[0].x) / (cells[1].y - cells[0].y);
    expect(actual).toBeCloseTo(-Math.tan(slope.angle), 1);
    const frame = slope.palette.frame;
    for (const c of cells) {
      expect(Math.abs(c.x) + c.ex).toBeLessThan(frame.w / 2);
      expect(Math.abs(c.y) + c.ey).toBeLessThan(frame.h / 2);
    }
    for (const label of ["빛난아침", "오늘 아침"]) {
      const solid = new Uint32Array(box.h).fill(1);
      expect(slopingColumn(slope, box, solid, label).cells).toHaveLength(1);
    }
  }
});
it("casts a graded offset from the model's silhouette and keeps the outer glow soft", () => {
  const { src, chosen, slope } = plan();
  const raw = guide(),
    text = block.translatedText,
    tmpl = shapeTitleFace(raw, text, chosen);
  const layout = letteringLayout(page, block, chosen.specimen, text);
  if (!layout) throw Error("missing column layout");
  expect(layout).toMatchObject({ vertical: true, title: true });
  expect(tmpl === raw).toBe(false);
  const paint = prepareLetteringPaint(src, tmpl, { ...layout, slope })?.paint;
  if (!paint?.cast) throw Error("missing dark offset");
  expect(paint.effects).toMatchObject({ white: true, soft: true });
  expect(paint.effects.rim).toBeGreaterThan(4);
  const reply = new PNG({ width: w, height: h });
  for (let y = 90; y < 200; y++)
    for (let x = 55; x < 82; x++) reply.data[(x + y * w) * 4 + 3] = 255;
  const copy = alpha(reply);
  const actual = finishLetteringLayer(reply, paint);
  expect(copy.every((a, i) => a === reply.data[4 * i + 3])).toBe(true);
  const shape = bounds(alpha(actual), w, h, 40);
  expect(shape.w).toBeLessThan(56);
  expect(shape.h).toBeLessThan(140);
  const off = (x: number) => (x + 130 * w) * 4;
  expect(actual.data[off(82)]).toBeLessThan(95);
  expect(actual.data[off(54)]).toBeGreaterThan(225);
  expect(actual.data[off(90) + 3]).toBeLessThan(255);
  expect(actual.data[off(133) + 3]).toBe(0);
});
it("keeps the original palette outside the column, rejects a competing ink inside", () => {
  const { src, pal } = plan();
  const black = {
    ...pal.inks[0],
    color: 0x241726,
    hue: -2,
    score: pal.inks[0].score * 0.1,
  };
  const inks = [pal.inks[0], black];
  const extra = pal.samples
    .slice(0, 70)
    .map((s) => ({ ...s, x: 12, y: 368, color: black.color }));
  expect(
    measureTitleSlope(src, {
      ...pal,
      inks,
      samples: [...pal.samples, ...extra],
    })?.slope.palette.inks,
  ).toHaveLength(1);
  const crossing = extra.map((s) => ({ ...s, x: w / 2, y: h / 2 }));
  expect(
    measureTitleSlope(src, {
      ...pal,
      inks,
      samples: [...pal.samples, ...crossing],
    }),
  ).toBeUndefined();
  expect(measureTitleSlope(src, { ...pal, inks })).toBeUndefined();
  expect(
    measureTitleSlope(src, { ...pal, inks: [...inks, black] }),
  ).toBeUndefined();
  expect(measureTitleSlope(src, { ...pal, inks: [] })).toBeUndefined();
  expect(measureTitleSlope(src, { ...pal, samples: [] })).toBeUndefined();
});
it("requires a coherent tilted line, complete support, the white halo and a dark edge", () => {
  const { pal } = plan();
  for (const src of [
    art(0),
    art(46),
    art(-20, 12, false),
    art(-20, 12, true, false),
    art(-20, 1),
    new PNG({ width: w, height: h }),
  ])
    expect(chooseTitleFace(page, block, src, "current")).toBeUndefined();
  const short = art();
  short.data.fill(0, 0, 4 * w * 80);
  expect(measureTitleSlope(short, pal)).toBeUndefined();
  const plain = art();
  for (const fields of [
    { purity: 0.5 },
    { hue: -1 },
    { width: 3 },
    { rim: 0.6 },
    { surround: 0x115533 },
  ])
    expect(
      measureTitleSlope(plain, {
        ...pal,
        inks: [{ ...pal.inks[0], ...fields }],
      }),
    ).toBeUndefined();
  const grey = art();
  for (let i = 0; i < grey.data.length; i += 4)
    if (grey.data[i] === 31) grey.data.fill(95, i, i + 3);
  expect(measureTitleSlope(grey, pal)).toBeUndefined();
});
it("preserves explicit user settings, source direction and mixed scripts", () => {
  const src = art();
  for (const patch of [
    { renderDirection: "vertical" as const },
    { fontFamily: "nanum-myeongjo" },
    { fontWeight: 400 },
    { italic: true },
    { textColor: "#faeee9" },
    { rotationDeg: -1 },
    { outlineWidthPx: 0 },
    { textRole: undefined },
    { autoFitText: false },
    { translatedText: "빛난\n아침" },
    { translatedText: "빛난 조명!!" },
    { translatedText: "빛난 2026" },
    { translatedText: "빛난 새 날" },
  ])
    expect(
      chooseTitleFace(page, { ...block, ...patch }, src, "current"),
    ).toBeUndefined();
  expect(chooseTitleFace(page, block, src, "myeongjo-bold")).toBeUndefined();
  const { slope } = plan(),
    mask = new Uint8Array([0, 64, 104, 127, 128, 180, 250, 255]);
  const before = mask.slice();
  sharpenColumn(mask);
  expect(mask).toEqual(before);
  sharpenColumn(mask, slope);
  expect(mask.map((v) => Number(v >= 128))).toEqual(
    before.map((v) => Number(v >= 128)),
  );
});
it("rejects a straight stripe, a detached stripe and a dark halo inside a real-size frame", () => {
  const { pal } = plan();
  for (const dx of [0, 0.26, 0.7]) {
    const painted = new PNG({ width: w, height: h });
    painted.data.fill(Buffer.from([34, 27, 19, 255]));
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        if (Math.abs(x - w / 2 - dx * (y - h / 2)) > 19) continue;
        painted.data.set([233, 207, 43, 255], 4 * (x + y * w));
      }
    expect(measureTitleSlope(painted, pal)).toBeUndefined();
  }
  const white = art();
  for (let i = 0; i < white.data.length; i += 4)
    if (
      white.data[i] > 235 &&
      white.data[i + 1] > 235 &&
      white.data[i + 2] > 235
    )
      white.data.fill(121, i, i + 3);
  expect(measureTitleSlope(white, pal)).toBeUndefined();
});
it("does not turn a wide stripe or thin diagonal into a title column", () => {
  const weak = art(-20, 7);
  const palette = measureLetteringPalette(weak);
  if (!palette) throw Error("missing weak palette");
  expect(measureTitleSlope(weak, palette)).toBeDefined();
  expect(chooseTitleFace(page, block, weak, "current")).toBeUndefined();
  const src = art();
  const banner = new PNG({ width: h, height: w });
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 4 * (x + y * w);
      src.data.copy(banner.data, 4 * (y + x * h), i, i + 4);
    }
  expect(chooseTitleFace(page, block, banner, "current")).toBeUndefined();
  for (let y = 0; y < w; y++)
    for (let x = 0; x < h / 2; x++) {
      const i = 4 * (x + y * h);
      if (banner.data[i] === 233) banner.data.set([17, 73, 177], i);
    }
  expect(measureLetteringPalette(banner)?.inks.length).toBe(2);
  expect(
    chooseTitleFace(
      page,
      { ...block, translatedText: "환한\n아침" },
      banner,
      "current",
    ),
  ).toBeUndefined();
});
