import { expect, it } from "vitest";
import { PNG } from "pngjs";
import {
  separateLetteringContour,
  type LetteringOutline,
} from "../src/main/pipeline/ideogramLetteringContour";
import { letteringDistances } from "../src/main/pipeline/ideogramLetteringEffects";
import {
  finishLetteringLayer,
  type LetteringPaint,
} from "../src/main/pipeline/ideogramLetteringPaint";
import { alpha } from "../src/main/pipeline/ideogramLetteringPixels";
import {
  matchLetteringOutline,
  separateDotRims,
} from "../src/main/pipeline/ideogramLetteringTrim";
import { contourLength } from "../src/main/pipeline/ideogramLetteringRelief";

const w = 176,
  h = 144;
const at = (x: number, y: number) => x + w * y;
// A square with a counter plus a detached upright, drawn independently
// of any text renderer. A broken keyline can be opaque and pale gray.
function imprint(broken = false) {
  const body = new Uint8Array(w * h);
  for (let y = 24; y < 120; y++)
    for (let x = 21; x < 151; x++) {
      const edge = Math.min(x - 21, 100 - x, y - 24, 119 - y);
      if (x >= 130 || (edge >= 0 && edge < 19)) body[at(x, y)] = 255;
    }
  const model = new PNG({ width: w, height: h }),
    d = letteringDistances(body, w);
  for (let i = 0; i < body.length; i++) {
    const key = d[i] >= 36 && d[i] < 72;
    const gap = broken && d[i] > 0 && d[i] < 36;
    const v = gap ? 102 : 255;
    model.data.set([v, v, v, body[i] || key || gap ? 255 : 0], 4 * i);
  }
  const outline = { contour: contourLength(body, w), components: 2, holes: 1 };
  return { body, model, outline };
}
function repair(model: PNG, expected: LetteringOutline, white = true) {
  const m = alpha(model);
  const scratch = new Uint8Array(m.length * 4);
  separateLetteringContour(
    white ? model.data : undefined,
    m,
    w,
    expected,
    new Uint16Array(m.length),
    scratch,
  );
  expect(scratch.some(Boolean)).toBe(false);
  return m;
}
it("removes only a close secondary contour and preserves the actual counter and separate stem", () => {
  const { model, outline, body } = imprint();
  const raw = alpha(model);
  expect(contourLength(raw, w)).toBeGreaterThan(2.5 * outline.contour);
  const repaired = repair(model, outline, false);
  expect(repaired[at(60, 70)]).toBe(0);
  expect(repaired[at(141, 70)]).toBe(255);
  expect(repaired[at(113, 70)]).toBe(0);
  expect(repaired[at(17, 70)]).toBe(0);
  expect(repaired.every((a, i) => !body[i] || a > 120)).toBe(true);
  expect(contourLength(repaired, w)).toBeLessThan(1.1 * outline.contour);
  expect(Buffer.from(alpha(model)).equals(raw)).toBe(true);
});
it("declines unrelated marks, unusual outlines, opaque holes and mismatched jamo", () => {
  const { model, outline } = imprint();
  const unchanged = (expected: LetteringOutline) =>
    expect(Buffer.from(repair(model, expected)).equals(alpha(model))).toBe(
      true,
    );
  unchanged({ ...outline, holes: 2 });
  unchanged({ ...outline, components: 1 });
  unchanged({ ...outline, contour: outline.contour * 0.67 });
  unchanged({ ...outline, contour: outline.contour * 1.27 });
  for (let y = 24; y < 120; y++) model.data[at(8, y) * 4 + 3] = 255;
  unchanged(outline);
  const a = alpha(model),
    before = a.slice();
  separateLetteringContour(
    undefined,
    a,
    w,
    outline,
    new Uint16Array(a.length),
    new Uint8Array(6),
  );
  expect(Buffer.from(a).equals(before)).toBe(true);
  const flat = imprint(true);
  expect(
    Buffer.from(repair(flat.model, outline)).equals(alpha(flat.model)),
  ).toBe(true);
});

