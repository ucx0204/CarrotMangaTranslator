import { chromaticReading } from "../src/main/inpainting/jpegDialogueRinging";
import { inflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import {
  bboxToPixelRect,
  expandRect,
} from "../src/main/inpainting/maskGeometry";
import { registerDialoguePaperInk } from "../src/main/inpainting/qwenDialoguePaperRetry";
import { measureQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { ideogramRinging } from "../src/main/inpainting/ideogramPaperRinging";
import {
  automaticQwenPaper,
  makeFilledDetection,
  makePage,
} from "./koharuTypographyMask.fixture";

// Two 32 x 32 synthetic, decoded grayscale tiles with no manuscript content.
// On white, draw one-pixel antialiased bars from (7,4) to (20,4),
// (14,3) to (14,18) and (8,18) to (21,18) plus (18,10) to (18,16).
// JPEG Q30 and Q60 followed by Q85, then zlib for the raw test bytes.
const tiles = {
  coarse:
    "eJzlks1KAlEUx2dTUIsWRi4MciUuohYJ0aL36TGitj1BtGkbElFijRmVqWWGJihkGjERmV/jx8wd587n6V4VJme0F+gPdy6c37n3/M+5IwCAjFENqAxoIQBNBksYwKR7ReHFYUhFWPiyMkxMY2RpAB3ooK4AI9IlA/hsKp08Sxxvh+tc9r4kyd+/E8B8Z73eZfeGh1lhmNnAbnGkPpFQuI5kgpl93yFXSsfyaOCJShp6IqsNN/5wz8CNOhJr1uXQo4Y0EZoQX4pWB2ENbDJoKOZ5aNMmVB1P4gCfXTsb4dxenkxQn8S1q/UItBvixPOJ+QRY7Tl5Yer5r/rojclhh3uLNxvTRUF2ciIBTmcKH8nQEwaDs8PqbSb4cuA6Ul4vTlK88/CWb9W1FmD8iwtz7s2dnINj9jHEltn4eSR6eVceU51MlbxN35kpNSt2rCskRYEeavFjugNA9CMaJs3UDF111IcW+RNUMod+hXFX/Ev9AK+AuoI=",
  fine: "eJzlkrtKA0EUhlPZCIrXiIhWWgTBgI34Or6DlaJgbWelYOUTpIhJivWKJq4xGG8gioiIgpdsks3uzuXM76yYKBn2CTwwzOWb/58zZwYQEswDyCMEEIwTFOcKPyH0iBgLSHkCHvf1CpN6R5ODgxwC45B6QqgrSAmqtXhdUQUoF68LVmprae3kvGTfMfgtf0c3PG12DIxOJJOxmeH+nqnFK/yGz6RAda9k21ZqNb5wk09nbxXcFld+XZuRrIIHp9NHjstITxtN7Hx7uKQHCvn4YagQAYcROn1ZjB9Uw941cZMDl1IXpRHFxcv8o4DyonilOF5o/K1fG1flrnwAziLPL/XmSUiKPN8a2dUFjcxf5RIWGEx/FRD2h7ZxvFLCmymv7OwWchuz62f36aOLS/nazuf6xhLdnbHu2ORgb3LZMfRO9tjey5Wt04f9TMZWBlcSNXxCVDwnzNXI7wPqBe/htxGe68O4v3Zk4b3rWq3FfjvHM0G/raNYoD83mfX7p/EF+wq6ZA==",
};
const width = 216,
  height = 320;
const at = (x: number, y: number) => y * width + x;
function grey(b: Buffer, x: number, y: number, g: number) {
  const i = 4 * at(x, y);
  b.fill(g, i, i + 3);
}
function sample(key: keyof typeof tiles = "coarse") {
  const page = { ...makePage(), width, height };
  const b = page.blocks[0];
  b.bbox = { x: 32000 / width, y: 100, w: 152000 / width, h: 800 };
  b.textRole = "ordinary";
  b.bubbleLayout = {
    version: 1,
    direction: "vertical",
    origin: "detected",
    regions: [],
    confidence: 1,
    insetRatio: 0,
  };
  b.workflowOrigin = {
    initialFontSize: 20,
    geometryKey: workflowRegionKey(page, b),
  };
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const tile = inflateSync(Buffer.from(tiles[key], "base64"));
  for (let y = 32; y < 288; y++)
    for (let x = 32; x < 160; x++)
      grey(bitmap, x, y, tile[(y % 32) * 32 + (x % 32)]);
  // A short panel boundary enters the right edge of the dialogue.
  for (let y = 75; y < 91; y++)
    for (let x = 182; x < 196; x++) grey(bitmap, x, y, 7);
  const owner = {
    bounds: { x: 0, y: 0, w: width, h: height },
    data: new Uint8Array(width * height).fill(1),
  };
  const text = makeFilledDetection("text", 0, [32, 32, 184, 288]);
  return {
    bitmap,
    width,
    height,
    page,
    mode: "flux-region" as const,
    conditionOnTypography: true,
    measureIdeogramOutline: true,
    bubbleLayoutConstraintBlockIds: [b.id],
    sourceEraseConstraintsByBlock: { [b.id]: owner },
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections: [text],
    },
  };
}
type Plan = Parameters<typeof buildPatternPageMask>[0];

function unchangedQwen(o: Plan) {
  const prior = buildPatternPageMask({ ...o, measureQwenBrush: false });
  const plan = buildPatternPageMask(o);
  expect(Buffer.from(plan.pageMask).equals(prior.pageMask)).toBe(true);
  expect(plan.inpaintWindows).toEqual(prior.inpaintWindows);
}

function scenario() {
  const o: Plan = sample();
  const b = o.page.blocks[0],
    seg = o.typographySegmentation;
  const owner = o.sourceEraseConstraintsByBlock?.[b.id];
  if (!seg || !owner || !b.bubbleLayout || !b.workflowOrigin)
    throw new Error("Missing test fixture");
  return { o, b, owner, seg, layout: b.bubbleLayout, origin: b.workflowOrigin };
}
function unchanged(o: Plan) {
  const a = buildPatternPageMask({ ...o, measureIdeogramOutline: false });
  const b = buildPatternPageMask(o);
  expect(Buffer.from(a.pageMask).equals(b.pageMask)).toBe(true);
  expect(b.inpaintWindows).toEqual(a.inpaintWindows);
}
it.each([
  ["coarse", 12864, 512],
  ["fine", 12928, 640],
] as const)(
  "retains original paper and artwork while removing supported %s JPEG ringing",
  (key, existing, extra) => {
    const o = sample(key);
    const original = Buffer.from(o.bitmap);
    const prior = buildPatternPageMask({ ...o, measureIdeogramOutline: false });
    const plan = buildPatternPageMask(o);
    expect(plan.measuredPaper).toHaveLength(1);
    expect(plan.inpaintWindows).toHaveLength(0);
    expect(o.bitmap.equals(original)).toBe(true);
    expect(prior.pageMask.reduce((a, b) => a + b, 0)).toBe(existing);
    expect(plan.pageMask.reduce((a, b) => a + b, 0)).toBe(existing + extra);
    pasteMeasuredPaper(plan, o.bitmap, width);
    for (let i = 0; i < plan.pageMask.length; i++) {
      if (!plan.pageMask[i]) {
        if (o.bitmap.readUInt32LE(i * 4) !== original.readUInt32LE(i * 4))
          throw new Error("Unmasked change");
        continue;
      }
      if (prior.pageMask[i]) continue;
      const x = i % width,
        y = Math.floor(i / width);
      if (x < 32 || x >= 184 || y < 32 || y >= 288)
        throw new Error("Outside detector");
      if (o.bitmap.readUInt32LE(i * 4) !== 0xffffffff)
        throw new Error("Bad paper");
    }
    expect(plan.pageMask[at(182, 80)]).toBe(0);
    expect(o.bitmap[4 * at(182, 80)]).toBe(7);
  },
);
type Scenario = ReturnType<typeof scenario>;
const exclusions: Record<string, (s: Scenario) => void> = {
  manual: ({ layout }) => {
    layout.origin = "manual";
  },
  target: ({ o, b }) => {
    o.blockId = b.id;
  },
  stale: ({ origin }) => {
    origin.geometryKey = "stale";
  },
  excluded: ({ o, b }) => {
    o.excludedBlockIds = [b.id];
  },
  existing: ({ o }) => {
    o.page.inpaintedImagePath = "prior.png";
  },
  alpha: ({ o }) => {
    o.bitmap[4 * at(36, 39) + 3] = 254;
  },
  colour: ({ o }) => {
    o.bitmap[4 * at(36, 39)] = 221;
  },
  mask: ({ o }) => {
    o.page.inpaintMaskPath = "prior-mask.png";
  },
  owner: ({ o }) => {
    o.sourceEraseConstraintsByBlock = undefined;
  },
  neighbour: ({ o, b }) => {
    o.page.blocks.push({ ...b, id: "second" });
  },
  second: ({ seg }) => {
    seg.detections.push(seg.detections[0]);
  },
  context: ({ b, owner, seg }) => {
    seg.contextualText = new Map([[b.id, owner]]);
  },
  grey: ({ o }) => {
    for (let y = 50; y < 234; y++) grey(o.bitmap, 167, y, 249);
  },
  "blank speck": ({ o }) => {
    grey(o.bitmap, 168, 80, 254);
  },
  "small owner": ({ owner }) => {
    owner.bounds = { x: 32, y: 32, w: 152, h: 256 };
    owner.data = new Uint8Array(152 * 256).fill(1);
  },
  weak: ({ seg }) => {
    seg.detections[0].score = 0.2;
  },
  misaligned: ({ seg }) => {
    seg.detections[0].box = [70, 36, 160, 288];
  },
  "two sounds": ({ seg }) => {
    seg.detections.push(
      makeFilledDetection("onomatopoeia", 1, [32, 32, 40, 40]),
      makeFilledDetection("onomatopoeia", 1, [56, 56, 72, 76]),
    );
  },
  "no native ink": ({ seg }) => {
    seg.detections[0].mask?.logits.fill(-10);
  },
  "text box without a mask": ({ seg }) => {
    delete seg.detections[0].mask;
  },
  "sound box without a mask": ({ seg }) => {
    const sound = makeFilledDetection("onomatopoeia", 1, [32, 32, 40, 40]);
    delete sound.mask;
    seg.detections.push(sound);
  },
  "segmentation from a taller page": ({ seg }) => {
    seg.imageHeight *= 2;
  },
  "excluded peer": ({ o, b }) => {
    o.page.blocks.push({
      ...b,
      id: "overlay",
      bbox: { x: 0, y: 0, w: 50, h: 50 },
      inpaintExcluded: true,
    });
  },
  "non-IG": ({ o }) => {
    o.conditionOnTypography = false;
  },
  ineligible: ({ b }) => {
    b.inpaintExcluded = true;
  },
  partial: ({ o, b }) => {
    o.page.blocks.push({
      ...b,
      id: "elsewhere",
      bbox: { x: 0, y: 0, w: 12, h: 12 },
    });
    o.blockIds = [b.id];
  },
};
it.each(Object.keys(exclusions))("leaves %s on the previous path", (kind) => {
  const sample = scenario();
  exclusions[kind](sample);
  unchanged(sample.o);
});
it.each(Object.keys(exclusions))(
  "keeps automatic Qwen unchanged with %s",
  (kind) => {
    const s = scenario();
    automaticQwenPaper(s.o);
    exclusions[kind](s);
    unchangedQwen(s.o);
  },
);

it.each(["override", "manual", "dismissed", "resolved"])(
  "ignores a Qwen page with a %s sound review",
  (kind) => {
    const { o, b } = scenario();
    automaticQwenPaper(o);
    const { bbox } = b,
      date = o.page.createdAt,
      regionId = "review";
    o.page.soundEffectReview = {
      contractVersion: 3,
      producer: "hayai-regions-v1",
      regions: [{ id: regionId, bbox, detectorConfidence: 1 }],
      regionOverrides:
        kind === "override" ? [{ regionId, bbox, updatedAt: date }] : [],
      manualRegions:
        kind === "manual"
          ? [{ id: "manual", bbox, createdAt: date, detectorConfidence: 1 }]
          : [],
      dismissedRegionIds: kind === "dismissed" ? [regionId] : [],
      resolvedRegions:
        kind === "resolved"
          ? [{ regionId, blockId: b.id, resolvedAt: date }]
          : [],
    };
    unchangedQwen(o);
  },
);

it.each(["coarse", "fine"] as const)(
  "matches the verified %s paper in automatic Qwen and keeps the panel",
  (key) => {
    const o = sample(key);
    const expected = buildPatternPageMask(o);
    automaticQwenPaper(o);
    const baseline = buildPatternPageMask({ ...o, measureQwenBrush: false });
    const plan = buildPatternPageMask(o);
    expect(o.measureIdeogramOutline).toBe(false);
    expect(Buffer.from(plan.pageMask).equals(expected.pageMask)).toBe(true);
    expect(
      plan.pageMask.reduce((n, v, i) => n + v - baseline.pageMask[i], 0),
    ).toBe(key === "coarse" ? 512 : 640);
    expect(plan.inpaintWindows).toEqual([]);
    const original = Buffer.from(o.bitmap);
    pasteMeasuredPaper(plan, o.bitmap, width);
    for (let i = 0; i < plan.pageMask.length; i++) {
      if (baseline.pageMask[i]) continue;
      const pixel = plan.pageMask[i]
        ? 0xffffffff
        : original.readUInt32LE(4 * i);
      if (o.bitmap.readUInt32LE(4 * i) !== pixel)
        throw Error("Unexpected Qwen paper at " + i);
    }
    expect(o.bitmap[4 * at(182, 80)]).toBe(7);
  },
);

function shadedQwenPaper() {
  const o = sample("fine");
  automaticQwenPaper(o);
  // One frame enters the horizontal sample and another crosses the top.
  // The left bank now projects a one-level shadow across the erased type.
  for (let y = 96; y < 120; y++)
    for (let x = 18; x < 29; x++) grey(o.bitmap, x, y, x < 20 ? 5 : 254);
  for (let y = 18; y < 23; y++)
    for (let x = 112; x < 182; x++) grey(o.bitmap, x, y, 3);
  return o;
}

function compareQwenBanks(o: ReturnType<typeof shadedQwenPaper>) {
  const original = Buffer.from(o.bitmap);
  const plan = buildPatternPageMask(o);
  // The ordinary JPEG pass still runs below the bank confidence threshold.
  o.typographySegmentation.detections[0].score = 0.72;
  const regular = buildPatternPageMask(o);
  expect(o.bitmap.equals(original)).toBe(true);
  expect(Buffer.from(plan.pageMask).equals(regular.pageMask)).toBe(true);
  expect(plan.inpaintWindows).toEqual(regular.inpaintWindows);
  const before = Buffer.from(original);
  const after = Buffer.from(original);
  pasteMeasuredPaper(regular, before, width);
  pasteMeasuredPaper(plan, after, width);
  return { before, after, original, plan };
}

it("does not carry the wide bank measurement into a replacement patch", () => {
  const o = shadedQwenPaper();
  const b = o.page.blocks[0];
  const word = bboxToPixelRect(b.bbox, o.page);
  const bounds = expandRect(word, width, height, 14);
  const probe = ideogramRinging(
    { ...o, selectedDialogue: new Set([b.id]) },
    b,
    word,
    bounds,
  );
  if (!probe) throw Error("Missing broad probe");
  let finish: ReturnType<typeof probe>;
  const patch = measureQwenPaperGradient(
    o.bitmap,
    width,
    bounds,
    word,
    true,
    (s) => {
      finish = probe(s);
    },
  );
  if (!patch || !finish) throw Error("Missing shaded patch");
  const original = Buffer.from(patch.pixels);
  const other = { ...patch, pixels: patch.pixels.slice() };
  finish(other);
  expect(original.equals(other.pixels)).toBe(true);
  expect(original.equals(patch.pixels)).toBe(true);
  finish(patch);
  expect(original.equals(patch.pixels)).toBe(false);
});

it("reads the other side when the frame crosses the right bank", () => {
  const o = shadedQwenPaper();
  for (let y = 96; y < 120; y++) {
    for (let x = 18; x < 29; x++) grey(o.bitmap, x, y, 255);
    for (let x = 187; x < 198; x++) grey(o.bitmap, x, y, x >= 196 ? 5 : 254);
  }
  const { before, after } = compareQwenBanks(o);
  let changed = 0;
  for (let i = 0; i < width * height; i++) {
    if (before[4 * i] === after[4 * i]) continue;
    if (i % width < 104 || i % width >= 160 || after[4 * i] !== 255)
      throw Error("Modified the wrong bank");
    changed++;
  }
  expect(changed).toBe(520);
});

it.each([
  ["coloured strip", 32, 96, 417],
  ["weak bank", 72, 96, 633],
  ["intersecting frames", 72, 96, 579],
  ["unconfirmed mark", 64, 96, 725],
  ["outside detection", 32, 96, 709],
  ["interpolated tint", 40, 104, 474],
] as const)(
  "keeps the affected Qwen cell unchanged for %s",
  (kind, x, y, count) => {
    const o = shadedQwenPaper();
    if (kind === "coloured strip") o.bitmap[4 * at(20, 99) + 2] = 240;
    if (kind === "weak bank") grey(o.bitmap, 72, 22, 254);
    if (kind === "intersecting frames") {
      grey(o.bitmap, 72, 20, 0);
      grey(o.bitmap, 72, 293, 0);
    }
    if (kind === "unconfirmed mark") grey(o.bitmap, 70, 103, 197);
    if (kind === "outside detection")
      o.typographySegmentation.detections[0].box[0] = 40;
    if (kind === "interpolated tint") {
      // A rejected line borrows colour from the next scanline.
      for (let u = 18; u < 29; u++) {
        grey(o.bitmap, u, 103, 5);
        if (u >= 20) o.bitmap[4 * at(u, 104)] = 253;
      }
    }
    const { before, after } = compareQwenBanks(o);
    for (let v = y; v < y + 8; v++) {
      const start = 4 * at(x, v);
      expect(
        before
          .subarray(start, start + 32)
          .equals(after.subarray(start, start + 32)),
      ).toBe(true);
    }
    let changed = 0;
    for (let p = 0; p < after.length; p += 4)
      changed += Number(before.readUInt32LE(p) !== after.readUInt32LE(p));
    expect(changed).toBe(count);
  },
);

it.each(["missing layout score", "distant shade", "overlapping owner"])(
  "leaves the full Qwen gradient unchanged with %s",
  (kind) => {
    const o = shadedQwenPaper();
    const block = o.page.blocks[0];
    if (kind === "missing layout score") {
      if (!block.bubbleLayout) throw Error("Missing test layout");
      Reflect.deleteProperty(block.bubbleLayout, "confidence");
    }
    if (kind === "distant shade")
      for (let y = 160; y < 168; y++)
        for (let x = 164; x < 172; x++) grey(o.bitmap, x, y, 253);
    if (kind === "overlapping owner") {
      for (let y = 56; y < 64; y++)
        for (let x = 56; x < 64; x++) grey(o.bitmap, x, y, 254);
      const data = new Uint8Array(width * height);
      for (let y = 32; y < 50; y++) data.fill(1, at(32, y), at(160, y));
      o.sourceEraseConstraintsByBlock.peer = {
        bounds: o.sourceEraseConstraintsByBlock[block.id].bounds,
        data,
      };
    }
    const { before, after } = compareQwenBanks(o);
    expect(before.equals(after)).toBe(true);
  },
);

it("rechecks a shaded Qwen bank only under already erased ink", () => {
  const { before, after, original, plan } = compareQwenBanks(shadedQwenPaper());
  let changed = 0,
    restored = 0;
  expect(plan.inpaintWindows).toEqual([]);
  for (let i = 0; i < plan.pageMask.length; i++) {
    const p = 4 * i,
      y = Math.floor(i / width);
    if (before.readUInt32LE(p) === after.readUInt32LE(p)) continue;
    if (
      !plan.pageMask[i] ||
      before.readUInt32LE(p) === original.readUInt32LE(p)
    )
      throw Error("New source edit");
    if (y < 96 || y >= 120 || i % width >= 182)
      throw Error("Outside the shaded print");
    if (
      before.readUInt32LE(p) !== 0xfffefefe ||
      after.readUInt32LE(p) !== 0xffffffff
    )
      throw Error("Unexpected paper colour");
    changed++;
    restored += Number(original.readUInt32LE(p) === 0xffffffff);
  }
  expect([changed, restored]).toEqual([747, 268]);
});

it("preserves the whole JPEG cell if a mark was added after compression", () => {
  const o = shadedQwenPaper();
  grey(o.bitmap, 80, 99, 190);
  const { before, after } = compareQwenBanks(o);
  expect(before.equals(after)).toBe(false);
  for (let y = 96; y < 104; y++)
    for (let x = 80; x < 88; x++) {
      const p = 4 * at(x, y);
      expect(before.readUInt32LE(p)).toBe(after.readUInt32LE(p));
    }
});

it.each([254, 253, 252])(
  "checks a distant bank at level %i without writing into it",
  (tone) => {
    const o = shadedQwenPaper();
    // Two samples of this Q85 cell lie seven pixels from the mask.
    for (let y = 56; y < 64; y++)
      for (let x = 56; x < 64; x++) grey(o.bitmap, x, y, tone);
    const { before, after } = compareQwenBanks(o);
    let changed = 0;
    for (let i = 0; i < width * height; i++)
      if (before.readUInt32LE(i * 4) !== after.readUInt32LE(i * 4)) {
        const y = Math.floor(i / width);
        if (y < 96 || y >= 120) throw Error("Changed the distant bank");
        changed++;
      }
    expect(changed).toBe(tone >= 253 ? 853 : 0);
  },
);

it.each([
  "faint tint",
  "independent dot",
  "alpha",
  "flat grey",
  "blocked bank",
  "partial",
])("keeps shaded Qwen paper unchanged with %s", (kind) => {
  const o = shadedQwenPaper();
  if (kind === "partial") Object.assign(o, { blockId: o.page.blocks[0].id });
  if (kind === "faint tint") o.bitmap[4 * at(60, 100) + 2] = 239;
  if (kind === "alpha") o.bitmap[4 * at(60, 100) + 3] = 254;
  if (kind === "independent dot") grey(o.bitmap, 161, 99, 48);
  if (kind === "flat grey")
    for (let y = 96; y < 120; y++)
      for (let x = 18; x < 29; x++) grey(o.bitmap, x, y, 254);
  if (kind === "blocked bank")
    for (let y = 18; y < 29; y++)
      for (let x = 32; x < 120; x++) grey(o.bitmap, x, y, 253);
  const { before, after } = compareQwenBanks(o);
  expect(before.equals(after)).toBe(true);
});

it.each(["peer", "hole", "nearby sound", "edited cell"])(
  "reserves the affected Qwen cell for a %s inside a shared group",
  (kind) => {
    const { o, b, owner, seg } = scenario();
    automaticQwenPaper(o);
    o.sharedInpaintGroupIdsByBlock = { [b.id]: ["shared"] };
    const i = at(36, 39);
    if (kind === "hole") owner.data[i + 1] = 0;
    if (kind === "peer") {
      const data = new Uint8Array(owner.data.length);
      data[at(29, 29)] = 1;
      o.sourceEraseConstraintsByBlock = {
        ...o.sourceEraseConstraintsByBlock,
        peer: { bounds: owner.bounds, data },
      };
    }
    if (kind === "nearby sound")
      seg.detections.push(
        makeFilledDetection("onomatopoeia", 1, [32, 32, 40, 40]),
      );
    if (kind === "edited cell") grey(o.bitmap, 36, 39, 241);
    const plan = buildPatternPageMask(o);
    expect(plan.pageMask[i]).toBe(0);
    expect(plan.pageMask[at(68, 39)]).toBe(1);
  },
);
it("requires a write constraint for the measured block on a full selection", () => {
  const { o, b } = scenario();
  o.blockIds = [b.id];
  const word = bboxToPixelRect(b.bbox, o.page);
  const bounds = expandRect(word, width, height, 14);
  const { bitmap } = o;
  let checked = false;
  measureQwenPaperGradient(bitmap, width, bounds, word, true, (sample) => {
    const reading = { bitmap, width, word, sample };
    const registered = registerDialoguePaperInk(o, b, reading);
    expect(registered?.owns(32, 32)).toBe(true);
    const unowned = { ...o, sourceEraseConstraintsByBlock: {} };
    expect(registerDialoguePaperInk(unowned, b, reading)).toBeUndefined();
    checked = true;
  });
  expect(checked).toBe(true);
});
function distantEffects() {
  const { o, seg } = scenario();
  const side = makeFilledDetection("onomatopoeia", 1, [0, 220, 34, 310]);
  const foot = makeFilledDetection("onomatopoeia", 1, [8, 286, 130, 320]);
  // Both boxes cross the text. Ink stops just outside the 14 px paper sample.
  const edge = new Float32Array(width * height).fill(-10);
  const bottom = new Float32Array(width * height).fill(-10);
  edge.fill(10, at(9, 250), at(18, 250));
  bottom.fill(10, at(45, 302), at(61, 302));
  for (let x = 9; x < 18; x++) grey(o.bitmap, x, 250, 12);
  for (let x = 45; x < 61; x++) grey(o.bitmap, x, 302, 16);
  side.mask = { width, height, logits: edge };
  foot.mask = { width, height, logits: bottom };
  seg.detections.push(side, foot);
  return { o, seg, edge, bottom, foot };
}
it("matches the clean dialogue mask when both effect silhouettes miss the sample", () => {
  const { o } = distantEffects();
  const reference = buildPatternPageMask(sample());
  const plan = buildPatternPageMask(o);
  expect(reference.pageMask[at(36, 39)]).toBe(1);
  expect(Buffer.from(reference.pageMask).equals(plan.pageMask)).toBe(true);
  expect(plan.inpaintWindows).toEqual([]);
  pasteMeasuredPaper(plan, o.bitmap, width);
  expect(o.bitmap[4 * at(36, 39)]).toBe(255);
  expect(o.bitmap[4 * at(17, 250)]).toBe(12);
  expect(o.bitmap[4 * at(45, 302)]).toBe(16);
});
it.each([
  "left contact",
  "bottom contact",
  "missing mask",
  "empty mask",
  "third box",
])(
  "preserves the original mask for ambiguous sound effects with %s",
  (kind) => {
    const { o, seg, edge, bottom, foot } = distantEffects();
    if (kind === "left contact") edge[at(18, 250)] = 10;
    if (kind === "bottom contact") bottom[at(45, 301)] = 10;
    if (kind === "missing mask") delete foot.mask;
    if (kind === "empty mask") bottom.fill(-10);
    if (kind === "third box")
      seg.detections.push(
        makeFilledDetection("onomatopoeia", 1, [181, 92, 216, 132]),
      );
    unchanged(o);
  },
);
it.each(["edit", "ownership", "other mask", "sound", "gap in detected ink"])(
  "keeps a local %s out of the added mask",
  (kind) => {
    const { o, owner, seg } = scenario();
    const i = at(36, 39);
    const clean = buildPatternPageMask(o);
    expect(clean.pageMask[i]).toBe(1);
    if (kind === "edit") grey(o.bitmap, 36, 39, 241);
    if (kind === "ownership") owner.data[i + 1] = 0;
    if (kind === "other mask") {
      const data = new Uint8Array(owner.data.length);
      data[i] = 1;
      o.sourceEraseConstraintsByBlock = {
        ...o.sourceEraseConstraintsByBlock,
        peer: { bounds: owner.bounds, data },
      };
    }
    if (kind === "sound")
      seg.detections.push(
        makeFilledDetection("onomatopoeia", 1, [32, 32, 40, 40]),
      );
    if (kind === "gap in detected ink") {
      const mask = seg.detections[0].mask;
      if (!mask) throw new Error("Missing text mask");
      mask.logits.fill(-10, 0, 2);
      mask.logits.fill(-10, mask.width, mask.width + 2);
    }
    const after = buildPatternPageMask(o);
    expect(after.pageMask[i]).toBe(0);
    expect(after.pageMask[at(68, 39)]).toBe(1);
    const old = Buffer.from(o.bitmap);
    pasteMeasuredPaper(after, o.bitmap, width);
    expect(o.bitmap.readUInt32LE(4 * i)).toBe(old.readUInt32LE(4 * i));
  },
);

// A narrow light shadow outside the left edge and a dark panel touching
// the right edge. The ordinary all-white surround test must reject this.
function framedPaper(key: keyof typeof tiles = "fine") {
  const o = sample(key);
  for (let y = 32; y < 288; y++) {
    for (let x = 29; x < 32; x++) grey(o.bitmap, x, y, 252);
  }
  return o;
}
it("keeps the separate frame recovery exclusive to Ideogram", () => {
  const o = framedPaper();
  automaticQwenPaper(o);
  unchangedQwen(o);
});
it("measures a wide Qwen reading along the horizontal axis", () => {
  const { o, b, origin, seg } = scenario();
  o.bitmap.fill(255, 4 * at(0, 160));
  b.bbox.h = 400;
  seg.detections[0].box[3] = 160;
  origin.geometryKey = workflowRegionKey(o.page, b);
  automaticQwenPaper(o);
  const plan = buildPatternPageMask(o);
  expect(plan.pageMask[at(36, 39)]).toBe(1);
  expect(plan.pageMask[at(182, 80)]).toBe(0);
  expect(plan.pageMask[at(36, 167)]).toBe(0);
});
it("rejects a compact group of light marks beside the print", () => {
  const o = sample();
  for (const [x, y] of [
    [66, 71],
    [67, 71],
    [66, 72],
  ])
    grey(o.bitmap, x, y, 236);
  automaticQwenPaper(o);
  unchangedQwen(o);
});
it("rejects a halo dominated by darker unclaimed marks", () => {
  const o = sample();
  const { pageMask } = buildPatternPageMask({
    ...o,
    measureIdeogramOutline: false,
  });
  for (let y = 32; y < 288; y++)
    for (let x = 32; x < 160; x++) {
      const i = at(x, y),
        g = o.bitmap[4 * i + 1];
      if (!pageMask[i] && g >= 239 && g < 247) grey(o.bitmap, x, y, 235);
    }
  automaticQwenPaper(o);
  unchangedQwen(o);
});
it.each(["white", "framed"])(
  "respects a tinted pixel outside OCR in an overlapping %s JPEG cell",
  (kind) => {
    const o = kind === "white" ? sample() : framedPaper();
    const b = o.page.blocks[0];
    if (!b.workflowOrigin) throw Error("Missing origin");
    b.bbox.x = 33000 / width;
    b.bbox.w = 151000 / width;
    b.workflowOrigin.geometryKey = workflowRegionKey(o.page, b);
    o.bitmap[4 * at(32, 39) + 2] = 251;
    const plan = buildPatternPageMask(o);
    expect(plan.pageMask[at(36, 39)]).toBe(0);
    expect(plan.pageMask[at(68, 39)]).toBe(kind === "white" ? 1 : 0);
    pasteMeasuredPaper(plan, o.bitmap, width);
    expect(o.bitmap[4 * at(32, 39) + 2]).toBe(251);
  },
);
it.each([205, 206])("checks the frame contrast cutoff at %i", (tone) => {
  const o = framedPaper();
  for (let y = 75; y < 91; y++)
    for (let x = 182; x < 196; x++) grey(o.bitmap, x, y, tone);
  const plan = buildPatternPageMask(o);
  expect(plan.pageMask[at(34, 32)]).toBe(tone < 206 ? 1 : 0);
  pasteMeasuredPaper(plan, o.bitmap, width);
  expect(o.bitmap[4 * at(182, 80)]).toBe(tone);
});
it("does not treat a verified colour cast as plain Qwen paper", () => {
  const o = tintedPaper(1);
  automaticQwenPaper(o);
  unchangedQwen(o);
});
it("checks whole white cells separately from the frame and only writes the verified fringe", () => {
  const o = framedPaper();
  const previous = buildPatternPageMask({
    ...o,
    measureIdeogramOutline: false,
  });
  const plan = buildPatternPageMask(o);
  expect(plan.inpaintWindows).toEqual([]);
  expect(
    plan.pageMask.reduce((n, on, i) => n + on - previous.pageMask[i], 0),
  ).toBe(512);
  expect(previous.pageMask[at(34, 32)]).toBe(0);
  expect(plan.pageMask[at(34, 32)]).toBe(1);
  pasteMeasuredPaper(plan, o.bitmap, width);
  expect(o.bitmap.readUInt32LE(4 * at(34, 32))).toBe(0xffffffff);
  expect(o.bitmap[4 * at(30, 32)]).toBe(252);
  expect(o.bitmap[4 * at(183, 80)]).toBe(7);
});
it("verifies a pale block touching the print without writing over it", () => {
  const o = framedPaper();
  for (let y = 56; y < 64; y++)
    for (let x = 56; x < 64; x++) grey(o.bitmap, x, y, 254);
  const plan = buildPatternPageMask(o);
  expect(plan.pageMask[at(34, 32)]).toBe(1);
  expect(plan.pageMask[at(63, 63)]).toBe(0);
  grey(o.bitmap, 56, 56, 252);
  unchanged(o);
});
it("rejects altered JPEG cells without disabling adjacent lettering", () => {
  const o = framedPaper();
  grey(o.bitmap, 34, 32, 241);
  const plan = buildPatternPageMask(o);
  expect(plan.pageMask[at(34, 32)]).toBe(0);
  expect(plan.pageMask[at(66, 32)]).toBe(1);
  pasteMeasuredPaper(plan, o.bitmap, width);
  expect(o.bitmap[4 * at(34, 32)]).toBe(241);
});
it.each([
  "coarse",
  "transparent border",
  "speck on a white bank",
  "separate shade",
])("keeps the prior mask on a busy page with %s", (kind) => {
  const o = framedPaper(kind === "coarse" ? "coarse" : "fine");
  if (kind === "transparent border") o.bitmap[4 * at(30, 78) + 3] = 251;
  if (kind === "speck on a white bank") grey(o.bitmap, 168, 64, 254);
  if (kind === "separate shade") grey(o.bitmap, 160, 40, 254);
  unchanged(o);
});

it.each([
  ["unverified dark mark", 200],
  ["unexplained pale mark", 240],
] as const)("leaves an %s between the printed columns", (_, tone) => {
  const o = sample("fine");
  grey(o.bitmap, 56, 56, tone);
  unchanged(o);
});
it("rejects a frame cell shared with a nearby mark", () => {
  const o = framedPaper();
  grey(o.bitmap, 160, 40, 200);
  unchanged(o);
});
it("protects ringing beside a dark point in another cell", () => {
  const o = framedPaper();
  grey(o.bitmap, 33, 31, 230);
  const plan = buildPatternPageMask(o);
  expect(plan.pageMask[at(34, 32)]).toBe(0);
  expect(plan.pageMask[at(66, 32)]).toBe(1);
  pasteMeasuredPaper(plan, o.bitmap, width);
  expect(o.bitmap[4 * at(33, 31)]).toBe(230);
});
it.each([254, 253, 252])(
  "retains a measured %i paper tone beside a panel boundary",
  (tone) => {
    const o = framedPaper();
    for (let y = 18; y < 302; y++)
      for (let x = 18; x < 198; x++) {
        if (x >= 32 && y >= 32 && x < 184 && y < 288) continue;
        if (o.bitmap[4 * at(x, y)] > 245) grey(o.bitmap, x, y, tone);
      }
    if (tone < 254) return unchanged(o);
    const plan = buildPatternPageMask(o);
    expect(plan.pageMask[at(34, 32)]).toBe(1);
    pasteMeasuredPaper(plan, o.bitmap, width);
    expect(o.bitmap.readUInt32LE(4 * at(34, 32))).toBe(0xfffefefe);
  },
);

// Recover the same Q85 luminance with Cb/Cr offsets of (-4,+2)
// or their opposite on print. The green offset rounds to zero.
function tintedPaper(sign: number) {
  const o = sample("fine");
  for (let y = 75; y < 91; y++)
    for (let x = 182; x < 196; x++) grey(o.bitmap, x, y, 255);
  for (let y = 32; y < 288; y++)
    for (let x = 32; x < 160; x++) {
      const p = 4 * at(x, y),
        v = o.bitmap[p + 1];
      if (v > 205) continue;
      const dir = sign || (y > 160 ? -1 : 1);
      o.bitmap[p] = Math.max(0, v - 7 * dir);
      o.bitmap[p + 2] = Math.max(0, v + 3 * dir);
    }
  return o;
}
it.each([-1, 1])(
  "matches an exact luminance tile with colour cast %i",
  (sign) => {
    const o = tintedPaper(sign);
    const original = Buffer.from(o.bitmap);
    const before = buildPatternPageMask({
      ...o,
      measureIdeogramOutline: false,
    });
    const plan = buildPatternPageMask(o);
    expect(plan.inpaintWindows).toEqual([]);
    expect(before.pageMask.reduce((a, b) => a + b, 0)).toBe(12928);
    expect(plan.pageMask.reduce((a, b) => a + b, 0)).toBe(12928 + 448);
    expect(o.bitmap.equals(original)).toBe(true);
    pasteMeasuredPaper(plan, o.bitmap, width);
    for (let i = 0; i < plan.pageMask.length; i++) {
      if (before.pageMask[i]) {
        if (!plan.pageMask[i]) throw new Error("Lost ink");
      } else if (plan.pageMask[i]) {
        if (o.bitmap.readUInt32LE(4 * i) !== 0xffffffff)
          throw new Error("Changed paper tone");
        if (original[4 * i + 1] >= 253) throw new Error("Changed a highlight");
      } else if (o.bitmap.readUInt32LE(4 * i) !== original.readUInt32LE(4 * i))
        throw new Error("Outside the mask");
    }
  },
);
it("preserves tinted print with inconsistent ink or an unrelated paper colour", () => {
  unchanged(tintedPaper(0));
  const o = tintedPaper(1);
  o.bitmap.set([254, 255, 255], 4 * at(168, 80));
  unchanged(o);
  grey(o.bitmap, 168, 80, 252);
  unchanged(o);
  grey(o.bitmap, 168, 80, 255);
  o.bitmap[4 * at(36, 39) + 3] = 254;
  unchanged(o);
});
it("keeps clipped highlights without treating them as a cleanup target", () => {
  const o = tintedPaper(-1);
  const p = 4 * at(168, 80);
  o.bitmap.set([255, 254, 251], p);
  const plan = buildPatternPageMask(o);
  expect(plan.pageMask[at(34, 32)]).toBe(1);
  expect(plan.pageMask[at(168, 80)]).toBe(0);
  pasteMeasuredPaper(plan, o.bitmap, width);
  expect(o.bitmap[p + 2]).toBe(251);
});
it("requires a broad sample of opaque neutral paper before decoding the ink colour", () => {
  const { bitmap, page } = tintedPaper(1);
  const word = bboxToPixelRect(page.blocks[0].bbox, page);
  const bounds = expandRect(word, width, height, 14);
  let checked = false;
  measureQwenPaperGradient(bitmap, width, bounds, word, true, (sample) => {
    const raw = { bitmap, width, word, sample };
    const cast = chromaticReading(raw);
    expect(cast?.read(4 * at(34, 32))).toBe(251);
    expect(
      chromaticReading({ ...raw, word: { ...word, w: 63 } }),
    ).toBeUndefined();
    const empty = { ...sample, ink: sample.ink.map(() => 0) };
    expect(chromaticReading({ ...raw, sample: empty })).toBeUndefined();
    const pixels = sample.pixels.slice();
    pixels[3 * sample.data.indexOf(1)] = 251;
    expect(
      chromaticReading({ ...raw, sample: { ...sample, pixels } }),
    ).toBeUndefined();
    checked = true;
  });
  expect(checked).toBe(true);
});
it("retains a tinted mark even if its luminance stays on the JPEG grid", () => {
  const o = tintedPaper(1);
  o.bitmap.set([244, 251, 254], 4 * at(34, 32));
  const plan = buildPatternPageMask(o);
  expect(plan.pageMask[at(34, 32)]).toBe(0);
  expect(plan.pageMask[at(35, 32)]).toBe(1);
});
