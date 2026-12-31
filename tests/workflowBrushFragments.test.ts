import { expect, it } from "vitest";
import { finishBrushFragments } from "../src/main/inpainting/workflowBrushFragments";
import type { PrintField } from "../src/main/inpainting/workflowPrintDetail";
import { paperScene } from "./fixtures/dialoguePaper";

function nearlyCovered(tall: boolean) {
  const word = { x: 4, y: 5, w: 44, h: 48 },
    bounds = { x: 0, y: 0, w: 60, h: 60 };
  const gray = new Uint8Array(3600).fill(255),
    mark = new Uint8Array(3600);
  const ink = mark.slice(),
    data = mark.slice();
  const at = (x: number, y: number) => y * bounds.w + x;
  const y0 = tall ? 31 : 24;
  const h = tall ? 19 : 8;
  const f: PrintField = {
    o: paperScene(word).selection,
    gray,
    mark,
    bounds,
    word,
    em: 20,
    allowed: () => true,
    inWord: () => true,
    at: (i) => i,
  };
  for (let y = y0; y < y0 + h; y++)
    for (let x = 12; x < 16; x++) {
      const i = at(x, y);
      gray[i] = y === y0 + h - 3 ? 230 : 42;
      mark[i] = 1;
      if (y < y0 + h - 1) ink[i] = data[i] = 1;
    }
  const tip = at(12, y0 + h - 1);
  return {
    f,
    at,
    tip,
    ink,
    data,
    mark,
    gray,
    finish: (bang = tall) => finishBrushFragments(f, gray, ink, data, bang),
  };
}
it("fills just the connected tip of a final exclamation, keeping both ink maps in sync", () => {
  const { ink, data, finish, tip } = nearlyCovered(true);
  const expected = ink.slice();
  expected.fill(1, tip, tip + 4);
  finish();
  expect(ink).toEqual(expected);
  expect(data).toEqual(expected);
});
it.each([true, false])(
  "requires a neighbour in the same ruby column (nearby=%s)",
  (near) => {
    const { at, ink, mark, data, finish, tip, gray } = nearlyCovered(false);
    for (let x = 12; x < 16; x++) {
      const i = at(near ? x : x + 6, 17);
      ink[i] = mark[i] = data[i] = 1;
      gray[i] = 35;
    }
    finish();
    expect(data[tip]).toBe(Number(near));
    expect(ink[tip]).toBe(Number(near));
  },
);
it.each([
  "other mark",
  "lost ownership",
  "faint",
  "not final",
  "gap",
  "unmarked",
  "large",
] as const)("leaves a doubtful tip untouched (%s)", (kind) => {
  const { tip, data, mark, gray, f, finish, ink } = nearlyCovered(true);
  switch (kind) {
    case "lost ownership":
      f.allowed = (i) => i !== tip + 2;
      break;
    case "faint":
      gray.fill(201, tip, tip + 4);
      break;
    case "not final":
      f.word.h = 64;
      break;
    case "gap":
      ink[tip + 1] = data[tip + 1] = 1;
      break;
    case "unmarked":
      mark.fill(0, tip, tip + 4);
      break;
    case "large":
      f.em = 26;
      break;
  }
  const before = data.slice();
  finish(kind !== "other mark");
  expect(data).toEqual(before);
  expect(ink).toEqual(before);
});
