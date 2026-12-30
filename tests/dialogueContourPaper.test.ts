import { expect, it } from "vitest";
import { finishDialogueContour } from "../src/main/inpainting/dialogueContour";
import { recoverScreenedContour } from "../src/main/inpainting/dialogueContourPaper";
import { contourEnds } from "../src/main/inpainting/dialogueContourTrace";
import { paperScene, plane } from "./fixtures/dialoguePaper";
import { pixelsToBbox } from "../src/shared/bboxNormalization";

function greyPattern(x: number, y: number, dx: number) {
  const gap = y >= 95 && y <= 184;
  const dots = x % 5 < 2 && y % 5 < 2;
  const original = gap && Math.abs(dx) < 9 && y % 12 < 7;
  const edge = !gap && Math.abs(dx) <= 1;
  return { gap, dots, original, edge };
}

function screenedAside(mirror = false) {
  const scene = paperScene({ x: 94, y: 85, w: 76, h: 112 }, 26);
  const { page, word, width, height, bitmap, b, layout, detect, segmentation } =
    scene;
  b.sourceText = "よしっ";
  b.bubbleLayout = layout;
  const at = (x: number, y: number) => y * width + x;
  const owner = plane(word),
    changed = new Uint8Array(width * height);
  const result = Buffer.from(bitmap);
  const balloon = detect("bubble", { x: 20, y: 21, w: 235, h: 249 }, false);
  const print = detect("text", word, false);
  const center = (y: number) =>
    Math.round(132 + ((mirror ? 1 : -1) * (y - 142) ** 2) / 265);
  for (let y = 21; y < 270; y++)
    for (let x = 20; x < 255; x++) {
      const i = at(x, y),
        dx = (x - center(y)) * (mirror ? -1 : 1);
      const inside = dx <= 0;
      if (inside) balloon[i] = 10;
      const { gap, dots, original, edge } = greyPattern(x, y, dx);
      if (original) print[i] = 10;
      const dark = original || edge || (dx > 6 && dots);
      if (dark) bitmap.fill(12, 4 * i, 4 * i + 3);
      if (gap && Math.abs(dx) <= 11) changed[i] = 1;
      // The predicted exterior pattern leaks through the missing contour.
      if (edge || (dots && dx > (gap ? -10 : 6)))
        result.fill(15, 4 * i, 4 * i + 3);
    }
  const protectedMask = new Uint8Array(changed.length);
  const field = {
    page,
    owner,
    original: bitmap,
    result,
    changed,
    protectedMask,
    block: b,
    segmentation,
  };
  const run = () => finishDialogueContour(field);
  const ends = contourEnds(result, page, word, 26);
  return {
    ...scene,
    owner,
    result,
    changed,
    protectedMask,
    field,
    balloon,
    print,
    at,
    center,
    ends,
    run,
  };
}

it.each([true, false])(
  "joins a screened contour while restoring only the white paper on its interior (mirror %s)",
  (mirror) => {
    const {
      result,
      run,
      bitmap,
      width,
      height,
      center,
      at,
      protectedMask,
      ends,
    } = screenedAside(mirror);
    expect(ends.length).toBeGreaterThanOrEqual(2);
    const before = Buffer.from(result),
      source = Buffer.from(bitmap);
    const sign = mirror ? -1 : 1;
    const reserved =
      [5, 6, 7, 8, 9]
        .map((d) => at(center(140) - d * sign, 140))
        .find((i) => before[4 * i] < 20) ?? -1;
    expect(before[reserved * 4]).toBe(15);
    protectedMask[reserved] = 1;
    run();
    let repaired = 0,
      exterior = 0,
      changed = 0;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = at(x, y);
        if (result[i * 4] === before[i * 4]) continue;
        changed++;
        if ((x - center(y)) * sign > 6) exterior++;
        if ((x - center(y)) * sign < -4 && result[i * 4] > 247) repaired++;
      }
    expect(changed).toBeGreaterThan(125);
    expect(exterior).toBe(0);
    expect(repaired).toBeGreaterThan(35);
    expect(result[reserved * 4]).toBe(before[reserved * 4]);
    expect(source.equals(bitmap)).toBe(true);
    const once = Buffer.from(result);
    run();
    expect(result.equals(once)).toBe(true);
  },
);

