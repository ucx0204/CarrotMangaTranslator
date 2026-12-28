import { expect, it } from "vitest";
import { titleCoverage } from "../src/main/pipeline/ideogramLetteringEffects";

const w = 9,
  i = 40;
const rgb = new Float64Array([16, 72, 121]);
function coverageAt(a: Uint8Array, pressure: number, j = i, color = rgb) {
  return titleCoverage(
    { colors: [{ color: [16, 72, 121], rise: 0.85 }], pressure },
    a[j] / 255,
    color,
    a,
    j,
    w,
  );
}
function shaft(vertical: boolean, width: number, edge: number) {
  const mask = new Uint8Array(w * w);
  for (let y = 0; y < w; y++)
    for (let x = 0; x < w; x++) {
      const d = (vertical ? x : y) - 4;
      if (d === 0) mask[y * w + x] = edge;
      else if (d > 0 && d < width) mask[y * w + x] = 255;
    }
  return mask;
}
it("adds weight to a downstroke and keeps the faint fringe unchanged", () => {
  const a = shaft(true, 4, 136);
  expect(coverageAt(a, 1)).toBeGreaterThan(coverageAt(a, 0));
  expect(coverageAt(a, 0.5)).toBeGreaterThan(coverageAt(a, 0));
  let previous = 0;
  for (let value = 0; value <= 255; value++) {
    a[i] = value;
    const base = coverageAt(a, 0),
      next = coverageAt(a, 1);
    expect(next).toBeGreaterThanOrEqual(base);
    expect(next).toBeLessThanOrEqual(1);
    expect(next - previous).toBeGreaterThanOrEqual(0);
    expect(next - previous).toBeLessThan(8 / 255);
    previous = next;
    if (base <= 0.36) expect(next).toBe(base);
  }
});
it("protects hairlines, oblique strokes and narrow counters", () => {
  const a = shaft(false, 4, 220);
  expect(coverageAt(a, 1)).toBeLessThan(coverageAt(a, 0));
  for (let width = 1; width <= 2; width++) {
    const thin = shaft(false, width, 255);
    expect(coverageAt(thin, 1)).toBe(coverageAt(thin, 0));
  }
  const tip = a.map((_, j) => ((j % w) + Math.floor(j / w) >= 8 ? 196 : 0));
  expect(coverageAt(tip, 1)).toBe(coverageAt(tip, 0));
  for (let v = 0; v <= 255; v++) {
    a[i] = v;
    const base = coverageAt(a, 0),
      next = coverageAt(a, 1);
    expect(next).toBeLessThanOrEqual(base);
    expect(next).toBeGreaterThanOrEqual(Math.min(base, 0.36));
  }
});
it("declines unsupported colors and leaves the stroke mask unmodified", () => {
  const a = shaft(true, 4, 164);
  const original = a.slice();
  expect(coverageAt(a, 1, i, new Float64Array([240, 183, 35]))).toBe(
    a[i] / 255,
  );
  for (const j of [4, w + 4, w * 7 + 4, w * 8 + 4])
    expect(coverageAt(a, 1, j)).toBe(a[j] / 255);
  expect(a).toEqual(original);
});
it("rejects even a single close neighboring shaft and a narrow gap", () => {
  const a = shaft(true, 4, 136);
  for (const offset of [2, 3, 2 - w, 2 + w]) {
    const copy = a.slice();
    copy[i - offset] = 150;
    expect(coverageAt(copy, 1)).toBe(coverageAt(copy, 0));
  }
  const rotated = a.reverse();
  expect(coverageAt(rotated, 1)).toBeGreaterThan(coverageAt(rotated, 0));
  const narrow = shaft(false, 4, 221);
  narrow[i - 3 * w] = 255;
  expect(coverageAt(narrow, 1)).toBe(coverageAt(narrow, 0));
  for (const j of [2 * w + 4, 4 * w + 2, 4 * w + 6, 6 * w + 4]) {
    a[j] = 170;
    expect(coverageAt(a, 1, j)).toBe(coverageAt(a, 0, j));
  }
});
