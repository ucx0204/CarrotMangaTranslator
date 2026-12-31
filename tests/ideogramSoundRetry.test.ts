import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { nativeImage } from "electron";
import { expect, it, vi } from "vitest";
import type { IdeogramEdit } from "../src/main/application/ideogramEdit";
import { inpaintIdeogramCrop } from "../src/main/inpainting/ideogramCrop";
import {
  finishNativeCrop,
  UnverifiedQwenCropError,
  verifyQwenCrop,
  withNativeCropStencil,
} from "../src/main/inpainting/fluxCropIO";
import type { FluxWorkerRequest } from "../src/main/inpainting/fluxWorkerTypes";
import { restoreSoundPaper } from "../src/main/inpainting/ideogramPaper";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

function sheet() {
  const width = 256,
    height = 256,
    n = width * height;
  const original = Buffer.alloc(n * 4, 255);
  const stencil = new Uint8Array(n);
  const owner = new Uint8Array(n);
  const clean = Buffer.from(original);
  for (let i = 0; i < n; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    if (x >= 74 && x < 182 && y >= 79 && y < 177) owner[i] = 255;
    if (x >= 86 && x < 170 && y >= 90 && y < 166) stencil[i] = 255;
    const paper = (x + 2 * y > 399 ? 208 : 244) - (y % 13 === 0 ? 17 : 0);
    clean.fill(paper, 4 * i, 4 * i + 3);
    original.fill(
      x >= 79 && x < 177 && y >= 84 && y < 172 ? 32 : paper,
      4 * i,
      4 * i + 3,
    );
  }
  const source = nativeImage.createFromBitmap(original, { width, height });
  return {
    inputs: withNativeCropStencil({ width, height, original, source }, stencil),
    owner,
    clean,
  };
}

async function withExample(
  fn: (
    args: ReturnType<typeof sheet> & {
      request: FluxWorkerRequest;
      prior: Buffer;
    },
  ) => Promise<void>,
) {
  const folder = await mkdtemp(join(tmpdir(), "ideogram-sound-"));
  const output = join(folder, "keep.png");
  const { inputs, owner, clean } = sheet();
  const request: FluxWorkerRequest = {
    input: join(folder, "src.png"),
    mask: join(folder, "mask.png"),
    output,
    illustratedTitle: "sound:たん",
    compositeOwnership: owner,
    steps: 12,
    strength: 1,
    maskPadding: 8,
    maxPixels: 1024 * 768,
  };
  const prior = inputs.source.toPNG();
  try {
    await writeFile(output, prior);
    await fn({ inputs, owner, request, clean, prior });
    expect(await readdir(folder)).toEqual(["keep.png"]);
  } finally {
    await rm(output, { force: true });
    await rmdir(folder);
  }
}

const bad = () =>
  nativeImage
    .createFromBitmap(
      Buffer.alloc(256 * 256 * 4, Buffer.from([6, 6, 6, 255])),
      { width: 256, height: 256 },
    )
    .toPNG();

it.each(["gradient", "crossing", "rim"] as const)(
  "preserves paper and original ownership on %s dialogue",
  async (kind) => {
    await withExample(async ({ inputs, owner, request, clean, prior }) => {
      const calls: IdeogramEdit[] = [];
      const saved = owner.slice();
      const run = inpaintIdeogramCrop(async (job) => {
        calls.push(job);
        expect((await readFile(request.output)).equals(prior)).toBe(true);
        if (kind !== "rim" && calls.length === 1) return bad();
        return nativeImage
          .createFromBitmap(clean, { width: 256, height: 256 })
          .toPNG();
      }, inputs);
      const settings: FluxWorkerRequest = {
        ...request,
        speechBubble: kind !== "crossing",
        illustratedTitle:
          kind === "crossing" ? "balloon-edge-reading" : undefined,
        ideogramPrint: kind === "rim" ? "balloon" : undefined,
      };
      const direct = await run({ ...settings, preferBitmap: true });
      expect((await readFile(request.output)).equals(prior)).toBe(true);
      expect(await readdir(dirname(request.output))).toEqual(["keep.png"]);
      const seeds = calls.map((c) => c.seed);
      calls.length = 0;
      await run(settings);
      expect(calls.map((c) => c.seed)).toEqual(seeds);
      expect(calls.map((c) => c.seed)).toEqual(
        kind === "rim" ? [43] : [42, 43],
      );
      const last = calls.at(-1);
      expect(last?.refs).toHaveLength(1);
      expect(JSON.stringify(last?.prompt)).toContain(
        kind === "rim" ? "thin black outlines" : "gradient or pattern",
      );
      expect(owner).toEqual(saved);
      const out = nativeImage
        .createFromBuffer(await readFile(request.output))
        .toBitmap();
      expect(typeof direct === "object" && direct.bitmap.equals(out)).toBe(
        true,
      );
      expect(out.equals(inputs.original)).toBe(false);
      expect(
        owner.every(
          (v, i) =>
            v ||
            out.readUInt32LE(i * 4) === inputs.original.readUInt32LE(i * 4),
        ),
      ).toBe(true);
    });
  },
);

