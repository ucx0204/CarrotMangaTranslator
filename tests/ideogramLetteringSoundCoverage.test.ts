import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";
import type { IdeogramEdit } from "../src/main/application/ideogramEdit";
import { prepareIdeogramLetteringPreview } from "../src/main/pipeline/ideogramLettering";
import { extractIdeogramLetteringLayer } from "../src/main/pipeline/ideogramLetteringLayer";
import {
  alignSoundPrint,
  rejectSoundLayer,
} from "../src/main/pipeline/ideogramLetteringSoundCoverage";
import { createPageJobTargetSnapshot } from "../src/shared/pageRevision";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

vi.mock("electron", () => ({
  app: { isPackaged: false },
  nativeImage: {
    createFromBuffer: () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 288, height: 288 }),
    }),
  },
}));

type Box = [left: number, top: number, right: number, bottom: number];
const body: Box[] = [
  [80, 25, 122, 38],
  [39, 51, 166, 68],
  [58, 88, 148, 103],
  [58, 103, 75, 151],
  [58, 151, 148, 166],
  [131, 103, 148, 151],
  [207, 34, 224, 168],
  [169, 102, 207, 116],
];
const final: Box[] = [
  [57, 190, 224, 204],
  [206, 203, 224, 264],
];
const korean = [...body, ...final];
const copied: Box[] = [
  [65, 24, 84, 90],
  [146, 49, 167, 127],
  [181, 51, 190, 80],
  [200, 51, 209, 80],
  [89, 132, 139, 146],
  [119, 145, 137, 179],
  [64, 191, 106, 206],
  [124, 199, 141, 253],
  [227, 26, 232, 262],
];

function pixels(boxes: Box[], chroma = false, transparent = false) {
  const image = new PNG({ width: 288, height: 288 });
  if (!transparent)
    image.data.fill(
      Buffer.from(chroma ? [0, 255, 0, 255] : [255, 255, 255, 255]),
    );
  const ink = chroma ? [255, 255, 255, 255] : [10, 10, 10, 255];
  for (const [x0, y0, x1, y1] of boxes)
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++)
        image.data.set(ink, (y * image.width + x) * 4);
  return image;
}

it.each([false, true])(
  "compares both directions, preserving small brush changes on a keyed matte=%s",
  (chroma) => {
    const guide = pixels(korean, chroma);
    const before = Buffer.from(guide.data);
    const check = (boxes: Box[]) => {
      const layer = pixels(boxes, chroma, true);
      const snapshot = Buffer.from(layer.data);
      const reject = rejectSoundLayer(guide, { layer }, chroma, false);
      expect(layer.data.equals(snapshot)).toBe(true);
      return reject;
    };
    expect(check(korean)).toBe(false);
    expect(
      check(korean.map(([a, b, c, d]) => [a - 3, b - 3, c + 3, d + 3])),
    ).toBe(false);
    expect(check([...korean, [262, 155, 265, 158]])).toBe(false);
    expect(check(copied)).toBe(true);
    expect(check(body)).toBe(true);
    expect(check([...korean, [252, 31, 266, 99]])).toBe(true);
    expect(guide.data.equals(before)).toBe(true);
  },
);

it("catches a hook replacing the final consonant even when most of the syllable matches", () => {
  const guide = pixels(korean);
  const hook = pixels([
    ...body,
    final[0],
    [197, 203, 217, 222],
    [177, 220, 208, 235],
    [150, 232, 188, 248],
  ]);
  const cutout = extractIdeogramLetteringLayer(
    hook,
    { chroma: false, invert: false },
    guide,
  );
  expect(cutout.mismatch).toBeUndefined();
  expect(rejectSoundLayer(guide, cutout, false, false)).toBe(true);
});

it("distinguishes a shortened and hooked ending from an isolated difference in brush length", () => {
  const guide = pixels(korean);
  const shortened: Box[] = [...body, [102, 190, 224, 204], final[1]];
  const check = (boxes: Box[]) =>
    rejectSoundLayer(
      guide,
      { layer: pixels(boxes, false, true) },
      false,
      false,
    );
  expect(check(shortened)).toBe(false);
  expect(check([...shortened, [187, 223, 201, 243]])).toBe(true);
});

it("preserves extraction errors and refuses hollow and already mismatched drawings", () => {
  const guide = pixels(korean);
  const layer = pixels(korean, false, true);
  expect(rejectSoundLayer(guide, {}, false, false)).toBe(false);
  expect(rejectSoundLayer(guide, { layer }, false, true)).toBe(true);
  expect(rejectSoundLayer(guide, { layer, mismatch: true }, false, false)).toBe(
    true,
  );
});

function job(reviewed = true, translatedText = "쾅", original = copied) {
  const block = {
    ...makeBlock(),
    bbox: { x: 0, y: 0, w: 288, h: 288 },
    bboxSpace: "pixels" as const,
    sourceText: "バタン",
    translatedText,
    textRole: "sound" as const,
    fontFamily: "nanum-gothic",
    fontWeight: 400,
  };
  const page = { ...makePage(), blocks: [block] };
  const input = {
    requestId: "reviewed",
    target: createPageJobTargetSnapshot("chapter", page),
    blockIds: [block.id],
    variant: "ideogram-4.6-q4" as const,
    seed: 2147483647,
  };
  const controller = new AbortController();
  const edit = vi.fn<(request: IdeogramEdit) => Promise<Buffer>>();
  const release = vi.fn(async () => {});
  const acquire = vi.fn(async () => ({ engine: { edit }, release }));
  const onCandidate = vi.fn(async () => {});
  const source = PNG.sync.write(pixels(original));
  const run = () =>
    prepareIdeogramLetteringPreview(page, input, controller.signal, {
      dataRoot: "",
      readCrops: async () => [Buffer.from(source)],
      reviewedReading: reviewed ? { regions: [], summary: "" } : undefined,
      openRenderer: async () => ({
        render: async () => ({
          template: PNG.sync.read(PNG.sync.write(pixels(korean, false, true))),
          text: translatedText,
        }),
        close: vi.fn(),
      }),
      acquire,
      onCandidate,
    });
  return { edit, release, acquire, controller, source, run, onCandidate };
}

