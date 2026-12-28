import { expect, it, vi } from "vitest";
import { matchIdeogramWhiteHalo } from "../src/main/inpainting/ideogramWhiteHalo";
import * as poisson from "../src/main/inpainting/retouchPoisson";

const width = 448,
  height = 288;
const at = (x: number, y: number) => 4 * (x + width * y);

function title() {
  const stencil = new Uint8Array(width * height);
  const inkBounds = { x: 32, y: 48, w: 384, h: 192 };
  const decoded = Buffer.alloc(
    width * height * 4,
    Buffer.from([60, 106, 132, 255]),
  );
  const original = Buffer.from(decoded);
  const pixels = Buffer.from(decoded);
  for (let i = 0; i < stencil.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    if (x >= 32 && x < 416 && y >= 48 && y < 240) {
      stencil[i] = 1;
      original.set(x % 100 < 42 ? [196, 14, 70] : [248, 252, 250], i * 4);
    } else if (x >= 22 && x < 426 && y >= 38 && y < 250) {
      original.set([242, 246, 248], i * 4);
      pixels.set([242, 246, 248], i * 4);
    }
  }
  const crop = { width, height, inkBounds, original, stencil };
  const signal = new AbortController().signal;
  const apply = () => matchIdeogramWhiteHalo(crop, decoded, pixels, signal);
  return { crop, decoded, pixels, apply };
}

function darkTitle() {
  const { pixels, crop, decoded } = title();
  for (const buffer of [pixels, crop.original, decoded])
    buffer.fill(Buffer.from([18, 22, 25, 255]));
  const edge = (x: number, y: number, color: number[]) => {
    for (const buffer of [crop.original, pixels]) buffer.set(color, at(x, y));
  };
  for (let x = 32; x < 416; x++) edge(x, 240, [90, 89, 87]);
  const apply = () =>
    matchIdeogramWhiteHalo(
      crop,
      decoded,
      pixels,
      new AbortController().signal,
      "dark",
    );
  return { pixels, crop, edge, apply };
}

it("continues a dim local band without copying coloured foil into dark stock", () => {
  const { pixels, crop, edge, apply } = darkTitle();
  edge(75, 47, [52, 18, 30]);
  edge(132, 47, [15, 43, 221]);
  edge(331, 47, [27, 22, 25]);
  edge(362, 47, [136, 132, 130]);
  edge(240, 47, [126, 72, 65]);
  for (const p of [at(130, 235), at(180, 239)]) pixels.set([130, 202, 235], p);
  const before = Buffer.from(pixels);
  const result = apply();
  expect(result).not.toBe(pixels);
  expect(result[at(200, 239)]).toBeGreaterThan(70);
  for (const p of [
    at(200, 185),
    at(75, 48),
    at(132, 48),
    at(130, 235),
    at(180, 239),
  ])
    expect(result.readUInt32LE(p)).toBe(before.readUInt32LE(p));
  expect(
    crop.stencil.some(
      (v, i) => !v && before.readUInt32LE(4 * i) !== result.readUInt32LE(4 * i),
    ),
  ).toBe(false);
  expect(pixels.equals(before)).toBe(true);
});

it("rejects unsupported shadow corrections on transparent edges or uniformly bright surroundings", () => {
  const { pixels, edge, apply } = darkTitle();
  edge(56, 240, [90, 89, 87, 0]);
  expect(apply()).toBe(pixels);
  edge(56, 240, [90, 89, 87, 255]);
  for (let x = 32; x < 416; x++) edge(x, 47, [90, 89, 87]);
  expect(apply()).toBe(pixels);
});

function clippedLight() {
  const s = darkTitle();
  for (let x = 100; x < 176; x++) {
    for (let d = -6; d <= 2; d++) {
      const tint = [40, 12, 90 + 7 * d];
      if (d < 0) s.edge(x, 48 + d, tint);
      else s.crop.original.set(tint, at(x, 48 + d));
    }
    for (let y = 56; y < 62; y++)
      s.crop.original.set([220, 220, 220], at(x, y));
  }
  return s;
}

