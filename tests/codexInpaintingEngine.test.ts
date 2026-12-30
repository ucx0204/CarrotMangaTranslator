import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import { nativeImage } from "electron";
import {
  Raster,
  reportedRepairImages,
  independentBlockImages,
  expectRepairInputs,
} from "./codexInpaintingFixtures";
import { prepareCodexRepairFrames } from "../src/main/inpainting/codexRepairFraming";
import { inpaintPatternPage } from "../src/main/inpainting/patternPage";
import {
  createCodexInpaintingEngine,
  acquireCodexInpaintingEngine,
} from "../src/main/inpainting/codexInpaintingEngine";
import { CodexAppServerClient } from "../src/main/codexAppServerClient";
import { eraseTranslatedPage } from "../src/main/codexImageErasure";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";
import type { AppPaths } from "../src/main/appPaths";
import { resolveDefaultAppSettings } from "../src/main/settings/appSettingsDefaults";
import {
  withApprovedImageRedactions,
  imageFingerprint,
} from "../src/main/imageRedactionContext";

vi.mock("electron", () => ({
  app: { getVersion: () => "fixture" },
  nativeImage: {
    createFromPath: (path: string) => {
      const png = PNG.sync.read(readFileSync(path));
      return new Raster(png.data, png.width, png.height);
    },
    createFromBitmap: (data: Buffer, size: { width: number; height: number }) =>
      new Raster(data, size.width, size.height),
    createFromBuffer: (bytes: Buffer) => {
      const png = PNG.sync.read(bytes);
      return new Raster(png.data, png.width, png.height);
    },
  },
}));
const dirs: string[] = [];
it.each(["normal", "sexual", "offline", "cancel"])(
  "isolates erasure refusals per block while preserving failures and cancellation (%s)",
  async (outcome) => {
    const directory = await mkdtemp(join(tmpdir(), "codex-erasure-isolation-"));
    dirs.push(directory);
    vi.stubEnv("MANGA_TRANSLATOR_LOG_PATH", join(directory, "app.log"));
    const imagePath = join(directory, "page.png");
    const source = new PNG({ width: 200, height: 200 });
    source.data.fill(255);
    for (const corner of [20, 140])
      for (let y = corner; y < corner + 20; y++)
        for (let x = corner; x < corner + 20; x++)
          source.data.fill(0, (y * 200 + x) * 4, (y * 200 + x) * 4 + 3);
    await writeFile(imagePath, PNG.sync.write(source));
    const page = {
      ...makePage(),
      imagePath,
      width: 200,
      height: 200,
      blocks: [
        {
          ...makeBlock(),
          id: "first",
          bbox: { x: 100, y: 100, w: 100, h: 100 },
        },
        {
          ...makeBlock(),
          id: "second",
          bbox: { x: 700, y: 700, w: 100, h: 100 },
        },
      ],
    };
    const controller = new AbortController();
    const turn = vi.fn<CodexAppServerClient["runEphemeralTurn"]>(
      async (request) => {
        if (turn.mock.calls.length === 1) {
          if (outcome === "cancel") {
            controller.abort();
            throw controller.signal.reason;
          }
          if (outcome === "sexual")
            throw new Error("HTTP 400 safety_violations=[sexual]");
          if (outcome === "offline") throw new Error("offline");
        }
        const images = request.input.filter((item) => item.type === "image");
        const crop = PNG.sync.read(
          Buffer.from(images[0].url.split(",")[1], "base64"),
        );
        const mask = PNG.sync.read(
          Buffer.from(images[1].url.split(",")[1], "base64"),
        );
        for (let i = 0; i < crop.width * crop.height; i++)
          if (mask.data[i * 4]) crop.data.fill(255, i * 4, i * 4 + 4);
        return {
          threadId: "t",
          turnId: "t",
          itemId: "i",
          text: JSON.stringify({
            result: PNG.sync.write(crop).toString("base64"),
          }),
        };
      },
    );
    try {
      const operation = eraseTranslatedPage(
        page,
        {
          signal: controller.signal,
          decode: async () => null,
        },
        { runEphemeralTurn: turn },
        directory,
      );
      if (outcome === "offline" || outcome === "cancel") {
        await expect(operation).rejects.toThrow(
          outcome === "offline" ? "offline" : /abort/i,
        );
        expect(turn).toHaveBeenCalledTimes(outcome === "offline" ? 2 : 1);
      } else {
        const result = await operation;
        expect(turn).toHaveBeenCalledTimes(2);
        expect(result.blocks[0].imageGenerationBlocked).toBe(
          outcome === "sexual" ? "sexual" : undefined,
        );
        expect(result.blocks[1].imageGenerationBlocked).toBeUndefined();
        if (!result.inpaintedImagePath)
          throw new Error("Missing completed background");
        const output = PNG.sync.read(await readFile(result.inpaintedImagePath));
        expect([
          ...output.data.subarray((25 * 200 + 25) * 4, (25 * 200 + 25) * 4 + 4),
        ]).toEqual(
          outcome === "sexual" ? [0, 0, 0, 255] : [255, 255, 255, 255],
        );
        expect([
          ...output.data.subarray(
            (145 * 200 + 145) * 4,
            (145 * 200 + 145) * 4 + 4,
          ),
        ]).toEqual([255, 255, 255, 255]);
      }
      expect(await readFile(imagePath)).toEqual(PNG.sync.write(source));
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
it.each(["complete", "cancel", "invalid"])(
  "uses original page context for a thin selection without changing its coordinates (%s)",
  async (outcome) => {
    const directory = await mkdtemp(join(tmpdir(), "codex-context-"));
    dirs.push(directory);
    const full = new Raster(Buffer.alloc(300 * 300 * 4, 255), 300, 300),
      crop = { x: 20, y: 120, w: 260, h: 40 };
    const bitmap = Buffer.alloc(260 * 40 * 4, 255),
      mask = new Uint8Array(260 * 40),
      keep = new Uint8Array(mask.length);
    for (let y = 10; y < 30; y++)
      for (let x = 40; x < 220; x++) {
        mask[y * 260 + x] = 1;
        bitmap.fill(0, (y * 260 + x) * 4, (y * 260 + x) * 4 + 3);
      }
    keep[20 * 260 + 100] = 255;
    const original = Buffer.from(bitmap),
      sourcePath = join(directory, "page.png");
    await writeFile(sourcePath, full.toPNG());
    const controller = new AbortController();
    const turn = vi.fn<CodexAppServerClient["runEphemeralTurn"]>(
      async (request) => {
        if (outcome === "cancel") controller.abort();
        const images = request.input.filter((item) => item.type === "image");
        const source = PNG.sync.read(
          Buffer.from(images[0].url.split(",")[1], "base64"),
        );
        const permission = PNG.sync.read(
          Buffer.from(images[1].url.split(",")[1], "base64"),
        );
        const prompt = request.input.find((item) => item.type === "text");
        expect(prompt?.text).toContain(
          '"bounds":{"x":60,"y":101,"w":180,"h":20}',
        );
        expect(prompt?.text).toContain("small linked text");
        expect(prompt?.text).toContain("filled surface");
        expect(prompt?.text).not.toContain("off-crop text");
        expect(images).toHaveLength(2);
        expect(source.height).toBeGreaterThan(crop.h);
        for (let p = 0; p < source.width * source.height; p++)
          if (permission.data[p * 4]) source.data.fill(255, p * 4, p * 4 + 4);
        return {
          threadId: "native",
          turnId: "native",
          itemId: "native",
          text: JSON.stringify({
            result: PNG.sync.write(source).toString("base64"),
          }),
        };
      },
    );
    const context = {
      sourcePage: {
        id: "p",
        name: "p",
        imagePath: sourcePath,
        dataUrl: "",
        width: 300,
        height: 300,
        blocks: [],
        analysisStatus: "idle" as const,
        createdAt: "",
        updatedAt: "",
      },
      cropRect: outcome === "invalid" ? { ...crop, x: 80 } : crop,
    };
    const engine = createCodexInpaintingEngine(
      { runEphemeralTurn: turn },
      directory,
      controller.signal,
      async () => {},
      keep,
      context,
      [
        {
          sourceText: "small linked text",
          appearance: "fine strokes on a filled surface",
          bounds: { x: 40, y: 10, w: 180, h: 20 },
        },
        {
          sourceText: "off-crop text",
          bounds: { x: 900, y: 900, w: 10, h: 10 },
        },
      ],
    );
    const operation = engine.inpaint(
      bitmap,
      260,
      40,
      mask,
      [{ x: 0, y: 0, w: 260, h: 40 }],
      { codexMaskMode: "region", featherPx: 0, signal: controller.signal },
    );
    if (outcome === "complete") {
      await operation;
      expect(turn).toHaveBeenCalledOnce();
      expect(bitmap[(20 * 260 + 80) * 4]).toBe(255);
      expect(bitmap[(20 * 260 + 100) * 4]).toBe(0);
    } else {
      await expect(operation).rejects.toThrow();
      expect(bitmap.equals(original)).toBe(true);
      expect(turn).toHaveBeenCalledTimes(outcome === "cancel" ? 1 : 0);
    }
  },
);
it.each(["complete", "cancel", "failure"])(
  "handles a wide painted selection atomically (%s), with one call per planned tile",
  async (outcome) => {
    const directory = await mkdtemp(join(tmpdir(), "codex-wide-"));
    dirs.push(directory);
    const width = 987,
      height = 240;
    const bitmap = Buffer.alloc(width * height * 4, 255);
    const mask = new Uint8Array(width * height);
    for (let y = 80; y < 160; y++)
      for (let x = 20; x < 967; x++) {
        mask[y * width + x] = 1;
        bitmap.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3);
      }
    const before = Buffer.from(bitmap),
      controller = new AbortController();
    let calls = 0;
    const turn: CodexAppServerClient["runEphemeralTurn"] = async (request) => {
      calls++;
      if (calls === 2 && outcome === "failure")
        throw new Error("provider failed");
      if (calls === 1 && outcome === "cancel") controller.abort();
      const images = request.input.filter((item) => item.type === "image");
      const crop = PNG.sync.read(
        Buffer.from(images[0].url.split(",")[1], "base64"),
      );
      const permission = PNG.sync.read(
        Buffer.from(images[1].url.split(",")[1], "base64"),
      );
      expect(
        Math.max(crop.width, crop.height) / Math.min(crop.width, crop.height),
      ).toBeLessThanOrEqual(3);
      for (let at = 0; at < crop.width * crop.height; at++)
        if (permission.data[at * 4]) crop.data.fill(255, at * 4, at * 4 + 4);
      return {
        threadId: "fixture",
        turnId: String(calls),
        itemId: String(calls),
        text: JSON.stringify({
          result: PNG.sync.write(crop).toString("base64"),
        }),
      };
    };
    const engine = createCodexInpaintingEngine(
      { runEphemeralTurn: turn },
      directory,
      controller.signal,
      async () => {},
    );
    const work = engine.inpaint(
      bitmap,
      width,
      height,
      mask,
      [{ x: 20, y: 80, w: 947, h: 80 }],
      { featherPx: 0 },
    );
    if (outcome === "complete") {
      await work;
      expect(calls).toBe(4);
      expect(bitmap.every((value) => value === 255)).toBe(true);
      expect(
        (await readdir(directory)).filter((name) =>
          name.startsWith("permission-"),
        ),
      ).toHaveLength(4);
    } else {
      await expect(work).rejects.toThrow();
      expect(bitmap.equals(before)).toBe(true);
      expect(calls).toBe(outcome === "cancel" ? 1 : 2);
    }
  },
  // Four real PNG tiles and alignment/composition run under V8 coverage.
  // Preserve full-size fixtures and every byte check on slower CI runners.
  45_000,
);
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});

