import { createHash } from "node:crypto";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { measureBrush } from "../src/main/pipeline/ideogramLetteringBrush";
import { drawDryInk } from "../src/main/pipeline/ideogramLetteringDryInk";
import { dryInkProfile } from "../src/main/pipeline/ideogramLetteringDryInkRun";
import { letteringEnclosures } from "../src/main/pipeline/ideogramLetteringFlourish";
import {
  finishLetteringLayer,
  prepareLetteringPaint,
} from "../src/main/pipeline/ideogramLetteringPaint";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import { alpha, bounds } from "../src/main/pipeline/ideogramLetteringPixels";
import {
  contourLength,
  engraveInk,
} from "../src/main/pipeline/ideogramLetteringRelief";

const digest = (img: PNG) =>
  createHash("sha256").update(img.data).digest("hex");
function sample(halo = 5, grain = 1, long = false, fall = false) {
  const [width, height, scale, leftX, rightX, lowY, radius, thickness] = long
    ? [704, 360, 1, 704 * 0.195, 704 * 0.805, 360 * 0.42, 102, 11]
    : [336, 294, 0.7, 120, 360, 210, 149, 14];
  const source = new PNG({ width, height }),
    template = new PNG({ width, height });
  const white = Buffer.from([255, 255, 255, 255]),
    black = Buffer.from([2, 2, 2, 255]);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const right = x >= width / 2;
      const dx = x / scale - (right ? rightX : leftX);
      const tail = right && fall;
      const dy = y / scale - (tail ? height * 0.68 : lowY);
      const axis = Math.abs(dx + 0.17 * dy + 2 * grain * Math.cos(dy * 0.2));
      const line = Math.max(axis - 22, Math.abs(dy) - (tail ? 52 : radius));
      const edge =
        thickness +
        grain * (Math.sin(dy * 0.13) * 1.9 + Math.sin(dy * 0.43) * 0.59);
      const i = (x + y * width) * 4,
        n = (x * 7 + y * 13) % 105;
      if (line >= 0 && line < edge) source.data.set(black, i);
      else if (line >= -halo && line < edge + halo) source.data.set(white, i);
      else source.data.set([56 + n, 97 + n, 101 + n, 255], i);
      if (Math.abs(dx) < 57 && Math.abs(dy) < 90) template.data.set(black, i);
    }
  return { source, template };
}

function profile(source: PNG) {
  const p = measureLetteringPalette(source, false);
  if (!p) throw Error("Missing source ink");
  return dryInkProfile(source, p, measureBrush(source, p));
}
const scratch = (n: number) => ({
  pixels: new Uint8Array(4 * n),
  distances: new Uint16Array(n),
  rim: 3,
});
function prepare(text: string, vertical = false) {
  const { source, template } = sample();
  const input = [digest(source), digest(template)];
  const data = prepareLetteringPaint(source, template, {
    text,
    vertical,
    brush: { auto: !vertical },
  });
  expect([digest(source), digest(template)]).toEqual(input);
  if (!data) throw Error("Missing guide");
  return data;
}
function structure(mask: Uint8Array, w: number) {
  const marks = new Uint8Array(mask.length),
    queue = new Uint32Array(mask.length);
  return [true, false].map(
    (ink) => letteringEnclosures(mask, marks, w, queue, ink).count,
  );
}
it("leaves smooth faces, broad white bands and ineligible punctuation alone", () => {
  expect(profile(sample(5, 0).source)).toBeUndefined();
  expect(profile(sample(9).source)).toBeUndefined();
  expect(prepare("혼합?").paint.brush).toBeUndefined();
});

it("preserves the finish of a tightly crowded guide", () => {
  const long = prepare("꾸기기기긱");
  expect(long.paint.brush?.engraving?.dry).toBeDefined();
  // RGBA from the original hollow finish before adding the dry treatment.
  expect(digest(long.layer)).toBe(
    "9429595a8707e600c9cae3aaed24d99719b52290f3d4e1a056e1b16a95b2c028",
  );
});
it("preserves the exact model reference for vertical punctuation", () => {
  const vertical = prepare("훅!", true);
  expect(digest(vertical.guide)).toBe(
    "ea945e9ae065f0d38541f30c497783cc977ced20d4c6972c07af5f853271f7d9",
  );
  expect(vertical.paint.brush?.vertical).toBe(true);
});

it("does not touch isolated ink, invalid storage, or a mask on the edge", () => {
  const p = profile(sample().source);
  if (!p) throw Error("Missing pressure profile");
  const size = 72 * 72,
    mask = new Uint8Array(size),
    work = scratch(size);
  expect(drawDryInk(mask, 72, p, work, false)).toBeUndefined();
  mask.fill(255);
  const offset = { ...work, pixels: new Uint8Array(4 * size + 1).subarray(1) };
  for (const ws of [
    offset,
    scratch(size - 1),
    { ...work, distances: new Uint16Array(0) },
    work,
  ]) {
    expect(drawDryInk(mask, 72, p, ws, false)).toBeUndefined();
    expect(mask.every((v) => v === 255)).toBe(true);
    expect(ws.pixels.some(Boolean)).toBe(false);
  }
  const patch = new PNG({ width: 336, height: 294 });
  for (let y = 60; y < 130; y++)
    for (let x = 30; x < 80; x++)
      patch.data[4 * (x + y * patch.width) + 3] = 255;
  const { paint } = prepare("빠악");
  const result = finishLetteringLayer(patch, paint);
  expect(bounds(alpha(result), result.width, result.height).x).toBeLessThan(30);
  expect(alpha(result).some((v, i) => v && i % result.width > 100)).toBe(false);
});

