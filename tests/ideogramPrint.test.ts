import { expect, it } from "vitest";
import {
  calibrateIdeogramCrop,
  restoreSolidPaper,
} from "../src/main/inpainting/ideogramPaper";
import { resolvePrintSelection } from "../src/main/inpainting/ideogramOutline";
import { transferScreen } from "../src/main/inpainting/ideogramScreen";
import { distanceToMask } from "../src/main/inpainting/pageMaskComposite";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";

// A white keyline covers a periodic screen and sections of an oblique rule.
// The unlettered source is retained only for assertions and simulated edits.
function printedSound(rim: number, extension = 0) {
  const width = 448,
    height = 256;
  const bounds = { x: 66, y: 82 - extension, w: 324, h: 92 + 2 * extension };
  const face = new Uint8Array(width * height);
  for (let y = 98 - extension; y < 158 + extension; y++)
    for (let x = 86; x <= 354; x += 65)
      face.fill(1, y * width + x, y * width + x + 31);
  const distance = distanceToMask(face, width, height);
  const original = Buffer.alloc(4 * face.length, 255);
  const clean = Buffer.from(original);
  const stencil = Uint8Array.from(distance, (d) => Number(d <= rim));
  for (let i = 0; i < face.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    const dot = x % 8 < 2 && y % 8 < 2;
    const line = (y + Math.floor(x / 3)) % 71 < 3;
    const tone = line ? 31 : dot ? 118 : 255;
    const printed = face[i] ? 10 + (i % 15) : stencil[i] ? 255 : tone;
    original.fill(printed, 4 * i, 4 * i + 3);
    clean.fill(tone, 4 * i, 4 * i + 3);
  }
  const page = makePage();
  page.width = width;
  page.height = height;
  const block = page.blocks[0];
  block.bbox = {
    x: (bounds.x * 1000) / width,
    y: (bounds.y * 1000) / height,
    w: (bounds.w * 1000) / width,
    h: (bounds.h * 1000) / height,
  };
  block.textRole = "sound";
  block.sourceText = "ガチャン";
  block.fontSizePx = 66;
  const options = {
    page,
    block,
    bitmap: original,
    width,
    height,
    conditionOnTypography: true,
    segmentation: { imageWidth: width, imageHeight: height, detections: [] },
    regionMask: { bounds, data: new Uint8Array(bounds.w * bounds.h).fill(1) },
    sourceRect: bounds,
    fallbackConstraint: null,
  };
  return { options, crop: { width, height, original, stencil }, clean, face };
}

it("completes the missing screen only on a measured white border and leaves adjacent ink unselected", () => {
  const { options, crop, clean } = printedSound(12);
  const before = resolvePrintSelection(options, false).modelMask;
  const result = resolvePrintSelection(options, true);
  const after = result.modelMask;
  expect(after.bounds).toEqual(before.bounds);
  const rect = options.sourceRect;
  expect(result.compositeMask).toBe(after);
  expect(result.constraint).toBe(after);
  let added = 0,
    lost = 0,
    protectedInk = 0,
    dots = 0,
    exterior = 0;
  const { x, y, w } = after.bounds;
  for (let k = 0; k < after.data.length; k++) {
    if (before.data[k] && !after.data[k]) lost++;
    if (before.data[k] || !after.data[k]) continue;
    const u = x + (k % w),
      v = y + Math.floor(k / w);
    if (
      u < rect.x ||
      v < rect.y ||
      u >= rect.x + rect.w ||
      v >= rect.y + rect.h
    )
      exterior++;
    const i = v * crop.width + u;
    added++;
    if (crop.original[4 * i] < 96) protectedInk++;
    if (crop.original[4 * i] === 255 && clean[4 * i] === 118) dots++;
  }
  expect({ lost, protectedInk, exterior }).toEqual({
    lost: 0,
    protectedInk: 0,
    exterior: 0,
  });
  expect(dots).toBeGreaterThan(60);
  expect(added).toBeLessThanOrEqual(0.13 * before.data.filter(Boolean).length);
});