it.each([
  ["gpt-6-astra", undefined],
  ["gpt-6-astra", "max"],
  ["gpt-6-sol", "low"],
  ["gpt-6-luna", "max"],
  ["gpt-5.6-sol", "low"],
  ["gpt-5.6-terra", "high"],
  ["gpt-5.6-luna", "max"],
  ["gpt-5.5", "low"],
] as const)(
  "enforces image model %s and independent effort %s",
  async (imageModel, imageEffort) => {
    const fixture = await setup();
    const dispose = vi.fn(async () => {});
    // App Server is the external image-generation boundary; raster composition remains real.
    const connection: Pick<
      CodexAppServerClient,
      "readAccount" | "listModels" | "runEphemeralTurn" | "dispose"
    > = {
      readAccount: async () => ({
        account: { type: "chatgpt", email: null, planType: "plus" },
        requiresOpenaiAuth: true,
      }),
      listModels: async () => [
        {
          id: imageModel,
          displayName: "GPT-6-Astra",
          hidden: false,
          isDefault: true,
          defaultReasoningEffort: "low",
          supportedReasoningEfforts: ["low", "high", "max"],
        },
      ],
      runEphemeralTurn: fixture.turn,
      dispose,
    };
    const start = vi
      .spyOn(CodexAppServerClient, "start")
      .mockResolvedValue(connection as CodexAppServerClient);
    const settings = resolveDefaultAppSettings({});
    settings.codex = {
      ...settings.codex,
      model: "gpt-6-astra",
      reasoningEffort: "high",
      imageModel,
      imageReasoningEffort: imageEffort,
      imageGenerationModel: "auto",
    };
    const signal = new AbortController().signal;
    const acquisition = acquireCodexInpaintingEngine(
      { dataRoot: fixture.directory } as AppPaths,
      settings,
      signal,
    );
    if (imageModel === "gpt-5.5") {
      await expect(acquisition).rejects.toThrow(
        "선택한 Codex 이미지 작업 모델을 지원하지 않습니다.",
      );
      expect(fixture.turn).not.toHaveBeenCalled();
      expect(dispose).toHaveBeenCalledOnce();
      return;
    }
    const lease = await acquisition;
    await lease.engine.inpaint(
      fixture.bitmap,
      192,
      160,
      fixture.mask,
      [fixture.window],
      { featherPx: 8 },
    );
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ capability: "image-generation", signal }),
    );
    expect(fixture.turn).toHaveBeenCalledWith(
      expect.objectContaining({
        model: imageModel,
        effort: imageEffort ?? "low",
      }),
    );
    expect(fixture.bitmap[(75 * 192 + 85) * 4]).toBe(255);
    await lease.release();
    expect(dispose).toHaveBeenCalledOnce();
  },
);

