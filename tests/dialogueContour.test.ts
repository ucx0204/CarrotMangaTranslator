import { restoreJoinedContour } from "../src/main/inpainting/dialogueContourJoin";
import {
  finishDialogueContour,
  measuredPanelJoin,
} from "../src/main/inpainting/dialogueContour";
import {
  contourArc,
  sampleContour,
} from "../src/main/inpainting/dialogueContourTrace";
import { expect, it } from "vitest";
import { makePage, makeFilledDetection } from "./koharuTypographyMask.fixture";
import { nativeKoharuTextInstance } from "../src/main/inpainting/koharuTypographyMask";

import {
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import type { PaperEdit } from "../src/main/inpainting/qwenPaperStops";
import { pixelsToBbox } from "../src/shared/bboxNormalization";

it("keeps the text and sound grids identical and never treats a bubble as text", () => {
  const size = { width: 64, height: 64 };
  const label = makeFilledDetection("text", 0, [6, 10, 49, 57]);
  const logits = Float32Array.from({ length: 64 }, (_, i) =>
    i % 8 > 3 && i < 48 ? 10 : -10,
  );
  label.mask = { width: 8, height: 8, logits };
  const reading = nativeKoharuTextInstance(label, size);
  expect(reading?.bounds).toEqual({ x: 6, y: 10, w: 43, h: 47 });
  expect(reading?.data.reduce((a, b) => a + b, 0)).toBeGreaterThan(560);
  const effect = {
    ...label,
    label: "onomatopoeia" as const,
    labelId: 2 as const,
  };
  const balloon = { ...label, label: "bubble" as const, labelId: 1 as const };
  expect(nativeKoharuTextInstance(balloon, size)).toBeUndefined();
  expect(nativeKoharuTextInstance(balloon, size, "bubble")).toEqual(reading);
  expect(nativeKoharuTextInstance(effect, size, "onomatopoeia")).toEqual(
    reading,
  );
  expect(
    nativeKoharuTextInstance(
      {
        ...label,
        mask: {
          width: 8,
          height: 7,
          logits: logits.subarray(0, 56),
          strip: { rows: 8, first: 0, y: 0, height: 64 },
        },
      },
      size,
    ),
  ).toEqual(reading);
});
const width = 184,
  height = 180;
function crossing(horizontal = false) {
  const page = { ...makePage(), width, height },
    block = page.blocks[0];
  const pos = (x: number, y: number) =>
    horizontal ? x * width + y : y * width + x;
  const word = horizontal
    ? { x: 46, y: 44, w: 82, h: 51 }
    : { x: 44, y: 46, w: 51, h: 82 };
  block.bbox = pixelsToBbox(word, width, height);
  block.sourceFontFacePx = 22;
  block.textRole = "ordinary";
  block.bubbleLayout = {
    version: 1,
    origin: "detected",
    direction: "vertical",
    insetRatio: 0,
    regions: [],
    confidence: 1,
  };
  const size = width * height;
  const owner = {
    bounds: { x: 0, y: 0, w: width, h: height },
    data: new Uint8Array(size).fill(1),
  };
  const bubble = makeFilledDetection("bubble", 1, [10, 10, 168, 168]);
  const logits = new Float32Array(size).fill(-15);
  bubble.mask = { width, height, logits };
  const source = Buffer.alloc(size * 4, 255),
    result = Buffer.from(source);
  const context = createEmptyPatternMaskContext(width, height);
  context.validationBlockIds = [block.id];
  const center = (y: number) => Math.round(62 + (y - 72) ** 2 / 240);
  for (let y = 12; y < 163; y++)
    for (let x = 11; x < 167; x++) {
      const i = pos(x, y);
      const bend = center(y),
        edge = Math.abs(x - bend) <= 1;
      if (x > bend) logits[i] = 12;
      const erased = y >= 59 && y <= 115 && x > 45 && x < 87;
      const stroke = erased && y % 17 < 7;
      if (edge || stroke) source.fill(12, 4 * i, 4 * i + 3);
      if (erased) context.pageMask[i] = 1;
      else if (edge) result.fill(12, 4 * i, 4 * i + 3);
    }
  const edit: PaperEdit = {
    page,
    working: { width, height, assetPath: page.imagePath, bitmap: source },
    options: {
      sourceEraseConstraintsByBlock: {
        [block.id]: { ...owner, outlinedReading: owner },
      },
      inpaintingEngine: { model: "ideogram-4.6-q4" },
      typographySegmentation: {
        imageWidth: width,
        imageHeight: height,
        detections: [bubble],
      },
      bubbleLayoutConstraintBlockIds: [block.id],
    },
    runner: { illustratedTitleOptions: () => ({}) },
  };
  const run = () => pasteMeasuredPaper(context, result, width, edit);
  return {
    owner,
    word,
    page,
    block,
    context,
    source,
    result,
    edit,
    bubble,
    logits,
    pos,
    center,
    run,
  };
}

it.each([false, true])(
  "bridges a missing segment in a long reading only when its whole span is owned (gap %s)",
  async (hole) => {
    const { block, owner, source, result, context, pos, center, run } =
      crossing();
    block.sourceFontFacePx = 15;
    // The halo is already white. Its middle rows have no changed pixels,
    // even though confirmed strokes are visible on both sides of the gap.
    for (let y = 56; y <= 118; y++)
      for (let x = 42; x <= 97; x++) {
        const index = pos(x, y);
        if (y < 59 || y > 115) {
          result.fill(255, 4 * index, 4 * index + 3);
          context.pageMask[index] = 1;
        }
        if (y >= 79 && y <= 91) {
          source.fill(255, 4 * index, 4 * index + 3);
          context.pageMask[index] = 0;
          if (hole) owner.data[index] = 0;
        }
      }
    await run();
    for (let y = 80; y <= 90; y++) {
      const indices = [-2, -1, 0, 1, 2].map((d) => pos(center(y) + d, y));
      const darkest = Math.min(...indices.map((i) => result[i * 4]));
      if (hole) expect(darkest).toBe(255);
      else expect(darkest).toBeLessThan(80);
      expect(indices.some((i) => context.pageMask[i] === 1)).toBe(!hole);
    }
  },
);

it.each([false, true])(
  "treats a diagonal contact as editable only for confirmed margin readings (%s)",
  (side) => {
    const {
      page,
      block,
      owner,
      word,
      context,
      source,
      result,
      bubble,
      pos,
      center,
    } = crossing();
    const i = pos(center(75), 75);
    for (const d of [0, -1, 1, -width, width]) context.pageMask[i + d] = 0;
    finishDialogueContour({
      page,
      block,
      owner,
      original: source,
      result,
      changed: context.pageMask,
      segmentation: {
        imageWidth: width,
        imageHeight: height,
        detections: [bubble],
      },
      readingBounds: side ? word : undefined,
    });
    expect(result[4 * i] < 80).toBe(side);
    expect(context.pageMask[i]).toBe(Number(side));
  },
);

it.each([false, true])(
  "joins two tangents across a cleared side caption without copying glyphs (transposed %s)",
  async (horizontal) => {
    const { source, result, context, run, pos, center, edit } =
      crossing(horizontal);
    if (horizontal) edit.options.inpaintingEngine = { model: "qwen-image-2.1" };
    const original = Buffer.from(source),
      before = Buffer.from(result);
    await run();
    expect(source.equals(original)).toBe(true);
    let painted = 0;
    for (let i = 0; i < width * height; i++) {
      if (result[i * 4] === before[4 * i]) continue;
      expect(context.pageMask[i]).toBe(1);
      expect(result[4 * i + 3]).toBe(255);
      painted++;
    }
    expect(painted).toBeGreaterThan(120);
    expect(painted).toBeLessThan(288);
    for (let y = 59; y <= 115; y++) {
      const x = center(y);
      expect(
        Math.min(...[-2, -1, 0, 1, 2].map((d) => result[pos(x + d, y) * 4])),
      ).toBeLessThan(80);
      expect(result[pos(51, y) * 4]).toBe(255);
    }
    const once = Buffer.from(result);
    await run();
    expect(result.equals(once)).toBe(true);
  },
);
it.each([
  "no edit",
  "unselected",
  "manual",
  "other block",
  "protected",
  "flat paper",
  "no boundary",
  "faint label",
  "sound",
  "unrelated mask",
  "straight",
] as const)("does not draw a line through %s", async (kind) => {
  const {
    page,
    block,
    context,
    source,
    result,
    bubble,
    logits,
    edit,
    pos,
    run,
  } = crossing();
  switch (kind) {
    case "no edit":
      context.pageMask.fill(0);
      break;
    case "unselected":
      context.validationBlockIds = [];
      break;
    case "manual":
      if (block.bubbleLayout) block.bubbleLayout.origin = "manual";
      break;
    case "other block":
      page.blocks.push({ ...block, id: "neighbour", textRole: "sound" });
      break;
    case "protected":
      edit.options.protectedMask = new Uint8Array(width * height);
      for (let x = 36; x < 100; x++) edit.options.protectedMask[pos(x, 80)] = 1;
      break;
    case "flat paper":
      source.fill(255);
      break;
    case "no boundary":
      logits.fill(1);
      break;
    case "faint label":
      bubble.score = 0.3;
      break;
    case "sound":
      block.textRole = "sound";
      break;
    case "unrelated mask":
      if (edit.options.typographySegmentation)
        edit.options.typographySegmentation.imageHeight++;
      break;
    case "straight":
      result.fill(255);
      for (let y = 10; y < 164; y++)
        if (y < 59 || y > 115) result.fill(8, pos(62, y) * 4, pos(65, y) * 4);
      break;
  }
  const before = Buffer.from(result);
  await run();
  expect(result.equals(before)).toBe(true);
});
it.each([false, true])(
  "reserves a neighbouring sound when joining two verified gaps in a panel (%s)",
  (overlap) => {
    const {
      page,
      block,
      owner,
      word,
      context,
      source,
      result,
      bubble,
      pos,
      center,
    } = crossing();
    const tip = (y: number, sign: number) => ({
      x: center(y),
      y,
      dx: 0,
      dy: sign,
      shade: 10,
      width: 2,
      noise: 0,
      length: 14,
    });
    const links = [59, 87].map((y) =>
      sampleContour(tip(y, 1), tip(y + 28, -1), 28, 9),
    );
    const other = { x: overlap ? 91 : 102, y: 59, w: 20, h: 32 };
    page.blocks.push({
      ...block,
      id: "unselected",
      textRole: "sound",
      bbox: pixelsToBbox(other, width, height),
    });
    const protectedMask = new Uint8Array(width * height);
    const keep = pos(center(70), 70);
    protectedMask[keep] = 1;
    const restore = measuredPanelJoin(
      {
        page,
        block,
        owner,
        readingBounds: word,
        original: source,
        result,
        protectedMask,
        changed: context.pageMask,
        segmentation: {
          imageWidth: width,
          imageHeight: height,
          detections: [bubble],
        },
      },
      links,
    );
    expect(!!restore).toBe(!overlap);
    const before = Buffer.from(result);
    restore?.();
    expect(result.equals(before)).toBe(overlap);
    expect(result[keep * 4]).toBe(255);
    if (!overlap) expect(result[pos(center(74), 74) * 4]).toBeLessThan(255);
  },
);

function balloonJoin(rotated: boolean) {
  const original = Buffer.alloc(4 * width * height, 255),
    result = Buffer.from(original);
  const changed = new Uint8Array(width * height);
  const address = (p: number, t: number) =>
    rotated ? p * width + t : t * width + p;
  const makeMask = () => ({
    bounds: { x: 0, y: 0, w: width, h: height },
    data: new Uint8Array(width * height),
  });
  const a = makeMask(),
    b = makeMask();
  const center = (t: number) => 80 - Math.max(0, 80 - t);
  for (let t = 20; t < 135; t++)
    for (let p = 10; p < 165; p++) {
      const i = address(p, t),
        edge = center(t);
      if (p <= edge) a.data[i] = 1;
      if (p >= 83 + Math.max(0, 80 - t)) b.data[i] = 1;
      if (t >= 80 || Math.abs(p - edge) > 1) continue;
      original.fill(10, i * 4, i * 4 + 3);
      if (t >= 50) changed[i] = 1;
      else result.fill(10, i * 4, i * 4 + 3);
    }
  const tip = {
    x: 80,
    y: 80,
    dx: rotated ? 1 : 0,
    dy: rotated ? 0 : 1,
    noise: 0,
    width: 3,
    shade: 10,
    length: 14,
  };
  const end = {
    ...tip,
    x: rotated ? 121 : 87,
    y: rotated ? 87 : 121,
    dx: rotated ? -0.96 : -0.28,
    dy: rotated ? -0.28 : -0.96,
  };
  const arc = contourArc(tip, end, Math.hypot(41, 7));
  if (!arc) throw new Error("Missing traced arc");
  return {
    o: { page: { width, height }, original, result, changed },
    a,
    b,
    arc,
    address,
    center,
  };
}

it.each([
  "upright",
  "sideways",
  "protected",
  "single balloon",
  "eroded",
  "ambiguous",
] as const)(
  "restores a real second limb only with unbroken pen on both ends (%s)",
  (kind) => {
    const { o, a, b, arc, address, center } = balloonJoin(kind === "sideways");
    const masks = kind === "single balloon" ? [a] : [a, b];
    if (kind === "ambiguous") masks.push(b);
    if (kind === "eroded")
      o.original.fill(
        255,
        4 * address(center(66) - 1, 66),
        4 * address(center(66) + 2, 66),
      );
    const before = Buffer.from(o.result);
    const lock = address(center(64), 64);
    restoreJoinedContour(
      o,
      arc,
      masks,
      (i) => kind !== "protected" || i !== lock,
    );
    const repaired = kind === "upright" || kind === "sideways";
    expect(o.result.equals(repaired ? o.original : before)).toBe(true);
  },
);
