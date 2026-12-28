import { expect, it } from "vitest";
import { matchInpaintEdgeTone } from "../src/main/inpainting/inpaintEdgeTone";
import { calibrateIdeogramCrop } from "../src/main/inpainting/ideogramPaper";

function gradientPatch(shift = 12) {
  const width = 112,
    height = 96;
  const original = Buffer.alloc(4 * width * height, 255),
    decoded = Buffer.from(original),
    pixels = Buffer.from(original);
  const stencil = new Uint8Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const inside = x >= 16 && y >= 18 && x < 96 && y < 76;
      stencil[i] = Number(inside);
      const line = y === 45;
      const ink = x >= 38 && x < 76 && y >= 33 && y < 67;
      for (let c = 0; c < 3; c++) {
        const field = 65 + c * 35 + Math.floor((x + y) / 4);
        const p = i * 4 + c;
        original[p] = ink ? 255 : line ? 0 : field;
        decoded[p] = line ? 0 : field + shift;
        pixels[p] = inside ? decoded[p] : original[p];
      }
    }
  return { crop: { original, stencil, width, height }, pixels, decoded };
}

it("applies the local correction only to an eligible colour edit after global calibration", () => {
  const { crop, decoded, pixels } = gradientPatch();
  for (let i = 0; i < crop.stencil.length; i++) {
    const x = i % crop.width,
      y = Math.floor(i / crop.width);
    if (x < 13 || x > 98 || y < 15 || y > 78)
      decoded.writeUInt32LE(crop.original.readUInt32LE(4 * i), 4 * i);
  }
  const signal = new AbortController().signal;
  const base = calibrateIdeogramCrop(crop, decoded);
  expect(base.equals(pixels)).toBe(true);
  const local = calibrateIdeogramCrop(crop, decoded, undefined, { signal });
  const edge = 4 * (crop.width * 30 + 16);
  expect(Math.abs(local[edge] - crop.original[edge])).toBeLessThan(4);
  const copy = Buffer.from(crop.original);
  for (let i = 0; i < crop.stencil.length; i++)
    if (crop.stencil[i]) copy.fill(245, 4 * i, 4 * i + 3);
  const plain = { ...crop, original: copy };
  expect(
    calibrateIdeogramCrop(plain, decoded, undefined, { signal }).equals(
      calibrateIdeogramCrop(plain, decoded),
    ),
  ).toBe(true);
});

it("keeps opaque pixels unchanged when the prediction lacks trustworthy neighbours", () => {
  const { crop, decoded, pixels } = gradientPatch(28);
  expect(matchInpaintEdgeTone(crop, decoded, pixels)).toBeUndefined();
  const normal = gradientPatch();
  const call = () =>
    matchInpaintEdgeTone(normal.crop, normal.decoded, normal.pixels);
  normal.crop.original[4 * (normal.crop.width * 18 + 16) + 3] = 0;
  expect(call()).toBeUndefined();
  normal.crop.stencil.fill(0);
  expect(call()).toBeUndefined();
  normal.crop.stencil.fill(1);
  expect(call()).toBeUndefined();
});

it("ignores a mismatched image grid and propagates cancellation without modifying buffers", () => {
  const { crop, decoded, pixels } = gradientPatch();
  const source = Buffer.from(crop.original),
    before = Buffer.from(pixels);
  expect(
    matchInpaintEdgeTone(crop, decoded.subarray(4), pixels),
  ).toBeUndefined();
  expect(
    matchInpaintEdgeTone(crop, decoded, pixels, {
      offsets: [0, Number.NaN, 0],
    }),
  ).toBeUndefined();
  const signal = AbortSignal.abort(new Error("stop"));
  expect(() => matchInpaintEdgeTone(crop, decoded, pixels, { signal })).toThrow(
    "stop",
  );
  expect(crop.original.equals(source) && pixels.equals(before)).toBe(true);
});

it("brings the inside edge close to a colour ramp without returning the original white strokes", () => {
  const { crop, decoded, pixels } = gradientPatch();
  const before = Buffer.from(pixels),
    copy = Buffer.from(decoded);
  const result = matchInpaintEdgeTone(crop, decoded, pixels);
  expect(result).toBeDefined();
  if (!result) return;
  let outside = 0,
    border = 0,
    core = 0,
    line = 0;
  for (let i = 0; i < crop.stencil.length; i++) {
    const x = i % crop.width,
      y = Math.floor(i / crop.width),
      p = 4 * i;
    const changed = result.readUInt32LE(p) !== pixels.readUInt32LE(p);
    if (!crop.stencil[i] && changed) outside++;
    if (y === 45 && changed) line++;
    if (x >= 38 && x < 76 && y >= 33 && y < 67 && changed) core++;
    if (x === 16 && y >= 18 && y < 76)
      border = Math.max(border, Math.abs(result[p] - crop.original[p]));
  }
  expect({ outside, line, core }).toEqual({ outside: 0, line: 0, core: 0 });
  expect(border).toBeLessThan(4);
  expect(before.equals(pixels) && copy.equals(decoded)).toBe(true);
});

it("does not undo an existing calibration or invent exposure changes between alternating screen dots", () => {
  const { crop, decoded, pixels } = gradientPatch(1);
  expect(matchInpaintEdgeTone(crop, decoded, pixels)).toBeUndefined();
  const staggered = gradientPatch();
  for (let i = 0; i < staggered.crop.stencil.length; i++) {
    const shade = (i + Math.floor(i / staggered.crop.width)) % 2 ? 234 : 48;
    staggered.crop.original.fill(shade, 4 * i, 4 * i + 3);
    staggered.decoded.fill(shade + 9, 4 * i, 4 * i + 3);
    staggered.pixels.fill(
      shade + (staggered.crop.stencil[i] ? 9 : 0),
      4 * i,
      4 * i + 3,
    );
  }
  expect(
    matchInpaintEdgeTone(staggered.crop, staggered.decoded, staggered.pixels),
  ).toBeUndefined();
  const calibrated = gradientPatch(12);
  expect(
    matchInpaintEdgeTone(
      calibrated.crop,
      calibrated.decoded,
      calibrated.pixels,
      { offsets: [-12, -12, -12] },
    ),
  ).toBeUndefined();
});
