import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";
import { prepareIdeogramLetteringPreview } from "../src/main/pipeline/ideogramLettering";
import { createIdeogramLetteringGuide } from "../src/main/pipeline/ideogramLetteringGuide";
import {
  prepareLetteringPaint,
  finishLetteringLayer,
} from "../src/main/pipeline/ideogramLetteringPaint";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import { alpha } from "../src/main/pipeline/ideogramLetteringPixels";
import { visitLetteringCounters } from "../src/main/pipeline/ideogramLetteringStroke";
import { compactStrokes } from "../src/main/pipeline/ideogramLetteringBrushSpacing";
import { composeHangul } from "../src/main/pipeline/ideogramLetteringHangul";
import {
  penWorkspace,
  writeChecked,
} from "../src/main/pipeline/ideogramLetteringPenCheck";
import {
  contourLength,
  engraveInk,
  inspectEngraving,
} from "../src/main/pipeline/ideogramLetteringRelief";
import {
  applyFormatDefaultsToBlock,
  DEFAULT_BLOCK_FORMAT_DEFAULTS,
} from "../src/shared/blockFormat";
import { createPageJobTargetSnapshot } from "../src/shared/pageRevision";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

vi.mock("electron", async () => ({
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

const style = {
  tilt: -0.42,
  lean: -0.27,
  thickness: 12,
  taper: 0.81,
  bend: 0.72,
  rough: 0,
  dry: 0.68,
  round: 0.12,
  sharp: 0.91,
};
const box = { x: 68, y: 68, w: 124, h: 124 };
const side = 136;
const empty = () => ({ w: side, h: side, mask: new Uint8Array(side * side) });
function count(mask: Uint8Array, inverse: boolean) {
  const marked = Uint8Array.from(mask, (v) => Number(v >= 128 !== inverse));
  let n = 0;
  visitLetteringCounters(marked, side, (_, size) => {
    if (size > 11) n++;
  });
  return n;
}

it("builds center lines for every modern Hangul syllable without an installed font", () => {
  let total = 0;
  for (let i = 0; i < 19; i++) {
    const chars = Array.from({ length: 588 }, (_, n) =>
      String.fromCharCode(0xac00 + i * 588 + n),
    ).join("");
    const plans = composeHangul(chars, 13);
    for (const { strokes } of plans) {
      if (
        strokes.length >= 2 &&
        strokes.every(
          (s) =>
            s.thickness > 0 && s.xy.length >= 4 && s.xy.every(Number.isFinite),
        )
      )
        total++;
    }
  }
  expect(total).toBe(11172);
});

it("retains double onsets, mixed vowels, complex codas and both exclamation dots under steep shear", () => {
  const chars = "쓱꽝핫빵휙얽쨍뿔튕흙묘앉뒹펑봄탁애청꽃뚝쇳힣않찔!！";
  const components = [
    4, 5, 5, 4, 6, 4, 5, 4, 4, 6, 2, 4, 4, 3, 3, 3, 3, 4, 5, 4, 4, 7, 6, 4, 2,
    2,
  ];
  const holes = [
    0, 1, 1, 3, 1, 1, 1, 2, 1, 1, 1, 1, 1, 2, 2, 0, 1, 1, 0, 0, 0, 2, 2, 0, 0,
    0,
  ];
  const scratch = penWorkspace(side * side);
  for (const [i, g] of composeHangul(chars, 12.5).entries()) {
    const r = empty(),
      b = g.punctuation ? { ...box, w: 35 } : box;
    expect(writeChecked(r, b, g, style, 1, scratch), chars[i]).toBe(true);
    expect([count(r.mask, true), count(r.mask, false)], chars[i]).toEqual([
      components[i],
      holes[i],
    ]);
  }
});
it("declines collisions, clips and unresolvable counters before inference", () => {
  const r = empty(),
    scratch = penWorkspace(side * side);
  const [g] = composeHangul("꽃", 13);
  expect(writeChecked(r, { ...box, w: 6 }, g, style, 2, scratch)).toBe(false);
  expect(writeChecked(r, { ...box, x: 24 }, g, style, 2, scratch)).toBe(false);
  expect(writeChecked(r, box, { ...g, holes: 40 }, style, 2, scratch)).toBe(
    false,
  );
  r.mask.fill(0);
  expect(writeChecked(r, box, g, style, 2, scratch)).toBe(true);
  expect(writeChecked(r, box, g, style, 2, scratch)).toBe(false);
});

const auto = { text: "쾅쾅!!", vertical: false, brush: { auto: true } };
it("measures colored strokes and trailing marks while preserving source, template and run direction", () => {
  const { source, template } = sample("color");
  const before = Buffer.from(source.data),
    templateBefore = Buffer.from(template.data);
  const prepare = (layout: Parameters<typeof prepareLetteringPaint>[2]) =>
    prepareLetteringPaint(source, template, layout);
  const candidate = prepare(auto);
  expect(candidate?.paint.brush?.vertical).toBe(true);
  expect(candidate?.stats.ink).toEqual([[188, 40, 10]]);
  const fixed = prepare({ ...auto, brush: { auto: false, ink: 0xbc280a } });
  expect(fixed?.paint.brush?.vertical).toBe(false);
  expect(
    candidate?.guide.data.equals(fixed?.guide.data ?? Buffer.alloc(0)),
  ).toBe(false);
  expect(
    prepare({ ...auto, brush: { auto: false, ink: 0x2080c0 } })?.paint.brush,
  ).toBeUndefined();
  expect(
    prepare({ ...auto, text: "쾅쾅", vertical: true, brush: { auto: false } })
      ?.paint.brush?.vertical,
  ).toBe(true);
  expect(source.data.equals(before)).toBe(true);
  expect(template.data.equals(templateBefore)).toBe(true);
});
it("keeps the template route for flat type, mixed runs, line breaks, and unsupported marks", () => {
  const { source, template } = sample("flat", false);
  const square = prepareLetteringPaint(source, template, auto);
  expect(square?.paint).toBeDefined();
  expect(square?.paint.brush).toBeUndefined();
  const slanted = sample("dry", false);
  for (const text of [
    "톡…",
    "톡!!?",
    "쿵\\n쿵",
    "한글A",
    "펑펑펑펑펑펑펑펑펑",
  ]) {
    const plain = { text, vertical: false };
    const before = createIdeogramLetteringGuide(
      slanted.source,
      slanted.template,
      true,
      plain,
    );
    const after = createIdeogramLetteringGuide(
      slanted.source,
      slanted.template,
      true,
      { ...auto, text },
    );
    expect(after.paint?.brush).toBeUndefined();
    expect(after.guide.data.equals(before.guide.data)).toBe(true);
  }
});

it("requires independent support for both hollow strokes", () => {
  const { source } = sample("hollow", false);
  const palette = measureLetteringPalette(source, false);
  if (!palette) throw Error("Missing ink");
  const inspect = (samples: typeof palette.samples) =>
    inspectEngraving(
      source,
      { ...palette, samples },
      penWorkspace(source.width * source.height),
    );
  expect(inspect(palette.samples)?.kind).toBe("hollow");
  const left = palette.samples.filter((s) => s.x < source.width / 2);
  const right = palette.samples.filter((s) => s.x >= source.width / 2);
  expect(inspect([...left, ...right.slice(0, 12)])).toBeUndefined();
});

it.each(["hollow", "hatch"] as const)(
  "engraves only actual model ink for a measured %s reference",
  (kind) => {
    const { source, template } = sample(kind, false);
    const data = prepareLetteringPaint(source, template, {
      ...auto,
      text: "빵야",
    });
    if (!data?.paint.brush?.engraving) throw Error("Missing pen finish");
    const finish = data.paint.brush.engraving;
    expect(finish.kind).toBe(kind);
    const isolated = new PNG({ width: source.width, height: source.height });
    for (let y = 90; y < 190; y++)
      for (let x = 18; x < 90; x++)
        isolated.data[4 * (y * source.width + x) + 3] = 255;
    const mask = alpha(isolated);
    const restored = finishLetteringLayer(isolated, data.paint);
    expect(Buffer.from(alpha(isolated)).equals(mask)).toBe(true);
    // The generated patch is far to the left. The template has two glyphs.
    const output = alpha(restored);
    expect(output.some((v, i) => v > 0 && i % restored.width > 128)).toBe(
      false,
    );
    expect(output.some((v) => v > 0)).toBe(true);
    const plain = mask.slice();
    engraveInk(plain, source.width, finish);
    expect(plain.some((v, i) => v < mask[i])).toBe(true);
    expect(plain.some((v, i) => v > mask[i])).toBe(false);
    const unmeasured = mask.slice();
    engraveInk(unmeasured, source.width, { kind, period: finish.period });
    expect(Buffer.from(unmeasured).equals(plain)).toBe(true);
    // Simulate a model that already cut the same relief into a wide stroke.
    const second = plain.slice();
    const contour = contourLength(mask, source.width);
    expect(contourLength(second, source.width)).toBeGreaterThan(contour * 1.32);
    engraveInk(second, source.width, { ...finish, contour });
    expect(Buffer.from(second).equals(plain)).toBe(true);
  },
);

it("uses the free space under a short middle stroke only when the tail is detached", () => {
  const { source } = sample("dry", false);
  const p = measureLetteringPalette(source, false);
  if (!p) throw Error("Missing ink");
  const canvas = new PNG({ width: 640, height: 360 });
  canvas.data.fill(255);
  const first = { x: 150, y: 133, w: 156, h: 199 };
  const middle = { x: 380, y: 198, w: 184, h: 159 };
  const last = { x: 590, y: 287, w: 61, h: 76 };
  const run = [{ ...first }, { ...middle }, { ...last }];
  const scale = { x: 640 / p.frame.w, y: 360 / p.frame.h };
  compactStrokes(run, canvas, p, scale);
  expect(run[2].x).toBeLessThan(last.x - last.w);
  expect(run[2].x).toBeGreaterThan(run[1].x);
  expect(run[2].y - run[1].y).toBeGreaterThan((run[1].h + run[2].h) / 2);
  const level = [{ ...first }, { ...middle }, { ...last, y: 133 }];
  compactStrokes(level, canvas, p, scale);
  expect(level[2].x).toBeGreaterThan(last.x - last.w);
  const sparse = [{ ...first }, { ...last }];
  compactStrokes(sparse, canvas, p, scale);
  expect(sparse).toEqual([first, last]);
});

type Motif = "dry" | "color" | "hollow" | "hatch" | "flat";
function sourceCoordinates(
  x: number,
  y: number,
  width: number,
  height: number,
  vertical: boolean,
  motif: Motif,
) {
  const second = vertical ? y > height / 2 : x > width / 2;
  const dx = x - (vertical ? (second ? 194 : 100) : second ? 294 : 122);
  const dy = y - (vertical ? (second ? 297 : 119) : second ? 194 : 94);
  const u = dx + (motif === "flat" ? 0 : 0.19 * dy),
    v = dy + (motif === "flat" ? 0 : 0.36 * dx);
  const radius = Math.max(Math.abs(u) / 66, Math.abs(v) / 52);
  return { radius, v };
}
function sample(motif: Motif = "dry", vertical = true) {
  const [width, height] = vertical ? [288, 416] : [416, 288];
  const source = new PNG({ width, height }),
    template = new PNG({ width, height });
  source.data.fill(255);
  const ink =
    motif === "color"
      ? Buffer.from([188, 40, 10, 255])
      : Buffer.from([0, 0, 0, 255]);
  const black = Buffer.from([0, 0, 0, 255]);
  const tint = Buffer.from([125, 140, 165, 255]);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const k = (y * width + x) * 4;
      const { radius, v } = sourceCoordinates(
        x,
        y,
        width,
        height,
        vertical,
        motif,
      );
      if (radius > 1.13) {
        const n = (x * 7 + y * 13) % 105;
        source.data.set([52 + n, 85 + n, 41 + n, 255], k);
      }
      if (radius <= 1 && radius > 0.72) source.data.set(ink, k);
      if (radius <= 0.72 && motif === "hollow" && v > 0)
        source.data.set(tint, k);
      if (motif === "hatch" && radius < 0.75 && x % 7 < 2 && v > -8)
        source.data.set(ink, k);
      const center = Math.abs(
        x - (x < width / 2 ? width * 0.265 : width * 0.735),
      );
      const side = Math.max(center, Math.abs(y - height * 0.5));
      if (side <= 52 && side >= 31) template.data.set(black, k);
    }
  return { source, template };
}

it("keeps authored faces and directions intact through the real preview pipeline", async () => {
  const { source, template } = sample();
  const base = applyFormatDefaultsToBlock(
    {
      ...makeBlock(),
      translatedText: "쾅쾅!!",
      textRole: "sound",
      bboxSpace: "pixels",
      bbox: { x: 0, y: 0, w: source.width, h: source.height },
    },
    DEFAULT_BLOCK_FORMAT_DEFAULTS,
  );
  const overrides = [
    {},
    { layoutIntentSuppressed: true as const },
    { bold: true },
    { fontWeight: 500 },
    { italic: true },
    { fontFamily: "user-local-face" },
    { fontFamily: "nanum-myeongjo" },
    {
      outlineWidthScale: undefined,
      outlineWidthPx: 0,
      fontFamily: "black-han-sans",
      textColor: "#080808",
    },
    {
      outlineWidthScale: undefined,
      outlineWidthPx: 0,
      fontFamily: "user-local-face",
      textColor: "#080808",
    },
    {
      outlineWidthScale: undefined,
      outlineWidthPx: 0,
      fontFamily: "black-han-sans",
      textColor: "#ff8000",
    },
    { outlineWidthScale: undefined, outlineColor: "#880088" },
    { translatedText: "<b>쾅쾅!!</b>" },
  ];
  const page = {
    ...makePage(),
    width: source.width,
    height: source.height,
    blocks: overrides.map((o, i) => ({ ...base, ...o, id: String(i) })),
  };
  const request = {
    target: createPageJobTargetSnapshot("chapter", page),
    requestId: "pen-shapes",
    blockIds: page.blocks.map((b) => b.id),
    variant: "ideogram-4.6-q8" as const,
    seed: 42,
  };
  const input = Buffer.from(PNG.sync.write(source)),
    clean = PNG.sync.read(PNG.sync.write(template));
  const prompts: string[] = [];
  const options: Parameters<typeof prepareIdeogramLetteringPreview>[3] = {
    dataRoot: "",
    readCrops: async (_page, blocks) => blocks.map(() => input),
    openRenderer: async () => ({
      render: async () => ({ text: auto.text, template: clean }),
      close: vi.fn(),
    }),
    acquire: async () => ({
      engine: {
        edit: async ({ refs, prompt }) => {
          prompts.push(JSON.stringify(prompt));
          return refs[0];
        },
      },
      release: async () => {},
    }),
  };
  const signal = new AbortController().signal;
  const items = await prepareIdeogramLetteringPreview(
    page,
    { ...request, blockIds: request.blockIds.slice(0, 2) },
    signal,
    options,
  );
  items.push(
    ...(await prepareIdeogramLetteringPreview(
      page,
      { ...request, variant: "guide", blockIds: request.blockIds.slice(2) },
      signal,
      options,
    )),
  );
  expect(prompts).toHaveLength(2);
  expect(prompts[0]).toContain("top to bottom");
  expect(prompts.slice(1).every((p) => p.includes("left to right"))).toBe(true);
  const guides = items.map((i) => i.guide);
  expect(guides.every(Boolean)).toBe(true);
  expect(guides[0]).not.toBe(guides[1]);
  expect(guides[1]).toBe(guides[7]);
  expect(guides[1]).not.toBe(guides[2]);
  for (const i of [3, 4, 5, 6, 8, 9, 10, 11])
    expect(guides[i], String(i)).toBe(guides[2]);
  const [myeongjo] = await prepareIdeogramLetteringPreview(
    page,
    {
      ...request,
      variant: "guide",
      guideStyle: "myeongjo-bold",
      blockIds: ["0"],
    },
    signal,
    options,
  );
  expect(myeongjo.guide).toBe(guides[2]);
});
