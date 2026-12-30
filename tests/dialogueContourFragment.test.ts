import { expect, it } from "vitest";
import { finishDialogueContour } from "../src/main/inpainting/dialogueContour";
import { joinInterruptedPen } from "../src/main/inpainting/dialogueContourFragment";
import { contourEnds } from "../src/main/inpainting/dialogueContourTrace";
import { paperScene, plane } from "./fixtures/dialoguePaper";
import { pointInRect } from "../src/main/inpainting/maskGeometry";

function screen(x: number, y: number) {
  return x % 5 < 2 && y % 5 < 2 ? 105 : 255;
}

function mark(x: number, y: number) {
  return (
    (y >= 52 && y < 97 && x >= 207 && x <= 263 && x % 18 < 11) ||
    (y >= 117 && y <= 168 && x >= 206 && x < 239 && x % 22 < 10) ||
    (y >= 184 && y < 265 && x >= 209 && x <= 272 && y % 20 < 8)
  );
}

function shoulder(x: number) {
  if (x < 135 || x > 205) return;
  return x < 197 ? 79 - (197 - x) * 0.85 : 79 - (x - 197) * 0.85;
}

function outline(x: number, y: number) {
  const a = shoulder(x);
  if (a !== undefined && Math.abs(y - a) < 2.6) return true;
  if (y >= 106 && y <= 176 && Math.abs(x - 254 + 0.004 * (y - 141) ** 2) < 2)
    return true;
  return y >= 272 && y <= 335 && Math.abs(x - 255 + 0.44 * (y - 272)) < 2.15;
}

function covered(x: number, y: number, shell: boolean) {
  if (x < 195 || x >= 281 || y < 46 || y >= 283) return false;
  return !(shell && (y < 100 || y >= 272 || (y >= 134 && y <= 145)));
}

function scene(mirror = false) {
  const xcoord = (x: number) => (mirror ? 419 - x : x);
  const word = { x: xcoord(mirror ? 280 : 195), y: 46, w: 86, h: 237 };
  const s = paperScene(word, 39);
  const { b, layout, page, width, height, bitmap, segmentation, detect } = s;
  b.bubbleLayout = layout;
  const result = Buffer.from(bitmap);
  const owner = plane(word);
  const balloon = detect(
    "bubble",
    { x: xcoord(mirror ? 279 : 62), y: 48, w: 218, h: 282 },
    false,
  );
  const print = detect("text", word, false);
  const changed = new Uint8Array(width * height);
  const at = (x: number, y: number) => y * width + xcoord(x);
  for (let y = 0; y < height; y++)
    for (let x = 50; x < 360; x++) {
      const i = at(x, y);
      const shell = outline(x, y);
      const glyph = mark(x, y);
      if (glyph) print[i] = 10;
      if (y >= 54 && y <= 329 && x <= 249 && x > 62) balloon[i] = 10;
      const stock = x > 259 || y <= 88 ? screen(x, y) : 255;
      const base = glyph || shell ? 4 : stock;
      bitmap.fill(base, i * 4, i * 4 + 3);
      changed[i] = Number(covered(x, y, shell));
      const next = changed[i]
        ? y < 140 && x > 220
          ? screen(x, y)
          : 255
        : base;
      result.fill(next, i * 4, i * 4 + 3);
    }
  const field = {
    page,
    block: b,
    segmentation,
    owner,
    changed,
    original: bitmap,
    result,
    protectedMask: new Uint8Array(changed.length),
  };
  const ends = contourEnds(result, page, word, 39);
  const invoke = () =>
    joinInterruptedPen(field, word, ends, [segmentation.detections[0]], []);
  return { ...s, field, result, at, invoke, ends, print, balloon };
}

it.each([false, true])(
  "repairs the interrupted pen and matching screen (mirrored %s)",
  (mirror) => {
    const { field, result, bitmap, at, word, width } = scene(mirror);
    const before = Buffer.from(result),
      original = Buffer.from(bitmap);
    finishDialogueContour(field);
    let connected = 0,
      cleared = 0,
      dots = 0;
    for (let y = 82; y < 278; y++) {
      let hasInk = false;
      for (let x = 208; x < 275; x++) {
        const i = at(x, y);
        if (result[4 * i] < 65) hasInk = true;
        if (before[4 * i] < 190 && result[4 * i] > 248) cleared++;
      }
      if (hasInk) connected++;
    }
    for (let y = 53; y < 64; y++)
      for (let x = 218; x < 250; x++) {
        const i = at(x, y);
        if (before[4 * i] > 224 && result[4 * i] < 160 && screen(x, y) === 105)
          dots++;
      }
    expect(connected).toBeGreaterThan(187);
    expect(cleared).toBeGreaterThan(100);
    expect(dots).toBeGreaterThan(1);
    expect(bitmap.equals(original)).toBe(true);
    const outside = field.changed.some(
      (_, i) =>
        before[i * 4] !== result[i * 4] &&
        !pointInRect({ x: i % width, y: Math.floor(i / width) }, word),
    );
    expect(outside).toBe(false);
    const once = Buffer.from(result);
    finishDialogueContour(field);
    expect(result.equals(once)).toBe(true);
  },
);

it.each([
  "missing",
  "several",
  "low",
  "owner",
  "text",
  "print",
  "protected",
  "no shoulder",
  "plain",
  "uncollected",
])(
  "does not guess a missing contour with ambiguous evidence (%s)",
  (reason) => {
    const { field, ends, invoke, result, bitmap, at, width, print, balloon } =
      scene();
    const before = Buffer.from(result);
    if (reason === "missing") ends.length = 0;
    if (reason === "several") ends.push(...ends);
    if (reason === "low") field.segmentation.detections[0].score = 0.38;
    if (reason === "owner") balloon.fill(10);
    if (reason === "text") field.block.sourceText = "";
    if (reason === "print") print.fill(10);
    if (reason === "protected")
      field.protectedMask.fill(1, at(220, 224), at(278, 224));
    if (reason === "no shoulder")
      for (let y = 67; y < 83; y++)
        bitmap.fill(255, at(197, y) * 4, at(206, y) * 4);
    if (reason === "plain")
      for (let y = 95; y < 178; y++)
        bitmap.fill(255, at(260, y) * 4, at(329, y) * 4);
    if (reason === "uncollected")
      field.changed.fill(0, width * 182, width * 279);
    expect(invoke()).toBeUndefined();
    expect(result.equals(before)).toBe(true);
  },
);

it("restores the pen but keeps excluded paper and an unverified screen untouched", () => {
  const { field, result, bitmap, at, word, invoke } = scene();
  for (let y = 20; y < word.y; y++)
    bitmap.fill(255, 4 * at(190, y), 4 * at(340, y));
  for (let y = word.y; y < 162; y++)
    bitmap.fill(255, 4 * at(281, y), 4 * at(340, y));
  const reserved = at(230, 115);
  field.protectedMask[reserved] = 1;
  const before = Buffer.from(result);
  expect(invoke()).toBeDefined();
  expect(result[reserved * 4]).toBe(before[reserved * 4]);
  expect(before[reserved * 4]).toBeLessThan(150);
  expect(result[at(235, 115) * 4]).toBe(255);
  const stripe = (data: Buffer) =>
    data.subarray(4 * at(210, 60), 4 * at(272, 60));
  expect(stripe(result).equals(stripe(before))).toBe(true);
});
