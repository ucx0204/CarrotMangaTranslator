import { describe, expect, it } from "vitest";
import type {
  ComicDetectionBox,
  ComicPageDetection,
} from "../src/main/bubbleLayout/contracts";
import { letteringHints } from "../src/main/bubbleLayout/letteringHints";
import {
  parseLayoutForReview,
  parseKoharuLayoutOutputs,
} from "../src/main/bubbleLayout/outputs";

const side = 480;
const page = { width: side, height: side };
const box: ComicDetectionBox = [96, 96, 124, 156];
const scores = [0.2, 0.34, 0.1, 0.1];

function marked(mode: string, i: number, j: number) {
  const row = i % 30;
  const bar = j < 6 || j >= 22;
  if (mode === "rules") return bar;
  if (mode === "squares") return bar || row === 2 || row === 26;
  if (mode === "dots") return i % 4 === 0 && bar;
  if (mode === "solid") return true;
  if (mode === "thin") return j === 3 || j === 24;
  if (mode === "narrow" && j >= 13) return false;
  const cross = row === 5 || row === 12 || row === 13;
  return bar || cross || (row > 17 && j < 10);
}
function strokes(
  mode:
    | "letters"
    | "rules"
    | "squares"
    | "dots"
    | "single"
    | "outside"
    | "weak"
    | "thin"
    | "solid"
    | "narrow" = "letters",
  horizontal = false,
) {
  const logits = new Float32Array(side * side).fill(-5);
  for (let i = 0; i < 60; i++) {
    const row = i % 30;
    if (mode === "single" && i >= 30) continue;
    if (row < 2 || row > 26) continue;
    for (let j = 3; j < 25; j++) {
      if (!marked(mode, i, j)) continue;
      const x = 96 + (horizontal ? i : j),
        y = 96 + (horizontal ? j : i);
      logits[y * side + x] = mode === "weak" ? 1 : 6;
    }
  }
  if (mode === "outside") logits.fill(5, side * 80, side * 95);
  return { logits, ...page };
}
function probe(
  mask = strokes(),
  legacy: ComicPageDetection[] = [],
  bounds = box,
  score = scores,
  n = 1,
) {
  return letteringHints(
    page,
    legacy,
    (q, i) => (q < n ? score[i] : 0),
    () => bounds,
    () => mask,
  );
}
function sparse(mask = strokes()) {
  const dets = new Float32Array(1200),
    labels = new Float32Array(1500).fill(-20);
  const [x, y, r, b] = box;
  dets.set([
    (x + r) / 2 / side,
    (y + b) / 2 / side,
    (r - x) / side,
    (b - y) / side,
  ]);
  labels.set(scores.map((s) => Math.log(s / (1 - s))));
  return {
    dets: { data: dets, dims: [1, 300, 4] },
    labels: { data: labels, dims: [1, 300, 5] },
    masks: { data: mask.logits, dims: [1, 1, side, side] },
    queries: { data: new Uint32Array([0]), dims: [1] },
  };
}
describe("separate drawing guides", () => {
  it("keeps only an unclaimed multi-stroke area in either writing direction", () => {
    expect(probe()).toEqual([box]);
    const wide: ComicDetectionBox = [96, 96, 156, 124];
    expect(probe(strokes("letters", true), [], wide)).toEqual([wide]);
    const over: ComicPageDetection = {
      labelId: 0,
      label: "text",
      box,
      score: 1,
      mask: strokes(),
    };
    expect(probe(strokes(), [over])).toEqual([]);
    const nearby: ComicPageDetection = { ...over, box: [20, 20, 70, 75] };
    expect(probe(strokes(), [nearby])).toEqual([]);
    expect(probe(strokes(), [{ ...nearby, mask: undefined }])).toEqual([]);
    expect(
      probe(strokes(), [
        { ...nearby, mask: { ...page, logits: new Float32Array(side * side) } },
      ]),
    ).toEqual([box]);
    expect(probe(strokes(), [{ ...over, labelId: 3, label: "panel" }])).toEqual(
      [box],
    );
  });
  it("does not admit stripes, badges, sparse spots or clipped masks", () => {
    for (const m of [
      "rules",
      "squares",
      "dots",
      "single",
      "outside",
      "weak",
      "thin",
      "solid",
      "narrow",
    ] as const)
      expect(probe(strokes(m)), m).toEqual([]);
    const mask = strokes();
    mask.logits.fill(0);
    expect(probe(mask)).toEqual([]);
  });
  it("rejects overlap, borderline ambiguity, frame edges and crowded pools", () => {
    for (const limits of [
      [0.1, 0.39, 0, 0],
      [0.3, 0.35, 0, 0],
      [0.2, 0.25, 0, 0],
      [0.2, 0.41, 0, 0],
      [0.125, 0.27, 0, 0],
      [0.2, 0.35, 0.5, 0],
      [0.2, 0.35, 0, 0.5],
      [NaN, 0.35, 0, 0],
    ])
      expect(probe(strokes(), [], box, limits)).toEqual([]);
    for (const b of [
      [0, 20, 60, 40],
      [1, 0, 60, 40],
      [20, 1, 480, 60],
      [20, 420, 45, 480],
      [40, 30, 65, 53],
      [20, 20, 25, 80],
      [10, 10, 60, 60],
    ] as ComicDetectionBox[])
      expect(probe(strokes(), [], b)).toEqual([]);
    expect(probe(strokes(), [], box, scores, 2)).toEqual([]);
    expect(probe(strokes(), [], box, scores, 5)).toEqual([]);
    expect(
      letteringHints(
        page,
        [],
        (_, k) => scores[k],
        () => null,
        () => strokes(),
      ),
    ).toEqual([]);
  });
  it("preserves ordinary detections and input buffers when the optional plane is unavailable or non-finite", () => {
    const data = sparse();
    const before = data.masks.data.slice();
    const result = parseLayoutForReview(data, page);
    expect(result.detections).toEqual(parseKoharuLayoutOutputs(data, page));
    expect(result.detections).toEqual([]);
    expect(result.letteringHints?.length).toBe(1);
    expect(data.masks.data.every((v, i) => v === before[i])).toBe(true);
    data.masks.data[0] = Number.NaN;
    expect(parseLayoutForReview(data, page)).toEqual({ detections: [] });
    data.queries.data[0] = 1;
    expect(parseLayoutForReview(data, page)).toEqual({ detections: [] });
  });
});
it("can nominate a small leading reading without claiming a sparse mask or reclassifying it as an effect", () => {
  const input = sparse();
  // q0 is below both detector thresholds. Only the true body and balloon
  // have mask planes, as on a sparse accelerator.
  input.queries = { data: Uint32Array.of(1, 2), dims: [2] };
  input.masks = {
    data: new Float32Array(2 * side * side).fill(6),
    dims: [1, 2, side, side],
  };
  const add = (q: number, label: number, [x, y, r, b]: ComicDetectionBox) => {
    input.dets.data.set(
      [(x + r) / 2 / side, (y + b) / 2 / side, (r - x) / side, (b - y) / side],
      4 * q,
    );
    input.labels.data[5 * q + label] = 6;
  };
  add(1, 0, [45, 100, 89, 191]);
  add(2, 2, [25, 71, 119, 221]);
  const layout = parseLayoutForReview(input, page);
  expect(layout.detections).toEqual(parseKoharuLayoutOutputs(input, page));
  expect(layout.detections.map((d) => d.label)).toEqual(["text", "bubble"]);
  expect("rimReadings" in layout && layout.rimReadings).toMatchObject([
    { query: 0 },
  ]);
  input.labels.data[12] = -22;
  expect(parseLayoutForReview(input, page)).not.toHaveProperty("rimReadings");
});
