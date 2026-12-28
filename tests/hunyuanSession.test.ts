import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import type { TranslationOptions } from "../src/main/appSettings";
import { startHunyuanRecognitionSession } from "../src/main/pipeline/hunyuanRecognitionSession";
import { stackHunyuanColumns } from "../src/main/pipeline/hunyuanVerticalColumns";

// Electron is the native image codec boundary. Region parsing, order,
// geometry, padding, aggregation and session lifecycle remain production code.
vi.mock("electron", () => ({
  nativeImage: {
    createFromBuffer: (bytes: Buffer) => {
      const image = PNG.sync.read(bytes);
      return {
        getSize: () => ({ width: image.width, height: image.height }),
        isEmpty: () => false,
        crop: ({
          x,
          y,
          width,
          height,
        }: {
          x: number;
          y: number;
          width: number;
          height: number;
        }) => {
          const cropped = new PNG({ width, height });
          PNG.bitblt(image, cropped, x, y, width, height, 0, 0);
          return { toPNG: () => PNG.sync.write(cropped) };
        },
      };
    },
  },
}));
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "hunyuan-session-"));
  dirs.push(root);
  const imagePath = join(root, "image.png"),
    ocrBboxRegionsPath = join(root, "regions.json");
  await writeFile(
    imagePath,
    PNG.sync.write(new PNG({ width: 100, height: 100 })),
  );
  await writeFile(
    ocrBboxRegionsPath,
    JSON.stringify({
      schemaVersion: "hayai-dialogue-effect-separated-v1",
      width: 100,
      height: 100,
      dialogueRegions: [1, 2].map((id) => ({
        id,
        regionId: `R${id}`,
        kind: "dialogue",
        bbox: [id * 10, 10, id * 10 + 8, 20],
        detectorConfidence: 0.9,
        sourceDetectionIds: [`T${id}`],
      })),
      effectRegions: [],
    }),
  );
  const execution = { device: "gpu", backend: "cuda", model: "f16" } as const;
  const input: Partial<TranslationOptions> = {
    ocrPipeline: "hunyuan",
    ocrDevice: "gpu",
    outputDir: root,
    workingDir: root,
    imagePath,
    ocrBboxRegionsPath,
    hunyuanOcr: execution,
    onProgress: vi.fn(),
  };
  const options = input as TranslationOptions;
  const dispose = vi.fn(async () => {});
  const native = {
    assets: vi.fn(async () => ({ modelPath: "text", projectorPath: "vision" })),
    runtime: vi.fn(async () => "server"),
    start: vi.fn(async () => ({
      dispose,
      assertAlive: vi.fn(),
      baseUrl: "http://127.0.0.1:1",
      headers: {},
    })),
    request: vi.fn(async (_server: unknown, _image: string) => "text"),
  };
  return {
    options,
    native,
    dispose,
    session: startHunyuanRecognitionSession(options, native),
  };
}

it("reuses one server across regions/pages and closes it at the workload boundary", async () => {
  const { options, session, native, dispose } = await setup();
  const result = await session.collect(options);
  await session.collect(options);
  await session.dispose();
  expect(native.start).toHaveBeenCalledOnce();
  expect(native.request).toHaveBeenCalledTimes(4);
  expect(dispose).toHaveBeenCalledOnce();
  expect(result.hints).toMatchObject([
    { id: 1, x1: 10, x2: 18, geometryLocked: true },
    { id: 2, x1: 20, x2: 28, geometryLocked: true },
  ]);
});

it("retries a GPU region once on the same CPU model without persisting or duplicating output", async () => {
  const { options, session, native, dispose } = await setup();
  native.request.mockRejectedValueOnce(new Error("CUDA error: out of memory"));
  const result = await session.collect(options);
  await session.dispose();
  expect(result.hints).toHaveLength(2);
  expect(native.request).toHaveBeenCalledTimes(3);
  expect(native.start.mock.calls[1]).toBeDefined();
  expect(result.hints).toMatchObject([
    { executions: [{ model: "f16", device: "cpu", backend: "cpu" }] },
    { executions: [{ device: "cpu" }] },
  ]);
  expect(options.hunyuanOcr?.device).toBe("gpu");
  expect(dispose).toHaveBeenCalledTimes(2);
});