it("generates one expanded crop and preserves pixels beyond the owned core and feather", async () => {
  const fixture = await setup();
  await fixture.engine.inpaint(
    fixture.bitmap,
    192,
    160,
    fixture.mask,
    [fixture.window],
    { featherPx: 8 },
  );
  expect(fixture.turn).toHaveBeenCalledOnce();
  await expectRepairInputs(fixture.directory, fixture.turn.mock.calls[0][0]);
  expect(fixture.bitmap[(75 * 192 + 85) * 4]).toBe(255);
  for (let y = 0; y < 160; y++)
    for (let x = 0; x < 192; x++) {
      if (x >= 67 && x < 108 && y >= 52 && y < 98) continue;
      const offset = (y * 192 + x) * 4;
      expect(fixture.bitmap.subarray(offset, offset + 4)).toEqual(
        fixture.before.subarray(offset, offset + 4),
      );
    }
});

it("keeps a protected mask hole intact and never retries an invalid generated result", async () => {
  const fixture = await setup();
  const protectedAt = 75 * 192 + 85;
  const constraint = new Uint8Array(25 * 30).fill(1);
  constraint[(75 - 60) * 25 + 85 - 75] = 0;
  await fixture.engine.inpaint(
    fixture.bitmap,
    192,
    160,
    fixture.mask,
    [fixture.window],
    {
      featherPx: 0,
      compositeConstraints: [{ bounds: fixture.window, data: constraint }],
    },
  );
  expect(fixture.bitmap[protectedAt * 4]).toBe(fixture.before[protectedAt * 4]);
  fixture.turn.mockRejectedValue(new Error("image unavailable"));
  const beforeFailure = Buffer.from(fixture.bitmap);
  await expect(
    fixture.engine.inpaint(fixture.bitmap, 192, 160, fixture.mask, [
      fixture.window,
    ]),
  ).rejects.toThrow("image unavailable");
  expect(fixture.turn).toHaveBeenCalledTimes(2);
  expect(fixture.bitmap).toEqual(beforeFailure);
});

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "codex-inpaint-"));
  dirs.push(directory);
  const bitmap = Buffer.alloc(192 * 160 * 4, 255);
  const mask = new Uint8Array(192 * 160);
  const window = { x: 75, y: 60, w: 25, h: 30 };
  for (let y = 0; y < 160; y++)
    for (let x = 0; x < 192; x++) {
      const owned = x >= 75 && x < 100 && y >= 60 && y < 90;
      const value = owned ? 0 : x % 19 === 0 || y % 23 === 0 ? 96 : 255;
      bitmap.fill(value, (y * 192 + x) * 4, (y * 192 + x) * 4 + 3);
      if (owned) mask[y * 192 + x] = 1;
    }
  const turn = vi.fn<CodexAppServerClient["runEphemeralTurn"]>(
    async (request) => {
      const images = request.input.filter((item) => item.type === "image");
      const source = PNG.sync.read(
        Buffer.from(images[0].url.split(",")[1], "base64"),
      );
      const permission = PNG.sync.read(
        Buffer.from(images[1].url.split(",")[1], "base64"),
      );
      expect(source.width).toBe(121);
      expect(source.height).toBe(126);
      for (let i = 0; i < source.width * source.height; i++)
        if (permission.data[i * 4]) source.data.fill(255, i * 4, i * 4 + 4);
      return {
        threadId: "fixture",
        itemId: "fixture",
        turnId: "fixture",
        text: JSON.stringify({
          result: PNG.sync.write(source).toString("base64"),
        }),
      };
    },
  );
  return {
    directory,
    bitmap,
    mask,
    window,
    before: Buffer.from(bitmap),
    turn,
    engine: createCodexInpaintingEngine(
      { runEphemeralTurn: turn },
      directory,
      new AbortController().signal,
      async () => {},
    ),
  };
}

