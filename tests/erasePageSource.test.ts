import { mkdtemp, writeFile, unlink, rm, utimes, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import {
  prepareEraseSource,
  takeEraseSource,
} from "../src/main/inpainting/erasePageSource";
import { makePage } from "./koharuTypographyMask.fixture";
import { makeRasterPng } from "./helpers/imageFixtures";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "carrot-erase-source-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function prepare(fallback = false, existing = false) {
  const width = 80,
    height = 92,
    path = join(dir, "original.png");
  const page = {
    ...makePage(),
    imagePath: path,
    width,
    height,
    inpaintedImagePath: existing ? join(dir, "result.png") : undefined,
  };
  const segmentation = {
    imageWidth: width,
    imageHeight: height,
    detections: [],
  };
  const png = makeRasterPng(width, height, [94, 31, 133, 255]);
  await writeFile(path, fallback ? Buffer.of(0, 1, 2) : png);
  const decode = vi.fn(async () => png);
  const source = prepareEraseSource(page, decode, segmentation);
  const image = await source.load();
  expect(await source.load()).toBe(image);
  const bitmap = source.pixels(image);
  return { page, segmentation, path, decode, bitmap, png };
}
it("passes an unchanged input once, without storing the bitmap on the detection result", async () => {
  const { page, path, segmentation, bitmap, decode } = await prepare();
  expect(decode).not.toHaveBeenCalled();
  expect(await takeEraseSource(page, path)).toBeUndefined();
  expect(
    await takeEraseSource(page, path, { ...segmentation }),
  ).toBeUndefined();
  const next = await takeEraseSource(page, path, segmentation);
  expect(next?.bitmap).toBe(bitmap);
  expect(next?.assetPath).toBe(path);
  expect(await takeEraseSource(page, path, segmentation)).toBeUndefined();
  expect(Object.keys(segmentation)).toEqual([
    "imageWidth",
    "imageHeight",
    "detections",
  ]);
});
it.each([
  "page",
  "path",
  "size",
  "missing",
  "replacement",
  "output",
  "fallback",
] as const)("decodes afresh after a %s mismatch", async (mode) => {
  const { page, path, segmentation, decode, png } = await prepare(
    mode === "fallback",
    mode === "output",
  );
  if (mode === "missing") await unlink(path);
  if (mode === "replacement") {
    const old = await stat(path);
    await unlink(path);
    await writeFile(path, Buffer.alloc(png.length, 21));
    await utimes(path, old.atime, old.mtime);
  }
  if (mode === "size") page.height++;
  if (mode === "page") page.id += "-new";
  if (mode === "fallback") expect(decode).toHaveBeenCalledOnce();
  expect(
    await takeEraseSource(
      page,
      mode === "path" ? path + ".png" : path,
      segmentation,
    ),
  ).toBeUndefined();
  expect(await takeEraseSource(page, path, segmentation)).toBeUndefined();
});