it.each([
  "SHA-256 mismatch",
  "download failed",
  "invalid input",
  "server exited 0xC0000005",
])("does not hide %s with CPU fallback", async (message) => {
  const { options, session, native, dispose } = await setup();
  native.request.mockRejectedValue(new Error(message));
  await expect(session.collect(options)).rejects.toThrow(message);
  expect(native.start).toHaveBeenCalledOnce();
  expect(dispose).toHaveBeenCalledOnce();
});

it("ends on CPU failure after one GPU retry", async () => {
  const { options, session, native, dispose } = await setup();
  native.request.mockRejectedValue(new Error("CUDA error: out of memory"));
  await expect(session.collect(options)).rejects.toThrow("out of memory");
  expect(native.start).toHaveBeenCalledTimes(2);
  expect(dispose).toHaveBeenCalledTimes(2);
});

it("does not classify download failures as GPU errors even when their text mentions CUDA", async () => {
  const { options, session, native } = await setup();
  native.assets.mockRejectedValue(
    new Error("CUDA error archive download failed"),
  );
  await expect(session.collect(options)).rejects.toThrow("download failed");
  expect(native.assets).toHaveBeenCalledOnce();
  expect(native.start).not.toHaveBeenCalled();
});

it("does not start a server after cancellation or malformed region input", async () => {
  const { options, session, native } = await setup();
  await expect(
    session.collect({ ...options, abortSignal: AbortSignal.abort() }),
  ).rejects.toThrow();
  expect(native.start).not.toHaveBeenCalled();
});

it("preserves selected geometry, segment order and separate effects through a mid-region retry", async () => {
  const { options, session, native } = await setup();
  const manifest = JSON.parse(
    await readFile(options.ocrBboxRegionsPath ?? "", "utf8"),
  );
  manifest.dialogueRegions[0].recognitionBboxes = [
    [14, 10, 18, 20],
    [10, 10, 14, 20],
  ];
  manifest.effectRegions = [
    { ...manifest.dialogueRegions[1], id: 3, regionId: "E3", kind: "effect" },
  ];
  await writeFile(options.ocrBboxRegionsPath ?? "", JSON.stringify(manifest));
  native.request
    .mockResolvedValueOnce("right")
    .mockRejectedValueOnce(new Error("CUDA error: out of memory"))
    .mockResolvedValueOnce("left")
    .mockResolvedValueOnce("dialogue")
    .mockResolvedValueOnce("effect");
  const result = await session.collect(options);
  await session.dispose();
  expect(result.hints).toMatchObject([
    {
      id: 1,
      x1: 10,
      x2: 18,
      ocrText: "rightleft",
      recognitionSegments: [
        { x1: 14, x2: 18, ocrText: "right" },
        { x1: 10, x2: 14, ocrText: "left" },
      ],
      executions: [{ backend: "cuda" }, { backend: "cpu" }],
    },
    { id: 2, ocrText: "dialogue" },
  ]);
  expect(result.effectReviewRegions).toMatchObject([
    { id: "E3", recognizedText: "effect" },
  ]);
  expect(native.request).toHaveBeenCalledTimes(5);
});

it.each(["coordinates", "identity", "dimensions"])(
  "rejects malformed %s before native loading",
  async (kind) => {
    const { options, session, native } = await setup();
    const manifest = JSON.parse(
      await readFile(options.ocrBboxRegionsPath ?? "", "utf8"),
    );
    if (kind === "coordinates")
      manifest.dialogueRegions[0].bbox = [-1, 0, 1, 1];
    if (kind === "identity") manifest.dialogueRegions[1].regionId = "R1";
    if (kind === "dimensions") manifest.width = 101;
    await writeFile(options.ocrBboxRegionsPath ?? "", JSON.stringify(manifest));
    await expect(session.collect(options)).rejects.toThrow();
    expect(native.assets).not.toHaveBeenCalled();
  },
);