it("preserves the previous selection if the original outline is complete or the print has colour", () => {
  for (const rim of [8, 12]) {
    const { options } = printedSound(rim);
    if (rim === 12) options.bitmap[0] = 0;
    const actual = resolvePrintSelection(options, true).modelMask;
    const baseline = resolvePrintSelection(options, false).modelMask;
    expect(actual.bounds).toEqual(baseline.bounds);
    expect(Buffer.from(actual.data).equals(baseline.data)).toBe(true);
  }
});

function detectedBrush(rim: number) {
  const { options, face } = printedSound(rim, 26);
  options.block.sourceText = "쿵";
  const { width, height, sourceRect: r } = options;
  const hit = makeFilledDetection("onomatopoeia", 1, [
    r.x,
    r.y,
    r.x + r.w,
    r.y + r.h,
  ]);
  hit.mask = {
    width,
    height,
    logits: Float32Array.from(face, (v) => (v ? 10 : -10)),
  };
  const segmentation = { ...options.segmentation, detections: [hit] };
  return { isolated: options, detected: { ...options, segmentation } };
}

it("recovers the interrupted screen from a matching brush without claiming the rest of its feather", () => {
  const { isolated, detected } = detectedBrush(7);
  const before = resolvePrintSelection(detected, false);
  expect(before.measuredBrush).toBe(true);
  const target = resolvePrintSelection(isolated, true);
  const plan = resolvePrintSelection(detected, true);
  expect(plan.modelMask.bounds).toEqual(target.modelMask.bounds);
  expect(Buffer.from(plan.modelMask.data).equals(target.modelMask.data)).toBe(
    true,
  );
  expect(plan.constraint).toBe(plan.modelMask);
  expect(plan.compositeMask).toBe(plan.modelMask);
  expect(plan.measuredBrush).toBeUndefined();
});

it.each([
  { rim: 9, left: 66, reason: "the screen has no measured interruption" },
  { rim: 7, left: 82, reason: "the rim extends past the selection" },
  { rim: 7, left: 97, reason: "the selection clips the printed face" },
])("keeps the detected brush when $reason", ({ rim, left }) => {
  const { detected } = detectedBrush(rim);
  const rect = detected.sourceRect;
  rect.w -= left - rect.x;
  rect.x = left;
  detected.block.bbox.x = (left * 1000) / detected.width;
  detected.block.bbox.w = (rect.w * 1000) / detected.width;
  const before = resolvePrintSelection(detected, false);
  const plan = resolvePrintSelection(detected, true);
  expect(plan.measuredBrush).toBe(true);
  expect(plan.modelMask.bounds).toEqual(before.modelMask.bounds);
  expect(Buffer.from(plan.modelMask.data).equals(before.modelMask.data)).toBe(
    true,
  );
  expect(
    Buffer.from(plan.compositeMask.data).equals(before.compositeMask.data),
  ).toBe(true);
});

it("preserves the original feather when a panel has no visible source lettering", () => {
  const { options } = printedSound(7);
  options.bitmap.fill(255);
  const before = resolvePrintSelection(options, false);
  const plan = resolvePrintSelection(options, true);
  expect(plan.modelMask).toBe(options.regionMask);
  expect(plan.featherPx).toBeGreaterThan(0);
  expect(plan.featherPx).toBe(before.featherPx);
  expect(plan.constraint).toBeNull();
});