function finish(outline?: LetteringOutline): LetteringPaint {
  const values = Uint8Array.from({ length: 24 }, (_, i) =>
    i % 6 < 3 ? 250 : 12,
  );
  return {
    frame: { x: 0, y: 0, w, h },
    brush: { vertical: false, outline },
    colors: { nx: 1, ny: 1, values, rows: undefined, split: undefined },
    effects: { white: false, soft: false, rim: 3, blur: 1.4 },
    trim: { band: 5, inset: 4, bloom: 0, wire: undefined },
  };
}
it("uses the brightness of opaque bridges and prints one measured line without changing the model", () => {
  const { model, outline } = imprint();
  for (let y = 28; y < 107; y++) {
    for (let x = 19; x < 21; x++) {
      if (y % 19 < 4) model.data.set([100, 100, 100, 255], at(x, y) * 4);
    }
  }
  const initial = Buffer.from(model.data);
  const before = finishLetteringLayer(model, finish());
  const after = finishLetteringLayer(model, finish(outline));
  const ink = (image: PNG, x: number, y = 67) => image.data[at(x, y) * 4];
  expect(ink(before, 19)).toBeLessThan(40);
  expect(ink(after, 19)).toBeGreaterThan(160);
  expect(ink(after, 16)).toBeLessThan(32);
  expect(ink(after, 13)).toBeGreaterThan(232);
  expect(ink(after, 19, 58)).toBeGreaterThan(160);
  expect(after.data[at(60, 70) * 4 + 3]).toBe(0);
  expect(model.data.equals(initial)).toBe(true);
  const soft = finish(outline);
  soft.effects.soft = true;
  const authored = finish();
  authored.effects.soft = true;
  expect(
    finishLetteringLayer(model, soft).data.equals(
      finishLetteringLayer(model, authored).data,
    ),
  ).toBe(true);
});

it("peels a repeated hard white keyline without requiring a separate outer band", () => {
  const { model, outline } = imprint();
  const initial = alpha(model);
  const mask = initial.slice();
  const paint = finish(outline);
  paint.trim = undefined;
  paint.effects.white = true;
  const distances = new Uint16Array(mask.length);
  const pixels = new Uint8Array(4 * mask.length);
  matchLetteringOutline(mask, w, model, paint, distances, pixels);
  expect(contourLength(mask, w)).toBeLessThan(1.1 * outline.contour);
  expect(mask[at(60, 70)]).toBe(0);
  expect(mask[at(141, 70)]).toBe(255);
  expect(pixels.some(Boolean)).toBe(false);
  const colored = initial.slice();
  paint.effects.white = false;
  matchLetteringOutline(colored, w, model, paint, distances, pixels);
  expect(Buffer.from(colored).equals(initial)).toBe(true);
  expect(Buffer.from(alpha(model)).equals(initial)).toBe(true);
});

it("leaves a partial hairline intact when the paint frame cannot carry the repair queue", () => {
  const { model } = imprint();
  const mask = alpha(model);
  const p = at(141, 70);
  mask[p] = 90;
  const before = mask.slice();
  const distances = new Uint16Array(mask.length);
  const pixels = new Uint8Array(4 * mask.length + 1).fill(63);
  for (const frame of [
    pixels.subarray(1),
    pixels.subarray(0, pixels.length - 5),
  ]) {
    matchLetteringOutline(mask, w, model, finish(), distances, frame);
    expect(Buffer.from(mask).equals(before)).toBe(true);
    expect(pixels.every((v) => v === 63)).toBe(true);
  }
  const aligned = pixels.subarray(0, pixels.length - 1);
  matchLetteringOutline(mask, w, model, finish(), distances, aligned);
  expect(mask[p]).toBe(255);
  expect(aligned.some(Boolean)).toBe(false);
  expect(pixels[pixels.length - 1]).toBe(63);
});