it("protects reviewed exclusions across owned windows and feathered pixels", async () => {
  const fixture = await setup();
  const protection = new Uint8Array(192 * 160);
  for (let y = 70; y < 80; y++)
    for (let x = 82; x < 90; x++) protection[y * 192 + x] = 255;
  const engine = createCodexInpaintingEngine(
    { runEphemeralTurn: fixture.turn },
    fixture.directory,
    new AbortController().signal,
    async () => {},
    protection,
  );
  await engine.inpaint(
    fixture.bitmap,
    192,
    160,
    fixture.mask,
    [fixture.window],
    {
      codexMaskMode: "region",
      featherPx: 8,
      windowMasks: [
        { bounds: fixture.window, data: new Uint8Array(25 * 30).fill(1) },
      ],
    },
  );
  expect(fixture.turn).toHaveBeenCalledOnce();
  expect(fixture.bitmap.equals(fixture.before)).toBe(false);
  for (let pixel = 0; pixel < protection.length; pixel++)
    if (protection[pixel])
      expect(fixture.bitmap.subarray(pixel * 4, pixel * 4 + 4)).toEqual(
        fixture.before.subarray(pixel * 4, pixel * 4 + 4),
      );
});

it.each(["paint", "region"] as const)(
  "redacts %s references while restoring hidden original pixels locally",
  async (mode) => {
    const fixture = await setup();
    const imagePath = join(fixture.directory, "source.png");
    const hiddenPixel = (40 * 192 + 40) * 4;
    fixture.bitmap.fill(42, hiddenPixel, hiddenPixel + 3);
    await writeFile(imagePath, new Raster(fixture.bitmap, 192, 160).toPNG());
    await withApprovedImageRedactions(
      [
        {
          id: "page",
          name: "source.png",
          imagePath,
          width: 192,
          height: 160,
          fingerprint: await imageFingerprint(imagePath),
          strokes: [{ shape: "square", size: 4, points: [{ x: 40, y: 40 }] }],
        },
      ],
      () =>
        fixture.engine.inpaint(
          fixture.bitmap,
          192,
          160,
          fixture.mask,
          [fixture.window],
          {
            sourceImagePath: imagePath,
            codexMaskMode: mode,
          },
        ),
    );
    expect(fixture.turn).toHaveBeenCalledOnce();
    const references = fixture.turn.mock.calls[0][0].input.filter(
      (item) => item.type === "image",
    );
    for (const index of mode === "paint" ? [0, 2] : [0]) {
      const png = PNG.sync.read(
        Buffer.from(references[index].url.split(",")[1], "base64"),
      );
      const offset = ((40 - 12) * png.width + 40 - 27) * 4;
      expect([...png.data.subarray(offset, offset + 4)]).toEqual([
        255, 255, 255, 255,
      ]);
    }
    expect(fixture.bitmap[hiddenPixel]).toBe(42);
    expect(fixture.bitmap[(75 * 192 + 85) * 4]).toBe(255);
  },
);