it("restores screen density and oblique lines from visible source pixels despite a tinted, blurred edit", () => {
  const { crop, clean, face } = printedSound(12);
  const decoded = Buffer.from(clean);
  for (let i = 0; i < face.length; i++) {
    if (clean[4 * i] !== 31) decoded.set([222, 216, 210], 4 * i);
  }
  const screen = transferScreen(crop, decoded);
  expect(screen).toMatchObject({
    xStep: 8,
    yStep: 8,
    damage: 0,
    dot: 118,
    paper: 255,
  });
  const result = calibrateIdeogramCrop(crop, decoded);
  let outside = 0,
    dots = 0,
    lines = 0,
    miss = 0,
    wrong = 0;
  for (let i = 0; i < face.length; i++) {
    const p = 4 * i;
    if (!crop.stencil[i]) {
      if (crop.original.readUInt32LE(p) !== result.readUInt32LE(p)) outside++;
      continue;
    }
    if (face[i] && clean[p] === 118) dots++;
    if (face[i] && clean[p] === 31) lines++;
    if (clean.readUInt32LE(p) !== result.readUInt32LE(p)) {
      wrong++;
      if (face[i]) miss++;
    }
  }
  expect({ outside, miss }).toEqual({ outside: 0, miss: 0 });
  expect(wrong).toBeLessThan(12);
  expect(dots).toBeGreaterThan(450);
  expect(lines).toBeGreaterThan(300);
});

it("rejects unsupported line evidence and a broken dot lattice without changing the caller bitmap", () => {
  const { crop, clean } = printedSound(12);
  const target = Buffer.alloc(clean.length, 123);
  const flat = Buffer.alloc(clean.length, 255);
  expect(transferScreen(crop, flat, target)).toBeUndefined();
  for (let i = 0; i < crop.stencil.length; i++) {
    if (i % 19 === 0 && !crop.stencil[i])
      crop.original.fill(118, 4 * i, 4 * i + 3);
  }
  expect(transferScreen(crop, clean, target)).toBeUndefined();
  expect(target.equals(Buffer.alloc(clean.length, 123))).toBe(true);
});

it("matches the original phase on two-colour paper only when the edit supports the repeat", () => {
  const width = 256,
    height = 256;
  const stencil = new Uint8Array(width * height);
  const original = Buffer.alloc(stencil.length * 4, 255),
    clean = Buffer.from(original),
    decoded = Buffer.from(original);
  for (let i = 0; i < stencil.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    const shade = (x + 2 * y) % 13 < 4 ? 0xff1285ab : 0xffa5c7f0;
    stencil[i] = Number(x >= 38 && x <= 190 && y >= 37 && y <= 195);
    original.writeUInt32LE(stencil[i] ? 0xff202020 : shade, 4 * i);
    clean.writeUInt32LE(shade, 4 * i);
    decoded.writeUInt32LE(stencil[i] ? shade - 7 : shade, 4 * i);
  }
  const crop = { original, width, height, stencil };
  expect(calibrateIdeogramCrop(crop, decoded).equals(clean)).toBe(true);
  for (let i = 0; i < stencil.length; i++)
    if (stencil[i]) decoded.writeUInt32LE(0xff552222, 4 * i);
  expect(calibrateIdeogramCrop(crop, decoded).equals(decoded)).toBe(true);
});

it("accepts reversed lettering on solid stock and refuses exposed ink, coloured marks or alpha", () => {
  const width = 400,
    height = 256;
  const stencil = new Uint8Array(width * height);
  const paper = Buffer.alloc(
    stencil.length * 4,
    Buffer.from([17, 17, 17, 255]),
  );
  const original = Buffer.from(paper);
  for (let y = 24; y < 232; y++) {
    stencil.fill(1, y * width + 20, y * width + 380);
    if (y >= 74 && y < 182)
      original.fill(255, 4 * (y * width + 58), 4 * (y * width + 218));
  }
  const crop = { original, stencil, width, height };
  expect(restoreSolidPaper(crop)?.equals(paper)).toBe(true);
  const print = (84 * width + 58) * 4;
  original[print] = 12;
  expect(restoreSolidPaper(crop)).toBeUndefined();
  original[print] = 255;
  original[7] = 0;
  expect(restoreSolidPaper(crop)).toBeUndefined();
  original[7] = 255;
  original.fill(255, 4, 8);
  expect(restoreSolidPaper(crop)).toBeUndefined();
});
