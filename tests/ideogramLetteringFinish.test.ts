import { interpolateInk } from "../src/main/pipeline/ideogramLetteringColors";
import type { RGB } from "../src/main/pipeline/ideogramLetteringPixels";
import { createHash } from "node:crypto";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { letteringDistances } from "../src/main/pipeline/ideogramLetteringEffects";
import { flourish } from "../src/main/pipeline/ideogramLetteringFlourish";
import { createIdeogramLetteringGuide } from "../src/main/pipeline/ideogramLetteringGuide";
import {
  prepareLetteringPaint,
  finishLetteringLayer,
} from "../src/main/pipeline/ideogramLetteringPaint";
import { alpha } from "../src/main/pipeline/ideogramLetteringPixels";
import { visitLetteringCounters } from "../src/main/pipeline/ideogramLetteringStroke";

const layout = { text: "테스트들", vertical: false };
type Print = "green" | "white" | "yellow" | "glow";
const white = [255, 255, 255],
  black = [14, 13, 12],
  ink = [64, 132, 187];

function stripe(img: PNG, x: number, y: number, w: number, v: number) {
  const start = 4 * (x + y * img.width);
  img.data.fill(Buffer.from([v, v, v, 255]), start, start + 4 * w);
}
function plateInk(kind: Print, d: number, x: number, y: number) {
  const dark = [25, 24, 45].map((v) => v + ((x * 53 + y * 79) % 111));
  if (kind === "white") {
    if (d <= 0) return white;
    return d <= 4 ? black : d <= 9 ? white : dark;
  }
  if (kind === "yellow") {
    if (d <= 0) return [237, 189, 27];
    const right = x % 128 > 64 === Math.abs((x % 128) - 64) > 35;
    return d === 1 && right ? black : d <= 8 ? white : dark;
  }
  if (kind === "glow") {
    if (d <= 0) return ink;
    const v = Math.round(
      255 - 220 * Math.min(1, Math.max(0, (d - 4) / 12)) ** 1.5,
    );
    return d <= 16 ? [v, v, v] : dark;
  }
  const diff = Math.abs(19 - (y % 38)) * 2 - 19 + (y % 2 ? 8 : -8);
  if (d <= 0) return ink.map((v) => v + diff);
  if (d < 8)
    return [188, 224, 112].map((v) => v - Math.min(5, Math.max(0, d - 2)) * 16);
  return d < 10 ? black : d <= 15 ? white : dark;
}

// Synthetic outlined rectangles on textured paper. Every measurement goes
// through the same palette, placement and edge scans as a real request.
function plate(kind: Print) {
  const img = new PNG({ width: 512, height: 300 });
  for (let y = 0; y < img.height; y++)
    for (let x = 0; x < img.width; x++) {
      const dx = Math.abs((x % 128) - 64),
        dy = Math.abs(y - 150);
      const d = Math.max(dx - 41, dy - 85, Math.min(24 - dx, 68 - dy));
      img.data.set([...plateInk(kind, d, x, y), 255], 4 * (y * img.width + x));
    }
  return img;
}

function template() {
  const img = new PNG({ width: 512, height: 300 });
  for (let y = 87; y < 220; y++)
    for (let n = 0; n < 4; n++) {
      const x = 63 + 119 * n;
      stripe(img, x, y, 16, 0);
      if (y < 103 || y > 203) stripe(img, x + 16, y, 43, 0);
    }
  return img;
}

function metal(curved: boolean, flat = false, shadow = true) {
  const img = new PNG({ width: 416, height: 272 });
  img.data.fill(Buffer.from([44, 40, 42, 255]));
  for (let y = 40; y < 232; y++)
    for (let n = 0; n < 5; n++) {
      const x =
        32 + n * 76 + Math.round(curved ? 11 * Math.sin(y / 16 + n) : 0);
      const level = Math.round(155 + 44 * Math.sin(y * 0.048 + n));
      for (let i = 0; i < 32; i++) {
        const v = flat
          ? 150
          : level + ((x + i) % 2 ? 6 : -6) + (y % 2 ? 9 : -9);
        stripe(img, x + i, y, 1, v);
      }
      if (shadow) {
        stripe(img, x + 32, y, 2, 13);
        stripe(img, x + 34, y, 5, 249);
      }
    }
  return img;
}

function specimen() {
  const img = new PNG({ width: 416, height: 272 });
  for (let n = 0; n < 4; n++) {
    const x = 51 + n * 91;
    for (let y = 67; y < 201; y++) {
      stripe(img, x, y, 16, 0);
      if (y < 85 || y > 182) stripe(img, x + 16, y, 42, 0);
    }
  }
  return img;
}