it.each([true, false])(
  "rechecks a copied outside edge and publishes only a clean retry (clean=%s)",
  async (cleanRetry) => {
    await withExample(async ({ inputs, owner, request, clean, prior }) => {
      const calls: IdeogramEdit[] = [];
      const saved = inputs.stencil.slice();
      const run = inpaintIdeogramCrop(async (job) => {
        calls.push(job);
        expect((await readFile(request.output)).equals(prior)).toBe(true);
        if (calls.length === 1 || !cleanRetry) return prior;
        return nativeImage
          .createFromBitmap(clean, { width: 256, height: 256 })
          .toPNG();
      }, inputs);
      const result = run({
        ...request,
        speechBubble: true,
        ideogramPrint: "balloon",
        illustratedTitle: undefined,
      });
      if (cleanRetry) await result;
      else await expect(result).rejects.toBeInstanceOf(UnverifiedQwenCropError);
      expect(calls.map((c) => c.refs.length)).toEqual([1, 2]);
      expect(Buffer.from(saved).equals(inputs.stencil)).toBe(true);
      const after = await readFile(request.output);
      expect(after.equals(prior)).toBe(!cleanRetry);
      const out = nativeImage.createFromBuffer(after).toBitmap();
      expect(
        owner.every(
          (v, i) =>
            v ||
            out.readUInt32LE(4 * i) === inputs.original.readUInt32LE(4 * i),
        ),
      ).toBe(true);
    });
  },
);

it("refuses a second invalid balloon without publishing it or retrying forever", async () => {
  await withExample(async ({ inputs, request, prior }) => {
    const edit = vi.fn(async () => bad());
    await expect(
      inpaintIdeogramCrop(
        edit,
        inputs,
      )({ ...request, speechBubble: true, illustratedTitle: undefined }),
    ).rejects.toBeInstanceOf(UnverifiedQwenCropError);
    expect(edit).toHaveBeenCalledTimes(2);
    expect(await readFile(request.output)).toEqual(prior);
  });
});

it.each(["brush", "sound:ぽん"] as const)(
  "retries rejected %s with only the owned area marked and verifies before publishing",
  async (illustratedTitle) => {
    await withExample(async ({ inputs, owner, request, clean, prior }) => {
      const calls: IdeogramEdit[] = [];
      const execute = inpaintIdeogramCrop(async (job) => {
        calls.push(job);
        if (calls.length === 1) return bad();
        expect((await readFile(request.output)).equals(prior)).toBe(true);
        return nativeImage
          .createFromBitmap(clean, { width: 256, height: 256 })
          .toPNG();
      }, inputs);
      const mask = inputs.stencil.slice(),
        allowed = owner.slice();
      await execute({ ...request, illustratedTitle });
      expect(
        calls.map((c) => [c.refs.length, c.seed, c.width, c.height]),
      ).toEqual([
        [1, 42, 256, 256],
        [2, 43, 256, 256],
      ]);
      const reference = nativeImage
        .createFromBuffer(calls[1].refs[1])
        .toBitmap();
      expect(
        owner.every(
          (v, i) => (reference.readUInt32LE(4 * i) === 0xff00ff00) === !!v,
        ),
      ).toBe(true);
      expect(Buffer.from(inputs.stencil).equals(mask)).toBe(true);
      expect(Buffer.from(owner).equals(allowed)).toBe(true);
      const out = nativeImage
        .createFromBuffer(await readFile(request.output))
        .toBitmap();
      expect(out.equals(inputs.original)).toBe(false);
      expect(
        owner.every(
          (v, i) =>
            v ||
            out.readUInt32LE(4 * i) === inputs.original.readUInt32LE(4 * i),
        ),
      ).toBe(true);
    });
  },
);

it("keeps the previous output when the guided retry also fails verification", async () => {
  await withExample(async ({ inputs, request, prior }) => {
    const edit = vi.fn(async () => bad());
    await expect(
      inpaintIdeogramCrop(edit, inputs)(request),
    ).rejects.toBeInstanceOf(UnverifiedQwenCropError);
    expect(edit).toHaveBeenCalledTimes(2);
    expect((await readFile(request.output)).equals(prior)).toBe(true);
  });
});

