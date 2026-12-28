import * as templates from "../src/main/pipeline/ideogramLetteringTemplate";
import { PNG } from "pngjs";
import { beforeEach, expect, it, vi } from "vitest";
import type { IdeogramEdit } from "../src/main/application/ideogramEdit";
import * as raster from "../src/main/pipeline/ideogramLetteringRaster";
import { prepareIdeogramLetteringPreview } from "../src/main/pipeline/ideogramLettering";
import type { IdeogramLetteringRequest } from "../src/shared/ideogramLettering";
import { createPageJobTargetSnapshot } from "../src/shared/pageRevision";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

const adapter = {
  render: vi.fn(),
  close: vi.fn(),
  crops: vi.fn(),
};
vi.mock("electron", () => ({
  app: { isPackaged: false },
  nativeImage: {
    createFromBuffer: () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 288, height: 288 }),
    }),
  },
}));

function strokes(template = false, outline = false) {
  const p = new PNG({ width: 288, height: 288 });
  if (!template) p.data.fill(255);
  for (let y = 24; y < 264; y++) {
    const row = (y - 24) % 48;
    if (row > 32) continue;
    for (let x = 30; x < 258; x++) {
      if (outline && row >= 6 && row <= 26 && x >= 36 && x < 252) continue;
      p.data.set([6, 6, 6, 255], (y * 288 + x) * 4);
    }
  }
  return p;
}
const solid = PNG.sync.write(strokes()),
  hollow = PNG.sync.write(strokes(false, true));
beforeEach(() => {
  vi.clearAllMocks();
  adapter.crops.mockResolvedValue([solid]);
  adapter.render.mockResolvedValue({ text: "쿵", template: strokes(true) });
});
function createJob(
  overrides: Partial<IdeogramLetteringRequest> = {},
  soundText?: string,
) {
  const block = {
    ...makeBlock(),
    bbox: { x: 0, y: 0, w: 288, h: 288 },
    bboxSpace: "pixels" as const,
    fontFamily: "nanum-gothic",
    fontWeight: 400,
    ...(soundText ? { textRole: "sound" as const } : {}),
    translatedText: soundText ?? "쿵",
  };
  const page = {
    ...makePage(),
    blocks: [
      block,
      { ...block, id: "blank", translatedText: " " },
      { ...block, id: "blocked", imageGenerationBlocked: "sexual" as const },
    ],
  };
  const input: IdeogramLetteringRequest = {
    requestId: "test",
    target: createPageJobTargetSnapshot("test", page),
    variant: "ideogram-4.6-q8",
    blockIds: page.blocks.map((b) => b.id),
    seed: 42,
    ...overrides,
  };
  const edit = vi.fn<(e: IdeogramEdit) => Promise<Buffer>>();
  const release = vi.fn(async () => {});
  const acquire = vi.fn(async () => ({ engine: { edit }, release }));
  const onProgress = vi.fn();
  const controller = new AbortController();
  return {
    input,
    run: () =>
      prepareIdeogramLetteringPreview(page, input, controller.signal, {
        dataRoot: "",
        openRenderer: async () => adapter,
        readCrops: adapter.crops,
        acquire,
        onProgress,
      }),
    block,
    edit,
    release,
    acquire,
    onProgress,
    controller,
  };
}

it("uses the selected template font just for the guide, rejects empty and protected entries, and never opens a model", async () => {
  const job = createJob({ variant: "guide", guideStyle: "myeongjo-bold" });
  const [first, blank, blocked] = await job.run();
  expect(job.acquire).not.toHaveBeenCalled();
  expect(adapter.render.mock.calls[0][0]).toMatchObject({
    fontFamily: "nanum-myeongjo",
    fontWeight: 700,
  });
  expect(job.block).toMatchObject({
    fontFamily: "nanum-gothic",
    fontWeight: 400,
  });
  expect(first.guide).toBeDefined();
  expect(first.generated).toBeUndefined();
  expect(blank.issue).toBe("empty");
  expect(blocked.issue).toBe("blocked");
  expect(job.onProgress.mock.calls).toEqual([
    [0, 1],
    [1, 1],
  ]);
  expect(adapter.close).toHaveBeenCalledTimes(1);
});

