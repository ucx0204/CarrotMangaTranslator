import { controlLaunch } from "./qwenControlCrop.fixture";
import { nativeImage } from "electron";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { makePage } from "./koharuTypographyMask.fixture";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { runPatternInpaintingEngine } from "../src/main/inpainting/patternEngineRunner";
import { createEmptyPatternMaskContext } from "../src/main/inpainting/patternMaskContext";
import { reviewedSoundRetry } from "../src/main/inpainting/patternWindowPolicy";
import type { InpaintingEngine } from "../src/main/inpainting/inpaintingEngine";
import type {
  FluxWorkerRequest,
  FluxWorkerCropResult,
} from "../src/main/inpainting/fluxWorkerTypes";
import { readGeneratedBitmap } from "../src/main/inpainting/imageRaster";
import { QwenImageWorker } from "../src/main/inpainting/qwenImageWorker";
import { QwenSubstrate } from "../src/main/inpainting/qwenSubstrate";
import * as crop from "../src/main/inpainting/fluxCropIO";
import * as verified from "../src/main/inpainting/qwenVerifiedEdit";

const width = 228,
  height = 172;
const bounds = { x: 30, y: 36, w: 168, h: 100 };
function mask(pad: number) {
  const rect = {
    x: bounds.x - pad,
    y: bounds.y - pad,
    w: bounds.w + 2 * pad,
    h: bounds.h + 2 * pad,
  };
  return { bounds: rect, data: new Uint8Array(rect.w * rect.h).fill(1) };
}
function selection() {
  const page = makePage(),
    b = page.blocks[0];
  page.width = width;
  page.height = height;
  b.textRole = "sound";
  b.sourceText = "逃げろ…";
  const corrected = pixelsToBbox(
    { x: 24, y: 30, w: 180, h: 112 },
    width,
    height,
  );
  b.bbox = { ...corrected };
  b.renderBbox = { ...corrected };
  page.soundEffectReview = {
    producer: "hayai-regions-v1",
    contractVersion: 3,
    regions: [
      { id: "s", bbox: { ...corrected, x: 0 }, detectorConfidence: 0.47 },
    ],
    regionOverrides: [
      { regionId: "s", bbox: corrected, updatedAt: page.createdAt },
    ],
    manualRegions: [],
    resolvedRegions: [
      { regionId: "s", blockId: b.id, resolvedAt: page.createdAt },
    ],
  };
  const c = createEmptyPatternMaskContext(width, height);
  const ink = mask(0),
    owner = mask(10),
    validation = mask(14);
  ink.data[0] = 0;
  c.inpaintWindowMasks.push(ink);
  c.inpaintCompositeMasks.push(owner);
  c.inpaintWindowConstraints.push(owner);
  c.inpaintWindowGroupIds.push(["qwen-printed-art"]);
  c.inpaintWindows.push({ x: 0, y: 0, w: width, h: height });
  c.inpaintSpeechBubbleWindows.push(false);
  c.inpaintCompositeFeatherPx.push(0);
  c.validationBlockIds.push(b.id);
  c.validationWindowMasks.push(validation);
  const inpaint = vi
    .fn<InpaintingEngine["inpaint"]>()
    .mockResolvedValue(undefined);
  const engine: InpaintingEngine = {
    inpaint,
    model: "qwen-image-2.1",
    backend: "fixture",
    runtimePath: "fixture",
    runRootDir: "fixture",
    dispose: async () => {},
  };
  const source = Buffer.alloc(width * height * 4, 255);
  const o: Parameters<typeof runPatternInpaintingEngine>[0] = {
    engine,
    bitmap: Buffer.from(source),
    width,
    height,
    sourceImagePath: page.imagePath,
    inputImagePath: page.imagePath,
    toneReference: { source, page },
    preserveExistingInpainting: true,
    blockIds: [b.id],
    maskContext: c,
  };
  return {
    page,
    b,
    review: page.soundEffectReview,
    c,
    o,
    ink,
    owner,
    validation,
    inpaint,
  };
}
it("selects the approved review correction without changing the original lettering window", async () => {
  const { o, inpaint, owner, ink } = selection();
  o.protectedMask = new Uint8Array(width * height);
  o.protectedMask[0] = 1;
  await runPatternInpaintingEngine(o);
  expect(inpaint).toHaveBeenCalledOnce();
  const options = inpaint.mock.calls[0][5];
  expect(options?.verifySoundLettering).toBe(true);
  expect(options?.illustratedTitleWindows).toEqual(["lettering"]);
  expect(options?.windowMasks?.[0]).toBe(ink);
  expect(options?.compositeConstraints?.[0]).toBe(owner);
});

