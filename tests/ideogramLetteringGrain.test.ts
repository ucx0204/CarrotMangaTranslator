import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { restoreLetteringGrain } from "../src/main/pipeline/ideogramLetteringGrain";
import type { RGB } from "../src/main/pipeline/ideogramLetteringPixels";
import { outlinedEffectInk } from "../src/main/pipeline/ideogramLetteringStroke";
import { estimateLetteringStyle } from "../src/main/pipeline/ideogramLetteringStyle";

const tone: RGB = [211, 135, 58];
const rim: RGB = [22, 27, 42];
type Pattern = "flat" | "grain" | "dots" | "gradient" | "stripes" | "tint";
function swatch(
  pattern: Pattern,
  options: { width?: number; height?: number; alpha?: number } = {},
) {
  const { width = 96, height = 48, alpha = 255 } = options;
  const img = new PNG({ width: 184, height: 128 });
  let seed = 91;
  function delta(x: number, y: number) {
    if (pattern === "gradient") return x - 48;
    if (pattern === "stripes") return y - 24;
    if (pattern === "dots") return (x + y) % 2 === 0 ? 22 : -22;
    if (pattern === "tint") return 21;
    if (pattern === "grain") {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 26) - 32;
    }
    return 0;
  }
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = 4 * ((y + 12) * img.width + x + 12);
      const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const d = delta(x, y);
      const color = edge
        ? rim
        : tone.map((c) => Math.max(0, Math.min(255, c + d)));
      img.data.set([...color, alpha], at);
    }
  return img;
}
function deviation(png: PNG) {
  let n = 0,
    sum = 0,
    square = 0;
  for (let y = 16; y < 55; y++)
    for (let x = 16; x < 100; x++) {
      const value = png.data[4 * (y * png.width + x) + 1];
      n++;
      sum += value;
      square += value * value;
    }
  return Math.sqrt(square / n - (sum / n) ** 2);
}
it("recovers fine brightness variation reproducibly inside generated strokes", () => {
  const source = swatch("grain");
  const original = Buffer.from(source.data);
  const first = swatch("flat"),
    second = swatch("flat");
  const model = Buffer.from(first.data);
  expect(deviation(first)).toBe(0);
  restoreLetteringGrain(source, first, tone);
  restoreLetteringGrain(source, second, tone);
  expect(first.data.equals(second.data)).toBe(true);
  expect(source.data.equals(original)).toBe(true);
  expect(first.data.equals(original)).toBe(false);
  const ref = deviation(source);
  expect(deviation(first)).toBeGreaterThan(0.75 * ref);
  expect(deviation(first)).toBeLessThan(ref);
  let spill = 0,
    alphaChanges = 0,
    colorShifts = 0;
  const row = 4 * first.width;
  for (let k = 0; k < model.length; k += 4) {
    if (first.data[k + 3] !== model[k + 3]) alphaChanges++;
    if ([0, 1, 2].every((d) => first.data[k + d] === model[k + d])) continue;
    if ([k, k - 4, k + 4, k - row, k + row].some((i) => model[i] !== tone[0]))
      spill++;
    const values = [0, 1, 2].map((c) => first.data[k + c] - model[k + c]);
    if (Math.max(...values) !== Math.min(...values)) colorShifts++;
  }
  expect({ spill, alphaChanges, colorShifts }).toEqual({
    spill: 0,
    alphaChanges: 0,
    colorShifts: 0,
  });
});

it.each(["flat", "dots", "stripes", "gradient"] as const)(
  "leaves %s reference patterns alone",
  (pattern) => {
    const layer = swatch("flat"),
      before = Buffer.from(layer.data);
    restoreLetteringGrain(swatch(pattern), layer, tone);
    expect(layer.data.equals(before)).toBe(true);
  },
);

it("declines uncertain color, geometry, alpha, background or existing grain", () => {
  const source = swatch("grain"),
    layer = swatch("flat");
  const cases: [PNG, PNG, RGB][] = [
    [source, swatch("grain"), tone],
    [source, swatch("tint"), tone],
    [source, swatch("flat", { alpha: 251 }), tone],
    [source, layer, [17, 21, 18]],
    [source, new PNG({ width: 12, height: 13 }), tone],
    [swatch("grain", { width: 147, height: 95 }), layer, tone],
    [swatch("grain", { width: 24 }), layer, tone],
  ];
  for (const [reference, model, ink] of cases) {
    const before = Buffer.from(model.data);
    restoreLetteringGrain(reference, model, ink);
    expect(model.data.equals(before)).toBe(true);
  }
});

it("requires a reliable color and outline estimate with no user decorations", () => {
  const { stats } = estimateLetteringStyle(swatch("flat"));
  const effect = {
    ...stats,
    ink: [tone, rim],
    clear: true,
    invert: false,
    chroma: false,
  };
  expect(outlinedEffectInk({}, effect)).toEqual(tone);
  expect(outlinedEffectInk({ outlineWidthPx: 1 }, effect)).toBeUndefined();
  expect(outlinedEffectInk({ textOpacity: 0.7 }, effect)).toBeUndefined();
  expect(outlinedEffectInk({}, { ...effect, chroma: true })).toBeUndefined();
  expect(outlinedEffectInk({}, { ...effect, clear: false })).toBeUndefined();
  expect(outlinedEffectInk({}, { ...effect, invert: true })).toBeUndefined();
  expect(outlinedEffectInk({}, { ...effect, ink: [tone] })).toBeUndefined();
});
