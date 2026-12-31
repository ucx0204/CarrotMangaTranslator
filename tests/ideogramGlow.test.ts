import { mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeImage } from "electron";
import { expect, it, vi } from "vitest";
import { inpaintIdeogramCrop } from "../src/main/inpainting/ideogramCrop";
import { nativeImageFromMask } from "../src/main/inpainting/imageRaster";
import {
  finishGlow,
  ideogramGlowReference,
  retainedIdeogramGlow,
} from "../src/main/inpainting/ideogramGlow";
import { UnverifiedQwenCropError } from "../src/main/inpainting/fluxCropIO";
import { prepareIdeogramGlowFrame } from "../src/main/inpainting/ideogramFrame";

function panel(offset = 0) {
  const width = 512,
    height = 400;
  const stencil = new Uint8Array(width * height);
  const original = Buffer.alloc(
    stencil.length * 4,
    Buffer.from([18, 23, 34, 255]),
  );
  const inkBounds = { x: 64, y: 140 + offset, w: 384, h: 120 };
  for (let y = inkBounds.y; y < inkBounds.y + inkBounds.h; y++) {
    for (let x = 64; x < 448; x++) {
      const i = y * width + x;
      stencil[i] = 255;
      original.set(x < 184 ? [12, 180, 230] : [248, 242, 250], i * 4);
    }
  }
  const source = nativeImage.createFromBitmap(original, { width, height });
  return { width, height, original, source, inkBounds, stencil };
}

it.each([
  [0, 8],
  [9, 16],
])("restores untouched context around a row offset by %i px", (offset, top) => {
  const crop = panel(offset);
  const frame = prepareIdeogramGlowFrame(crop, 1024 * 768);
  expect(frame).toMatchObject({ width: 512, height: 384 });
  const start = top * 4 * crop.width,
    end = start + 4 * frame.height * frame.width;
  const reference = nativeImage.createFromBuffer(frame.refs[0]).toBitmap();
  expect(reference.equals(crop.original.subarray(start, end))).toBe(true);
  const reply = Buffer.alloc(reference.length, Buffer.from([65, 24, 32, 255]));
  const result = frame.decode(
    nativeImage
      .createFromBitmap(reply, { width: frame.width, height: frame.height })
      .toPNG(),
  );
  const expected = Buffer.from(crop.original);
  reply.copy(expected, start);
  expect(result.equals(expected)).toBe(true);
  expect(() => frame.decode(crop.source.toPNG())).toThrow();
});

it("retains padding when the row lacks a colour panel, sufficient context or reliable centring", () => {
  const crop = panel();
  const unpaired = panel();
  unpaired.original.fill(Buffer.from([220, 225, 235, 255]));
  unpaired.source = nativeImage.createFromBitmap(unpaired.original, {
    width: unpaired.width,
    height: unpaired.height,
  });
  for (const candidate of [
    unpaired,
    panel(18),
    { ...crop, inkBounds: { ...crop.inkBounds, y: 96, h: 164 } },
    { ...crop, inkBounds: null },
  ]) {
    expect(prepareIdeogramGlowFrame(candidate, 1024 * 768).height).toBe(416);
  }
});