type Selection = ReturnType<typeof selection>;
const unsafeSelections: [string, (s: Selection) => void][] = [
  [
    "a different model",
    (s) => {
      if (s.o.engine) s.o.engine.model = "ideogram-4.6-q4";
    },
  ],
  ["an ordinary translation", (s) => (s.b.textRole = "ordinary")],
  ["an excluded block", (s) => (s.b.inpaintExcluded = true)],
  ["an earlier background", (s) => (s.page.inpaintedImagePath = "before")],
  ["an absent scan", (s) => delete s.o.toneReference],
  ["a full restart", (s) => (s.o.preserveExistingInpainting = false)],
  ["a different input asset", (s) => (s.o.inputImagePath = "other")],
  ["a stale source size", (s) => s.o.height++],
  ["a full workflow", (s) => (s.o.workflowDialogueRunId = "workflow")],
  [
    "an offline diagnostic",
    (s) => Object.assign(s.o, { sourceEvidenceMode: "required" }),
  ],
  ["an unreviewed page", (s) => delete s.page.soundEffectReview],
  ["a dismissed review", (s) => (s.review.dismissedRegionIds = ["s"])],
  ["a moved selection", (s) => s.b.bbox.x++],
  [
    "a duplicate link",
    (s) => s.review.resolvedRegions.push({ ...s.review.resolvedRegions[0] }),
  ],
  ["an unrelated review", (s) => (s.o.blockIds = ["different"])],
  ["an explicit manual erasure", (s) => (s.o.blockId = s.b.id)],
  ["a multi-selection", (s) => (s.o.blockIds = [s.b.id, "second"])],
  ["a multi-window group", (s) => s.c.inpaintWindows.push(bounds)],
  ["missing validation", (s) => s.c.validationWindowMasks.pop()],
  ["missing ownership", (s) => s.c.inpaintWindowConstraints.pop()],
  ["a grouped caption", (s) => s.c.inpaintWindowGroupIds[0].push("caption")],
  [
    "a different print",
    (s) => (s.c.inpaintWindowGroupIds[0] = ["qwen-illustrated-caption"]),
  ],
  ["a speech balloon", (s) => (s.c.inpaintSpeechBubbleWindows[0] = true)],
  ["a shrinking constraint", (s) => (s.c.inpaintWindowConstraints[0] = s.ink)],
  ["a touching text box", (s) => s.page.blocks.push({ ...s.b, id: "near" })],
  ["a model mask outside the selection", (s) => (s.ink.bounds.x -= 10)],
  ["a model stroke outside the composite", (s) => s.owner.data.fill(0)],
  ["an unverified margin", (s) => s.validation.data.fill(0)],
  ["a truncated envelope", (s) => (s.validation.bounds.w -= 5)],
  [
    "a protected border",
    (s) => {
      const p = s.owner.bounds;
      s.o.protectedMask = new Uint8Array(width * height);
      s.o.protectedMask[p.y * width + p.x] = 1;
    },
  ],
];
it.each(unsafeSelections)(
  "keeps the original single pass for %s",
  (_, mutate) => {
    const f = selection();
    mutate(f);
    expect(reviewedSoundRetry(f.o, f.c)).toBeUndefined();
  },
);

