import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeImage } from "electron";
import { expect, it, vi } from "vitest";
import type { IdeogramEdit } from "../src/main/application/ideogramEdit";
import { inpaintIdeogramCrop } from "../src/main/inpainting/ideogramCrop";
import {
  UnverifiedQwenCropError,
  withNativeCropStencil,
} from "../src/main/inpainting/fluxCropIO";
import type { FluxWorkerRequest } from "../src/main/inpainting/fluxWorkerTypes";
import { prepareHollowReference } from "../src/main/inpainting/ideogramHollowInk";
import { copiedSound } from "../src/main/inpainting/qwenVerifiedEdit";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

function print(slope = 0.27, count = 2) {
  const width = 320,
    height = 352,
    n = width * height;
  const original = Buffer.alloc(4 * n, 255),
    paper = Buffer.from(original),
    stencil = new Uint8Array(n),
    owner = new Uint8Array(n);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const value =
        y === 144 || y === 145
          ? 16
          : y < 144
            ? 247
            : (x + y) % 4 === 0
              ? 142
              : 214;
      paper.fill(value, 4 * i, 4 * i + 3);
      original.fill(value, 4 * i, 4 * i + 3);
    }
  for (let j = 0; j < count; j++)
    for (let y = 62; y < 286; y++) {
      const t = y - 62;
      const left = 67 + j * 108 + Math.round(slope * (t - 106));
      for (let k = -6; k < 44; k++) {
        const i = y * width + left + k;
        owner[i] = 1;
        // A detected core can stop just before the last pixel of ink.
        // The composite still owns that edge, so plain paper cannot finish it.
        if (k === -1 || k === 38) original.fill(30, 4 * i, 4 * i + 3);
        if (k < 0 || k >= 38) continue;
        stencil[i] = 255;
        const border = k < 11 || k >= 27 || t < 3 || t >= 221;
        original.fill(border ? 23 : 255, 4 * i, 4 * i + 3);
      }
    }
  const source = nativeImage.createFromBitmap(original, { width, height });
  const inputs = withNativeCropStencil(
    { width, height, source, original },
    stencil,
  );
  return { inputs, owner, paper };
}

it.each([0.27, -0.21])(
  "continues an interrupted rule through hollow strokes of slope %f",
  (slope) => {
    const { inputs, owner } = print(slope);
    const before = Buffer.from(inputs.original),
      mask = inputs.stencil.slice();
    const prepared = prepareHollowReference(inputs, owner);
    expect(prepared).toBeDefined();
    if (!prepared) return;
    expect(copiedSound(inputs, prepared, owner)).toBe(false);
    expect(inputs.original.equals(before)).toBe(true);
    expect(inputs.stencil).toEqual(mask);
    for (let x = 12; x < inputs.width - 12; x++)
      expect(prepared[4 * (144 * inputs.width + x)]).toBeLessThan(72);
    expect(
      owner.every(
        (v, i) =>
          !!v || prepared.readUInt32LE(4 * i) === before.readUInt32LE(4 * i),
      ),
    ).toBe(true);
  },
);

it.each([
  "straight",
  "single",
  "colour",
  "protected",
  "transparent",
  "short",
  "tight",
] as const)("keeps %s artwork out of the hollow-sound path", (kind) => {
  const { inputs, owner } = print(
    kind === "straight" ? 0 : 0.23,
    kind === "single" ? 1 : 2,
  );
  const i = inputs.stencil.findIndex(Boolean);
  if (kind === "colour") inputs.original[4 * i + 2] = 222;
  if (kind === "transparent") inputs.original[4 * i + 3] = 190;
  if (kind === "protected") owner[i] = 0;
  if (kind === "short") inputs.stencil.fill(0, i + 4500);
  if (kind === "tight") {
    inputs.stencil[0] = 255;
    owner[0] = 1;
  }
  expect(prepareHollowReference(inputs, owner)).toBeUndefined();
});

it.each(["first", "second", "both failed", "abort"] as const)(
  "keeps a single verified output across retries (%s)",
  async (kind) => {
    const { inputs, owner, paper } = print();
    const folder = await mkdtemp(join(tmpdir(), "ideogram-hollow-"));
    const output = join(folder, "paper.png");
    const request: FluxWorkerRequest = {
      input: join(folder, "source.png"),
      mask: join(folder, "mask.png"),
      output,
      illustratedTitle: "lettering",
      compositeOwnership: owner,
      maxPixels: 786432,
      steps: 12,
      strength: 1,
      maskPadding: 8,
    };
    const prior = inputs.source.toPNG(),
      calls: IdeogramEdit[] = [];
    const controller = new AbortController();
    const run = inpaintIdeogramCrop(async (job) => {
      calls.push(job);
      if (kind === "abort" && calls.length === 2) controller.abort();
      if (kind === "first" || (kind === "second" && calls.length === 2))
        return nativeImage
          .createFromBitmap(paper, {
            width: inputs.width,
            height: inputs.height,
          })
          .toPNG();
      return prior;
    }, inputs);
    try {
      await writeFile(output, prior);
      const task = run(request, controller.signal);
      if (kind === "abort")
        await expect(task).rejects.toMatchObject({ name: "AbortError" });
      else if (kind === "both failed")
        await expect(task).rejects.toBeInstanceOf(UnverifiedQwenCropError);
      else await task;
      const result = await readFile(output);
      expect(await readdir(folder)).toEqual(["paper.png"]);
      expect(calls).toHaveLength(kind === "first" ? 1 : 2);
      expect(
        calls.every(
          (j) =>
            j.refs.length === 1 &&
            j.seed === 42 &&
            j.steps === 12 &&
            j.width === inputs.width &&
            j.height === inputs.height,
        ),
      ).toBe(true);
      if (calls.length === 2) {
        const ref = nativeImage.createFromBuffer(calls[1].refs[0]).toBitmap();
        expect(copiedSound(inputs, ref, owner)).toBe(false);
        expect(ref.equals(inputs.original)).toBe(false);
      }
      if (kind === "abort" || kind === "both failed")
        expect(result.equals(prior)).toBe(true);
      else {
        const pixels = nativeImage.createFromBuffer(result).toBitmap();
        expect(copiedSound(inputs, pixels, owner)).toBe(false);
        expect(
          owner.every(
            (v, i) =>
              !!v ||
              pixels.readUInt32LE(4 * i) ===
                inputs.original.readUInt32LE(4 * i),
          ),
        ).toBe(true);
      }
    } finally {
      await rm(output, { force: true });
      await rmdir(folder);
    }
  },
);