it("uses only untouched guide margins to verify dark artwork under lettering on a white bank", async () => {
  await withExample(async ({ request }) => {
    const size = { width: 256, height: 256 };
    const n = size.width * size.height;
    const original = Buffer.alloc(n * 4, 255);
    const clean = Buffer.from(original);
    const owner = Buffer.alloc(n),
      strokes = new Uint8Array(n);
    for (let y = 59; y < 197; y++)
      for (let x = 90; x < 130; x++) {
        const i = y * size.width + x;
        if (y >= 69 && y < 187) owner[i] = 255;
        if (x >= 92 && x < 128) clean.fill(30, 4 * i, 4 * i + 3);
        if (x >= 100 && x < 120 && y >= 79 && y < 177) strokes[i] = 255;
        original.fill(strokes[i] ? 235 : clean[4 * i], 4 * i, 4 * i + 3);
      }
    const source = nativeImage.createFromBitmap(original, size);
    const inputs = withNativeCropStencil({ ...size, original, source }, owner);
    const signal = new AbortController().signal;
    const check = (narrow?: Uint8Array) =>
      verifyQwenCrop(
        request.output,
        inputs,
        async () => undefined,
        signal,
        owner,
        narrow,
      );
    const render = (pixels: Buffer) =>
      writeFile(
        request.output,
        nativeImage.createFromBitmap(pixels, size).toPNG(),
      );
    const snapshot = Buffer.from(owner);
    await render(clean);
    await expect(check()).rejects.toBeInstanceOf(UnverifiedQwenCropError);
    await expect(check(strokes)).resolves.toBeUndefined();
    const candidate = Buffer.from(clean);
    candidate[0] = 147;
    await expect(
      verifyQwenCrop(
        request.output,
        inputs,
        async () => undefined,
        signal,
        owner,
        strokes,
        candidate,
      ),
    ).resolves.toBeUndefined();
    expect(candidate[0]).toBe(147);
    expect(owner.equals(snapshot)).toBe(true);
    // A shifted strip cannot claim the original as evidence.
    for (let i = 0; i < n; i++)
      if (owner[i] && !strokes[i]) clean.fill(6, 4 * i, 4 * i + 3);
    await render(clean);
    await expect(check(strokes)).rejects.toBeInstanceOf(
      UnverifiedQwenCropError,
    );
    expect(owner.equals(snapshot)).toBe(true);
  });
});

it.each([
  "plain",
  "caption",
  "frame",
  "partial",
  "first-guided",
  "bubble",
  "abort",
  "io",
] as const)("does not repeat %s", async (kind) => {
  await withExample(async ({ inputs, request, prior, owner }) => {
    const controller = new AbortController();
    if (kind === "plain") delete request.illustratedTitle;
    if (kind === "caption") request.illustratedTitle = "caption";
    if (kind === "frame") request.ideogramPrint = "framed-title";
    if (kind === "partial") owner[100 * 256 + 100] = 0;
    if (kind === "first-guided") {
      const core = owner.slice();
      for (let y = 84; y < 172; y++) core[y * 256 + 79] = 0;
      Object.assign(inputs, withNativeCropStencil(inputs, core));
    }
    if (kind === "bubble") request.speechBubble = true;
    const edit = vi.fn(async () => {
      if (kind === "abort") controller.abort();
      if (kind === "io") throw new Error("I/O failed");
      return bad();
    });
    const task = inpaintIdeogramCrop(edit, inputs)(request, controller.signal);
    if (kind === "abort")
      await expect(task).rejects.toMatchObject({ name: "AbortError" });
    else if (kind === "io") await expect(task).rejects.toThrow("I/O failed");
    else await expect(task).rejects.toBeInstanceOf(UnverifiedQwenCropError);
    expect(edit).toHaveBeenCalledTimes(1);
    expect((await readFile(request.output)).equals(prior)).toBe(true);
  });
});

function fleck(x0 = 94, y0 = 63, w = 12, h = 10) {
  const width = 150,
    height = 110;
  const n = width * height;
  const original = Buffer.alloc(4 * n, 255),
    result = Buffer.from(original);
  const owner = new Uint8Array(n);
  const stencil = new Uint8Array(n);
  const mark = (x: number, y: number) => y * width + x;
  for (let i = 0; i < n; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    const erased = x >= 22 && x < 66 && y >= 14 && y < 79;
    const tail = x >= x0 && x < x0 + w && y >= y0 && y < y0 + h;
    if (!erased && !tail) continue;
    original.fill(12, i * 4, i * 4 + 3);
    stencil[i] = 255;
    if (tail) result.fill(18, i * 4, i * 4 + 3);
  }
  owner.fill(255);
  return { crop: { width, height, original, stencil }, owner, result, mark };
}

