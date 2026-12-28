import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nativeImage } from "electron";
import type { IdeogramEdit } from "../src/main/application/ideogramEdit";
import type { IdeogramEngineOptions } from "../src/main/inpainting/ideogramEngine";
import type { InpaintingEngine } from "../src/main/inpainting/inpaintingEngine";
import { acquireIdeogramInpaintingEngine } from "../src/main/inpainting/ideogramInpaintingEngine";
import {
  fitIdeogramFrame,
  prepareIdeogramFrame,
} from "../src/main/inpainting/ideogramFrame";
import { calibrateIdeogramCrop } from "../src/main/inpainting/ideogramPaper";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { withNativeCropStencil } from "../src/main/inpainting/fluxCropIO";
import { createDeferred } from "./inpaintingSelectionJobFixtures";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ideogram-원문-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function pageRaster(width = 384, height = 256, solid = false) {
  const paper = Buffer.alloc(width * height * 4);
  const stencil = new Uint8Array(width * height);
  for (let i = 0; i < stencil.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    const level = solid
      ? 244
      : Math.round(90 + (64 * x) / width + (40 * y) / height);
    const line =
      !solid &&
      (Math.abs(y - 0.4 * x - 28) < 1.3 || Math.abs(x + 2 * y - 310) < 1.5);
    const tone = line ? 19 : level;
    paper.set([tone, tone, tone, 255], 4 * i);
    if (x >= 26 && x < width - 26 && y >= 22 && y < height - 22) stencil[i] = 1;
  }
  const original = Buffer.from(paper);
  for (let i = 0; i < stencil.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    if (
      stencil[i] &&
      y > 34 &&
      y < height - 34 &&
      x >= 42 &&
      x < width - 42 &&
      x % 48 < 14
    )
      original.fill(11, 4 * i, 4 * i + 3);
  }
  const source = nativeImage.createFromBitmap(original, { width, height });
  return {
    ...withNativeCropStencil({ width, height, source, original }, stencil),
    paper,
  };
}

it("pads small crops on their exact pixel grid and rejects malformed edits and selected transparency", () => {
  const input = pageRaster(113, 82);
  const frame = prepareIdeogramFrame(input, 768 * 448, true);
  expect([frame.width, frame.height]).toEqual([256, 256]);
  expect(frame.refs.length).toBe(2);
  expect(frame.decode(frame.refs[0]).equals(input.original)).toBe(true);
  const marker = frame.decode(frame.refs[1]);
  const p = input.stencil.findIndex(Boolean) * 4;
  expect(marker.readUInt32LE(p)).toBe(0xff00ff00);
  expect(marker.readUInt32LE(0)).toBe(input.original.readUInt32LE(0));
  expect(() => frame.decode(input.source.toPNG())).toThrow(/크기/);
  expect(() => frame.decode(Buffer.from("broken"))).toThrow(/크기/);
  input.original[p + 3] = 120;
  expect(() => prepareIdeogramFrame(input, 768 * 448, true)).toThrow(/투명/);
  expect(() => fitIdeogramFrame(12, 100, 256 ** 2)).toThrow(/크기/);
});

it("bounds the single and paired native allocations while preserving source aspect", () => {
  for (const budget of [256 ** 2, 768 * 448, 1024 ** 2]) {
    for (const [w, h] of [
      [64, 63],
      [257, 257],
      [525, 723],
      [4096, 1024],
      [1024, 4096],
      [5000, 4000],
      [1200, 870],
    ]) {
      const { frame, crop } = fitIdeogramFrame(w, h, budget);
      expect(frame.width * frame.height).toBeLessThanOrEqual(
        Math.min(budget, 1024 * 768),
      );
      for (const side of [frame.width, frame.height]) {
        expect(side % 32).toBe(0);
        expect(side).toBeGreaterThanOrEqual(256);
        expect(side).toBeLessThanOrEqual(1536);
      }
      expect(Math.abs(crop.width / w - crop.height / h)).toBeLessThanOrEqual(
        1 / Math.min(w, h),
      );
      expect(crop.x * 2 + crop.width).toBeGreaterThanOrEqual(frame.width - 1);
      expect(crop.y * 2 + crop.height).toBeGreaterThanOrEqual(frame.height - 1);
    }
  }
});

