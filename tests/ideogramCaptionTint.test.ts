import { mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { nativeImage } from "electron";
import { expect, it, vi } from "vitest";
import type { IdeogramEdit } from "../src/main/application/ideogramEdit";
import type { FluxWorkerRequest } from "../src/main/inpainting/fluxWorkerTypes";
import { withNativeCropStencil } from "../src/main/inpainting/fluxCropIO";
import { inpaintIdeogramCrop } from "../src/main/inpainting/ideogramCrop";
import { prepareIdeogramFrame } from "../src/main/inpainting/ideogramFrame";
import { retainedCaptionTint } from "../src/main/inpainting/ideogramCaptionTint";
vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

type Options = {
  hue?: number[];
  count?: number;
  uniform?: boolean;
  solid?: boolean;
};
function stock() {
  const width = 200,
    height = 264,
    at = (x: number, y: number) => y * width + x;
  const original = Buffer.alloc(width * height * 4, 255),
    owner = new Uint8Array(width * height),
    stencil = owner.slice();
  const put = (x: number, y: number, v: number[]) =>
    original.set(v, at(x, y) * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x >= 54 && x < 129 && y >= 19 && y < 240) owner[at(x, y)] = 1;
      if (x >= 68 && x < 116 && y >= 27 && y < 235) stencil[at(x, y)] = 255;
      if (x < 68 || x >= 116 || y < 27 || y >= 235)
        put(x, y, [58 + ((3 * y) % 100), 110 + ((8 * x) % 83), 148]);
    }
  }

  return { width, height, at, original, owner, stencil, put };
}
function title({
  hue = [176, 144, 16],
  count = 7,
  uniform,
  solid,
}: Options = {}) {
  const { width, height, at, original, owner, stencil, put } = stock();
  for (let row = 0; row < 8; row++) {
    const head = 30 + 25 * row;
    for (let j = 0; j < 18; j++)
      for (let i = 0; i < 16; i++) {
        if (i < 7 || j < 6 || j >= 14) put(99 + i, head + j, [9, 9, 9]);
        if (
          row < count &&
          (solid || i < (uniform ? 6 : 3 + row) || j < (uniform ? 4 : 3 + row))
        )
          put(70 + i, head + j, hue);
      }
  }
  const decorate = () => {
    // A registered accent, a small dot beyond the line, a nearby
    // unregistered decoration of the same colour and a second owner's ink.
    for (let y = 0; y < 3; y++)
      for (let x = 0; x < 3; x++) {
        put(75 + x, 35 + y, hue);
        put(86 + x, 223 + y, hue);
      }
    for (let y = 57; y < 78; y++)
      for (let x = 55; x < 65; x++) if (x < 60 || y < 62) put(x, y, hue);
    put(117, 41, hue);
    put(77, 30, [214, 191, 111]);
    put(117, 250, hue);
  };
  decorate();
  const first = Buffer.from(original);
  for (let y = 27; y < 235; y++)
    for (let x = 98; x < 116; x++)
      first.fill(255, 4 * at(x, y), 4 * at(x, y) + 3);
  const paper = Buffer.from(first);
  for (let y = 27; y < 205; y++)
    for (let x = 68; x < 90; x++)
      paper.fill(255, 4 * at(x, y), 4 * at(x, y) + 3);
  const source = nativeImage.createFromBitmap(original, { width, height });
  const crop = withNativeCropStencil(
    { source, original, width, height },
    stencil,
  );
  const request: FluxWorkerRequest = {
    input: "",
    mask: "",
    output: "",
    steps: 12,
    strength: 1,
    maxPixels: 786432,
    maskPadding: 8,
    illustratedTitle: "caption",
    compositeOwnership: owner,
  };
  const run = () => retainedCaptionTint(request, crop, first);
  return { crop, request, owner, first, paper, at, run };
}
it.each([
  [176, 144, 16],
  [16, 64, 208],
  [192, 16, 144],
])(
  "keeps dark print on the first prediction and targets copied spot colour %i %i %i",
  (a, b, c) => {
    const { crop, owner, first, paper, at, run } = title({ hue: [a, b, c] });
    const before = Buffer.from(crop.original),
      saved = Buffer.from(first),
      approved = owner.slice(),
      mask = crop.stencil.slice();
    const retry = run();
    expect(retry).toBeDefined();
    if (!retry) return;
    const px = (buf: Buffer, x: number, y: number) =>
      buf.readUInt32LE(4 * at(x, y));
    for (const [x, y] of [
      [71, 31],
      [76, 36],
      [72, 195],
    ])
      expect(px(retry.reference, x, y)).toBe(0xffffffff);
    for (const [x, y] of [
      [56, 69],
      [106, 30],
      [87, 223],
      [117, 41],
      [117, 250],
    ]) {
      expect(px(retry.reference, x, y)).toBe(px(before, x, y));
      paper.fill(18, 4 * at(x, y), 4 * at(x, y) + 3);
    }
    retry.apply(paper);
    for (const [x, y] of [
      [56, 69],
      [106, 30],
      [87, 223],
      [117, 41],
      [117, 250],
    ])
      expect(px(first, x, y)).toBe(px(saved, x, y));
    expect(px(first, 71, 31)).toBe(0xffffffff);
    expect(
      crop.original.equals(before) &&
        owner.every((v, i) => v === approved[i]) &&
        mask.every((v, i) => v === crop.stencil[i]),
    ).toBe(true);
  },
);
it.each(["copied", "black", "truncated"] as const)(
  "declines a %s follow-up and preserves the first approved result",
  (kind) => {
    const { first, run } = title(),
      saved = Buffer.from(first);
    const retry = run();
    expect(retry).toBeDefined();
    const next =
      kind === "copied"
        ? saved
        : kind === "black"
          ? Buffer.alloc(first.length)
          : saved.subarray(4);
    retry?.apply(next);
    expect(first.equals(saved)).toBe(true);
  },
);
it("distinguishes registered title lettering from a single logo, tiles and other solid decorations", () => {
  expect(title({ uniform: true }).run()).toBeUndefined();
  expect(title({ solid: true }).run()).toBeUndefined();
  expect(title({ count: 1 }).run()).toBeUndefined();
  expect(title({ hue: [160, 176, 166] }).run()).toBeUndefined();
});
type Scene = ReturnType<typeof title>;
const excluded: [string, (s: Scene) => void][] = [
  [
    "a speech bubble",
    (s) => {
      s.request.speechBubble = true;
    },
  ],
  [
    "a keyline",
    (s) => {
      s.request.ideogramPrint = "keyline";
    },
  ],
  [
    "a different print family",
    (s) => {
      s.request.illustratedTitle = "lettering";
    },
  ],
  [
    "a missing owner",
    (s) => {
      s.request.compositeOwnership = undefined;
    },
  ],
  [
    "a partial owner map",
    (s) => {
      s.request.compositeOwnership = s.owner.subarray(1);
    },
  ],
  [
    "a missing source",
    (s) => {
      s.crop.original = s.crop.original.subarray(4);
    },
  ],
  [
    "bad stencil dimensions",
    (s) => {
      s.crop.stencil = s.crop.stencil.subarray(1);
    },
  ],
  [
    "a missing detector",
    (s) => {
      s.crop.inkBounds = null;
    },
  ],
  [
    "an icon instead of a title",
    (s) => {
      s.crop.inkBounds = { x: 56, y: 48, w: 34, h: 86 };
    },
  ],
  [
    "no paper",
    (s) => {
      s.crop.stencil.forEach((_, i) => {
        if (s.crop.original[i * 4] === 255) s.crop.stencil[i] = 0;
      });
    },
  ],
  [
    "a transparent image",
    (s) => {
      s.crop.original[s.at(76, 96) * 4 + 3] = 20;
    },
  ],
  ["a blank paper prediction", (s) => s.paper.copy(s.first)],
  ["a copied dark plate", (s) => s.crop.original.copy(s.first)],
  [
    "unselected tinted art",
    (s) => {
      for (let y = 9; y < 236; y++)
        s.crop.stencil.fill(0, s.at(56, y), s.at(90, y));
    },
  ],
  [
    "no black lettering",
    (s) => {
      for (let y = 27; y < 235; y++)
        s.crop.stencil.fill(0, s.at(98, y), s.at(116, y));
    },
  ],
];
it.each(excluded)("skips the second pass for %s", (_, change) => {
  const s = title();
  change(s);
  expect(!!s.run()).toBe(false);
});
it.each(["retained", "already erased", "cancelled"] as const)(
  "uses the ordinary crop writer for a %s spot colour",
  async (kind) => {
    const { crop, request, first, paper, at } = title();
    const temp = await mkdtemp(join(tmpdir(), "caption-tint-"));
    request.output = join(temp, "result.png");
    const calls: IdeogramEdit[] = [];
    const ctl = new AbortController();
    const reference = (original: Buffer) =>
      prepareIdeogramFrame(
        {
          ...crop,
          original,
          source: nativeImage.createFromBitmap(original, crop),
        },
        request.maxPixels,
        false,
      ).refs[0];
    const original = crop.source.toPNG();
    const paint = inpaintIdeogramCrop(async (job) => {
      calls.push(job);
      if (calls.length === 1)
        return reference(kind === "already erased" ? paper : first);
      if (kind === "cancelled") ctl.abort();
      return reference(paper);
    }, crop);
    try {
      await writeFile(request.output, original);
      const job = paint(request, ctl.signal);
      if (kind === "cancelled")
        await expect(job).rejects.toMatchObject({ name: "AbortError" });
      else await job;
      expect(calls.length).toBe(kind === "already erased" ? 1 : 2);
      if (calls[1]) {
        expect(calls[1].width).toBe(calls[0].width);
        expect(calls[1].height).toBe(calls[0].height);
        expect(calls[1].refs).toHaveLength(1);
        expect(calls[1].refs[0].equals(calls[0].refs[0])).toBe(false);
      }
      const bytes = await readFile(request.output);
      if (kind === "cancelled") expect(bytes.equals(original)).toBe(true);
      else {
        const result = nativeImage.createFromBuffer(bytes).toBitmap();
        expect(result[4 * at(71, 36) + 2]).toBeGreaterThan(203);
        expect(result[4 * at(56, 66) + 2]).toBeLessThan(75);
      }
    } finally {
      await rm(request.output, { force: true });
      await rmdir(temp);
    }
  },
);