function cover(
  mode: "spectrum" | "solid" | "flat" | "photo" | "single" = "spectrum",
) {
  const width = 384,
    height = 256,
    original = Buffer.alloc(width * height * 4),
    stencil = new Uint8Array(width * height);
  const inkBounds = { x: 24, y: 20, w: 336, h: 216 };
  for (let i = 0; i < stencil.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    const d = Math.hypot(
      Math.max(0, Math.abs((x % 64) - 32) - 4),
      Math.max(0, Math.abs(y - 128) - 32),
    );
    const c = mode === "solid" ? 0 : Math.floor(x / 64) % 3;
    const colour = [15, 15, 15, 255];
    if (d <= 0) colour.fill(197, 0, 3);
    else if (mode !== "flat")
      colour[c] =
        mode === "photo" ? 138 : 15 + Math.round(132 * Math.max(0, 1 - d / 17));
    original.set(colour, i * 4);
    if (
      x >= 24 &&
      x < 360 &&
      y >= 20 &&
      y < 236 &&
      (mode !== "single" || x < 64)
    )
      stencil[i] = 255;
  }
  return { width, height, original, stencil, inkBounds };
}
it("neutralises only the multicolour glow in a private reference, with the original and owner unmodified", () => {
  const crop = cover();
  const before = Buffer.from(crop.original),
    mask = crop.stencil.slice();
  const ref = ideogramGlowReference(crop);
  expect(ref).toBeDefined();
  expect(ref).not.toBe(crop.original);
  expect(before.equals(crop.original)).toBe(true);
  expect(Buffer.from(mask).equals(crop.stencil)).toBe(true);
  if (!ref) throw new Error("missing model input");
  let outside = 0,
    changed = 0;
  for (let i = 0; i < mask.length; i++) {
    if (ref.readUInt32LE(i * 4) === before.readUInt32LE(i * 4)) continue;
    if (!mask[i]) outside++;
    changed++;
  }
  expect(outside).toBe(0);
  expect(changed).toBeGreaterThan(3000);
  const p = (128 * crop.width + 103) * 4;
  expect(ref[p]).toBe(ref[p + 1]);
  expect(ref[p + 1]).toBe(ref[p + 2]);
  expect(ref[p + 3]).toBe(255);
  expect(ref[(128 * crop.width + 96) * 4]).toBeGreaterThan(200);
  expect(ideogramGlowReference(crop)?.equals(ref)).toBe(true);
});
it.each(["solid", "flat", "photo", "single"] as const)(
  "leaves %s stock unchanged",
  (mode) => {
    expect(ideogramGlowReference(cover(mode))).toBeUndefined();
  },
);
it("ignores small white ornaments and preserves counters in the measured strokes", () => {
  const crop = cover();
  const at = (x: number, y: number) => 4 * (x + y * crop.width);
  crop.original.set([18, 18, 18], at(96, 128));
  for (const [u, v, w, h] of [
    [61, 80, 4, 24],
    [127, 58, 10, 10],
  ])
    for (let y = v; y < v + h; y++)
      for (let x = u; x < u + w; x++)
        crop.original.set([248, 245, 243], at(x, y));
  const ref = ideogramGlowReference(crop);
  if (!ref) throw new Error("missing measured glow");
  for (const p of [at(62, 90), at(130, 63)])
    expect(ref.readUInt32LE(p)).toBe(crop.original.readUInt32LE(p));
  expect(retainedIdeogramGlow(crop, ref)).toBe(true);
});
it("requires opaque artwork, credible print bounds and access to the rim", () => {
  const crop = cover();
  expect(ideogramGlowReference({ ...crop, inkBounds: null })).toBeUndefined();
  expect(
    ideogramGlowReference({ ...crop, inkBounds: { ...crop.inkBounds, h: 20 } }),
  ).toBeUndefined();
  const hole = Buffer.from(crop.original);
  hole[3] = 0;
  expect(ideogramGlowReference({ ...crop, original: hole })).toBeUndefined();
  const narrow = crop.stencil.map((v, i) =>
    i % 64 > 27 && i % 64 < 37 ? v : 0,
  );
  expect(ideogramGlowReference({ ...crop, stencil: narrow })).toBeUndefined();
});

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