it("rejects a painted feather overlap with redaction before sending any image", async () => {
  const fixture = await setup();
  const imagePath = join(fixture.directory, "source.png");
  await writeFile(imagePath, new Raster(fixture.bitmap, 192, 160).toPNG());
  await expect(
    withApprovedImageRedactions(
      [
        {
          id: "page",
          name: "source.png",
          imagePath,
          width: 192,
          height: 160,
          fingerprint: await imageFingerprint(imagePath),
          strokes: [{ shape: "square", size: 2, points: [{ x: 70, y: 70 }] }],
        },
      ],
      () =>
        fixture.engine.inpaint(
          fixture.bitmap,
          192,
          160,
          fixture.mask,
          [fixture.window],
          {
            sourceImagePath: imagePath,
            featherPx: 8,
          },
        ),
    ),
  ).rejects.toThrow("가리기와 겹치는");
  expect(fixture.turn).not.toHaveBeenCalled();
  expect(fixture.bitmap.equals(fixture.before)).toBe(true);
});

it.each([
  {
    x: 50,
    y: 0,
    extraW: 100,
    extraH: 0,
    framing: "center-crop",
    mode: "paint",
  },
  {
    x: 0,
    y: 0,
    extraW: 100,
    extraH: 0,
    framing: "matched-crop",
    mode: "region",
  },
  {
    x: 100,
    y: 0,
    extraW: 100,
    extraH: 0,
    framing: "matched-crop",
    mode: "paint",
  },
  {
    x: 0,
    y: 0,
    extraW: 0,
    extraH: 120,
    framing: "matched-crop",
    mode: "paint",
  },
  {
    x: 0,
    y: 120,
    extraW: 0,
    extraH: 120,
    framing: "matched-crop",
    mode: "region",
  },
  {
    x: 0,
    y: 21,
    extraW: 0,
    extraH: 120,
    framing: "matched-crop",
    mode: "region",
  },
] as const)(
  "recovers $mode erasure with the image at ($x, $y) in one generation",
  async ({ x, y, extraW, extraH, framing, mode }) => {
    const fixture = await setup();
    const generate = fixture.turn.getMockImplementation();
    if (!generate) throw new Error("Missing generator");
    fixture.turn.mockImplementation(async (request) => {
      const response = await generate(request);
      const source = PNG.sync.read(
        Buffer.from(JSON.parse(response.text).result, "base64"),
      );
      const padded = new PNG({
        width: source.width + extraW,
        height: source.height + extraH,
      });
      padded.data.fill(64);
      PNG.bitblt(source, padded, 0, 0, source.width, source.height, x, y);
      return {
        ...response,
        text: JSON.stringify({
          result: PNG.sync.write(padded).toString("base64"),
        }),
      };
    });
    await fixture.engine.inpaint(
      fixture.bitmap,
      192,
      160,
      fixture.mask,
      [fixture.window],
      { codexMaskMode: mode },
    );
    const exact = await setup();
    await exact.engine.inpaint(
      exact.bitmap,
      192,
      160,
      exact.mask,
      [exact.window],
      { codexMaskMode: mode },
    );
    expect(exact.bitmap.equals(exact.before)).toBe(false);
    expect(fixture.bitmap).toEqual(exact.bitmap);
    expect(fixture.turn).toHaveBeenCalledTimes(1);
    const file = (await readdir(fixture.directory)).find((name) =>
      name.startsWith("splice-"),
    );
    if (!file) throw new Error("Missing splice record");
    const audit = JSON.parse(
      await readFile(join(fixture.directory, file), "utf8"),
    );
    expect(audit).toMatchObject({
      framing,
      cropBounds: { x, y, w: 121, h: 126 },
      registration: { accepted: true },
    });
  },
);

it.each([
  "duplicate",
  "no context",
  "transparent context",
  "wrong colors",
  "central match",
] as const)("offers no extra crop with %s", (reason) => {
  const width = 40,
    height = 28;
  const original = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    original.data[i * 4] = (i % width) * 6;
    original.data[i * 4 + 1] = Math.floor(i / width) * 8;
    original.data[i * 4 + 2] = (i % 13) * 15;
    original.data[i * 4 + 3] = 255;
  }
  const generated = new PNG({ width: width * 3, height });
  generated.data.fill(reason === "transparent context" ? 0 : 255);
  if (reason === "duplicate") {
    PNG.bitblt(original, generated, 0, 0, width, height, 0, 0);
    PNG.bitblt(original, generated, 0, 0, width, height, width * 2, 0);
  } else if (reason === "central match")
    PNG.bitblt(original, generated, 0, 0, width, height, width, 0);
  const permission = new Uint8Array(width * height).fill(
    Number(reason === "no context"),
  );
  const frames = prepareCodexRepairFrames(
    nativeImage.createFromBuffer(PNG.sync.write(generated)),
    nativeImage.createFromBuffer(PNG.sync.write(original)),
    permission,
  );
  expect([...frames.crops].map((crop) => crop.framing)).toEqual([
    "center-crop",
  ]);
});

