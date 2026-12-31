import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { nativeImage } from "electron";
import type { IdeogramEdit } from "../src/main/application/ideogramEdit";
import type { FluxWorkerRequest } from "../src/main/inpainting/fluxWorkerTypes";
import { withNativeCropStencil } from "../src/main/inpainting/fluxCropIO";
import { inpaintIdeogramCrop } from "../src/main/inpainting/ideogramCrop";
import { prepareIdeogramFrame } from "../src/main/inpainting/ideogramFrame";
import { expect, it, vi } from "vitest";
import {
  retainedCaption,
  retainedRim,
} from "../src/main/inpainting/ideogramCaptionResidue";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

type Layout = {
  transposed?: boolean;
  repeated?: boolean;
  sparse?: boolean;
};
function caption({ transposed, repeated, sparse }: Layout = {}) {
  const width = transposed ? 236 : 184,
    height = transposed ? 184 : 236;
  const inkBounds = { x: 20, y: 20, w: width - 40, h: height - 40 };
  const idx = (x: number, y: number) =>
    transposed ? (x + 20) * width + y + 20 : (y + 20) * width + x + 20;
  const original = Buffer.alloc(width * height * 4, 255);
  const owner = new Uint8Array(width * height),
    stencil = new Uint8Array(width * height);
  for (let v = 0; v < 196; v++)
    for (let u = 0; u < 144; u++) {
      const k = idx(u, v);
      owner[k] = 1;
      stencil[k] = 255;
      if (
        v % 31 < 25 &&
        v >= 8 &&
        v < 188 &&
        ((u >= 10 && u < 31) || (u >= 106 && u < 127))
      )
        original.fill(4, k * 4, k * 4 + 3);
    }
  const result = Buffer.alloc(original.length, 255);
  function glyphs(target: Buffer, x: number, count = 4, tone = 9) {
    for (let i = 0; i < count; i++) {
      const top = 26 + (sparse ? 50 : 14) * i;
      const heavy = !repeated && i % 2 === 1;
      for (let v = 0; v < 9; v++)
        for (let u = 0; u < 8; u++) {
          if (u === 1 || v === 5 || (heavy && (u === 6 || v === 1))) {
            const k = idx(x + u, top + v);
            target.fill(tone, 4 * k, 4 * k + 3);
          }
        }
    }
  }
  const crop = { width, height, inkBounds, original, stencil };
  return { crop, owner, result, glyphs, idx };
}

it.each([false, true])(
  "finds the small original reading left after the large glyphs disappear (transpose=%s)",
  (transposed) => {
    const { crop, owner, result, glyphs } = caption({ transposed });
    glyphs(crop.original, 42);
    glyphs(result, 42, 4, 34);
    const before = Buffer.from(result),
      source = Buffer.from(crop.original),
      mask = owner.slice();
    expect(retainedCaption(crop, owner, result)).toBe(true);
    expect(before.equals(result)).toBe(true);
    expect(source.equals(crop.original)).toBe(true);
    expect(mask).toEqual(owner);
  },
);

it.each([false, true])(
  "detects smaller replacement letters on the generated paper (transpose=%s)",
  (transposed) => {
    const { crop, owner, result, glyphs } = caption({ transposed });
    glyphs(crop.original, 42);
    glyphs(result, 73);
    expect(retainedCaption(crop, owner, result)).toBe(true);
  },
);

it.each([{ repeated: true }, { sparse: true }])(
  "does not classify a regular ornament or a widely spaced sequence of marks (%o)",
  (layout) => {
    const { crop, owner, result, glyphs } = caption(layout);
    glyphs(crop.original, 42);
    glyphs(result, 42);
    expect(retainedCaption(crop, owner, result)).toBe(false);
    glyphs(result, 76);
    expect(retainedCaption(crop, owner, result)).toBe(false);
  },
);