it("retries an unsolicited outline once in the same lease and reports the seed actually selected", async () => {
  const job = createJob({ seed: 2147483647 });
  job.edit.mockResolvedValueOnce(hollow).mockResolvedValueOnce(solid);
  const [first] = await job.run();
  expect(job.edit.mock.calls.map(([q]) => q.seed)).toEqual([2147483647, 0]);
  expect(first.retrySeed).toBe(0);
  expect(first.hollow).toBeUndefined();
  expect(first.generated).toBeDefined();
  expect(job.acquire).toHaveBeenCalledTimes(1);
  expect(job.release).toHaveBeenCalledTimes(1);
});

it("retains the first model output and warning if the retry does not help", async () => {
  const job = createJob();
  job.edit.mockResolvedValue(hollow);
  const [first] = await job.run();
  expect(first.retrySeed).toBeUndefined();
  expect(first.hollow).toBe(true);
  expect(first.generated).toBeDefined();
  expect(first.generated).not.toBe(first.guide);
  expect(job.edit).toHaveBeenCalledTimes(2);
});

it("propagates abort during a retry and releases both sessions", async () => {
  const job = createJob();
  job.edit.mockResolvedValueOnce(hollow).mockImplementationOnce(async () => {
    job.controller.abort();
    return solid;
  });
  await expect(job.run()).rejects.toThrow();
  expect(adapter.close).toHaveBeenCalledTimes(1);
  expect(job.release).toHaveBeenCalledTimes(1);
});

it("keeps empty or protected batches out of the renderer", async () => {
  const job = createJob({ blockIds: ["blank", "blocked"] });
  expect((await job.run()).map((item) => item.issue)).toEqual([
    "empty",
    "blocked",
  ]);
  expect(adapter.crops).not.toHaveBeenCalled();
  expect(adapter.close).not.toHaveBeenCalled();
  expect(job.acquire).not.toHaveBeenCalled();
});

it("closes the batch after a failed guide and skips model acquisition", async () => {
  const job = createJob();
  adapter.render.mockRejectedValueOnce(new Error("missing font"));
  const [item] = await job.run();
  expect(item.issue).toBe("guide");
  expect(item.guide).toBeUndefined();
  expect(job.acquire).not.toHaveBeenCalled();
  expect(adapter.close).toHaveBeenCalledOnce();
});

it("retains the guide when the model returns a mismatched raster", async () => {
  const job = createJob();
  job.edit.mockResolvedValue(
    PNG.sync.write(new PNG({ width: 32, height: 32 })),
  );
  const [item] = await job.run();
  expect(item.issue).toBe("generation");
  expect(item.guide).toBeDefined();
  expect(item.generated).toBeUndefined();
  expect(job.release).toHaveBeenCalledOnce();
  expect(adapter.close).toHaveBeenCalledOnce();
});

it("releases a pending batch when the source read fails", async () => {
  const job = createJob();
  adapter.crops.mockRejectedValueOnce(new Error("unavailable source"));
  await expect(job.run()).rejects.toThrow("unavailable source");
  expect(adapter.close).toHaveBeenCalledOnce();
  expect(job.acquire).not.toHaveBeenCalled();
});

it("closes each batch's template window before opening the next one and retains one model lease", async () => {
  const job = createJob();
  const blocks = Array.from({ length: 9 }, (_, i) => ({
    ...job.block,
    id: "a" + i,
  }));
  const page = { ...makePage(), blocks };
  job.edit.mockResolvedValue(solid);
  const lifecycle: string[] = [];
  const request: IdeogramLetteringRequest = {
    requestId: "test",
    target: createPageJobTargetSnapshot("test", page),
    variant: "ideogram-4.6-q4",
    blockIds: blocks.map(({ id }) => id),
    seed: 42,
  };
  const results = await prepareIdeogramLetteringPreview(
    page,
    request,
    job.controller.signal,
    {
      dataRoot: "",
      openRenderer: async () => {
        lifecycle.push("open");
        return { render: adapter.render, close: () => lifecycle.push("close") };
      },
      readCrops: async (_page, batch) => {
        lifecycle.push("crops " + batch.length);
        return batch.map(() => Buffer.from(solid));
      },
      acquire: job.acquire,
    },
  );
  expect(lifecycle).toEqual([
    "open",
    "crops 8",
    "close",
    "open",
    "crops 1",
    "close",
  ]);
  expect(results).toHaveLength(9);
  expect(results.every((row) => row.guide && row.generated)).toBe(true);
  expect(job.acquire).toHaveBeenCalledOnce();
  expect(job.release).toHaveBeenCalledOnce();
});

function extraMark({ refs }: IdeogramEdit) {
  const copy = PNG.sync.read(refs[0]);
  for (let y = 48; y < 124; y++)
    for (let x = 4; x < 17; x++)
      copy.data.set([4, 4, 4, 255], 4 * (x + y * copy.width));
  return Promise.resolve(PNG.sync.write(copy));
}