it.each(["AbortError", "TimeoutError"])(
  "disposes a running server on %s without a CPU retry",
  async (name) => {
    const { options, session, native, dispose } = await setup();
    native.request.mockRejectedValueOnce(new DOMException("interrupted", name));
    await expect(session.collect(options)).rejects.toThrow("interrupted");
    expect(dispose).toHaveBeenCalledOnce();
    expect(native.start).toHaveBeenCalledOnce();
    await expect(session.collect(options)).rejects.toThrow("closed");
  },
);

it("does not return partial page results after a later region fails", async () => {
  const { options, session, native, dispose } = await setup();
  native.request
    .mockResolvedValueOnce("first")
    .mockRejectedValueOnce(new Error("server exited"));
  await expect(session.collect(options)).rejects.toThrow("server exited");
  expect(dispose).toHaveBeenCalledOnce();
  expect(native.start).toHaveBeenCalledOnce();
});

function dialogueSource({
  width = 46,
  height = 88,
  xs = [4, 26],
  ys = [5, 26, 47, 68],
  scale = 1,
} = {}) {
  const image = new PNG({ width: width * scale, height: height * scale });
  image.data.fill(255);
  // A distinct ink shade makes each column traceable in the request.
  for (const x of xs) {
    for (const y of ys) {
      for (let k = 0; k < 16 * scale; k++) {
        for (let j = 0; j < 16 * scale; j++) {
          const i = 4 * ((y * scale + k) * image.width + x * scale + j);
          const interior =
            j >= 2 * scale &&
            j < 14 * scale &&
            k >= 2 * scale &&
            k < 14 * scale;
          image.data.fill(interior ? 255 : x, i, i + 3);
        }
      }
    }
  }
  return image;
}

it.each([3, 4])("keeps %i columns intact in right-to-left order", (n) => {
  const xs = Array.from({ length: n }, (_, i) => 4 + 22 * i);
  const image = dialogueSource({ width: 22 * n + 2, height: 94, xs });
  // A detached punctuation mark near the bottom of the first column.
  const dot = 4 * (90 * image.width + xs[n - 1]);
  image.data.fill(0, dot, dot + 3);
  const original = Buffer.from(image.data);
  const strip = stackHunyuanColumns(image);
  if (!strip) throw new Error("Expected a single strip");
  const margin = n === 4 ? 8 : 16;
  expect(strip.height).toBe(n * image.height + 2 * margin);
  const scale = 16 / Math.sqrt(strip.width * strip.height);
  expect(
    Math.ceil(strip.width * scale) * Math.ceil(strip.height * scale),
  ).toBeLessThanOrEqual(272);
  expect(strip.width * strip.height).toBeLessThanOrEqual(
    (image.width + 32) * (image.height + 32),
  );
  for (const [i, ink] of xs.reverse().entries()) {
    const row = 4 * strip.width * (margin + i * image.height + 5);
    expect(strip.data.subarray(row, row + strip.width * 4)).toContain(ink);
  }
  const row = 4 * strip.width * (margin + 90);
  expect(strip.data.subarray(row, row + strip.width * 4)).toContain(0);
  expect(image.data.equals(original)).toBe(true);
});