it("restores only a small selected ink remnant on independently predicted white paper", () => {
  const { crop, owner, result, mark } = fleck();
  const prior = Buffer.from(crop.original);
  const other = mark(78, 33) * 4;
  result[other] = 42;
  restoreSoundPaper(crop, owner, result);
  expect(result[other]).toBe(42);
  result[other] = 255;
  expect(result.every((v) => v === 255)).toBe(true);
  expect(crop.original.equals(prior)).toBe(true);
});

it.each([
  "changed",
  "all",
  "edge",
  "narrow",
  "wide",
  "protected",
  "tint",
  "screen",
  "line",
  "transparent",
  "unselected",
  "hue",
  "fade",
] as const)("protects %s near an apparent remnant", (kind) => {
  const { crop, owner, result, mark } =
    kind === "edge"
      ? fleck(4, 23)
      : kind === "narrow"
        ? fleck(98, 63, 4, 15)
        : kind === "wide"
          ? fleck(94, 63, 46, 5)
          : fleck();
  const k = mark(94, 63),
    outer = mark(90, 63);
  if (kind === "all") crop.original.copy(result);
  if (kind === "changed")
    for (let i = 0; i < owner.length; i++)
      if (result[4 * i + 1] === 18) result.fill(114, i * 4, i * 4 + 3);
  if (kind === "tint") result[k * 4] = 205;
  if (kind === "protected") owner[k] = 0;
  if (kind === "hue") crop.original[4 * k + 2] = 253;
  if (kind === "line") result[outer * 4 + 1] = 21;
  if (kind === "screen") crop.original[outer * 4] = 15;
  if (kind === "unselected") crop.stencil[k] = 0;
  if (kind === "transparent") crop.original[4 * k + 3] = 0;
  if (kind === "fade") result.fill(242);
  const before = Buffer.from(result);
  restoreSoundPaper(crop, owner, result);
  expect(result.equals(before)).toBe(true);
});

it("keeps valid full-colour candidates in memory and publishes an alpha-bearing crop through PNG", async () => {
  await withExample(async ({ inputs, request, prior }) => {
    const original = Buffer.from(inputs.original);
    for (let i = 0; i < original.length; i += 4) {
      original[i] = (i >>> 2) % 256;
      original[i + 1] = 30;
      original[i + 2] = 230 - ((i >>> 2) % 200);
    }
    const { width, height } = inputs;
    const signal = new AbortController().signal;
    const inline = { output: request.output, preferBitmap: true as const };
    const image = nativeImage.createFromBitmap(original, { width, height });
    expect(
      await finishNativeCrop(inline, image, original, signal, false),
    ).toEqual({ bitmap: original, nativePaper: false });
    expect((await readFile(request.output)).equals(prior)).toBe(true);
    const alpha = Buffer.from(original);
    alpha[3] = 125;
    const translucent = nativeImage.createFromBitmap(alpha, { width, height });
    expect(
      await finishNativeCrop(inline, translucent, original, signal, false),
    ).toBeUndefined();
    expect(
      nativeImage
        .createFromBuffer(await readFile(request.output))
        .toBitmap()[3],
    ).toBe(125);
  });
});

it("returns a verified paper repair inline without overwriting a previous result", async () => {
  await withExample(async ({ inputs: scene, request, prior }) => {
    const { width, height, stencil } = scene;
    const clean = Buffer.alloc(width * height * 4, 255);
    const original = Buffer.from(clean);
    for (let y = 92; y < 164; y++)
      for (let x = 92; x < 166; x++) {
        if (x % 16 < 6 && y % 25 < 17)
          original.fill(25, 4 * (width * y + x), 4 * (width * y + x) + 3);
      }
    const source = nativeImage.createFromBitmap(original, { width, height });
    const inputs = withNativeCropStencil(
      { original, source, width, height },
      stencil,
    );
    const pixels = Buffer.alloc(
      inputs.original.length,
      Buffer.from([6, 6, 6, 255]),
    );
    const repair = vi.fn(async () => clean);
    const outcome = await verifyQwenCrop(
      request.output,
      inputs,
      repair,
      new AbortController().signal,
      undefined,
      undefined,
      pixels,
    );
    expect(repair).toHaveBeenCalledOnce();
    expect(outcome).toEqual({ bitmap: clean, nativePaper: true });
    expect((await readFile(request.output)).equals(prior)).toBe(true);
  });
});