it("ignores a short row and a missing or rejected owner pixel", () => {
  const { crop, owner, result, glyphs, idx } = caption();
  glyphs(result, 68, 3);
  expect(retainedCaption(crop, owner, result)).toBe(false);
  glyphs(result, 68);
  expect(retainedCaption(crop, owner, result)).toBe(true);
  owner[idx(69, 26)] = 0;
  expect(retainedCaption(crop, owner, result)).toBe(false);
  crop.stencil[idx(69, 26)] = 0;
  expect(retainedCaption(crop, owner, result)).toBe(false);
});

it("ignores a coloured source, weak marks and a textured margin", () => {
  const { crop, owner, result, glyphs, idx } = caption();
  glyphs(result, 65, 4, 155);
  expect(retainedCaption(crop, owner, result)).toBe(false);
  glyphs(result, 65);
  crop.original[4 * idx(38, 33)] = 12;
  expect(retainedCaption(crop, owner, result)).toBe(false);
  crop.original[4 * idx(38, 33)] = 255;
  for (let v = 16; v < 104; v++)
    for (let u = 61; u < 77; u++) {
      const p = 4 * idx(u, v);
      if (result[p] === 255) result.fill(190, p, p + 3);
    }
  expect(retainedCaption(crop, owner, result)).toBe(false);
});

