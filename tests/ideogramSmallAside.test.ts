import { note } from "./fixtures/captionStrokes";
import { mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { nativeImage } from "electron";
import type { IdeogramEdit } from "../src/main/application/ideogramEdit";
import type { FluxWorkerRequest } from "../src/main/inpainting/fluxWorkerTypes";
import { withNativeCropStencil } from "../src/main/inpainting/fluxCropIO";
import { inpaintIdeogramCrop } from "../src/main/inpainting/ideogramCrop";
import { prepareIdeogramFrame } from "../src/main/inpainting/ideogramFrame";
import { expect, it, vi } from "vitest";
import { retainedAside } from "../src/main/inpainting/ideogramCaptionResidue";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

it.each([false, true])(
  "repairs a copied aside only in the granted area, transposed=%s",
  (turn) => {
    const { crop, owner, copy, cleared, at } = note(turn);
    const before = Buffer.from(copy),
      oldMask = crop.stencil.slice(),
      grant = owner.slice();
    const untouched = at(64, 80),
      denied = at(44, 48);
    owner[denied] = 0;
    expect(retainedAside(crop, owner, copy)).toBeUndefined();
    owner[denied] = 1;
    const repair = retainedAside(crop, owner, copy);
    if (!repair) throw new Error("expected a copied reading");
    cleared.fill(255, 4 * untouched, 4 * untouched + 3);
    cleared.fill(125, 0, 3);
    const result = repair(cleared);
    expect(result[at(45, 52) * 4]).toBeGreaterThan(240);
    expect(result[at(129, 135) * 4]).toBeGreaterThan(240);
    expect(result[4 * untouched]).toBe(61);
    expect(result[0]).toBe(before[0]);
    expect(crop.original.equals(before)).toBe(true);
    expect(owner.every((v, i) => grant[i] === v)).toBe(true);
    expect(oldMask.every((v, i) => crop.stencil[i] === v)).toBe(true);
    expect(
      owner.every(
        (v, i) =>
          v || before.readUInt32LE(4 * i) === result.readUInt32LE(4 * i),
      ),
    ).toBe(true);
  },
);
it("rejects grey guides, shifted ink and larger damage in a second response", () => {
  const { crop, owner, at, copy, cleared } = note();
  const repair = retainedAside(crop, owner, copy);
  if (!repair) throw new Error("expected a copied reading");
  const spot = 4 * at(45, 50);
  for (const bad of [
    Buffer.alloc(6),
    Buffer.alloc(cleared.length, 153),
    Buffer.alloc(cleared.length, 195),
    crop.original,
  ]) {
    expect(repair(bad).equals(crop.original)).toBe(true);
  }
  for (const c of [0, 2]) {
    const tinted = Buffer.from(cleared);
    tinted[spot + c] = 121;
    expect(repair(tinted).equals(crop.original)).toBe(true);
  }
  const extra = Buffer.from(cleared);
  extra.fill(0, spot, spot + 3);
  expect(repair(extra).equals(crop.original)).toBe(true);
});
it("does not retry a successful edit, identical ruled marks or solid masks", () => {
  const { crop, copy, cleared, owner, at } = note();
  expect(retainedAside(crop, owner, cleared)).toBeUndefined();
  expect(
    retainedAside(crop, owner, Buffer.alloc(copy.length, 96)),
  ).toBeUndefined();
  const grid = note(false, true);
  expect(retainedAside(grid.crop, grid.owner, grid.copy)).toBeUndefined();
  expect(
    retainedAside(
      { ...crop, inkBounds: { x: 0, y: 0, w: 40, h: 40 } },
      owner,
      copy,
    ),
  ).toBeUndefined();
  expect(
    retainedAside(
      { ...crop, inkBounds: { x: 0, y: 0, w: 180, h: 150 } },
      owner,
      copy,
    ),
  ).toBeUndefined();
  expect(
    retainedAside(
      { ...crop, inkBounds: { x: 0, y: 0, w: 180, h: 77 } },
      owner,
      copy,
    ),
  ).toBeUndefined();
  const tinted = Buffer.from(crop.original);
  tinted[4 * at(45, 50)] = 160;
  expect(
    retainedAside({ ...crop, original: tinted }, owner, copy),
  ).toBeUndefined();
  const margin = Buffer.from(crop.original);
  margin[4 * at(43, 50)] = 120;
  expect(
    retainedAside({ ...crop, original: margin }, owner, copy),
  ).toBeUndefined();
  const filled = crop.stencil.slice();
  filled.fill(1);
  expect(
    retainedAside({ ...crop, stencil: filled }, owner, copy),
  ).toBeUndefined();
  const stripes = Buffer.from(crop.original);
  for (let y = 44; y < 144; y++)
    for (let x = 44; x < 144; x++)
      if (!crop.stencil[at(x, y)] && x % 2 === 0)
        stripes.fill(160, 4 * at(x, y), 4 * at(x, y) + 3);
  expect(
    retainedAside({ ...crop, original: stripes }, owner, copy),
  ).toBeUndefined();
  const solid = Buffer.from(crop.original);
  for (let y = 44; y < 140; y++)
    for (let x = 44; x < 140; x++)
      if (crop.stencil[at(x, y)])
        solid.fill(68, 4 * at(x, y), 4 * at(x, y) + 3);
  expect(
    retainedAside({ ...crop, original: solid }, owner, solid),
  ).toBeUndefined();
  const sparse = crop.stencil.slice();
  for (let i = 0; i < sparse.length; i++)
    if (crop.original[i * 4] < 145 && i % 6) sparse[i] = 0;
  expect(
    retainedAside({ ...crop, stencil: sparse }, owner, copy),
  ).toBeUndefined();
  const dense = crop.stencil.slice();
  for (let i = 0; i < dense.length; i++)
    if (!dense[i] && at(45, 47) <= i && i < at(44, 140) && i % 3 === 0)
      dense[i] = 1;
  expect(
    retainedAside({ ...crop, stencil: dense }, owner, copy),
  ).toBeUndefined();
  const isolated = Buffer.from(cleared);
  for (let y = 40; y < 144; y++)
    for (let x = 40; x < 144; x++)
      if (crop.stencil[at(x, y)] && (x - 44) % 28 < 5)
        isolated.fill(15, 4 * at(x, y), 4 * at(x, y) + 3);
  expect(
    retainedAside({ ...crop, original: isolated }, owner, isolated),
  ).toBeUndefined();
});
it.each(["clear", "copied", "guide", "silent"] as const)(
  "gives a whole copied note one masked view and keeps the original when unusable (%s)",
  async (mode) => {
    const { crop, at, owner, cleared } = note();
    const source = nativeImage.createFromBitmap(crop.original, {
      width: crop.width,
      height: crop.height,
    });
    const inputs = withNativeCropStencil({ ...crop, source }, crop.stencil);
    const view = (pixels: Buffer) =>
      prepareIdeogramFrame(
        {
          ...inputs,
          original: pixels,
          source: nativeImage.createFromBitmap(pixels, {
            width: crop.width,
            height: crop.height,
          }),
        },
        786432,
        false,
      ).refs[0];
    const folder = await mkdtemp(join(tmpdir(), "ideogram-small-"));
    const output = join(folder, "test.png");
    const request: FluxWorkerRequest = {
      input: join(folder, "input.png"),
      mask: join(folder, "mask.png"),
      output,
      compositeOwnership: owner,
      maxPixels: 786432,
      steps: 12,
      strength: 1,
      maskPadding: 8,
    };
    const calls: IdeogramEdit[] = [];
    const paint = inpaintIdeogramCrop(async (job) => {
      calls.push(job);
      if (calls.length === 1)
        return view(mode === "silent" ? cleared : crop.original);
      if (mode === "guide") return job.refs[0];
      return view(mode === "copied" ? crop.original : cleared);
    }, inputs);
    try {
      await writeFile(output, source.toPNG());
      await paint(request);
      const buffer = nativeImage
        .createFromBuffer(await readFile(output))
        .toBitmap();
      expect(calls.map((c) => [c.refs.length, c.seed, c.steps])).toEqual(
        mode === "silent"
          ? [[1, 42, 12]]
          : [
              [1, 42, 12],
              [2, 43, 12],
            ],
      );
      if (calls.length === 2) {
        const gray = Buffer.from(crop.original);
        crop.stencil.forEach((v, i) => {
          if (v) gray.fill(153, 4 * i, 4 * i + 3);
        });
        expect(calls[1].refs[0].equals(view(gray))).toBe(true);
        expect(calls[1].width * calls[1].height).toBeLessThanOrEqual(
          calls[0].width * calls[0].height,
        );
      }
      expect(
        owner.every(
          (v, i) =>
            v ||
            buffer.readUInt32LE(i * 4) === crop.original.readUInt32LE(i * 4),
        ),
      ).toBe(true);
      expect(buffer[at(64, 72) * 4]).toBeLessThan(90);
      if (mode === "clear" || mode === "silent")
        expect(buffer[4 * at(45, 52)]).toBeGreaterThan(214);
      else expect(buffer[4 * at(45, 52)]).toBeLessThan(92);
    } finally {
      await rm(output, { force: true });
      await rmdir(folder);
    }
  },
);