it.each([
  "source",
  "manual",
  "notCleared",
  "otherText",
  "solid",
  "owner",
  "protected",
  "bubble",
  "double",
  "noisy",
])(
  "requires a unique uninterrupted print and two verified surfaces (%s)",
  (reason) => {
    const {
      field,
      ends,
      word,
      center,
      at,
      bitmap,
      result,
      segmentation,
      balloon,
    } = screenedAside();
    const [bubble] = segmentation.detections;
    if (reason === "source") field.block.sourceText = "";
    if (reason === "notCleared") field.changed.fill(0);
    if (reason === "otherText")
      segmentation.detections.push({
        ...segmentation.detections[1],
        box: [120, 106, 147, 119],
      });
    if (reason === "solid")
      for (let y = 68; y < 208; y++)
        bitmap.fill(255, 4 * at(147, y), 4 * at(225, y));
    if (reason === "owner") field.owner.data.fill(0);
    if (reason === "protected")
      field.protectedMask.fill(
        1,
        at(center(132) - 9, 132),
        at(center(132) + 9, 132),
      );
    if (reason === "bubble") balloon.fill(10);
    if (reason === "double") ends.push(...ends);
    if (reason === "noisy") for (const p of ends) p.noise = 1;
    const before = Buffer.from(result);
    const readingBounds = reason === "manual" ? word : undefined;
    expect(
      recoverScreenedContour(
        { ...field, readingBounds },
        word,
        ends,
        [bubble],
        [],
      ),
    ).toBeUndefined();
    expect(result.equals(before)).toBe(true);
  },
);

function motionLine() {
  const r = { x: 70, y: 80, w: 64, h: 100 };
  const {
    b,
    layout,
    page,
    bitmap,
    width,
    height,
    segmentation,
    detect,
    paint,
  } = paperScene(r);
  b.bubbleLayout = layout;
  const at = (x: number, y: number) => y * width + x;
  const owner = plane(r),
    result = Buffer.from(bitmap);
  detect("bubble", { x: 60, y: 50, w: 144, h: 200 });
  const changed = new Uint8Array(width * height),
    protectedMask = new Uint8Array(changed.length);
  paint(85, 103, 6, 16, 30);
  paint(96, 103, 4, 16, 25);
  for (let y = 102; y < 120; y++)
    for (let x = 74; x < 118; x++) {
      const i = at(x, y);
      changed[i] = 1;
      if (x >= 80 && x <= 107 && y === 106 + Math.floor((x - 80) / 4))
        result.fill(191, i * 4, i * 4 + 3);
    }
  const field = {
    page,
    owner: { ...owner, outlinedReading: owner },
    block: b,
    original: bitmap,
    result,
    changed,
    protectedMask,
    segmentation,
  };
  const run = () => finishDialogueContour(field);
  return { field, result, bitmap, page, protectedMask, at, run };
}

it("removes an isolated generated line across cleared ink on native white balloon paper", () => {
  const { result, run } = motionLine();
  run();
  expect(result.every((v) => v === 255)).toBe(true);
});

it.each(["protected", "peer", "unowned", "dark", "ink", "tinted", "paper"])(
  "keeps an entire ambiguous line intact (%s)",
  (reason) => {
    const { field, at, run, result, bitmap, page, protectedMask } =
      motionLine();
    const i = at(92, 109);
    if (reason === "protected") protectedMask[i] = 1;
    if (reason === "unowned") field.changed[i] = 0;
    if (reason === "dark") result.fill(12, i * 4, i * 4 + 3);
    if (reason === "tinted") bitmap[i * 4] = 60;
    if (reason === "peer")
      page.blocks.push({
        ...field.block,
        id: "dialogue",
        bbox: pixelsToBbox(
          { x: 90, y: 96, w: 17, h: 44 },
          page.width,
          page.height,
        ),
      });
    if (reason === "ink") result.copy(bitmap);
    if (reason === "paper")
      for (let y = 100; y < 121; y++)
        bitmap.fill(181, 4 * at(78, y), 4 * at(115, y));
    const prior = Buffer.from(result);
    run();
    expect(result.equals(prior)).toBe(true);
  },
);