// The outer copy of each stroke is six pixels wide, thick enough to
// survive the three-pixel opening. The lower dot is its own component.
function thickKeyline(gap = 3) {
  const { body, model } = imprint();
  for (let y = 68; y < 99; y++) body.fill(0, at(130, y), at(151, y));
  const d = letteringDistances(body, w);
  const guide = body.map((_, i) => (d[i] < 72 ? 255 : 0));
  for (let i = 0; i < body.length; i++) {
    const rim = d[i] >= 12 * gap && d[i] < 12 * (gap + 6);
    model.data[i * 4 + 3] = body[i] || (rim ? 255 : 0);
  }
  const outline = {
    contour: contourLength(guide, w),
    components: 3,
    holes: 1,
    area: guide.reduce((sum, a) => sum + a / 255, 0),
  };
  return { model, guide, outline };
}
it("reconstructs only a supported white stroke, keeping its counter and detached dot", () => {
  const { model, outline } = thickKeyline();
  const raw = alpha(model);
  const withoutArea = { ...outline, area: undefined };
  expect(Buffer.from(repair(model, withoutArea)).equals(raw)).toBe(true);
  expect(Buffer.from(repair(model, outline, false)).equals(raw)).toBe(true);
  const repaired = repair(model, outline);
  expect(raw[at(20, 50)]).toBe(0);
  expect(repaired[at(20, 50)]).toBe(255);
  expect(repaired[at(60, 70)]).toBe(0);
  expect(repaired[at(140, 109)]).toBe(255);
  expect(repaired[at(140, 83)]).toBe(0);
  expect(repaired[at(12, 50)]).toBe(0);
  expect(contourLength(repaired, w) / outline.contour).toBeCloseTo(1, 1);
  const before = Buffer.from(model.data);
  const layer = finishLetteringLayer(model, finish(outline));
  expect(layer.data[4 * at(20, 50)]).toBe(250);
  expect(layer.data[4 * at(14, 50)]).toBeLessThan(32);
  expect(layer.data[4 * at(11, 50)]).toBeGreaterThan(230);
  expect(layer.data[4 * at(60, 70) + 3]).toBe(0);
  expect(layer.data[4 * at(140, 83) + 3]).toBe(0);
  expect(model.data.equals(before)).toBe(true);
});
it("stores only template measurements when the alignment and marks are unambiguous", () => {
  const { model, guide, outline } = thickKeyline();
  const paint = finish();
  paint.brush = undefined;
  const d = new Uint16Array(guide.length);
  const scratch = new Uint8Array(4 * guide.length);
  const initial = guide.slice();
  const measure = (a: Uint8Array, buf = scratch) =>
    matchLetteringOutline(a, w, undefined, paint, d, buf);
  measure(guide, scratch.subarray(4));
  expect(paint.templateOutline).toBeUndefined();
  const bar = guide.map((a, i) => (i % w < 120 ? a : 0));
  measure(bar);
  expect(paint.templateOutline).toBeUndefined();
  for (let y = 40; y < 45; y++) bar.fill(255, at(143, y), at(147, y));
  measure(bar);
  expect(paint.templateOutline).toBeUndefined();
  measure(guide);
  expect(paint.templateOutline).toEqual(outline);
  expect(scratch.some(Boolean)).toBe(false);
  expect(Buffer.from(guide).equals(initial)).toBe(true);
  expect(
    finishLetteringLayer(model, paint).data.equals(
      finishLetteringLayer(model, finish(outline)).data,
    ),
  ).toBe(true);
});
it("declines uncertain outlines, unmatched holes and distant ink without losing model pixels", () => {
  const { model, outline } = thickKeyline();
  const unchanged = (expected: LetteringOutline, img = model) =>
    expect(Buffer.from(repair(img, expected)).equals(alpha(img))).toBe(true);
  unchanged({ ...outline, holes: 0 });
  unchanged({ ...outline, components: 2 });
  unchanged({ ...outline, area: 1 });
  unchanged({ ...outline, area: w * h });
  unchanged({ ...outline, contour: outline.contour * 1.2 });
  unchanged({ ...outline, contour: outline.contour * 2.1 });
  unchanged({ ...outline, contour: outline.contour * 0.86 });
  unchanged(
    { ...outline, area: Math.round(outline.area * 1.4) },
    thickKeyline(8).model,
  );
  const open = thickKeyline().model;
  for (const y of [40, 105])
    for (let x = 120; x < 130; x++) open.data[4 * at(x, y) + 3] = 0;
  for (let x = 12; x < 52; x++) open.data[4 * at(x, 56) + 3] = 0;
  unchanged({ ...outline, area: outline.area - 1400 }, open);
  model.data[at(110, 132) * 4 + 3] = 255;
  unchanged(outline);
});