it("corrects faint uneven paper without repainting crossing strokes or exterior pixels", () => {
  const input = pageRaster(320, 256);
  const { original, paper, stencil, width } = input;
  const decoded = Buffer.from(paper);
  let ink = 0;
  paper.copy(original);
  stencil.fill(0);
  for (let i = 0; i < stencil.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    if (y < 60 || y > 190 || x < 68 || x > 245 || x % 53 > 14) continue;
    stencil[i] = 1;
    original.fill(11, 4 * i, 4 * i + 3);
    if (paper[4 * i] === 19) continue;
    decoded.fill(paper[i * 4] - 9, 4 * i, 4 * i + 3);
    ink++;
  }
  const cleaned = calibrateIdeogramCrop(input, decoded, stencil);
  let exterior = 0,
    missed = 0,
    drift = 0;
  for (let i = 0; i < stencil.length; i++) {
    if (!stencil[i]) {
      if (cleaned.readUInt32LE(4 * i) !== original.readUInt32LE(4 * i))
        exterior++;
      continue;
    }
    if (paper[4 * i] === 19) {
      if (cleaned[4 * i] !== 19) missed++;
      continue;
    }
    drift += Math.abs(cleaned[4 * i] - paper[4 * i]);
  }
  expect({ exterior, missed }).toEqual({ exterior: 0, missed: 0 });
  expect(drift / ink).toBeLessThan(1);
});

function adapter(
  edit: (job: IdeogramEdit) => Promise<Buffer>,
  controller = new AbortController(),
) {
  const dispose = vi.fn(async () => {});
  const createLease = async (options: IdeogramEngineOptions) => ({
    engine: {
      modelPath: options.variant,
      runtimePath: "runtime",
      runRootDir: root,
      edit,
    },
    release: dispose,
  });
  const acquire = vi.fn(createLease);
  const resolve = vi.fn(async () => "cuda" as const);
  const appPaths = {
    isPackaged: false,
    repoRoot: root,
    executableDir: root,
    resourcesDir: root,
    dataRoot: root,
    settingsPath: join(root, "settings.json"),
    libraryDir: root,
    fontsDir: root,
    logsDir: root,
    logFile: join(root, "test.log"),
    runtimeDir: root,
    toolsDir: root,
    ocrRuntimeDir: root,
    llamaRuntimeDir: root,
    llamaServerPath: "",
  };
  return {
    acquire,
    createLease,
    dispose,
    resolve,
    open: (
      model: "ideogram-4.6-q4" | "ideogram-4.6-q8" = "ideogram-4.6-q8",
      ideogramQ4LowMemory = false,
    ) =>
      acquireIdeogramInpaintingEngine(
        {
          appPaths,
          model,
          ideogramQ4LowMemory,
          fluxBackend: "cuda-native",
          computeGpuIndex: 0,
          signal: controller.signal,
        },
        { acquire, resolve },
      ),
  };
}

async function apply(
  engine: InpaintingEngine,
  input: ReturnType<typeof pageRaster>,
  signal?: AbortSignal,
) {
  const { width, height, original, stencil } = input;
  const bounds = { x: 0, y: 0, w: width, h: height };
  const ink = { bounds, data: stencil };
  return engine.inpaint(original, width, height, stencil, [bounds], {
    signal,
    featherPx: 0,
    windowMasks: [ink],
    compositeMasks: [ink],
    compositeConstraints: [ink],
    compositeFeatherPx: [0],
    illustratedTitleWindows: ["sound:쿵"],
    requirePixelChange: true,
  });
}

it("uses exact paper directly and acquires no assets", async () => {
  const hooks = adapter(async () => {
    throw new Error("unexpected sample");
  });
  const { engine, release } = await hooks.open("ideogram-4.6-q4");
  const input = pageRaster(384, 256, true);
  await apply(engine, input);
  expect(input.original.equals(input.paper)).toBe(true);
  expect(engine.modelPath).toBeUndefined();
  expect(hooks.acquire).not.toHaveBeenCalled();
  await release();
  expect(hooks.dispose).not.toHaveBeenCalled();
  await expect(apply(engine, input)).rejects.toThrow(/종료/);
});

it("keeps transparent context on the file path and rejects transparent selected ink", async () => {
  const sample = pageRaster();
  const edit = vi.fn(async () =>
    nativeImage
      .createFromBitmap(sample.paper, { width: 384, height: 256 })
      .toPNG(),
  );
  const { engine, release } = await adapter(edit).open();
  try {
    expect(engine.runtimePath).toBe("");
    const crop = pageRaster();
    crop.original.fill(0, 0, 4);
    await apply(engine, crop);
    expect(engine.runtimePath).toBe("runtime");
    expect(crop.original.readUInt32LE(0)).toBe(0);
    const selected = pageRaster();
    selected.original[4 * selected.stencil.findIndex(Boolean) + 3] = 254;
    const before = Buffer.from(selected.original);
    await expect(apply(engine, selected)).rejects.toThrow(/투명/);
    expect(selected.original.equals(before)).toBe(true);
    expect(edit).toHaveBeenCalledTimes(1);
    expect(await readdir(engine.runRootDir)).toEqual([]);
  } finally {
    await release();
  }
});