const directories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of directories.splice(0))
    await rm(dir, { recursive: true, force: true });
});
async function scene() {
  const root = await mkdtemp(join(tmpdir(), "reviewed-sound-"));
  directories.push(root);
  const original = Buffer.alloc(width * height * 4, 255);
  const copy = Buffer.from(original),
    art = Buffer.from(original);
  const stencil = new Uint8Array(width * height),
    owner = new Uint8Array(stencil.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x,
        k = i * 4;
      const paper = Math.imul(i, 776531443) >>> 24;
      const dx = Math.min(x - bounds.x, bounds.x + bounds.w - x - 1);
      const dy = Math.min(y - bounds.y, bounds.y + bounds.h - y - 1);
      if (Math.min(dx, dy) >= -10) owner[i] = 1;
      if (Math.min(dx, dy) >= 0) stencil[i] = 255;
      const dark = x % 10 < 4;
      original.fill(stencil[i] ? (dark ? 12 : 251) : paper, k, k + 3);
      copy.fill(stencil[i] ? (dark ? 25 : 242) : paper, k, k + 3);
      art.fill(paper, k, k + 3);
    }
  const image = (bytes: Buffer) =>
    nativeImage.createFromBitmap(bytes, { width, height });
  const source = image(original);
  const inputs = {
    original,
    stencil,
    source,
    width,
    height,
    inkBounds: bounds,
  };
  const request: FluxWorkerRequest = {
    input: join(root, "source.png"),
    output: join(root, "result.png"),
    mask: join(root, "mask.png"),
    steps: 40,
    strength: 1,
    maxPixels: 1024 ** 2,
    maskPadding: 0,
    illustratedTitle: "lettering",
    speechBubble: false,
    compositeOwnership: owner,
  };
  const generate = vi.fn(
    async (r: FluxWorkerRequest): Promise<FluxWorkerCropResult> => {
      await writeFile(
        r.output,
        image(r.illustratedTitle === "brush" ? art : copy).toPNG(),
      );
    },
  );
  const read = vi.fn((path: string) =>
    readGeneratedBitmap(path, width, height),
  );
  const controller = new AbortController();
  const run = () =>
    verified.writeReviewedSound(
      request,
      inputs,
      controller.signal,
      generate,
      read,
    );
  return {
    request,
    inputs,
    generate,
    read,
    run,
    controller,
    root,
    image,
    original,
    art,
    copy,
    owner,
    stencil,
  };
}

it("uses the untouched reference and ownership twice and publishes only the verified brush result", async () => {
  const s = await scene();
  const scan = Buffer.from(s.original),
    stencil = Buffer.from(s.stencil),
    owner = Buffer.from(s.owner);
  const verify = verified.writeVerifiedQwenEdit;
  const workerLaunch = controlLaunch();
  const worker = new QwenImageWorker({
    executable: "unused",
    gpuUuid: "fixture",
    env: {},
    control: workerLaunch,
    models: workerLaunch.models,
  });
  const input = vi
    .spyOn(crop, "readNativeCropInputs")
    .mockResolvedValue(s.inputs);
  vi.spyOn(QwenSubstrate.prototype, "uniformPrint").mockReturnValue(undefined);
  const view = vi
    .spyOn(verified, "writeVerifiedQwenEdit")
    .mockImplementation((request, inputs, _control, _native, signal) =>
      verify(request, inputs, undefined, undefined, signal, s.generate),
    );
  try {
    await worker.reviewedSound.inpaint(s.request);
    expect(input).toHaveBeenCalledOnce();
    expect(s.generate.mock.calls.map(([r]) => r.illustratedTitle)).toEqual([
      "lettering",
      "brush",
    ]);
    for (const [r, inputs] of view.mock.calls) {
      expect(inputs).toBe(s.inputs);
      expect(r.compositeOwnership).toBe(s.owner);
      expect(r.input).toBe(s.request.input);
      expect(r.mask).toBe(s.request.mask);
    }
    expect((await s.read(s.request.output)).equals(s.art)).toBe(true);
    expect(s.original.equals(scan)).toBe(true);
    expect(stencil.equals(s.stencil)).toBe(true);
    expect(owner.equals(s.owner)).toBe(true);
    expect(await readdir(s.root)).toEqual(["result.png"]);
    await worker.inpaint(s.request);
    expect(view.mock.calls.map(([r]) => r.illustratedTitle)).toEqual([
      "lettering",
      "brush",
      "lettering",
    ]);
  } finally {
    await worker.dispose();
  }
});