it("keeps a clean space between enlarged dots without separating joined ink", () => {
  const input = new Uint8Array(w * h);
  for (const x of [18, 66, 114])
    for (let y = 50; y < 95; y++) input.fill(255, at(x, y), at(x + 30, y));
  const initial = input.slice();
  const effects = { white: true, soft: false, rim: 8, blur: 1.4 };
  const model = new PNG({ width: w, height: h });
  for (let i = 0; i < input.length; i++) model.data[4 * i + 3] = input[i];
  const render = (dots?: number) =>
    finishLetteringLayer(model, {
      ...finish(),
      effects,
      trim: undefined,
      dots,
    });
  const atGap = (image: PNG) => image.data[4 * at(56, 67) + 3];
  expect(atGap(render())).toBeGreaterThan(35);
  expect(atGap(render(3))).toBe(0);
  expect(alpha(model).every((v, i) => v === initial[i])).toBe(true);
  const adjusted = separateDotRims(input, w, effects, 3);
  expect(adjusted?.rim).toBeCloseTo(5.8);
  expect(effects.rim).toBe(8);
  expect(input.every((v, i) => v === initial[i])).toBe(true);
  expect(separateDotRims(input, w, effects, 2)).toBeUndefined();
  for (const change of [{ rim: 4 }, { white: false }, { soft: true }])
    expect(
      separateDotRims(input, w, { ...effects, ...change }, 3),
    ).toBeUndefined();
  input.fill(255, at(47, 63), at(68, 63));
  expect(separateDotRims(input, w, effects, 3)).toBeUndefined();
});

it("mends only small translucent blemishes in measured solid punctuation", () => {
  const model = new PNG({ width: w, height: h }),
    mask = new Uint8Array(w * h);
  for (const x of [20, 95])
    for (let y = 30; y < 90; y++) mask.fill(255, at(x, y), at(x + 60, y));
  const outline = {
    contour: contourLength(mask, w),
    components: 2,
    holes: 0,
    area: 7200,
  };
  const gap = (
    count: number,
    faint: number,
    n = 44,
    change?: Partial<LetteringOutline>,
  ) => {
    const test = mask.slice();
    const start = at(26, 49);
    test.fill(128, start, start + n);
    test.fill(0, start, start + faint);
    matchLetteringOutline(
      test,
      w,
      model,
      { ...finish(), templateOutline: { ...outline, ...change }, dots: count },
      new Uint16Array(mask.length),
      new Uint8Array(4 * mask.length),
    );
    return test[start];
  };
  expect(gap(2, 4)).toBe(255);
  expect(gap(2, 20)).toBe(0);
  expect(gap(2, 49, 49)).toBe(0);
  expect(gap(2, 1, 44, { area: 1050 })).toBe(0);
  expect(gap(2, 1, 44, { holes: 1 })).toBe(0);
  expect(gap(3, 1)).toBe(0);
  expect(gap(0, 1)).toBe(0);
});