it("distinguishes surviving strokes from a bright wall, ink lines and an isolated highlight", () => {
  const crop = cover();
  const ref = ideogramGlowReference(crop);
  if (!ref) throw new Error("missing measured glow");
  expect(retainedIdeogramGlow(crop, ref)).toBe(true);
  const pixels = Buffer.alloc(ref.length, Buffer.from([238, 242, 244, 255]));
  expect(retainedIdeogramGlow(crop, pixels)).toBe(false);
  const signal = new AbortController().signal;
  const reference = { ...crop, original: ref };
  expect(() =>
    finishGlow(crop, reference, ref, ref, false, signal, true),
  ).toThrow(UnverifiedQwenCropError);
  for (const edgeTone of [true, false]) {
    const result = finishGlow(
      crop,
      reference,
      pixels,
      pixels,
      edgeTone,
      signal,
      true,
    );
    expect(result.equals(pixels)).toBe(true);
  }
  for (let i = 0; i < crop.stencil.length; i++) {
    const x = i % crop.width,
      y = Math.floor(i / crop.width);
    if (x < 64) {
      pixels.writeUInt32LE(ref.readUInt32LE(4 * i), 4 * i);
    } else if ((x + 2 * y) % 19 < 7) {
      pixels.set([30, 35, 40], 4 * i);
    }
  }
  expect(retainedIdeogramGlow(crop, pixels)).toBe(false);
});

it("does not retry or replace the last saved output when only the coloured glow disappears", async () => {
  const folder = await mkdtemp(join(tmpdir(), "ideogram-strokes-"));
  const input = join(folder, "input.png"),
    mask = join(folder, "ink.png"),
    output = join(folder, "out.png");
  try {
    const { width, height, original, stencil } = cover();
    const size = { width, height };
    const ink = await nativeImageFromMask(stencil, width, height, size);
    const saved = nativeImage.createFromBitmap(original, size).toPNG();
    await writeFile(input, saved);
    await writeFile(mask, ink.toPNG());
    await writeFile(output, saved);
    let calls = 0;
    const inspect = inpaintIdeogramCrop(async (job) => {
      calls++;
      return job.refs[0];
    });
    await expect(
      inspect({
        input,
        mask,
        output,
        steps: 12,
        strength: 1,
        maxPixels: 1024 ** 2,
        maskPadding: 0,
      }),
    ).rejects.toBeInstanceOf(UnverifiedQwenCropError);
    expect(calls).toBe(1);
    expect((await readFile(output)).equals(saved)).toBe(true);
  } finally {
    for (const file of [input, mask, output]) await rm(file, { force: true });
    await rmdir(folder);
  }
});

it.each([
  { name: "unlabelled title", hints: {}, correct: true },
  {
    name: "marked lettering",
    hints: { illustratedTitle: "lettering" as const },
    correct: false,
  },
  { name: "balloon", hints: { speechBubble: true }, correct: false },
])(
  "uses the measured reference only for $name when eligible",
  async ({ hints, correct }) => {
    const folder = await mkdtemp(join(tmpdir(), "ideogram-reference-"));
    const input = join(folder, "input.png"),
      mask = join(folder, "ink.png");
    try {
      const crop = cover();
      const { width, height, original, stencil } = crop;
      const size = { width, height };
      const ink = await nativeImageFromMask(stencil, width, height, size);
      await writeFile(
        input,
        nativeImage.createFromBitmap(original, size).toPNG(),
      );
      await writeFile(mask, ink.toPNG());
      const stop = new Error("inspected the model request");
      const inspect = inpaintIdeogramCrop(async (job) => {
        expect(job).toMatchObject({ width, height, steps: 12, seed: 42 });
        expect(job.refs).toHaveLength(1);
        const data = nativeImage.createFromBuffer(job.refs[0]).toBitmap();
        const expected = correct ? ideogramGlowReference(crop) : original;
        expect(expected?.equals(data)).toBe(true);
        throw stop;
      });
      await expect(
        inspect({
          input,
          mask,
          output: join(folder, "out.png"),
          steps: 12,
          strength: 1,
          maxPixels: 1024 ** 2,
          maskPadding: 0,
          ...hints,
        }),
      ).rejects.toBe(stop);
    } finally {
      await rm(input, { force: true });
      await rm(mask, { force: true });
      await rmdir(folder);
    }
  },
);