it.each([
  { description: "wide text", width: 92 },
  { description: "margins exceeding the original area", width: 96, height: 96 },
  { description: "one column", xs: [4] },
  { description: "a two-by-two grid", height: 46, ys: [5, 26] },
  { description: "rows of horizontal text", ys: [5, 32, 59] },
  { description: "narrow gutters", xs: [4, 22] },
  { description: "widely separated bands", width: 58, xs: [4, 38] },
  {
    description: "five columns",
    width: 112,
    height: 114,
    xs: [4, 26, 48, 70, 92],
  },
  { description: "excess height", height: 330 },
  {
    description: "stacked height over 1200 pixels",
    width: 90,
    height: 94,
    xs: [4, 26, 48, 70],
    scale: 4,
  },
  {
    description: "a crop larger than the minimum vision grid",
    width: 90,
    height: 110,
    xs: [4, 26, 48, 70],
    scale: 5,
  },
  { description: "sparse marks", ys: [5] },
])("retains the original layout for $description", (spec) => {
  expect(stackHunyuanColumns(dialogueSource(spec))).toBeUndefined();
});

it("keeps a narrow side note beside the original text", () => {
  const image = dialogueSource({ width: 56 });
  for (const y of [6, 12, 18]) {
    const i = 4 * (y * image.width + 48);
    image.data.fill(0, i, i + 3);
  }
  expect(stackHunyuanColumns(image)).toBeUndefined();
});

it("skips translucent or dark crops and a single glyph next to a full column", () => {
  const image = dialogueSource();
  image.data[3] = 200;
  expect(stackHunyuanColumns(image)).toBeUndefined();
  image.data[3] = 255;
  for (let y = 25; y < image.height; y++) {
    const from = 4 * y * image.width;
    image.data.fill(255, from, from + 22 * 4);
  }
  expect(stackHunyuanColumns(image)).toBeUndefined();
  for (let i = 0; i < image.data.length; i += 4) image.data.fill(0, i, i + 3);
  expect(stackHunyuanColumns(image)).toBeUndefined();
});

it("allows an obscured edge only with two other clear columns", () => {
  const image = dialogueSource({ width: 68, xs: [4, 26, 48] });
  for (const x of [4, 26]) {
    for (let y = 8; y <= 68; y++) {
      const i = 4 * (y * image.width + x);
      image.data.fill(0, i, i + 3);
    }
    if (x === 4) expect(stackHunyuanColumns(image)).toBeDefined();
    else expect(stackHunyuanColumns(image)).toBeUndefined();
  }
});

async function verticalInput(options: TranslationOptions) {
  const image = dialogueSource({ width: 100, height: 100 });
  const path = options.ocrBboxRegionsPath ?? "";
  const original = JSON.parse(await readFile(path, "utf8"));
  const dialogue = { ...original.dialogueRegions[0], bbox: [0, 0, 46, 88] };
  await writeFile(options.imagePath, PNG.sync.write(image));
  await writeFile(
    path,
    JSON.stringify({
      ...original,
      dialogueRegions: [dialogue],
      effectRegions: [{ ...dialogue, id: 2, kind: "effect", regionId: "E2" }],
    }),
  );
  return image;
}

it("stops between dialogue and effect when the page is cancelled", async () => {
  const { options, session, native, dispose } = await setup();
  await verticalInput(options);
  const controller = new AbortController();
  native.request.mockImplementationOnce(async () => {
    controller.abort(new Error("stop this page"));
    return "partial";
  });
  await expect(
    session.collect({
      ...options,
      sourceLanguage: "zh",
      abortSignal: controller.signal,
    }),
  ).rejects.toThrow("stop this page");
  expect(native.request).toHaveBeenCalledOnce();
  expect(dispose).toHaveBeenCalledOnce();
});

it("retries the same Chinese strip on CPU when Q4 runs out of GPU memory", async () => {
  const { options, native } = await setup();
  await verticalInput(options);
  const input: TranslationOptions = {
    ...options,
    sourceLanguage: "zh",
    hunyuanOcr: { model: "q4", device: "gpu", backend: "vulkan" },
  };
  const session = startHunyuanRecognitionSession(input, native);
  native.request.mockRejectedValueOnce(new Error("Vulkan out of memory"));
  const result = await session.collect(input);
  await session.dispose();
  const [first, retry, effect] = native.request.mock.calls.map(
    ([, image]) => image,
  );
  expect(retry).toEqual(first);
  expect(effect).not.toEqual(first);
  expect(result.hints).toMatchObject([
    { executions: [{ model: "q4", device: "cpu", backend: "cpu" }] },
  ]);
});