it.each(["ideogram-4.6-q4", "ideogram-4.6-q8"] as const)(
  "samples with %s once per complex crop and closes one shared lease",
  async (model) => {
    const sample = pageRaster();
    const edit = vi.fn(async (job: IdeogramEdit) => {
      expect(job).toMatchObject({
        width: 384,
        height: 256,
        steps: 12,
        seed: 42,
      });
      expect(job.refs).toHaveLength(2);
      expect(job.prompt).toMatchObject({
        instruction_caption: {
          content_change_instructions: [{ type: "text_remove" }],
        },
      });
      expect(
        nativeImage
          .createFromBuffer(job.refs[0])
          .toBitmap()
          .equals(sample.original),
      ).toBe(true);
      return nativeImage
        .createFromBitmap(sample.paper, { width: 384, height: 256 })
        .toPNG();
    });
    const hooks = adapter(edit);
    const { engine, release } = await hooks.open(
      model,
      model === "ideogram-4.6-q4",
    );
    for (let n = 0; n < 2; n++) {
      const crop = pageRaster();
      await apply(engine, crop);
      expect(crop.original[4 * (crop.width * 100 + 100)]).toBeCloseTo(
        crop.paper[4 * (crop.width * 100 + 100)],
        -1,
      );
      expect(crop.original.readUInt32LE(0)).toBe(crop.paper.readUInt32LE(0));
    }
    expect(edit).toHaveBeenCalledTimes(2);
    expect(hooks.acquire).toHaveBeenCalledTimes(1);
    expect(hooks.acquire.mock.calls[0][0]).toMatchObject({
      variant: model.slice(-2),
      ideogramQ4LowMemory: model === "ideogram-4.6-q4",
    });
    expect(engine.modelPath).toBe(model.slice(-2));
    expect(await readdir(engine.runRootDir)).toEqual([]);
    await Promise.all([release(), release(), engine.dispose?.()]);
    expect(hooks.dispose).toHaveBeenCalledTimes(1);
  },
);

it.each([
  { margin: 2, hint: "sound:쿵", images: 2 },
  { margin: 5, hint: "sound:쿵", images: 1 },
  { margin: 2, hint: false, images: 1 },
] as const)(
  "guides only the original ink for $hint with a $margin pixel ownership margin",
  async ({ margin, hint, images }) => {
    const { width, height, stencil, original, paper } = pageRaster();
    const before = Buffer.from(original);
    const bounds = { x: 0, y: 0, w: width, h: height };
    const data = stencil.slice();
    for (let y = 22; y < height - 22; y++)
      data.fill(1, y * width + 26 - margin, y * width + 26);
    const owner = { bounds, data };
    const edit = vi.fn(async (job: IdeogramEdit) => {
      expect(job.refs).toHaveLength(images);
      if (images === 2) {
        const guide = nativeImage.createFromBuffer(job.refs[1]).toBitmap();
        const p = 4 * (width * 80 + 26);
        expect(guide.readUInt32LE(p)).toBe(0xff00ff00);
        expect(guide.readUInt32LE(p - 4)).toBe(before.readUInt32LE(p - 4));
      }
      return nativeImage.createFromBitmap(paper, { width, height }).toPNG();
    });
    const { engine, release } = await adapter(edit).open();
    try {
      await engine.inpaint(original, width, height, stencil, [bounds], {
        windowMasks: [{ bounds, data: stencil }],
        compositeMasks: [owner],
        compositeConstraints: [owner],
        featherPx: 0,
        compositeFeatherPx: [0],
        illustratedTitleWindows: [hint],
        requirePixelChange: true,
      });
      expect(edit).toHaveBeenCalledOnce();
      expect(original.equals(before)).toBe(false);
      expect(
        data.every(
          (on, i) =>
            on || original.readUInt32LE(4 * i) === before.readUInt32LE(4 * i),
        ),
      ).toBe(true);
    } finally {
      await release();
    }
  },
);

it.each(["abort", "error"] as const)(
  "rolls back an interrupted edit and cleans all temporary PNGs on %s",
  async (mode) => {
    const controller = new AbortController();
    const hooks = adapter(async () => {
      if (mode === "abort") {
        controller.abort(new Error("interrupted"));
        return Buffer.alloc(0);
      }
      throw new Error("sample failure");
    }, controller);
    const { engine, release } = await hooks.open();
    const input = pageRaster(),
      before = Buffer.from(input.original);
    await expect(apply(engine, input)).rejects.toThrow(
      mode === "abort" ? /interrupted/ : /sample failure/,
    );
    expect(input.original.equals(before)).toBe(true);
    expect(await readdir(engine.runRootDir)).toEqual([]);
    await release();
    expect(hooks.dispose).toHaveBeenCalledTimes(1);
  },
);

