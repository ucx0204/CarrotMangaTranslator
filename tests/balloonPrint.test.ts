import { expect, it } from "vitest";
import { balloonPrint } from "../src/main/bubbleLayout/balloonPrint";
import { exposeHints } from "../src/main/bubbleLayout/letteringReview";
import type { ComicPageDetectionResult } from "../src/main/bubbleLayout/contracts";
import { recoverBalloonReadings } from "../src/main/textDetection/balloonReadings";
import { buildHayaiRegionManifest } from "../src/main/textDetection/hayaiRegionGeometry";
import { buildStripManifest } from "../src/main/textDetection/stripManifest";

function balloons() {
  const page: ComicPageDetectionResult = {
    imageWidth: 1000,
    imageHeight: 1000,
    detections: [
      {
        label: "bubble",
        labelId: 1,
        score: 0.94,
        box: [80, 80, 350, 350],
        mask: {
          width: 100,
          height: 100,
          logits: new Float32Array(10_000).fill(1),
        },
      },
    ],
  };
  const bitmap = Buffer.alloc(4_000_000, 255);
  const letter = (x: number, y: number) => {
    for (let i = 0; i < 20; i++) {
      const p = 4 * ((y + i) * 1000 + x);
      for (let j = 0; j < 17; j++)
        if (j < 3 || j > 13 || (i >= 9 && i <= 11))
          bitmap.fill(0, p + 4 * j, p + 4 * j + 3);
    }
  };
  for (const x of [150, 177, 290])
    for (let y = 120; y < 220; y += 25) letter(x, y);
  const text = {
    label: "text" as const,
    labelId: 0 as const,
    score: 0.8,
    box: [282, 110, 317, 236] as [number, number, number, number],
  };
  page.detections.push(text);
  return { page, bitmap, read: () => balloonPrint(page, bitmap) };
}

it("reads the unclaimed half of a balloon without duplicating its detected column", () => {
  const { page, read } = balloons();
  expect(read()).toEqual([[150, 120, 194, 215]]);
  page.detections.push({
    label: "onomatopoeia",
    labelId: 2,
    score: 0.7,
    box: [147, 110, 200, 221],
  });
  expect(read()).toEqual([]);
});

it("offers the same dialogue to a full run and an explicit re-detection without caching it for other tools", () => {
  const { page, bitmap, read } = balloons();
  const first = exposeHints(page, true, bitmap);
  expect(first.balloonReadings).toEqual(read());
  expect(exposeHints(page, "dialogue", bitmap).balloonReadings).toEqual(
    first.balloonReadings,
  );
  expect(page.balloonReadings).toBeUndefined();
  expect(exposeHints(first, false)).toEqual(page);
  bitmap[3] = 0;
  expect(exposeHints(first, "dialogue", bitmap)).toEqual(page);
});

it("requires mask coverage, white separation and enough independent characters", () => {
  const { page, read, bitmap } = balloons();
  const d = page.detections[0];
  d.score = 0.5;
  expect(read()).toEqual([]);
  d.score = 0.89;
  d.mask?.logits.fill(-1);
  expect(read()).toEqual([]);
  d.mask?.logits.fill(1);
  expect(balloonPrint(page, bitmap.subarray(0, 34))).toEqual([]);
  for (let i = 0; i < bitmap.length; i += 4)
    if (bitmap[i] === 255) bitmap.fill(212, i, i + 3);
  expect(read()).toEqual([]);
});

it("follows detached large print on the same paper and stops at a crossing stroke", () => {
  const { bitmap, page, read } = balloons();
  bitmap.fill(255);
  const mark = (x: number, y: number, w: number, h: number) => {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) {
        const start = 4 * (j * page.imageWidth + i);
        bitmap.fill(0, start, start + 3);
      }
  };
  for (const y of [120, 145, 170, 195]) {
    mark(150, y, 4, 20);
    mark(174, y, 4, 20);
    mark(150, y + 9, 28, 3);
  }
  mark(160, 104, 6, 8);
  mark(160, 224, 6, 8);
  mark(208, 118, 1, 31);
  page.detections.push({ ...page.detections[1], box: [430, 80, 470, 315] });
  expect(read()).toEqual([[150, 104, 178, 232]]);
  mark(110, 224, 114, 2);
  expect(read()).toEqual([[150, 104, 178, 215]]);
});