it.each([1, 1.04])(
  "erases the selected ink at the reported 131×231 / 1208×1302 dimensions (width factor %s)",
  async (factor) => {
    const fixture = await setup();
    const {
      width,
      height,
      window,
      mask,
      artwork,
      ink,
      generated,
      contentWidth,
    } = reportedRepairImages(factor);
    fixture.turn.mockImplementationOnce(async (request) => {
      expect(request.imageGenerationSize).toBe("624x1104");
      return {
        threadId: "189",
        turnId: "189",
        itemId: "189",
        text: JSON.stringify({
          result: PNG.sync.write(generated).toString("base64"),
        }),
      };
    });
    const bitmap = Buffer.from(ink.data);
    await fixture.engine.inpaint(bitmap, width, height, mask, [window], {
      codexMaskMode: "region",
    });
    const at = (100 * width + 63) * 4;
    expect(Math.abs(bitmap[at] - artwork.data[at])).toBeLessThan(12);
    expect(fixture.turn).toHaveBeenCalledOnce();
    for (let i = 0; i < mask.length; i++)
      if (
        !mask[i] &&
        !bitmap
          .subarray(i * 4, i * 4 + 4)
          .equals(ink.data.subarray(i * 4, i * 4 + 4))
      )
        throw new Error(`Changed protected pixel ${i}`);
    const auditFile = (await readdir(fixture.directory)).find((name) =>
      name.startsWith("splice-"),
    );
    if (!auditFile) throw new Error("Missing splice record");
    expect(
      JSON.parse(await readFile(join(fixture.directory, auditFile), "utf8")),
    ).toMatchObject({
      framing: "matched-crop",
      cropBounds: { w: contentWidth, h: generated.height },
      registration: { accepted: true },
    });
  },
);

it("rejects an off-center crop with a recognizable picture but a redrawn splice boundary", async () => {
  const fixture = await setup();
  for (let y = 0; y < 160; y++)
    for (let x = 0; x < 192; x++) {
      const at = y * 192 + x;
      if (!fixture.mask[at]) {
        const tone = Math.round(
          155 + 48 * Math.sin(x / 7 + y / 13) + 37 * Math.cos(y / 8 - x / 11),
        );
        fixture.bitmap.fill(tone, at * 4, at * 4 + 3);
      }
    }
  const before = Buffer.from(fixture.bitmap);
  const generate = fixture.turn.getMockImplementation();
  if (!generate) throw new Error("Missing generator");
  fixture.turn.mockImplementationOnce(async (request) => {
    const response = await generate(request);
    const cleaned = PNG.sync.read(
      Buffer.from(JSON.parse(response.text).result, "base64"),
    );
    const wrong = new PNG({
      width: cleaned.width + 100,
      height: cleaned.height,
    });
    wrong.data.fill(255);
    // An invented dark bar crosses the splice into the selected lettering.
    for (let y = 34; y < 90; y++)
      for (let x = 38; x < 59; x++) {
        const at = (y * cleaned.width + x) * 4;
        cleaned.data.fill(12, at, at + 3);
      }
    PNG.bitblt(cleaned, wrong, 0, 0, cleaned.width, cleaned.height, 0, 0);
    return {
      ...response,
      text: JSON.stringify({
        result: PNG.sync.write(wrong).toString("base64"),
      }),
    };
  });
  await expect(
    fixture.engine.inpaint(
      fixture.bitmap,
      192,
      160,
      fixture.mask,
      [fixture.window],
      { featherPx: 0 },
    ),
  ).rejects.toThrow("원본 경계");
  expect(fixture.turn).toHaveBeenCalledOnce();
  expect(fixture.bitmap.equals(before)).toBe(true);
});

