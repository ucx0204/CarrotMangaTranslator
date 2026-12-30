import { expect, it } from "vitest";
import {
  distanceFromMaskBoundary,
  erodeBinaryMask,
} from "../src/main/bubbleLayout/bubbleDistanceTransform";
import {
  extractPromptedMaskRegions,
  fillEnclosedMaskHoles,
} from "../src/main/bubbleLayout/bubbleMaskComponents";
import {
  buildMaskFromStrokes,
  maskComponents,
  sanitizeMaskStrokes,
  visitMaskComponents,
} from "../src/main/inpainting/rasterMasks";

function grid(...rows: string[]) {
  return Uint8Array.from(rows.join(""), Number);
}

it("keeps exterior channels open and fills only four-connected cavities in a cropped view", () => {
  const page = new Uint8Array(51).fill(255);
  const mask = page.subarray(4, 46);
  mask.set(
    grid("0788880", "8008008", "8088808", "8880808", "8080808", "8088808"),
  );
  const before = page.slice();
  const filled = fillEnclosedMaskHoles(mask, 7, 6);
  expect(filled).toEqual(
    grid("0788880", "8118008", "8188808", "8881808", "8081808", "8088808"),
  );
  expect(page).toEqual(before);
  const line = Uint8Array.of(255, 0, 1, 0, 255);
  for (const [width, height] of [
    [1, 5],
    [5, 1],
  ]) {
    const output = fillEnclosedMaskHoles(line, width, height);
    expect(output).toEqual(line);
    expect(output.buffer).not.toBe(line.buffer);
  }
});

const overlappingRows = [
  "220001010",
  "001110010",
  "100100101",
  "010010001",
  "001000000",
];

it("orders four-connected balloon regions by area, keeps the largest and crops only prompted peers", () => {
  const mask = grid(...overlappingRows);
  const input = {
    mask,
    width: 9,
    height: 5,
    cropX: 4.5,
    cropY: 2.5,
    minimumArea: 1,
    promptBoxes: [{ x: 5.5, y: 2, w: 9, h: 7 }],
  };
  const result = extractPromptedMaskRegions(input);
  expect(
    result.map(({ bounds, area }) => [
      bounds.x,
      bounds.y,
      bounds.w,
      bounds.h,
      area,
    ]),
  ).toEqual([
    [6.5, 3.5, 3, 2, 4],
    [4.5, 2.5, 2, 1, 2],
    [11.5, 2.5, 1, 2, 2],
    [12.5, 4.5, 1, 2, 2],
  ]);
  expect(result.map((r) => r.mask)).toEqual([
    grid("111", "010"),
    grid("11"),
    grid("1", "1"),
    grid("1", "1"),
  ]);
  expect(
    extractPromptedMaskRegions({
      ...input,
      minimumArea: 1.5,
      promptBoxes: [{ x: 10.5, y: 2, w: 3, h: 7 }],
    }),
  ).toEqual([result[0], result[2], result[3]]);
  expect(extractPromptedMaskRegions({ ...input, promptBoxes: [] })).toEqual([
    result[0],
  ]);
  expect(mask).toEqual(grid(...overlappingRows));
});

it("visits the same diagonal ink as eight-connected row runs in its original discovery order", () => {
  const mask = grid(...overlappingRows);
  const order: number[][] = [];
  visitMaskComponents(mask, 9, 5, 1, (runs, area) =>
    order.push([area, ...runs]),
  );
  expect(order).toEqual([
    [8, 0, 2, 11, 14, 5, 6, 21, 22, 31, 32],
    [5, 7, 8, 16, 17, 24, 25, 26, 27, 35, 36],
    [3, 18, 19, 28, 29, 38, 39],
  ]);
  expect(maskComponents(mask, 9, 5, 3.5).map((p) => p.data)).toEqual([
    grid("110001", "001110", "000100", "000010"),
    grid("010", "010", "101", "001"),
  ]);
  expect(mask).toEqual(grid(...overlappingRows));
});

it("matches the distance threshold at the frame edge, beside a diagonal gap and on a narrow strip", () => {
  for (const [width, height] of [
    [1, 11],
    [7, 2],
    [5, 5],
    [11, 9],
    [29, 49],
  ]) {
    const mask = new Uint8Array(width * height).fill(255);
    mask[Math.floor(mask.length / 2)] = 0;
    const distances = distanceFromMaskBoundary(mask, width, height);
    for (const inset of [1, 1.5, 2]) {
      expect(erodeBinaryMask(mask, width, height, inset)).toEqual(
        Uint8Array.from(distances, (value) => Number(value > inset)),
      );
    }
  }
});

it("preserves an uninterrupted diagonal brush stroke after clipping the endpoints", () => {
  const strokes = sanitizeMaskStrokes(
    [
      {
        radiusPx: 1,
        points: [
          { x: -2, y: 0 },
          { x: 22, y: 18 },
        ],
      },
      { radiusPx: 3, points: [] },
    ],
    16,
    16,
  );
  expect(strokes).toEqual([
    {
      radiusPx: 2,
      points: [
        { x: 0, y: 0 },
        { x: 15, y: 15 },
      ],
    },
  ]);
  const drawn = buildMaskFromStrokes(strokes, 16, 16);
  const components = maskComponents(drawn, 16, 16, 1);
  expect(components).toHaveLength(1);
  expect(components[0].data).toEqual(drawn);
  expect(components[0].rect).toEqual({ x: 0, y: 0, w: 16, h: 16 });
  expect(drawn[15]).toBe(0);
  expect(drawn[0]).toBe(1);
  expect(drawn[255]).toBe(1);
});

it("does not dispatch row runs for an empty mask or a zero-width page", () => {
  const mask = new Uint8Array();
  expect(maskComponents(mask, 0, 0, 1)).toEqual([]);
  expect(
    extractPromptedMaskRegions({
      mask,
      width: 0,
      height: 0,
      cropX: 0,
      cropY: 0,
      minimumArea: 1,
      promptBoxes: [],
    }),
  ).toEqual([]);
});