function prepare(kind: Print) {
  const candidate = prepareLetteringPaint(plate(kind), template(), layout);
  if (!candidate) throw new Error("합성 판에서 획을 측정하지 못했습니다.");
  return candidate;
}

function red(img: PNG, x: number, y = 130) {
  return img.data[4 * (x + y * img.width)];
}
function opacity(img: PNG, x: number, y = 130) {
  return img.data[4 * (x + y * img.width) + 3];
}
const hash = (img: PNG) => createHash("sha256").update(img.data).digest("hex");

it("retains the reference sent to inference while finishing two independent silhouettes", () => {
  const { paint, guide, layer } = prepare("green");
  // RGBA of the pre-finish guide for this integer-only swatch.
  expect(hash(guide)).toBe(
    "64d0e5dd18814d745253422038a9417a349c659d3b57970dcc269655e2ad5bb2",
  );
  expect(paint.finish).toMatchObject({
    geometry: false,
    grainAngle: false,
    line: 1,
    fill: 8,
  });
  expect(paint.finish?.wire?.radius).toBeGreaterThan(7);
  const model = template(),
    before = hash(model);
  const painted = finishLetteringLayer(model, paint);
  expect(hash(painted)).not.toBe(hash(layer));
  expect(hash(painted)).toBe(hash(finishLetteringLayer(model, paint)));
  expect(hash(model)).toBe(before);
  expect(red(painted, 62)).toBeGreaterThan(red(painted, 60));
  expect(red(painted, 55)).toBeLessThan(red(painted, 58));
  expect(opacity(painted, 50)).toBe(0);
  const empty = new PNG({ width: model.width, height: model.height });
  expect(finishLetteringLayer(empty, paint).data.some(Boolean)).toBe(false);
  stripe(model, 0, 105, 1, 255);
  expect(finishLetteringLayer(model, paint)).toBe(model);
});

it("keeps the black keyline under a second white border and preserves open notches and holes", () => {
  const { paint } = prepare("white");
  expect(paint.trim?.band).toBe(5);
  expect(paint.trim?.inset).toBe(4);
  const model = template();
  const set = (x: number, y: number, a: number) => {
    model.data[4 * (x + y * model.width) + 3] = a;
  };
  for (let y = 130; y < 136; y++) set(70, y, 65);
  set(70, 140, 0);
  for (let x = 63; x <= 66; x++) set(x, 145, 45);
  for (let y = 155; y < 164; y++) for (let x = 68; x < 73; x++) set(x, y, 71);
  const result = finishLetteringLayer(model, paint);
  expect(red(result, 70)).toBeGreaterThan(235);
  expect(red(result, 70, 140)).toBeLessThan(32);
  expect(red(result, 66, 145)).toBeLessThan(90);
  expect(red(result, 71, 159)).toBeLessThan(115);
  expect(red(result, 61)).toBeLessThan(28);
  expect(red(result, 57)).toBeGreaterThan(244);
  expect(opacity(result, 52)).toBe(0);
  expect(opacity(model, 70)).toBe(65);
});

it("casts a one-sided shadow without widening the model", () => {
  const { paint } = prepare("yellow");
  const model = template(),
    result = finishLetteringLayer(model, paint);
  const plain = finishLetteringLayer(model, {
    ...paint,
    finish: undefined,
    trim: undefined,
  });
  expect(paint.finish?.wire?.dx).toBeGreaterThan(0.9);
  expect(red(result, 80)).toBeLessThan(30);
  expect(red(result, 61)).toBeGreaterThan(230);
  expect(Buffer.from(alpha(result)).equals(alpha(plain))).toBe(true);
});

it("raises the measured white falloff without extending its reach", () => {
  const { paint } = prepare("glow");
  const model = template(),
    result = finishLetteringLayer(model, paint);
  const plain = finishLetteringLayer(model, { ...paint, trim: undefined });
  expect(paint.trim?.bloom).toBeGreaterThan(0.7);
  expect(opacity(result, 55)).toBeGreaterThan(opacity(plain, 55));
  expect(opacity(result, 46)).toBe(0);
  expect(opacity(result, 72)).toBe(255);
});