it("bounds review on an invalid, oversized, crowded or noisy balloon", () => {
  const { bitmap, page, read } = balloons();
  const bubble = page.detections[0];
  for (const box of [
    [-1, 0, 200, 340],
    [0, 0, 980, 980],
  ]) {
    page.detections[0] = { ...bubble, box: [box[0], box[1], box[2], box[3]] };
    expect(read()).toEqual([]);
  }
  page.detections = Array.from({ length: 9 }, () => bubble);
  expect(read()).toEqual([]);
  page.detections = [bubble];
  bitmap.fill(255);
  for (let y = 100; y < 320; y += 22)
    for (let x = 105; x < 330; x += 20)
      for (let j = y; j < y + 6; j++)
        for (let i = x; i < x + 6; i++) {
          const k = 4 * (j * 1000 + i);
          bitmap.fill(0, k, k + 3);
        }
  expect(read()).toEqual([]);
});

it("keeps detector evidence immutable and resolves one clipped word into one OCR target", () => {
  const { page, read } = balloons();
  const base = buildHayaiRegionManifest(page);
  base.dialogueRegions.push({
    id: 1,
    regionId: "D001",
    kind: "dialogue",
    bbox: [210, 90, 300, 310],
    detectorConfidence: 0.8,
    sourceDetectionIds: ["T002"],
  });
  const saved = structuredClone(base);
  page.balloonReadings = [...read(), [290, 125, 315, 160]];
  const { manifest, printEvidence } = recoverBalloonReadings(base, page);
  expect(base).toEqual(saved);
  expect(manifest.dialogueRegions.map((r) => [r.regionId, r.bbox])).toEqual([
    ["D001", [210, 90, 318, 310]],
    ["D002", [147, 117, 197, 218]],
  ]);
  expect(printEvidence?.get(1)).toEqual({ clippedInk: [290, 125, 315, 160] });
  expect(printEvidence?.get(2)).toBe("pending");
  expect(recoverBalloonReadings(manifest, page).manifest).toBe(manifest);
});

it("binds a trailing mark inside an expanded OCR box without touching the middle of a reading", () => {
  const { page } = balloons();
  const base = buildHayaiRegionManifest(page);
  base.dialogueRegions.push({
    id: 1,
    regionId: "D001",
    kind: "dialogue",
    bbox: [282, 110, 317, 275],
    sourceDetectionIds: ["T002"],
    detectorConfidence: 0.8,
  });
  page.balloonReadings = [[291, 156, 302, 202]];
  expect(recoverBalloonReadings(base, page).printEvidence).toBeUndefined();
  page.balloonReadings = [[291, 239, 302, 271]];
  const result = recoverBalloonReadings(base, page);
  expect(result.manifest.dialogueRegions).toEqual(base.dialogueRegions);
  expect(result.printEvidence?.get(1)).toEqual({
    clippedInk: page.balloonReadings[0],
  });
  page.balloonReadings.push([291, 241, 302, 271]);
  expect(recoverBalloonReadings(base, page)).toEqual(result);
  page.detections[1].verifiedColumn = "margin";
  expect(recoverBalloonReadings(base, page).printEvidence?.get(1)).toBe(
    "margin",
  );
});

it("keeps split OCR boxes, source indices and reading order when restoring a tall page", () => {
  const { page } = balloons();
  page.detections[1].mask = {
    width: 10,
    height: 20,
    logits: new Float32Array(200),
    strip: { y: 100, height: 200, first: 0, rows: 20 },
  };
  const merged = buildStripManifest(page, buildHayaiRegionManifest, (part) => {
    const manifest = buildHayaiRegionManifest({ ...part, detections: [] });
    manifest.dialogueRegions.push({
      id: 5,
      regionId: "D005",
      kind: "dialogue",
      bbox: part.detections[0].box,
      recognitionBboxes: [
        [282, 10, 317, 70],
        [282, 72, 317, 136],
      ],
      detectorConfidence: 0.8,
      sourceDetectionIds: ["T001"],
    });
    return manifest;
  });
  expect(merged.dialogueRegions).toMatchObject([
    {
      id: 1,
      regionId: "D001",
      bbox: [282, 110, 317, 236],
      recognitionBboxes: [
        [282, 110, 317, 170],
        [282, 172, 317, 236],
      ],
      sourceDetectionIds: ["T002"],
    },
  ]);
});

it("never promotes a reviewed effect, overlapping owners or a single square", () => {
  const { page } = balloons();
  const base = buildHayaiRegionManifest(page);
  base.effectRegions.push({
    id: 1,
    regionId: "FX001",
    kind: "effect",
    bbox: [155, 160, 175, 200],
    detectorConfidence: 0.6,
    sourceDetectionIds: [],
  });
  page.balloonReadings = [
    [150, 120, 194, 215],
    [280, 280, 320, 320],
  ];
  expect(recoverBalloonReadings(base, page)).toEqual({ manifest: base });
});