it.each(["failed launch", "cancel", "close"] as const)(
  "settles an in-flight acquisition before concurrent disposals on %s",
  async (mode) => {
    const edit = vi.fn<() => Promise<Buffer>>();
    const hooks = adapter(edit);
    const started = createDeferred<void>();
    const resume = createDeferred<void>();
    const failure = new Error(mode);
    hooks.acquire.mockImplementationOnce(async (options) => {
      started.resolve();
      await resume.promise;
      if (mode === "failed launch") throw failure;
      return hooks.createLease(options);
    });
    const { engine, release } = await hooks.open();
    const request = new AbortController();
    const input = pageRaster();
    const before = Buffer.from(input.original);
    const pending = apply(engine, input, request.signal);
    await started.promise;
    if (mode === "cancel") request.abort(failure);
    const closing = release();
    expect(engine.dispose?.()).toBe(closing);
    const closed = vi.fn();
    const finished = closing.then(closed);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(closed).not.toHaveBeenCalled();
    expect(hooks.dispose).not.toHaveBeenCalled();
    resume.resolve();
    if (mode === "close") await expect(pending).rejects.toThrow(/종료/);
    else await expect(pending).rejects.toBe(failure);
    await finished;
    await release();
    expect(hooks.acquire).toHaveBeenCalledOnce();
    expect(hooks.dispose).toHaveBeenCalledTimes(
      mode === "failed launch" ? 0 : 1,
    );
    expect(edit).not.toHaveBeenCalled();
    expect(input.original.equals(before)).toBe(true);
    expect(await readdir(engine.runRootDir)).toEqual([]);
  },
);

it("preserves the edit error and reports the same failed release to all callers", async () => {
  const editError = new Error("edit failed");
  const releaseError = new Error("release failed");
  const hooks = adapter(async () => {
    throw editError;
  });
  hooks.dispose.mockRejectedValueOnce(releaseError);
  const { engine, release } = await hooks.open();
  await expect(apply(engine, pageRaster())).rejects.toBe(editError);
  const closing = release();
  expect(engine.dispose?.()).toBe(closing);
  await expect(closing).rejects.toBe(releaseError);
  await expect(release()).rejects.toBe(releaseError);
  expect(hooks.dispose).toHaveBeenCalledOnce();
});

function selectedInk() {
  const page = makePage();
  const width = 320,
    height = 256;
  page.width = width;
  page.height = height;
  const block = page.blocks[0];
  block.bbox = { x: 200, y: 250, w: 600, h: 500 };
  block.textRole = "sound";
  block.sourceText = "쿵";
  const bitmap = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    const dx = Math.min(Math.abs(x - 90), Math.abs(x - 160), Math.abs(x - 230));
    const dy = Math.abs(y - 128);
    let color = x === 122 ? 0xff151515 : 0xffbfbfbf;
    if (dx <= 17 && dy <= 54) color = 0xff1b1a29;
    if (dx <= 12 && dy <= 49) color = 0xfff5e548;
    bitmap.writeUInt32LE(color, i * 4);
  }
  return {
    page,
    width,
    height,
    bitmap,
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    mode: "flux-region" as const,
    typographySegmentation: {
      detections: [],
      imageWidth: width,
      imageHeight: height,
    },
  };
}

it("recognizes all separated ink components, bounds the antialiased edge and excludes adjacent line art", () => {
  const options = selectedInk();
  const result = buildPatternPageMask(options);
  const core = result.inpaintWindowMasks[0];
  const owner = result.inpaintCompositeMasks[0];
  expect(core.bounds).toEqual({ x: 64, y: 64, w: 192, h: 128 });
  expect(owner.bounds).toEqual(core.bounds);
  const at = (x: number) => 64 * core.bounds.w + x - core.bounds.x;
  for (const x of [90, 160, 230]) {
    expect(core.data[at(x)]).toBeTruthy();
    expect(core.data[at(x + 17)]).toBeTruthy();
    expect(owner.data[at(x + 24)]).toBeFalsy();
  }
  expect(owner.data[at(122)]).toBeFalsy();
  expect(owner.data.filter(Boolean).length).toBeGreaterThan(
    core.data.filter(Boolean).length,
  );
});