it.each([
  [0, 1],
  [41, 42],
  [2147483647, 0],
])(
  "checks one retry for a detached mark without changing requested seed %i",
  async (seed, expected) => {
    const job = createJob({ seed });
    job.edit
      .mockImplementationOnce(extraMark)
      .mockImplementationOnce(async ({ refs }) => refs[0]);
    const [first] = await job.run();
    expect(job.input.seed).toBe(seed);
    expect(job.edit.mock.calls.map(([q]) => q.seed)).toEqual([seed, expected]);
    const [[a], [b]] = job.edit.mock.calls;
    expect(b.refs).toBe(a.refs);
    expect(b.prompt).toBe(a.prompt);
    expect(b.steps).toBe(6);
    expect(first.generated).toBeDefined();
    expect(first.retrySeed).toBe(expected);
    expect(first.hollow).toBeUndefined();
    expect(first.issue).toBeUndefined();
    expect(job.release).toHaveBeenCalledOnce();
  },
);

it("retains only the guide for two shape failures and allows a later request", async () => {
  const job = createJob();
  const old = structuredClone(job.block);
  job.edit.mockImplementation(extraMark);
  const [first] = await job.run();
  expect(first.issue).toBe("coverage");
  expect(first.generated).toBeUndefined();
  expect(first.guide).toBeDefined();
  expect(first.retrySeed).toBeUndefined();
  expect(job.block).toEqual(old);
  expect(job.edit).toHaveBeenCalledTimes(2);
  job.edit.mockImplementationOnce(async ({ refs }) => refs[0]);
  const [next] = await job.run();
  expect(next.generated).toBeDefined();
  expect(next.issue).toBeUndefined();
  expect(next.retrySeed).toBeUndefined();
  expect(job.edit).toHaveBeenCalledTimes(3);
});

it("preserves failure types when a shape retry cannot be used", async () => {
  const interrupted = createJob();
  interrupted.edit
    .mockImplementationOnce(extraMark)
    .mockRejectedValueOnce(new Error("worker failed"));
  const [bad] = await interrupted.run();
  expect(bad.issue).toBe("generation");
  expect(bad.generated).toBeUndefined();
  const other = createJob();
  const clipped = strokes();
  clipped.data.set([0, 0, 0, 255], 40 * 4);
  other.edit
    .mockImplementationOnce(extraMark)
    .mockResolvedValueOnce(PNG.sync.write(clipped));
  const [edge] = await other.run();
  expect(edge.issue).toBe("edge");
  expect(edge.generated).toBeUndefined();
});

it("does not expose an unverified second outline as an accepted retry", async () => {
  const job = createJob();
  job.edit.mockImplementationOnce(extraMark).mockResolvedValueOnce(hollow);
  const [first] = await job.run();
  expect(first.generated).toBeUndefined();
  expect(first.issue).toBe("generation");
  expect(first.guide).toBeDefined();
  expect(first.retrySeed).toBeUndefined();
});

it("does not replace a first hollow-stroke warning with a detached extra mark", async () => {
  const job = createJob();
  job.edit.mockResolvedValueOnce(hollow).mockImplementationOnce(extraMark);
  const [first] = await job.run();
  expect(first.hollow).toBe(true);
  expect(first.generated).toBeDefined();
  expect(first.retrySeed).toBeUndefined();
});

it("aborts a shape retry and closes its renderer and lease", async () => {
  const job = createJob();
  job.edit
    .mockImplementationOnce(extraMark)
    .mockImplementationOnce(async () => {
      job.controller.abort();
      return solid;
    });
  await expect(job.run()).rejects.toThrow();
  expect(job.edit).toHaveBeenCalledTimes(2);
  expect(job.release).toHaveBeenCalledOnce();
  expect(adapter.close).toHaveBeenCalledOnce();
});

it("drops retry metadata if the selected layer exceeds the shared preview budget", async () => {
  const job = createJob();
  job.edit
    .mockImplementationOnce(extraMark)
    .mockImplementationOnce(async ({ refs }) => refs[0]);
  const url = vi
    .spyOn(raster, "letteringLayerUrl")
    .mockReturnValueOnce("guide")
    .mockReturnValueOnce("x".repeat(32 * 1024 * 1024));
  try {
    const [first] = await job.run();
    expect(job.edit).toHaveBeenCalledTimes(2);
    expect(url).toHaveBeenCalledTimes(2);
    expect(first.issue).toBe("storage");
    expect(first.guide).toBeUndefined();
    expect(first.generated).toBeUndefined();
    expect(first.retrySeed).toBeUndefined();
    expect(first.hollow).toBeUndefined();
  } finally {
    url.mockRestore();
  }
});

