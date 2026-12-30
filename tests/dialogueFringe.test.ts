import { expect, it } from "vitest";
import { makeFilledDetection } from "./koharuTypographyMask.fixture";
import { paperScene, plane } from "./fixtures/dialoguePaper";
import { finishDialogueContour } from "../src/main/inpainting/dialogueContour";
import type { ContourField } from "../src/main/inpainting/dialogueContourTrace";
import { restoreFringePanel } from "../src/main/inpainting/dialogueFringePanel";
import { restoreSplitBorder } from "../src/main/inpainting/dialogueFringeScreen";

const word = { x: 64, y: 64, w: 210, h: 220 };

function scene() {
  const { width, height, bitmap, page, b, segmentation, detect } =
    paperScene(word);
  const field: ContourField = {
    page,
    block: b,
    owner: plane(word),
    original: bitmap,
    result: Buffer.from(bitmap),
    changed: new Uint8Array(width * height),
    segmentation,
  };
  return { field, detect, width };
}

function rule(vertical = false) {
  const { field: f, width } = scene();
  const panel = makeFilledDetection(
    "panel",
    3,
    vertical ? [85, 30, 305, 310] : [30, 85, 310, 305],
  );
  f.segmentation.detections.push(panel);
  const address = (u: number, v = 85) =>
    vertical ? u * width + v : v * width + u;
  const part = vertical
    ? { x: 76, y: 121, w: 81, h: 62 }
    : { x: 121, y: 76, w: 62, h: 81 };
  for (let u = 132; u < 226; u++) {
    if (u >= 152 && u <= 155) continue;
    for (const [k, level] of [105, 6, 86].entries()) {
      const i = address(u, 84 + k),
        ink = u >= 138 && u <= 144;
      if (u <= 151) f.changed[i] = 1;
      f.original.fill(u > 151 ? level : ink ? 3 : 255, 4 * i, 4 * i + 3);
      f.result.fill(level, 4 * i, 4 * i + 3);
    }
  }
  const print = plane(word),
    run = (peers: (typeof word)[] = []) =>
      restoreFringePanel(f, part, word, print, peers);
  return { f, run, address, panel, print };
}

it.each([false, true])(
  "bridges a short rule only from matching recovered and original edges (vertical %s)",
  (v) => {
    const { f, run, address } = rule(v),
      raw = Buffer.from(f.original);
    run();
    for (let x = 152; x <= 155; x++) {
      expect(
        [83, 84, 85, 86, 87].map((y) => f.result[4 * address(x, y)]),
      ).toEqual([255, 105, 6, 86, 255]);
      expect(f.changed[address(x)]).toBe(1);
    }
    expect(f.original.equals(raw)).toBe(true);
    const once = Buffer.from(f.result);
    run();
    expect(f.result.equals(once)).toBe(true);
  },
);

it.each([
  "unregistered",
  "not erased",
  "low score",
  "no text",
  "line width",
  "protected",
  "peer",
  "colour",
  "detached",
] as const)("does not draw an unsupported panel segment when %s", (kind) => {
  const { f, run, address, panel, print } = rule();
  const peers: (typeof word)[] = [];
  switch (kind) {
    case "unregistered":
      f.segmentation.detections.length = 0;
      break;
    case "not erased":
      f.changed.fill(0);
      break;
    case "low score":
      panel.score = 0.86;
      break;
    case "no text":
      print.data.fill(0);
      break;
    case "line width":
      for (let u = 156; u < 190; u++)
        f.result.fill(255, 4 * address(u, 84), 4 * address(u, 84) + 3);
      break;
    case "protected":
      f.protectedMask = new Uint8Array(f.changed.length);
      f.protectedMask[address(154)] = 1;
      break;
    case "peer":
      peers.push({ x: 154, y: 84, w: 5, h: 6 });
      break;
    case "colour":
      f.original[4 * address(153)] = 70;
      break;
    case "detached":
      panel.box[1] = 15;
      break;
  }
  const before = Buffer.from(f.result);
  run(peers);
  expect(f.result.equals(before)).toBe(true);
});

function dots(x: number, y: number) {
  return x % 4 < 2 === y % 4 < 2 ? 118 : 250;
}
function stripe() {
  const { field: f, width, detect } = scene();
  const part = { x: 150, y: 116, w: 42, h: 78 };
  f.owner.splitReading = part;
  const mask = detect("bubble", { x: 18, y: 40, w: 127, h: 236 });
  const balloons = f.segmentation.detections.slice();
  detect("text", word);
  const at = (x: number, y: number) => width * y + x;
  for (let y = 93; y < 206; y++)
    for (let x = 146; x < 247; x++) {
      const i = at(x, y);
      const printed = x >= 152 && x < 180 && y >= 118 && y < 178;
      const gap = x >= 180 && x < 186 && y >= 118 && y < 178;
      const tone = gap ? 255 : dots(x, y);
      f.original.fill(printed ? 5 : tone, 4 * i, 4 * i + 3);
      f.result.fill(tone, 4 * i, 4 * i + 3);
      if (printed) f.changed[i] = 1;
    }
  const run = (peers: (typeof word)[] = []) =>
    restoreSplitBorder(f, word, part, balloons, peers);
  return { f, at, mask, run };
}

it("uses the actual dot phase through a thin erased margin and preserves adjacent untouched artwork", () => {
  const { f, at } = stripe();
  const before = Buffer.from(f.result),
    raw = Buffer.from(f.original);
  finishDialogueContour(f);
  let recovered = 0,
    wrong = 0;
  for (let y = 96; y < 203; y++)
    for (let x = 146; x < 247; x++) {
      const i = at(x, y);
      if (before[4 * i] === f.result[4 * i]) continue;
      if (
        x < 180 ||
        x >= 186 ||
        y < 118 ||
        y >= 178 ||
        f.result[4 * i] !== dots(x, y) ||
        !f.changed[i]
      )
        wrong++;
      recovered++;
    }
  expect(recovered).toBeGreaterThan(95);
  expect(wrong).toBe(0);
  expect(f.original.equals(raw)).toBe(true);
});

it.each([
  "no split",
  "no reading",
  "no native mask",
  "peer",
  "protected",
  "solid ink",
  "missing continuation",
  "side",
] as const)(
  "preserves the margin instead of extending the screen with %s",
  (kind) => {
    const { f, run, at } = stripe();
    const peers: (typeof word)[] = [];
    switch (kind) {
      case "no split":
        f.owner.splitReading = undefined;
        break;
      case "no reading":
        f.block.sourceText = "ABC";
        break;
      case "no native mask":
        f.segmentation.detections[0].mask = undefined;
        break;
      case "peer":
        peers.push({ x: 178, y: 116, w: 14, h: 64 });
        break;
      case "protected":
        f.protectedMask = new Uint8Array(f.changed.length).fill(1);
        break;
      case "solid ink":
        f.original.fill(0);
        break;
      case "missing continuation":
        for (let y = 90; y < 210; y++)
          f.original.fill(255, 4 * at(192, y), 4 * at(247, y));
        break;
      case "side":
        f.readingBounds = word;
        break;
    }
    const prior = Buffer.from(f.result);
    if (kind === "no split") finishDialogueContour(f);
    else run(peers);
    expect(f.result.equals(prior)).toBe(true);
  },
);