it("requires grain and directional edge pairs before restoring a neutral relief", () => {
  const src = metal(true),
    raw = specimen();
  const plain = createIdeogramLetteringGuide(src, raw, true);
  const decorated = createIdeogramLetteringGuide(src, raw, true, layout);
  expect(decorated.stats).toEqual(plain.stats);
  expect(hash(decorated.guide)).toBe(hash(plain.guide));
  expect(decorated.paint?.finish?.geometry).toBe(true);
  expect(hash(decorated.layer)).not.toBe(hash(plain.layer));
  expect(
    createIdeogramLetteringGuide(metal(false), raw, true, layout).paint?.finish
      ?.geometry,
  ).toBe(false);
  for (const rejected of [metal(true, true), metal(true, false, false)]) {
    expect(
      createIdeogramLetteringGuide(rejected, raw, true, layout).paint,
    ).toBeUndefined();
  }
  expect(
    createIdeogramLetteringGuide(src, raw, false, layout).paint,
  ).toBeUndefined();
  expect(plain.paint).toBeUndefined();
});

function components(mask: Uint8Array, w: number, ink: boolean) {
  let count = 0;
  visitLetteringCounters(
    mask.map((v) => Number(v >= 128 !== ink)),
    w,
    (_, n) => {
      if (n >= 14) count++;
    },
  );
  return count;
}

it("preserves stems and counters and clears reused storage after ornamenting", () => {
  const src = template(),
    { width: w, height: h } = src;
  for (let y = 87; y < 220; y++) stripe(src, 111, y, 11, 0);
  const mask = alpha(src),
    copy = mask.slice(),
    d = new Uint16Array(mask.length);
  const pixels = new Uint8Array(mask.length * 4);
  const f = { x: 0, y: 0, w, h };
  const map = flourish(mask, w, f, 16, d, pixels);
  expect(map).toBeTypeOf("function");
  expect(Buffer.from(mask).equals(copy)).toBe(false);
  expect(pixels.some(Boolean)).toBe(false);
  for (const ink of [true, false])
    expect(components(mask, w, ink)).toBe(components(copy, w, ink));
  expect(flourish(copy, w, f, 5, d, pixels)).toBeUndefined();
  expect(flourish(copy, w, f, 16, d, pixels.subarray(4))).toBeUndefined();
});

it("keeps the v4 ink distance grid, including untouched borders and fractional ink", () => {
  let seed = 0x1234567;
  const next = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed >>> 24;
  };
  const digest = createHash("sha256");
  const sizes = [
    [1, 321],
    [2, 88],
    [3, 3],
    [4, 78],
    [47, 39],
    [240, 78],
    [601, 131],
  ];
  for (const [w, h] of sizes) {
    const mask = Uint8Array.from({ length: w * h }, (_, i) =>
      i % 5 ? next() : i % 2 ? 47 : 48,
    );
    const copy = mask.slice();
    for (const inside of [true, false]) {
      const buffer = new Uint16Array(mask.length + 4).fill(54321);
      const d = buffer.subarray(2, -2);
      expect(letteringDistances(mask, w, d, inside)).toBe(d);
      expect([buffer[1], buffer[d.length + 2]]).toEqual([54321, 54321]);
      digest.update(d);
    }
    expect(mask.every((x, i) => x === copy[i])).toBe(true);
  }
  expect(digest.digest("hex")).toBe(
    "b2a5c6ddbdb85e6d1eb31bc4d84913f11dbf39a82f819bf807a0a1d0d092c8ab",
  );
});

it("reuses exterior distance storage for the inverse mask without changing either transform", () => {
  const src = template(),
    mask = alpha(src);
  const d = letteringDistances(mask, src.width);
  const expected = letteringDistances(
    mask.map((v) => 255 - v),
    src.width,
  );
  expect(letteringDistances(mask, src.width, d, true)).toBe(d);
  expect(Buffer.from(d.buffer).equals(Buffer.from(expected.buffer))).toBe(true);
});

it("rejects a deformation that would close a narrow interior gap", () => {
  const t = template(),
    w = t.width,
    h = t.height;
  for (let y = 76; y < 198; y++) stripe(t, 80, y, 15, 0);
  const mask = alpha(t),
    before = mask.slice(),
    d = new Uint16Array(mask.length),
    pixels = new Uint8Array(mask.length * 4);
  const map = flourish(mask, w, { x: 0, y: 0, w, h }, 16, d, pixels);
  expect(map).toBeUndefined();
  expect(Buffer.from(mask).equals(before)).toBe(true);
  expect(pixels.some(Boolean)).toBe(false);
});