it.each(["none", "matching"])(
  "keeps explicit owners and neighbouring blocks on the existing selection path (detection: %s)",
  (detection) => {
    const { input: isolated, effect } = detectedInk();
    const input = {
      ...isolated,
      typographySegmentation: {
        ...isolated.typographySegmentation,
        detections: detection === "matching" ? [effect] : [],
      },
    };
    const block = input.page.blocks[0];
    const data = new Uint8Array(96 * 96).fill(1);
    const constraint = { bounds: { x: 75, y: 77, w: 96, h: 96 }, data };
    const manual = {
      ...input,
      sourceEraseConstraintsByBlock: { [block.id]: constraint },
    };
    const a = buildPatternPageMask(manual);
    const b = buildPatternPageMask({
      ...manual,
      measureIdeogramOutline: false,
    });
    expect(Buffer.from(a.pageMask).equals(Buffer.from(b.pageMask))).toBe(true);
    expect(isDeepStrictEqual(a, b)).toBe(true);
    input.page.blocks.push({
      ...block,
      id: "second",
      bbox: { x: 440, y: 30, w: 100, h: 170 },
    });
    const shared = { ...input, blockId: block.id };
    const c = buildPatternPageMask(shared);
    const d = buildPatternPageMask({
      ...shared,
      measureIdeogramOutline: false,
    });
    expect(Buffer.from(c.pageMask).equals(Buffer.from(d.pageMask))).toBe(true);
    expect(isDeepStrictEqual(c, d)).toBe(true);
  },
);

function detectedInk() {
  const input = selectedInk();
  const { width, height } = input;
  const panel = makeFilledDetection("panel", 3, [0, 0, width, height]);
  const effect = makeFilledDetection("onomatopoeia", 1, [68, 66, 252, 188]);
  const logits = new Float32Array(width * height).fill(-10);
  // Slightly under-segment the three printed strokes. The narrow line at
  // x=122 is part of the picture even though the detector box surrounds it.
  for (let y = 75; y <= 181; y++)
    for (const x of [90, 160, 230])
      logits.fill(10, y * width + x - 16, y * width + x + 17);
  effect.mask = { logits, width, height };
  return { input, panel, effect };
}

it("retains the measured print and guide when a panel or one matching text instance is present", () => {
  const { input, panel, effect } = detectedInk();
  const text = { ...effect, label: "text" as const, labelId: 0 as const };
  const isolated = buildPatternPageMask(input);
  for (const detections of [[panel], [panel, effect], [text]]) {
    const detected = {
      ...input,
      typographySegmentation: { ...input.typographySegmentation, detections },
    };
    const result = buildPatternPageMask(detected);
    const prior = buildPatternPageMask({
      ...detected,
      measureIdeogramOutline: false,
    });
    expect(isDeepStrictEqual(result, isolated)).toBe(true);
    expect(isDeepStrictEqual(result, prior)).toBe(false);
    expect(result.inpaintCompositeFeatherPx).toEqual([0]);
    const owner = result.inpaintCompositeMasks[0];
    expect(result.inpaintWindowConstraints[0]).toBe(owner);
    const { bounds, data } = owner;
    const row = (128 - bounds.y) * bounds.w - bounds.x;
    expect(data[row + 122]).toBe(0);
    expect(data[row + 107]).toBe(1);
  }
});

it("leaves conflicting instances, labels, masks and contextual readings on the original plan", () => {
  const { input, effect } = detectedInk();
  const selected = input.page.blocks[0].id;
  const reading = {
    bounds: { x: 76, y: 96, w: 28, h: 64 },
    data: new Uint8Array(28 * 64).fill(1),
  };
  const contextualText = new Map([[selected, reading]]);
  const clipped = makeFilledDetection("text", 0, [70, 72, 110, 184]);
  const full = makeFilledDetection("text", 0, [64, 64, 256, 192]);
  const remote = makeFilledDetection("text", 0, [1, 1, 8, 8]);
  const balloon = makeFilledDetection("bubble", 2, [64, 64, 256, 192]);
  for (const segment of [
    { detections: [effect, clipped] },
    { detections: [clipped] },
    { detections: [full] },
    { detections: [remote] },
    { detections: [balloon] },
    { detections: [{ ...effect, mask: undefined }] },
    { detections: [effect], contextualText },
  ]) {
    const detected = {
      ...input,
      typographySegmentation: { ...input.typographySegmentation, ...segment },
    };
    const prior = buildPatternPageMask({
      ...detected,
      measureIdeogramOutline: false,
    });
    expect(isDeepStrictEqual(buildPatternPageMask(detected), prior)).toBe(true);
  }
});