it.each(["partial", "all rejected", "provider failure"] as const)(
  "accounts for independent Codex blocks on the page (%s)",
  async (outcome) => {
    const fixture = await setup();
    const { width, height, source, blocks } = independentBlockImages();
    const sourceFile = join(fixture.directory, "three-blocks.png");
    const sourceBytes = PNG.sync.write(source);
    await writeFile(sourceFile, sourceBytes);
    let calls = 0;
    fixture.turn.mockImplementation(async (request) => {
      calls++;
      if (outcome === "provider failure" && calls === 3)
        throw new Error("service unavailable");
      const refs = request.input.filter((item) => item.type === "image");
      const decode = (url: string) =>
        PNG.sync.read(Buffer.from(url.split(",")[1], "base64"));
      let image: PNG = decode(refs[0].url);
      if (outcome === "all rejected" || calls === 3) {
        image = new PNG({ width: 89, height: 75 });
        for (let at = 0; at < image.data.length; at += 4)
          image.data[at + 3] = 255;
      } else {
        const mask = decode(refs[1].url);
        for (let at = 0; at < image.data.length; at += 4)
          if (mask.data[at]) image.data.fill(255, at, at + 4);
      }
      return {
        threadId: "page",
        turnId: String(calls),
        itemId: String(calls),
        text: JSON.stringify({
          result: PNG.sync.write(image).toString("base64"),
        }),
      };
    });
    const result = inpaintPatternPage(
      { ...makePage(), imagePath: sourceFile, width, height, blocks },
      { inpaintingEngine: fixture.engine },
    );
    if (outcome === "partial") {
      const { page, erasedBlockIds, incompleteBlockIds } = await result;
      expect(erasedBlockIds).toEqual(["0", "2"]);
      expect(incompleteBlockIds).toEqual(["1"]);
      if (!page.inpaintedImagePath) throw new Error("Missing partial image");
      const output = PNG.sync.read(await readFile(page.inpaintedImagePath));
      for (let y = 77; y < 104; y++)
        expect(
          output.data
            .subarray(y * width * 4, (y + 1) * width * 4)
            .equals(source.data.subarray(y * width * 4, (y + 1) * width * 4)),
        ).toBe(true);
      expect(calls).toBe(4);
    } else {
      await expect(result).rejects.toThrow(
        outcome === "all rejected" ? "원본 경계" : "service unavailable",
      );
      expect(calls).toBe(3);
    }
    expect((await readFile(sourceFile)).equals(sourceBytes)).toBe(true);
  },
  45_000,
);

it.each([false, true])(
  "validates geometry after resizing a different ImageGen aspect ratio (%s)",
  async (badContext) => {
    const exact = await setup();
    await exact.engine.inpaint(exact.bitmap, 192, 160, exact.mask, [
      exact.window,
    ]);
    const changed = await setup();
    const generate = changed.turn.getMockImplementation();
    if (!generate) throw new Error("Missing image boundary");
    changed.turn.mockImplementation(async (request) => {
      const response = await generate(request);
      const png = PNG.sync.read(
        Buffer.from(JSON.parse(response.text).result, "base64"),
      );
      if (badContext)
        for (let i = 0; i < png.data.length; i += 4)
          png.data.fill(12, i, i + 3);
      const resized = new Raster(png.data, png.width, png.height).resize({
        width: png.width * 2,
        height: png.height * 3,
      });
      return {
        ...response,
        text: JSON.stringify({ result: resized.toPNG().toString("base64") }),
      };
    });
    const operation = changed.engine.inpaint(
      changed.bitmap,
      192,
      160,
      changed.mask,
      [changed.window],
    );
    if (badContext) {
      await expect(operation).rejects.toThrow("원본 경계");
      expect(changed.bitmap).toEqual(changed.before);
      const rejectedFiles = await readdir(changed.directory);
      const firstSource = rejectedFiles.find((name) =>
        name.startsWith("source-"),
      );
      const diagnostic = rejectedFiles.find((name) =>
        name.startsWith("splice-"),
      );
      if (!firstSource || !diagnostic)
        throw new Error("Missing rejected input evidence");
      const sourceBytes = await readFile(join(changed.directory, firstSource));
      const audit = JSON.parse(
        await readFile(join(changed.directory, diagnostic), "utf8"),
      );
      expect(audit.registration.accepted).toBe(false);
      expect(audit.aspectMismatch).toBe(true);
      changed.turn.mockImplementation(generate);
      await changed.engine.inpaint(changed.bitmap, 192, 160, changed.mask, [
        changed.window,
      ]);
      expect(await readFile(join(changed.directory, firstSource))).toEqual(
        sourceBytes,
      );
      expect(
        (await readdir(changed.directory)).filter((name) =>
          name.startsWith("source-"),
        ),
      ).toHaveLength(2);
    } else {
      await operation;
      expect(changed.bitmap).toEqual(exact.bitmap);
      expect(changed.bitmap).not.toEqual(changed.before);
    }
  },
);