it("reads vertical Chinese in one call without changing dialogue geometry or processing the effect as dialogue", async () => {
  const { options, session, native } = await setup();
  const source = await verticalInput(options);
  native.request.mockResolvedValueOnce("原文").mockResolvedValueOnce("聲音");
  const result = await session.collect({
    ...options,
    sourceLanguage: "zh-Hant",
  });
  await session.dispose();
  expect(result.hints).toMatchObject([
    {
      id: 1,
      x1: 0,
      y1: 0,
      x2: 46,
      y2: 88,
      ocrText: "原文",
      geometryLocked: true,
      reviewFragmentId: "B0001",
      reviewStatus: "confirmed",
      reviewOrder: 1,
      sourceDetectionIds: ["T1"],
      ocrEngine: "hunyuan",
      executions: [{ backend: "cuda" }],
    },
  ]);
  expect(result.effectReviewRegions).toMatchObject([
    { id: "E2", recognizedText: "聲音" },
  ]);
  expect(native.request).toHaveBeenCalledTimes(2);
  const decode = (image: string) =>
    PNG.sync.read(Buffer.from(image.split(",")[1], "base64"));
  const [dialogue, effect] = native.request.mock.calls.map(([, url]) =>
    decode(url),
  );
  expect(effect).toMatchObject({ width: 78, height: 120 });
  const padded = new PNG({ width: 78, height: 120 });
  padded.data.fill(255);
  PNG.bitblt(source, padded, 0, 0, 46, 88, 16, 16);
  expect(effect.data.equals(padded.data)).toBe(true);
  expect(dialogue.width * dialogue.height).toBeLessThanOrEqual(78 * 120);
  const expected = new PNG({ width: dialogue.width, height: 208 });
  expected.data.fill(255);
  for (const [i, from] of [23, 0].entries()) {
    PNG.bitblt(
      source,
      expected,
      from,
      0,
      23,
      88,
      Math.round((expected.width - 23) / 2),
      16 + i * 88,
    );
  }
  expect(dialogue.data.equals(expected.data)).toBe(true);
  expect(await readFile(options.imagePath)).toEqual(PNG.sync.write(source));
});

it("retains prior input for existing segment order, auto language and non-Chinese pages in one session", async () => {
  const { options, session, native } = await setup();
  await verticalInput(options);
  for (const sourceLanguage of ["ja", "en", "ko", "auto", undefined]) {
    await session.collect({ ...options, sourceLanguage });
  }
  const path = options.ocrBboxRegionsPath ?? "";
  const manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.dialogueRegions[0].bbox = [0, 0, 92, 88];
  manifest.dialogueRegions[0].recognitionBboxes = [
    [46, 0, 92, 88],
    [0, 0, 46, 88],
  ];
  await writeFile(path, JSON.stringify(manifest));
  const result = await session.collect({
    ...options,
    sourceLanguage: "zh-Hans",
  });
  await session.dispose();
  expect(native.request).toHaveBeenCalledTimes(13);
  const inputs = native.request.mock.calls.map(([, url]) => url);
  expect(inputs[10]).not.toEqual(inputs[0]);
  expect(new Set(inputs.filter((_, i) => i !== 10)).size).toBe(1);
  expect(result.hints[0]).toMatchObject({
    recognitionSegments: [
      { x1: 46, x2: 92 },
      { x1: 0, x2: 46 },
    ],
  });
});

it("requires a fixed manifest before loading a model", async () => {
  const { options, native, session } = await setup();
  await expect(
    session.collect({ ...options, ocrBboxRegionsPath: undefined }),
  ).rejects.toThrow("고정 영역");
  expect(native.assets).not.toHaveBeenCalled();
});