it("keeps the punctuation guide and avoids a second draw after a mismatch", async () => {
  const text = "…";
  const job = createJob({}, text);
  const template = new PNG({ width: 288, height: 288 });
  for (const left of [52, 126, 200])
    for (let y = 128; y < 164; y++)
      for (let x = left; x < left + 36; x++)
        template.data[4 * (y * 288 + x) + 3] = 255;
  adapter.render.mockResolvedValue({ text, template });
  job.edit
    .mockResolvedValueOnce(solid)
    .mockImplementationOnce(async ({ refs }) => refs[0]);
  const [first] = await job.run();
  expect(first.guide).toBeDefined();
  expect(first.generated).toBeUndefined();
  expect(first.retrySeed).toBeUndefined();
  expect(first.issue).toBe("coverage");
  expect(job.edit).toHaveBeenCalledOnce();
  expect(job.release).toHaveBeenCalledOnce();
  const [second] = await job.run();
  expect(second.guide).toBe(first.guide);
  expect(second.generated).toBeDefined();
  expect(second.issue).toBeUndefined();
  expect(job.edit).toHaveBeenCalledTimes(2);
});

it.each([
  ["？！", 1, false],
  ["！", 1, false],
  ["？", 1, false],
  ["SFX?!", 1, true],
  ["１２３！", 1, true],
  ["쿵!", 2, true],
] as const)(
  "keeps the existing draw and retry rules for %s",
  async (text, calls, accepted) => {
    const job = createJob({}, text);
    adapter.render.mockResolvedValue({ text, template: strokes(true) });
    job.edit
      .mockImplementationOnce(extraMark)
      .mockImplementationOnce(async ({ refs }) => refs[0]);
    const [first] = await job.run();
    expect(first.guide).toBeDefined();
    expect(Boolean(first.generated)).toBe(accepted);
    expect(first.issue).toBe(accepted ? undefined : "coverage");
    expect(first.retrySeed).toBe(calls === 2 ? 43 : undefined);
    expect(job.edit).toHaveBeenCalledTimes(calls);
  },
);

it("propagates an adapter cancellation without converting it to an ordinary guide or model error", async () => {
  const abort = Object.assign(new Error("cancel"), { name: "AbortError" });
  const a = createJob({}, "…");
  adapter.render.mockRejectedValueOnce(abort);
  await expect(a.run()).rejects.toBe(abort);
  expect(a.acquire).not.toHaveBeenCalled();
  const b = createJob({}, "…");
  b.edit.mockRejectedValueOnce(abort);
  await expect(b.run()).rejects.toBe(abort);
  expect(b.release).toHaveBeenCalledOnce();
  expect(adapter.close).toHaveBeenCalledTimes(2);
});

it("uses the default crop and renderer boundaries and leaves an over-budget title batch closed", async () => {
  const job = createJob({ variant: "guide" });
  const page = {
    ...makePage(),
    blocks: [job.block, { ...job.block, id: "next" }],
  };
  const request = {
    ...job.input,
    blockIds: page.blocks.map((b) => b.id),
    target: createPageJobTargetSnapshot("test", page),
  };
  const open = vi
    .spyOn(templates, "createLetteringTemplateRenderer")
    .mockResolvedValue(adapter);
  const crops = vi
    .spyOn(raster, "originalLetteringCrops")
    .mockResolvedValue([Buffer.from(solid), Buffer.from(solid)]);
  const url = vi
    .spyOn(raster, "letteringLayerUrl")
    .mockReturnValueOnce("x".repeat(32 * 1024 * 1024 + 1));
  try {
    const result = await prepareIdeogramLetteringPreview(
      page,
      request,
      job.controller.signal,
      { dataRoot: "", acquire: job.acquire, onProgress: job.onProgress },
    );
    expect(result.map((r) => r.issue)).toEqual(["storage", "storage"]);
    expect(job.onProgress).toHaveBeenLastCalledWith(2, 2);
    expect(adapter.render).toHaveBeenCalledOnce();
    expect(adapter.close).toHaveBeenCalledOnce();
    expect(job.acquire).not.toHaveBeenCalled();
  } finally {
    url.mockRestore();
    crops.mockRestore();
    open.mockRestore();
  }
});