it("softens a clipped glow only at the first three rows of a removed bright stroke", () => {
  const { pixels, crop, apply } = clippedLight();
  const source = Buffer.from(crop.original),
    original = Buffer.from(pixels),
    mask = crop.stencil.slice();
  const result = apply();
  const red = (d: number) => result[at(130, 48 + d) + 2];
  expect(red(-1) - red(0)).toBeLessThan(26);
  expect(red(-1)).toBeGreaterThan(red(0));
  expect(red(0)).toBeGreaterThan(red(1));
  expect(red(1)).toBeGreaterThan(red(2));
  expect(red(2)).toBeGreaterThan(red(3));
  expect(red(3)).toBe(original[at(130, 51) + 2]);
  expect(
    result.subarray(0, at(0, 48)).equals(original.subarray(0, at(0, 48))),
  ).toBe(true);
  expect(crop.original.equals(source) && original.equals(pixels)).toBe(true);
  expect(crop.stencil).toEqual(mask);
});

it("does not borrow colour from foil, an interrupted mask or a retained stroke", () => {
  const { crop, pixels, apply } = clippedLight();
  for (let x = 100; x < 116; x++) {
    for (let y = 56; y < 62; y++) pixels.set([215, 215, 215], at(x, y));
  }
  for (let x = 120; x < 135; x++) crop.original.set([20, 20, 20], at(x, 45));
  for (let x = 138; x < 144; x++) crop.stencil[at(x, 50) / 4] = 0;
  for (let x = 146; x < 160; x++)
    for (let y = 42; y <= 50; y++) crop.original.set([40, 12, 83], at(x, y));
  for (let x = 162; x < 176; x++) crop.original[at(x, 42) + 3] = 0;
  const output = apply();
  for (const x of [108, 127, 141, 153, 170])
    expect(output.readUInt32LE(at(x, 48))).toBe(pixels.readUInt32LE(at(x, 48)));
});

it("stops at a generated highlight and requires a clear sightline to the erased ink", () => {
  const { crop, pixels, apply } = clippedLight();
  pixels.set([154, 205, 235], at(120, 49));
  crop.stencil[at(140, 53) / 4] = 0;
  const result = apply();
  expect(result[at(120, 48) + 2]).toBeGreaterThan(pixels[at(120, 48) + 2]);
  for (const p of [at(120, 49), at(120, 50), at(140, 48)]) {
    expect(result.readUInt32LE(p)).toBe(pixels.readUInt32LE(p));
  }
});

it("requires the outside colour ramp to fit inside the crop", () => {
  const { crop, pixels, apply } = clippedLight();
  crop.inkBounds.y = 4;
  crop.inkBounds.h += 44;
  crop.stencil[at(100, 4) / 4] = 1;
  const result = apply();
  expect(result[at(200, 239)]).toBeGreaterThan(70);
  expect(result.readUInt32LE(at(130, 48))).toBe(
    pixels.readUInt32LE(at(130, 48)),
  );
});

it("keeps a clipped light off a crop touching the page margin", () => {
  const { crop, pixels, apply } = clippedLight();
  crop.inkBounds.x = 0;
  crop.inkBounds.w += 32;
  crop.stencil.fill(1, at(0, 111) / 4, at(32, 111) / 4);
  const result = apply();
  expect(result[at(200, 239)]).toBeGreaterThan(70);
  expect(result.readUInt32LE(at(130, 48))).toBe(
    pixels.readUInt32LE(at(130, 48)),
  );
});

it("keeps coloured tips without an exposed white rim and avoids unpadded samples", () => {
  const { crop, pixels, apply } = title();
  crop.inkBounds.x = 2;
  crop.inkBounds.w += 30;
  crop.stencil.fill(1, at(2, 111) / 4, at(32, 111) / 4);
  for (const [y, channel] of [
    [72, 1],
    [135, 2],
  ]) {
    for (let d = -4; d <= 4; d++)
      for (let x = 416; x <= 420; x++) {
        const p = at(x, y + d);
        crop.original.set([122, 125, 127], p);
        crop.original[p + channel] = 221;
        pixels.set(crop.original.subarray(p, p + 3), p);
      }
    crop.original[at(415, y) + channel] = 230;
    crop.original[at(415, y)] = 80;
  }
  const result = apply();
  for (const y of [72, 135]) {
    const p = at(416, y);
    expect(result.readUInt32LE(p)).toBe(pixels.readUInt32LE(p));
  }
  expect(result[at(230, 239)]).toBeGreaterThan(210);
});