it("paints dry tracks after the exact model reference and keeps the model immutable", () => {
  const { guide, paint, layer } = prepare("빠악");
  expect(digest(guide)).toBe(
    "2762f53a1b8f2ec1ae73e21a121e0604eff0b76cdbea276633852fbbed3a9ac3",
  );
  const { width, height } = guide,
    model = new PNG({ width, height });
  const engraving = paint.brush?.engraving;
  if (!engraving?.dry) throw Error("Missing ink profile");
  for (let i = 0; i < width * height; i++)
    model.data[i * 4 + 3] = 255 - guide.data[i * 4];
  const before = digest(model);
  const legacy = {
    ...paint,
    brush: { vertical: false, engraving: { ...engraving, dry: undefined } },
  };
  const asUsual = finishLetteringLayer(model, legacy);
  const wet = finishLetteringLayer(model, paint);
  expect(digest(wet)).toBe(digest(finishLetteringLayer(model, paint)));
  expect(digest(model)).toBe(before);
  const black = (im: PNG) =>
    alpha(im).reduce(
      (n, a, i) => n + Number(a > 127 && im.data[4 * i] < 128),
      0,
    );
  expect(black(wet)).toBeGreaterThan(black(asUsual));
  expect(black(wet)).toBeLessThan(1.3 * black(asUsual));
  expect(black(layer)).toBeGreaterThan(black(asUsual));
  expect(structure(alpha(wet), width)[0]).toBe(
    structure(alpha(asUsual), width)[0],
  );
});

function outlined(w: number, h: number) {
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const dx = x - (x < w * 0.5 ? w * 0.329 : w * 0.671),
        dy = y - h * 0.5;
      const d = Math.max(Math.abs(dx) - 73, Math.abs(dy) - 140);
      if (d >= 0 && d <= 26 && (d <= 11 || d >= 16)) mask[x + w * y] = 255;
    }
  return mask;
}
it("follows a short descending tail without engraving twice or changing the counters", () => {
  const { source } = sample(4, 1, true, true),
    { width: w, height: h } = source;
  const dry = profile(source),
    level = profile(sample(4, 1, true).source);
  if (!dry?.fall || !level) throw Error("Missing paired source samples");
  const mask = outlined(w, h),
    n = mask.length;
  const ink = {
    kind: "hollow" as const,
    period: dry.unit,
    contour: contourLength(mask, w) * 0.5,
  };
  const before = mask.slice(),
    work = scratch(n);
  expect(engraveInk(mask, w, { ...ink, dry: level }, work)).toBeUndefined();
  expect(Buffer.from(mask).equals(before)).toBe(true);
  expect(engraveInk(mask, w, { ...ink, dry }, work)).toBeTypeOf("function");
  expect(Buffer.from(mask).equals(before)).toBe(false);
  expect(work.pixels.some(Boolean)).toBe(false);
  expect(structure(mask, w)).toEqual([4, 4]);
  const right = mask.map((v, i) => (i % w >= w / 2 ? v : 0));
  const left = mask.map((v, i) => (i % w < w / 2 ? v : 0));
  expect(bounds(right, w, h).h).toBeLessThan(bounds(left, w, h).h);
  expect(bounds(right, w, h).y).toBeGreaterThan(bounds(left, w, h).y);
});

it("anchors a full-height pair and discards a pass if an outlying speck reaches the frame", () => {
  const { source } = sample();
  const { width: w, height: h } = source,
    p = profile(source);
  if (!p) throw Error("Missing profile");
  const work = scratch(w * h),
    mask = new Uint8Array(w * h);
  for (let y = 20; y < h - 20; y++) {
    mask.fill(255, w * y + 24, w * y + 42);
    mask.fill(255, w * y + w - 42, w * y + w - 24);
  }
  const before = mask.slice();
  const locate = drawDryInk(mask, w, p, work, false);
  const point = w * 100 + 25;
  expect(locate?.(point)).toBe(point);
  expect(bounds(mask, w, h)).toEqual(bounds(before, w, h));
  expect(mask.some((v, i) => v > before[i])).toBe(false);
  expect(mask.some((v, i) => v < before[i])).toBe(true);
  before[1 + w * 100] = 255;
  const speck = before.slice();
  expect(drawDryInk(speck, w, p, { ...work, rim: 0 }, false)).toBeUndefined();
  expect(Buffer.from(speck).equals(before)).toBe(true);
  expect(work.pixels.some(Boolean)).toBe(false);
});
