import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";
import type { IdeogramEdit } from "../src/main/application/ideogramEdit";
import { prepareIdeogramLetteringPreview } from "../src/main/pipeline/ideogramLettering";
import { createPageJobTargetSnapshot } from "../src/shared/pageRevision";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

function whiteLettering() {
  const size = { width: 256, height: 256 };
  const source = new PNG(size);
  source.data.fill(Buffer.from([0, 0, 0, 255]));
  const template = new PNG(size);
  for (let row = 64; row < 192; row++) {
    const start = (row * size.width + 96) * 4;
    source.data.fill(255, start, start + 64 * 4);
    template.data.fill(Buffer.from([0, 0, 0, 255]), start, start + 64 * 4);
  }
  const block = {
    ...makeBlock(),
    textRole: "sound" as const,
    translatedText: "탕",
    bboxSpace: "pixels" as const,
    bbox: { x: 0, y: 0, w: size.width, h: size.height },
  };
  const page = { ...makePage(), ...size, blocks: [block] };
  const close = vi.fn();
  const render = vi.fn(async () => ({
    text: block.translatedText,
    template: PNG.sync.read(PNG.sync.write(template)),
  }));
  const edit = vi.fn<(job: IdeogramEdit) => Promise<Buffer>>();
  const release = vi.fn(async () => {});
  const run = (id = block.id) =>
    prepareIdeogramLetteringPreview(
      page,
      {
        target: createPageJobTargetSnapshot("chapter", page),
        requestId: "preview",
        blockIds: [id],
        variant: "ideogram-4.6-q8",
        seed: 42,
      },
      new AbortController().signal,
      {
        dataRoot: "",
        openRenderer: async () => ({ render, close }),
        readCrops: async () => [Buffer.from(PNG.sync.write(source))],
        acquire: async () => ({ engine: { edit }, release }),
      },
    );
  return { run, render, close, edit, release, source };
}

it("inverts a white sound effect only for the model, then restores the ink on the transparent preview", async () => {
  const job = whiteLettering();
  const original = Buffer.from(job.source.data);
  job.edit.mockImplementation(async ({ refs }) => refs[1]);
  const [candidate] = await job.run();
  const reference = PNG.sync.read(job.edit.mock.calls[0][0].refs[1]);
  const center = (128 * reference.width + 128) * 4;
  expect(reference.data.subarray(0, 4)).toEqual(Buffer.alloc(4, 255));
  expect(reference.data.subarray(center, center + 4)).toEqual(
    Buffer.from([0, 0, 0, 255]),
  );
  if (!candidate.generated) throw new Error("Missing sound effect layer");
  const layer = PNG.sync.read(
    Buffer.from(candidate.generated.split(",")[1], "base64"),
  );
  expect(layer.data.subarray(0, 4)).toEqual(Buffer.alloc(4));
  expect(layer.data.subarray(center, center + 4)).toEqual(Buffer.alloc(4, 255));
  expect(job.source.data.equals(original)).toBe(true);
  expect(job.close).toHaveBeenCalledOnce();
  expect(job.release).toHaveBeenCalledOnce();
});

it("preserves the guide when model output contains only paper", async () => {
  const job = whiteLettering();
  const blank = new PNG({ width: 256, height: 256 });
  blank.data.fill(255);
  job.edit.mockResolvedValue(PNG.sync.write(blank));
  const [candidate] = await job.run();
  expect(candidate.guide).toMatch(/^data:image\/png;base64,/u);
  expect(candidate.generated).toBeUndefined();
  expect(candidate.issue).toBe("coverage");
  expect(job.close).toHaveBeenCalledOnce();
  expect(job.release).toHaveBeenCalledOnce();
});

it("rejects a stale selection before a guide or model can be rendered", async () => {
  const job = whiteLettering();
  await expect(job.run("missing-block")).rejects.toThrow("선택한 블록");
  expect(job.render).not.toHaveBeenCalled();
  expect(job.edit).not.toHaveBeenCalled();
  expect(job.close).not.toHaveBeenCalled();
});