it("samples a shared color cell without mixing solid ink and a varying outline", () => {
  const field = {
    nx: 1,
    ny: 1,
    rows: undefined,
    split: undefined,
    values: Uint8Array.from({ length: 24 }, (_, n) => n * 4),
  };
  const out = new Float64Array(6);
  interpolateInk(field, 0.25, 0.75, out);
  expect(Array.from(out)).toEqual([42, 46, 50, 54, 58, 62]);
  const split = {
    axis: "x" as const,
    source: 0.1,
    split: 0.5,
    first: [35, 60, 40] as RGB,
    second: [8, 18, 24] as RGB,
  };
  interpolateInk({ ...field, split }, 0.25, 0.75, out);
  expect(Array.from(out)).toEqual([35, 60, 40, 54, 58, 62]);
  interpolateInk({ ...field, split: { ...split, axis: "y" } }, 0.25, 0.75, out);
  expect(Array.from(out)).toEqual([8, 18, 24, 54, 58, 62]);
  const rows = [
    { bottom: 0.5, cells: [{ right: 1, rgb: [38, 56, 92] }] },
    {
      bottom: 1,
      cells: [
        { right: 0.2, rgb: [13, 15, 79] },
        { right: 1, rgb: [1, 2, 3] },
      ],
    },
  ];
  interpolateInk({ ...field, rows }, 0.25, 0.75, out);
  expect(Array.from(out)).toEqual([1, 2, 3, 54, 58, 62]);
});

it("keeps existing embossed serifs only on an automatic title reply", () => {
  const src = metal(true),
    raw = specimen();
  const result = (title: boolean, auto?: boolean, explicit = false) =>
    createIdeogramLetteringGuide(
      src,
      raw,
      true,
      {
        ...layout,
        title,
        brush: auto === undefined ? undefined : { auto },
      },
      undefined,
      explicit ? undefined : { plain: true },
    );
  const eligible = result(true, true);
  expect(eligible.paint?.preserveCaps).toBe(true);
  for (const manual of [
    result(false, true),
    result(true, true, true),
    result(true),
    result(true, false),
  ]) {
    expect(manual.paint?.preserveCaps).toBeFalsy();
    expect(hash(manual.guide)).toBe(hash(eligible.guide));
    expect(hash(manual.layer)).toBe(hash(eligible.layer));
  }
});
function flared(
  vertical: boolean,
  kind: "plain" | "wide" | "serif" | "fork",
  start = 36,
) {
  const w = 184,
    h = 164;
  const m = new Uint8Array(w * h);
  for (let u = start; u < 128; u++)
    for (let v = -14; v <= 14; v++) {
      const width = u >= 117 && kind !== "plain" ? 12 : 9;
      const core = u < 122 && Math.abs(v) <= width;
      const right =
        (kind === "serif" || kind === "fork") && u >= 122 && v >= 4 && v <= 11;
      const left = kind === "fork" && u >= 122 && v <= -4 && v >= -11;
      const pos = vertical ? u * w + v + 82 : (v + 82) * w + u;
      if (core || right || left) m[pos] = 255;
    }
  return { w, h, m };
}
it("protects the flared terminal on both axes, including the crotch of a fork", () => {
  for (const vertical of [true, false])
    for (const kind of ["plain", "wide", "serif", "fork"] as const) {
      const { w, h, m } = flared(vertical, kind);
      const run = (enabled?: boolean) => {
        const a = m.slice();
        const ref = flourish(
          a,
          w,
          { x: 0, y: 0, w, h },
          18,
          new Uint16Array(w * h),
          new Uint8Array(w * h * 4),
          enabled,
        );
        expect(ref).toBeTypeOf("function");
        return a;
      };
      const edited = run(),
        auto = run(true);
      expect(Buffer.from(run(false)).equals(edited)).toBe(true);
      expect(Buffer.from(auto).equals(edited)).toBe(
        kind === "plain" || kind === "wide",
      );
      for (const ink of [true, false])
        expect(components(auto, w, ink)).toBe(components(m, w, ink));
      const mass = (a: Uint8Array) =>
        a.reduce(
          (sum, v, i) =>
            sum +
            Number((vertical ? Math.floor(i / w) : i % w) >= 112 && v >= 128),
          0,
        );
      expect(mass(auto)).toBeGreaterThanOrEqual(mass(edited));
    }
});
it("does not infer a terminal without forward clearance", () => {
  const { w, h, m } = flared(true, "plain", 3);
  const copy = m.slice();
  for (const a of [m, copy])
    flourish(
      a,
      w,
      { x: 0, y: 0, w, h },
      18,
      new Uint16Array(w * h),
      new Uint8Array(w * h * 4),
      a === m,
    );
  expect(Buffer.from(copy).equals(m)).toBe(true);
});