it("continues the exposed white fringe inside the selection and keeps a clipped coloured tip outside", () => {
  const { crop, pixels, decoded, apply } = title();
  const p = at(416, 102);
  crop.original.set([223, 136, 170], p);
  pixels.set([223, 136, 170], p);
  crop.original.set([213, 28, 95], p - 4);
  const original = Buffer.from(crop.original),
    before = Buffer.from(pixels),
    raw = Buffer.from(decoded);
  const result = apply();
  expect(result).not.toBe(pixels);
  expect(result[p - 4]).toBeGreaterThan(210);
  expect(result[p - 3]).toBeGreaterThan(210);
  expect(result[p - 2]).toBeGreaterThan(210);
  expect(result[p - 4]).toBeGreaterThan(result[p - 4 * 9]);
  expect(result.readUInt32LE(at(204, 180))).toBe(
    decoded.readUInt32LE(at(204, 180)),
  );
  expect(
    crop.stencil.some(
      (v, i) => !v && pixels.readUInt32LE(i * 4) !== result.readUInt32LE(i * 4),
    ),
  ).toBe(false);
  expect(crop.stencil.some((_, i) => result[i * 4 + 3] !== 255)).toBe(false);
  expect(
    original.equals(crop.original) &&
      raw.equals(decoded) &&
      before.equals(pixels),
  ).toBe(true);
});

it("declines invisible, colour-only or already continuous boundaries", () => {
  const { crop, decoded, pixels, apply } = title();
  const edge = at(415, 82);
  crop.original[edge + 3] = 0;
  expect(apply()).toBe(pixels);
  crop.original[edge + 3] = 255;
  decoded[edge + 7] = 0;
  expect(apply()).toBe(pixels);
  decoded[edge + 7] = 255;
  pixels.fill(Buffer.from([242, 246, 248, 255]));
  expect(apply()).toBe(pixels);
  crop.original.fill(Buffer.from([40, 78, 200, 255]));
  expect(apply()).toBe(pixels);
});

it.each([
  [992, 20],
  [993, 19],
])("keeps the full contour at the solver limit for a %i px row", (w, depth) => {
  // A 20px inner rim on 992 by 248 pixels contains exactly 48,000 pixels.
  const width = w + 32,
    height = 280;
  const inkBounds = { x: 16, y: 16, w, h: 248 };
  const stencil = new Uint8Array(width * height);
  const decoded = Buffer.alloc(
    stencil.length * 4,
    Buffer.from([60, 106, 132, 255]),
  );
  const original = Buffer.alloc(
    stencil.length * 4,
    Buffer.from([242, 246, 248, 255]),
  );
  const pixels = Buffer.from(original);
  for (let y = 16; y < 264; y++) {
    const i = width * y + 16;
    stencil.fill(1, i, i + w);
    decoded.copy(pixels, i * 4, i * 4, (i + w) * 4);
  }
  const crop = { width, height, stencil, original, inkBounds };
  const result = matchIdeogramWhiteHalo(
    crop,
    decoded,
    pixels,
    new AbortController().signal,
  );
  for (const x of [64, width - 65]) {
    const p = 4 * (x + width * (16 + depth));
    expect(result[p - 4 * width]).toBeGreaterThan(pixels[p - 4 * width]);
    expect(result[p]).toBe(pixels[p]);
    expect(result[4 * (x + 263 * width)]).toBeGreaterThan(210);
  }
});

it("keeps malformed frames, tiny marks and crowded edge domains on the prior path", () => {
  const { crop, decoded, pixels, apply } = title();
  const signal = new AbortController().signal;
  expect(
    matchIdeogramWhiteHalo(crop, decoded.subarray(4), pixels, signal),
  ).toBe(pixels);
  expect(
    matchIdeogramWhiteHalo(
      { ...crop, inkBounds: null },
      decoded,
      pixels,
      signal,
    ),
  ).toBe(pixels);
  crop.stencil.fill(0);
  crop.stencil[width * 150 + 240] = 1;
  expect(apply()).toBe(pixels);
  for (let i = 0; i < crop.stencil.length; i++) crop.stencil[i] = i % 2;
  expect(apply()).toBe(pixels);
});

it("falls back on a convergence failure while propagating cancellation and unexpected errors", () => {
  const { crop, decoded, pixels, apply } = title();
  const aborted = AbortSignal.abort(new Error("cancelled"));
  expect(() => matchIdeogramWhiteHalo(crop, decoded, pixels, aborted)).toThrow(
    "cancelled",
  );
  const solve = vi.spyOn(poisson, "solvePoissonChannel");
  try {
    solve.mockImplementationOnce(() => {
      throw new poisson.PoissonConvergenceError("no solution");
    });
    expect(apply()).toBe(pixels);
    solve.mockImplementationOnce(() => {
      throw new Error("bad input");
    });
    expect(apply).toThrow("bad input");
  } finally {
    solve.mockRestore();
  }
});
