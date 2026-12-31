import {
  width,
  bounds,
  word,
  base,
  screenedSound as fixture,
} from "./screenedSoundPaper.fixture";
import { expect, it } from "vitest";
import { makeFilledDetection } from "./koharuTypographyMask.fixture";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { screenedSoundBoundary } from "../src/main/inpainting/qwenSoundPen";
import { screenedSoundTexture } from "../src/main/inpainting/screenedSoundTexture";

type Options = Parameters<typeof buildPatternPageMask>[0];
it("uses the same measured pixels for the Qwen and Ideogram selections and keeps surrounding art intact", () => {
  const { o, block } = fixture();
  const source = Buffer.from(o.bitmap);
  const selected = buildPatternPageMask({ ...o, blockId: block.id });
  const grouped = buildPatternPageMask({
    ...o,
    blockIds: [block.id],
    measureQwenBrush: false,
    measureIdeogramOutline: true,
  });
  for (const ctx of [selected, grouped]) {
    expect(ctx.blocksErased).toBe(1);
    expect(ctx.inpaintWindows).toHaveLength(0);
    expect(ctx.measuredPaper).toHaveLength(1);
  }
  expect(selected.pageMask.every((v, i) => v === grouped.pageMask[i])).toBe(
    true,
  );
  const out = Buffer.from(o.bitmap);
  pasteMeasuredPaper(selected, out, width);
  const at = (x: number, y: number) => out[4 * (y * width + x)];
  expect(at(52, 48)).toBe(255);
  expect(at(48, 48)).toBe(base(48, 48));
  expect(at(49, 48)).toBe(base(49, 48));
  expect(at(52, 172)).toBe(255);
  expect(at(52, 156)).toBe(255);
  expect(o.bitmap.equals(source)).toBe(true);
  let changed = 0,
    unowned = 0;
  for (let i = 0; i < selected.pageMask.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    const inside =
      x >= word.x && x < word.x + word.w && y >= word.y && y < word.y + word.h;
    if (selected.pageMask[i] && !inside) unowned++;
    if (out[4 * i] === source[4 * i]) continue;
    if (!selected.pageMask[i]) unowned++;
    changed++;
  }
  expect(changed).toBeGreaterThan(1000);
  expect(unowned).toBe(0);
});

it("leaves manual, shared, constrained and already detected lettering to its owner", () => {
  const { read, o, block, segmentation } = fixture();
  const id = block.id;
  const constraint = {
    bounds: word,
    data: new Uint8Array(word.w * word.h).fill(1),
  };
  const changes: Partial<Options>[] = [
    { measureQwenBrush: false },
    { mode: "glyph" },
    { mode: "codex-region" },
    { conditionOnTypography: false },
    { excludedBlockIds: [id] },
    { sharedInpaintGroupIdsByBlock: { [id]: ["shared"] } },
    { bubbleLayoutConstraintBlockIds: [id] },
    { sourceEraseConstraintsByBlock: { [id]: constraint } },
    { typographySegmentation: undefined },
    { typographySegmentation: { ...segmentation, imageHeight: 33 } },
    {
      typographySegmentation: {
        ...segmentation,
        contextualText: new Map([[id, constraint]]),
      },
    },
    {
      typographySegmentation: {
        ...segmentation,
        detections: [makeFilledDetection("text", 0, [44, 36, 72, 54])],
      },
    },
    {
      typographySegmentation: {
        ...segmentation,
        detections: [makeFilledDetection("onomatopoeia", 1, [76, 36, 192, 72])],
      },
    },
  ];
  for (const patch of changes) expect(read(patch)).toBeUndefined();
  o.page.blocks.push({ ...block, id: "other", textRole: "ordinary" });
  expect(
    buildPatternPageMask({ ...o, blockId: id }).measuredPaper,
  ).toBeUndefined();
  block.textRole = "ordinary";
  expect(read()).toBeUndefined();
  block.textRole = "sound";
  block.inpaintExcluded = true;
  expect(read()).toBeUndefined();
  block.inpaintExcluded = false;
  block.bubbleLayout = {
    version: 1,
    direction: "horizontal",
    origin: "manual",
    confidence: 1,
    insetRatio: 0,
    regions: [
      { spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }] },
    ],
  };
  expect(read()).toBeUndefined();
});

it("measures rotated faces and adjusts the outer boundary to different pen widths", () => {
  expect(fixture({ angles: 0.32 }).read()).toBeDefined();
  let previous = 0;
  for (const ring of [2, 3, 4, 6]) {
    const { gray, read } = fixture({ ring });
    const f = screenedSoundBoundary(gray, bounds, 14);
    expect(f).toBeDefined();
    expect(f?.radius).toBeGreaterThan(previous);
    previous = f?.radius ?? 0;
    expect(read()).toBeDefined();
  }
});

it("recovers a second density only from a matching footprint and two-sided line crossings", () => {
  const patch = fixture({ dense: true, copy: true }).read();
  expect(patch?.pixels[3 * (86 * bounds.w + 102)]).toBeLessThan(100);
  expect(fixture({ dense: true }).read()).toBeUndefined();
  const joined = fixture({ pen: true }).read();
  expect(joined?.pixels[3 * (48 * bounds.w + 52)]).toBeLessThan(60);
  expect(joined?.pixels[3 * (48 * bounds.w + 55)]).toBeGreaterThan(180);
  expect(fixture({ pen: true, one: true }).read()).toBeUndefined();
});

it("rejects a constant gray field, a fully occluded region and incompatible screens", () => {
  const f = screenedSoundBoundary(fixture().gray, bounds, 14);
  if (!f) throw new Error("Expected a measurable sound-effect contour");
  expect(screenedSoundTexture(f)).toBeDefined();
  const half = (bounds.w * bounds.h) / 2;
  const flat = f.gray.map((_, i) => (i < half ? 230 : 255));
  const hidden = f.ink.map((v, i) => (i % bounds.w < 112 ? 1 : v));
  const mixed = f.gray.map((v, i) =>
    i % bounds.w < 80 || i >= half ? v : ((i * 31) % 71) + 185,
  );
  expect(screenedSoundTexture({ ...f, gray: flat })).toBeUndefined();
  expect(screenedSoundTexture({ ...f, ink: hidden })).toBeUndefined();
  expect(screenedSoundTexture({ ...f, gray: mixed })).toBeUndefined();
});

it("rejects clipped lettering, ambiguous contours, markers, hatching and unsupported backgrounds", () => {
  for (const pattern of [
    { extra: true },
    { ghost: true },
    { clip: true },
    { irregular: true },
    { paint: true },
    { solid: true },
    { hatch: true },
    { plain: true },
    { noise: true },
  ]) {
    expect(fixture(pattern).read()).toBeUndefined();
  }
  const { read, o } = fixture();
  o.bitmap[3] = 253;
  expect(read()).toBeUndefined();
  o.bitmap[3] = 255;
  o.bitmap[0] = 0;
  expect(read()).toBeUndefined();
});
