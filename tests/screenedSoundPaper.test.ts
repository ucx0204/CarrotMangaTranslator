import { expect, it } from "vitest";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import { measureScreenedSound } from "../src/main/inpainting/screenedSoundPaper";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { screenedSoundBoundary } from "../src/main/inpainting/qwenSoundPen";
import { screenedSoundTexture } from "../src/main/inpainting/screenedSoundTexture";

type Options = Parameters<typeof buildPatternPageMask>[0];
type Pattern = {
  ring?: number;
  angles?: number;
  extra?: boolean;
  plain?: boolean;
  noise?: boolean;
  dense?: boolean;
  copy?: boolean;
  pen?: boolean;
  one?: boolean;
  hatch?: boolean;
  paint?: boolean;
  irregular?: boolean;
  clip?: boolean;
  solid?: boolean;
  ghost?: boolean;
};

// The visible field crosses from a lattice to white paper. A second toy
// motif, when present, is a diamond repeated elsewhere on the same sheet.
const width = 560,
  height = 220;
const bounds = { x: 0, y: 0, w: 200, h: 220 },
  word = { x: 14, y: 14, w: 172, h: 192 };
const centers = [
  [52, 48],
  [149, 48],
  [100, 108],
  [52, 172],
  [147, 169],
];
function base(x: number, y: number) {
  if (y >= 120) return 255;
  const a = ((x + y + 4) % 8) - 4,
    b = ((x - y + 228) % 8) - 4;
  return !(a || b) ? 83 : Math.abs(a) + Math.abs(b) === 2 ? 214 : 255;
}
function background(x: number, y: number, o: Pattern, random: () => number) {
  const dx = x > 245 ? x - 305 : x;
  if (o.pen && Math.abs(x - 52) <= 1 && (!o.one || y < 50)) return 32;
  if (o.noise) return 220 + (random() % 36);
  if (o.plain) return 255;
  if (
    o.dense &&
    (o.copy || x <= 245) &&
    Math.abs(dx - 100) * 0.5 + Math.abs(y - 77) < 24
  ) {
    const a = ((x + y + 2) % 4) - 2,
      b = ((x - y + 226) % 4) - 2;
    return !(a || b) ? 62 : Math.abs(a) + Math.abs(b) === 2 ? 158 : 255;
  }
  return base(dx, y);
}

function letter(x: number, y: number, o: Pattern, v: number) {
  const ring = o.ring ?? 3;
  const d = Math.min(
    ...centers.map(([a, b], k) => {
      const t = (o.angles ?? 0) * (k + 1),
        X = x - a + (o.clip && k === 0 ? 24 : 0),
        Y = y - b;
      return (
        Math.hypot(
          (X * Math.cos(t) + Y * Math.sin(t)) * 0.76,
          -X * Math.sin(t) + Y * Math.cos(t),
        ) - 16
      );
    }),
  );

  if (d <= 0) {
    if (o.solid) return 255;
    if (o.hatch) return x % 3 === 0 ? 50 : 255;
    return (x + y) % 4 === 0 && (x - y) % 4 === 0 ? 72 : 255;
  }
  if (d <= ring + (o.irregular ? Math.sin(x * 0.3) * 2 : 0)) return 16;
  if (d <= ring + 2) return 255;
  if (o.extra && d > ring + 3 && d <= ring + 5) return 25;
  if (o.ghost && d > ring + 8 && d <= ring + 9.4) return 46;
  return v;
}

function fixture(pattern: Pattern = {}) {
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const gray = new Uint8Array(bounds.w * height);
  let seed = 1;
  const random = () => (seed = (16807 * seed) % 2147483647);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const paper = background(x, y, pattern, random);
      const marker = pattern.paint && x >= 112 && x < 120 && y > 40 && y < 190;
      const v = marker ? 0 : letter(x, y, pattern, paper);
      bitmap.fill(v, (y * width + x) * 4, (y * width + x) * 4 + 3);
      if (x < bounds.w) gray[y * bounds.w + x] = v;
    }
  const page = makePage();
  page.width = width;
  page.height = height;
  const block = page.blocks[0];
  block.bbox = { x: 25, y: 65, w: 307, h: 870 };
  block.textRole = "sound";
  const segmentation = {
    imageWidth: width,
    imageHeight: height,
    detections: [],
  };
  const o: Options = {
    mode: "flux-region",
    conditionOnTypography: true,
    measureQwenBrush: true,
    width,
    height,
    bitmap,
    page,
    typographySegmentation: segmentation,
  };
  const read = (changes: Partial<Options> = {}) =>
    measureScreenedSound({ ...o, ...changes }, block, word, bounds);
  return { o, read, block, gray, segmentation };
}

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