it("uses the Hangul style guide for the retry, never checkpoints the copied source, and reuses one lease", async () => {
  const f = job();
  f.edit
    .mockResolvedValueOnce(f.source)
    .mockImplementationOnce(async ({ refs }) => refs[0]);
  const [item] = await f.run();
  expect(f.edit.mock.calls.map(([request]) => request.seed)).toEqual([
    2147483647, 0,
  ]);
  const [[first], [second]] = f.edit.mock.calls;
  expect(first.refs[0].equals(first.refs[1])).toBe(false);
  expect(second.refs).toEqual([first.refs[0], first.refs[0]]);
  expect(item.generated).toBeDefined();
  expect(item.retrySeed).toBe(0);
  expect(item.hollow).toBeUndefined();
  expect(f.onCandidate).toHaveBeenCalledExactlyOnceWith(item);
  expect(f.acquire).toHaveBeenCalledOnce();
  expect(f.release).toHaveBeenCalledOnce();
});

it("withholds two copies without promoting the guide", async () => {
  const f = job();
  f.edit.mockResolvedValue(f.source);
  const [item] = await f.run();
  expect(f.edit).toHaveBeenCalledTimes(2);
  expect(item.guide).toBeDefined();
  expect(item.generated).toBeUndefined();
  expect(item.retrySeed).toBeUndefined();
  expect(item.issue).toBe("coverage");
  expect(f.onCandidate).toHaveBeenCalledExactlyOnceWith(item);
});

it("keeps an editor hollow warning out of automatic SFX checkpoints", async () => {
  const bars: Box[] = [];
  const rim: Box[] = [];
  for (let y = 24; y < 250; y += 48) {
    bars.push([30, y, 258, y + 33]);
    rim.push(
      [30, y, 258, y + 6],
      [30, y + 27, 258, y + 33],
      [30, y + 6, 36, y + 27],
      [252, y + 6, 258, y + 27],
    );
  }
  const reply = PNG.sync.write(pixels(rim));
  const preview = job(false, "쾅", bars);
  preview.edit.mockResolvedValue(reply);
  const [manual] = await preview.run();
  expect(manual.hollow).toBe(true);
  expect(manual.generated).toBeDefined();
  const automatic = job(true, "쾅", bars);
  automatic.edit.mockResolvedValue(reply);
  const [item] = await automatic.run();
  expect(automatic.edit).toHaveBeenCalledTimes(2);
  expect(item.issue).toBe("coverage");
  expect(item.generated).toBeUndefined();
  expect(automatic.onCandidate).toHaveBeenCalledExactlyOnceWith(item);
});

it("stops before checkpointing if the retry is cancelled", async () => {
  const f = job();
  f.edit
    .mockResolvedValueOnce(f.source)
    .mockImplementationOnce(async ({ refs }) => {
      f.controller.abort();
      return refs[0];
    });
  await expect(f.run()).rejects.toMatchObject({ name: "AbortError" });
  expect(f.onCandidate).not.toHaveBeenCalled();
  expect(f.release).toHaveBeenCalledOnce();
});

it.each([
  [false, "쾅"],
  [true, "BOOM"],
] as const)(
  "keeps existing preview and non-Hangul behavior for reviewed=%s text=%s",
  async (reviewed, text) => {
    const f = job(reviewed, text);
    f.edit.mockResolvedValue(f.source);
    const [item] = await f.run();
    expect(f.edit).toHaveBeenCalledOnce();
    expect(item.generated).toBeDefined();
  },
);

it.each([1, 2, 3])(
  "registers reflected lettering before the ordinary coverage check (axes %i)",
  (axes) => {
    const guide = pixels(korean);
    const boxes = korean.map(([x, y, r, b]): Box => [
      axes & 1 ? 288 - r : x,
      axes & 2 ? 288 - b : y,
      axes & 1 ? 288 - x : r,
      axes & 2 ? 288 - y : b,
    ]);
    const result = pixels(boxes);
    const snapshot = Buffer.from(result.data);
    expect(alignSoundPrint(guide, result).data.equals(guide.data)).toBe(true);
    expect(result.data.equals(snapshot)).toBe(true);
    expect(alignSoundPrint(guide, guide)).toBe(guide);
  },
);
it("leaves blank, unrelated and ambiguous model results for the normal rejection path", () => {
  const model = pixels([]);
  const guide = pixels(korean);
  expect(alignSoundPrint(guide, model)).toBe(model);
  const stray = pixels([[245, 16, 266, 41]]);
  expect(alignSoundPrint(guide, stray)).toBe(stray);
  const symmetric = pixels([
    [40, 20, 80, 85],
    [40, 203, 80, 268],
  ]);
  const opposite = pixels([
    [208, 20, 248, 85],
    [208, 203, 248, 268],
  ]);
  expect(alignSoundPrint(symmetric, opposite)).toBe(opposite);
});