it.each([false, true, "partial-change"] as const)(
  "distinguishes unchanged output from mismatched framing (%s)",
  async (mismatched) => {
    const fixture = await setup();
    fixture.turn.mockImplementationOnce(async (request) => {
      const image = request.input.find((item) => item.type === "image");
      if (!image || image.type !== "image") throw Error("Missing source");
      const candidate = PNG.sync.read(
        Buffer.from(image.url.split(",")[1], "base64"),
      );
      if (mismatched)
        for (let i = 0; i < candidate.width * candidate.height; i++) {
          const value = ((i * 1103515245 + 12345) >>> 8) % 256;
          candidate.data.fill(value, i * 4, i * 4 + 3);
        }
      if (mismatched === "partial-change") {
        const maskImage = request.input.filter(
          (item) => item.type === "image",
        )[1];
        const permission = PNG.sync.read(
          Buffer.from(maskImage.url.split(",")[1], "base64"),
        );
        for (let at = 0; at < candidate.width * candidate.height; at++)
          candidate.data.fill(
            permission.data[at * 4] ? 255 : 128,
            at * 4,
            at * 4 + 3,
          );
      }
      return {
        threadId: "test",
        itemId: "test",
        turnId: "test",
        text: JSON.stringify({
          result: PNG.sync.write(candidate).toString("base64"),
        }),
      };
    });
    const operation = fixture.engine.inpaint(
      fixture.bitmap,
      192,
      160,
      fixture.mask,
      [fixture.window],
      { codexMaskMode: "region" },
    );
    if (mismatched) await expect(operation).rejects.toThrow("구도·경계");
    else await expect(operation).resolves.toBeUndefined();
    if (mismatched === "partial-change") {
      const file = (await readdir(fixture.directory)).find((name) =>
        name.startsWith("splice-"),
      );
      if (!file) throw Error("Missing splice diagnostics");
      const audit = JSON.parse(
        await readFile(join(fixture.directory, file), "utf8"),
      );
      expect(audit.changedPixels).toBeGreaterThan(0);
    }
    expect(fixture.turn).toHaveBeenCalledOnce();
    expect(fixture.bitmap.equals(fixture.before)).toBe(true);
  },
);

it.each([false, true])(
  "blocks unreviewed source pixels even after restoring approved file bytes (%s)",
  async (restored) => {
    const fixture = await setup();
    const imagePath = join(fixture.directory, "source.png");
    const original = new Raster(fixture.bitmap, 192, 160).toPNG();
    await writeFile(imagePath, original);
    const fingerprint = await imageFingerprint(imagePath);
    fixture.bitmap.fill(12, (45 * 192 + 45) * 4, (45 * 192 + 45) * 4 + 3);
    await writeFile(imagePath, new Raster(fixture.bitmap, 192, 160).toPNG());
    if (restored) await writeFile(imagePath, original);
    const changed = Buffer.from(fixture.bitmap);
    await expect(
      withApprovedImageRedactions(
        [
          {
            id: "page",
            name: "source.png",
            imagePath,
            width: 192,
            height: 160,
            fingerprint,
            strokes: [],
          },
        ],
        () =>
          fixture.engine.inpaint(
            fixture.bitmap,
            192,
            160,
            fixture.mask,
            [fixture.window],
            { sourceImagePath: imagePath },
          ),
      ),
    ).rejects.toThrow();
    expect(fixture.turn).not.toHaveBeenCalled();
    expect(fixture.bitmap).toEqual(changed);
  },
);
it("preserves derived image pixels while verifying their reviewed original", async () => {
  const fixture = await setup();
  const imagePath = join(fixture.directory, "source.png");
  await writeFile(imagePath, new Raster(fixture.bitmap, 192, 160).toPNG());
  const fingerprint = await imageFingerprint(imagePath);
  const at = (45 * 192 + 45) * 4;
  fixture.bitmap.fill(57, at, at + 3);
  const inputImagePath = join(fixture.directory, "already-inpainted.png");
  await writeFile(inputImagePath, new Raster(fixture.bitmap, 192, 160).toPNG());
  await withApprovedImageRedactions(
    [
      {
        id: "page",
        name: "source.png",
        imagePath,
        width: 192,
        height: 160,
        fingerprint,
        strokes: [],
      },
    ],
    () =>
      fixture.engine.inpaint(
        fixture.bitmap,
        192,
        160,
        fixture.mask,
        [fixture.window],
        { sourceImagePath: imagePath, inputImagePath },
      ),
  );
  expect(fixture.turn).toHaveBeenCalledOnce();
  expect(fixture.bitmap[at]).toBe(57);
  const reference = fixture.turn.mock.calls[0][0].input.find(
    (item) => item.type === "image",
  );
  if (!reference || reference.type !== "image")
    throw Error("Missing reference");
  const png = PNG.sync.read(Buffer.from(reference.url.split(",")[1], "base64"));
  expect(png.data[((45 - 12) * png.width + 45 - 27) * 4]).toBe(57);
});
it("sends the captured bitmap when caller storage changes during asynchronous validation", async () => {
  const fixture = await setup();
  const imagePath = join(fixture.directory, "source.png");
  await writeFile(imagePath, new Raster(fixture.bitmap, 192, 160).toPNG());
  const fingerprint = await imageFingerprint(imagePath);
  const at = (45 * 192 + 45) * 4;
  await withApprovedImageRedactions(
    [
      {
        id: "page",
        name: "source.png",
        imagePath,
        width: 192,
        height: 160,
        fingerprint,
        strokes: [],
      },
    ],
    async () => {
      const operation = fixture.engine.inpaint(
        fixture.bitmap,
        192,
        160,
        fixture.mask,
        [fixture.window],
        { sourceImagePath: imagePath },
      );
      fixture.bitmap.fill(3, at, at + 3);
      await operation;
    },
  );
  const image = fixture.turn.mock.calls[0][0].input.find(
    (item) => item.type === "image",
  );
  if (!image || image.type !== "image") throw Error("Missing reference");
  const png = PNG.sync.read(Buffer.from(image.url.split(",")[1], "base64"));
  expect(png.data[((45 - 12) * png.width + 45 - 27) * 4]).toBe(
    fixture.before[at],
  );
});