it("declines incomplete crops and blank or solid ink", () => {
  const { crop, owner, result, glyphs } = caption();
  glyphs(result, 65);
  const box = crop.inkBounds;
  expect(retainedCaption({ ...crop, inkBounds: null }, owner, result)).toBe(
    false,
  );
  expect(
    retainedCaption({ ...crop, inkBounds: { ...box, x: -1 } }, owner, result),
  ).toBe(false);
  expect(
    retainedCaption({ ...crop, inkBounds: { ...box, h: 32 } }, owner, result),
  ).toBe(false);
  expect(retainedCaption(crop, owner.subarray(2), result)).toBe(false);
  expect(retainedCaption(crop, owner, result.subarray(4))).toBe(false);
  crop.original.fill(255);
  expect(retainedCaption(crop, owner, result)).toBe(false);
  for (let i = 0; i < owner.length; i++)
    if (owner[i]) crop.original.fill(22, i * 4, i * 4 + 3);
  expect(retainedCaption(crop, owner, result)).toBe(false);
});
function captionOnArt() {
  const { crop, owner, result, glyphs } = caption();
  const { width, height, original, stencil } = crop;
  const paper = Buffer.from(result);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (x === 19 && y >= 20 && y < 216) owner[i] = 1;
      const tone =
        y === 166 || y === 167
          ? 16
          : x < 21 || x > 162 || y < 21 || y > 214
            ? (x + 2 * y) % 25 < 5
              ? 24
              : 142 + ((y * 17 + x * 5) % 110)
            : y > 167 && (x + y) % 3 === 1
              ? 155
              : 247;
      const k = 4 * i;
      for (const b of [result, paper]) b.fill(tone, k, k + 3);
      if (!stencil[i]) original.fill(tone, k, k + 3);
      if (x === 19 && y === 118) original.fill(37, k, k + 3);
    }
  glyphs(original, 42);
  glyphs(result, 42);
  const source = nativeImage.createFromBitmap(original, { width, height });
  const inputs = withNativeCropStencil({ ...crop, source }, stencil);
  const view = (pixels: Buffer) =>
    prepareIdeogramFrame(
      {
        ...inputs,
        original: pixels,
        source: nativeImage.createFromBitmap(pixels, { width, height }),
      },
      786432,
      false,
    ).refs[0];
  return { inputs, owner, view, paper, result };
}
it.each(["cleared", "residual", "copied", "guide", "abort"] as const)(
  "keeps one authorised caption result and hides only the printed core on retry (%s)",
  async (kind) => {
    const { inputs, owner, view, paper, result } = captionOnArt();
    const before = Buffer.from(inputs.original),
      mask = inputs.stencil.slice(),
      granted = owner.slice();
    const jobDir = await mkdtemp(join(tmpdir(), "ideogram-caption-"));
    const output = join(jobDir, "done.png");
    const req: FluxWorkerRequest = {
      input: join(jobDir, "source.png"),
      mask: join(jobDir, "mask.png"),
      output,
      illustratedTitle: "lettering",
      compositeOwnership: owner,
      maxPixels: 786432,
      steps: 12,
      strength: 1,
      maskPadding: 8,
    };
    const prior = inputs.source.toPNG();
    const ctl = new AbortController(),
      calls: IdeogramEdit[] = [];
    const paint = inpaintIdeogramCrop(async (job) => {
      calls.push(job);
      if (calls.length === 1) return view(kind === "cleared" ? paper : result);
      if (kind === "abort") ctl.abort();
      if (kind === "copied") return view(inputs.original);
      if (kind === "guide") return job.refs[0];
      return view(paper);
    }, inputs);
    try {
      await writeFile(output, prior);
      const task = paint(req, ctl.signal);
      if (kind === "abort")
        await expect(task).rejects.toMatchObject({ name: "AbortError" });
      else await task;
      const actual = await readFile(output);
      expect(await readdir(jobDir)).toEqual(["done.png"]);
      expect(calls.map((c) => [c.refs.length, c.seed, c.steps])).toEqual(
        kind === "cleared"
          ? [[1, 42, 12]]
          : [
              [1, 42, 12],
              [2, 43, 12],
            ],
      );
      expect(calls[0].refs[0].equals(view(before))).toBe(true);
      if (calls.length === 2) {
        const frame = prepareIdeogramFrame(inputs, 786432, true);
        const marked = Buffer.from(before);
        mask.forEach((v, i) => {
          if (v) marked.fill(153, i * 4, i * 4 + 3);
        });
        expect(calls[1].refs[0].equals(view(marked))).toBe(true);
        expect(calls[1].refs[1].equals(frame.refs[1])).toBe(true);
        expect(calls[1].width * calls[1].height).toBeLessThanOrEqual(
          calls[0].width * calls[0].height,
        );
      }
      expect(
        inputs.original.equals(before) &&
          inputs.stencil.every((v, i) => v === mask[i]) &&
          owner.every((v, i) => v === granted[i]),
      ).toBe(true);
      if (kind === "abort") expect(actual.equals(prior)).toBe(true);
      else {
        const pixels = nativeImage.createFromBuffer(actual).toBitmap();
        expect(
          owner.every(
            (v, i) =>
              !!v || pixels.readUInt32LE(i * 4) === before.readUInt32LE(i * 4),
          ),
        ).toBe(true);
        if (kind === "copied" || kind === "guide")
          expect(pixels[(46 * inputs.width + 63) * 4]).toBeLessThan(116);
        else expect(retainedCaption(inputs, owner, pixels)).toBe(false);
        expect(pixels[4 * (167 * inputs.width + 51)]).toBeLessThan(60);
      }
    } finally {
      await rm(output, { force: true });
      await rmdir(jobDir);
    }
  },
);

it("does not mistake opposite crop edges for lettering outside the balloon", () => {
  const width = 92,
    height = 100;
  const original = Buffer.alloc(width * height * 4, 255);
  const owner = new Uint8Array(width * height);
  const stencil = new Uint8Array(width * height);
  const crop = { width, height, original, stencil };
  for (let i = 0; i < owner.length; i++) {
    const x = i % width;
    if (x < 3) original.fill(0, i * 4, i * 4 + 3);
    if (x < 3 || x >= width - 3) owner[i] = 1;
  }
  expect(retainedRim(crop, owner, original)).toBe(false);
  owner.fill(1);
  expect(retainedRim(crop, owner, original)).toBe(true);
  const partial = Buffer.from(original);
  partial.fill(255, 0, width * 30 * 4);
  expect(retainedRim(crop, owner, partial)).toBe(false);
  stencil.fill(1);
  expect(retainedRim(crop, owner, original)).toBe(false);
});