it.each(["original", "copy"] as const)(
  "rejects only this crop if the second view returns the %s",
  async (version) => {
    const s = await scene();
    s[version].copy(s.art);
    await expect(s.run()).rejects.toBeInstanceOf(crop.UnverifiedQwenCropError);
    expect(s.generate).toHaveBeenCalledTimes(2);
    expect(await readdir(s.root)).toEqual([]);
  },
);

type Scene = Awaited<ReturnType<typeof scene>>;
const keep: [string, (s: Scene) => void][] = [
  ["exactly unchanged", (s) => s.original.copy(s.copy)],
  ["a successfully erased effect", (s) => s.art.copy(s.copy)],
  [
    "a native paper result",
    (s) =>
      s.generate.mockImplementationOnce(async (r) => {
        await writeFile(r.output, s.image(s.copy).toPNG());
        return "native-paper";
      }),
  ],
  ["a caption", (s) => (s.request.illustratedTitle = "caption")],
  ["a speech bubble", (s) => (s.request.speechBubble = true)],
  ["an absent ownership mask", (s) => delete s.request.compositeOwnership],
  ["a clipped write", (s) => s.owner.fill(0)],
  [
    "a small piece of text",
    (s) => s.stencil.fill(0, Math.floor(s.stencil.length / 2)),
  ],
  [
    "a coloured title",
    (s) => {
      for (let i = 0; i < s.original.length; i += 4) s.original[i] = 100;
    },
  ],
  [
    "transparency",
    (s) => {
      s.original[(bounds.y * width + bounds.x) * 4 + 3] = 0;
    },
  ],
  [
    "a pale field without pen strokes",
    (s) => {
      s.original.fill(255);
      s.copy.fill(244);
      for (let i = 3; i < s.copy.length; i += 4) s.copy[i] = 255;
    },
  ],
  [
    "two flat halves whose row ends are not adjacent on the page",
    (s) => {
      s.stencil.fill(1, bounds.y * width, (bounds.y + bounds.h) * width);
      s.owner.set(s.stencil);
      for (let i = 0; i < s.stencil.length; i++) {
        const v = i % width < width / 2 ? 20 : 238;
        s.original.fill(v, 4 * i, 4 * i + 3);
        s.copy.fill(v + 7, 4 * i, 4 * i + 3);
      }
    },
  ],
];
it.each(keep)(
  "skips another sample when the result is %s",
  async (_, change) => {
    const s = await scene();
    change(s);
    await s.run();
    expect(s.generate).toHaveBeenCalledOnce();
    expect((await s.read(s.request.output)).equals(s.copy)).toBe(true);
  },
);
it.each(["first", "second", "abort", "decode"])(
  "keeps the last published output on %s failure",
  async (mode) => {
    const s = await scene();
    await writeFile(s.request.output, "previous");
    const failure = new Error("unverified");
    if (mode === "abort")
      s.read.mockImplementationOnce(async () => {
        s.controller.abort(failure);
        return s.copy;
      });
    if (mode === "decode") s.read.mockRejectedValueOnce(failure);
    if (mode === "first") s.generate.mockRejectedValueOnce(failure);
    if (mode === "second")
      s.generate
        .mockImplementationOnce(async (r) => {
          await writeFile(r.output, s.image(s.copy).toPNG());
        })
        .mockRejectedValueOnce(failure);
    await expect(s.run()).rejects.toBe(failure);
    expect(s.generate).toHaveBeenCalledTimes(mode === "second" ? 2 : 1);
    expect(await readFile(s.request.output, "utf8")).toBe("previous");
    expect(await readdir(s.root)).toEqual(["result.png"]);
  },
);
