import { expect, it } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import {
  appendPatternValidationBinding,
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import { illustratedTitleOptions } from "../src/main/inpainting/patternEngineRunner";
import type { SoundEdit } from "../src/main/inpainting/ideogramSoundScope";
import { finishBalloonScreen } from "../src/main/inpainting/dialogueScreenRepair";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";

type Print = (x: number, y: number) => number;
const dots: Print = (x, y) => (x % 5 < 2 && y % 5 < 2 ? 80 : 255);
function mark(bitmap: Buffer, i: number, v: number) {
  bitmap.fill(v, 4 * i, 4 * i + 3);
}
// Test a screen under the dialogue, including a hair which enters from
// outside the reading and is still present in the model output.
function screen(print: Print = dots) {
  const word = { x: 180, y: 104, w: 48, h: 116 };
  const scene = paperScene(word);
  const { b, page, width, height, bitmap, detect, layout } = scene;
  const at = (x: number, y: number) => y * width + x;
  const workflowDialogueRunId = received(page);
  const bounds = { x: 136, y: 51, w: 156, h: 224 },
    owner = plane(bounds);
  const composite = plane(bounds, 0),
    core = plane(bounds, 0),
    hard = plane(bounds);
  const local = (x: number, y: number) =>
    (y - bounds.y) * bounds.w + x - bounds.x;
  b.bubbleLayout = {
    ...layout,
    regions: [
      { spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }] },
    ],
    sourceImageRevision: "original",
    modelId: "balloons",
  };
  b.renderBbox = pixelsToBbox(bounds, width, height);
  b.renderBboxSpace = "normalized_1000";
  detect("bubble", bounds);
  const logit = detect("text", word, false);
  const c = createEmptyPatternMaskContext(width, height);
  const edit: SoundEdit = {
    page,
    runner: { illustratedTitleOptions },
    working: { width, height, assetPath: page.imagePath, bitmap },
    options: {
      inpaintingEngine: { model: "ideogram-4.6-q4" },
      blockIds: [b.id],
      workflowDialogueRunId,
      typographySegmentation: scene.segmentation,
      sourceEraseConstraintsByBlock: { [b.id]: owner },
      bubbleLayoutConstraintBlockIds: [b.id],
    },
  };
  const result = Buffer.from(bitmap),
    paper = Buffer.from(bitmap);
  for (let i = 0; i < owner.data.length; i++) {
    const x = (i % bounds.w) + bounds.x,
      y = Math.floor(i / bounds.w) + bounds.y;
    const j = at(x, y);
    const hair = x >= 148 && x <= 220 && Math.abs(y - 143) <= 1;
    const active = x >= 186 && x <= 217 && y >= 108 && y <= 215;
    const ink =
      x >= 195 &&
      x <= 205 &&
      [111, 151, 190].some((start) => y >= start && y < start + 22);
    const tone = hair ? (y === 143 ? 40 : 244) : print(x, y);
    if (active) composite.data[i] = 1;
    if (ink) {
      core.data[i] = 1;
      logit[j] = 10;
    }
    mark(bitmap, j, ink ? 5 : tone);
    mark(paper, j, tone);
    mark(result, j, !active ? tone : hair && Math.abs(y - 143) <= 1 ? 35 : 255);
  }
  appendPatternValidationBinding(
    c,
    b.id,
    { bounds, data: composite.data.slice() },
    undefined,
  );
  c.inpaintWindowConstraints.push(hard);
  c.inpaintWindowMasks.push(core);
  c.inpaintCompositeMasks.push(composite);
  c.inpaintWindows.push(bounds);
  c.inpaintSpeechBubbleWindows.push(true);
  c.inpaintCompositeFeatherPx.push(0);
  c.inpaintWindowGroupIds.push([]);
  const run = () => finishBalloonScreen(edit, result, c);
  return {
    ...scene,
    edit,
    owner,
    composite,
    core,
    hard,
    bounds,
    at,
    local,
    c,
    result,
    paper,
    logit,
    run,
  };
}

it.each(["ideogram-4.6-q4", "qwen-image-2.1"] as const)(
  "restores the local screen through the %s composite without moving or extending an existing line",
  (model) => {
    const {
      edit,
      c,
      at,
      width,
      bitmap,
      result,
      paper,
      local,
      composite,
      bounds,
    } = screen();
    edit.options.inpaintingEngine = { model };
    const saved = Buffer.from(bitmap),
      prior = Buffer.from(result);
    pasteMeasuredPaper(c, result, width, edit);
    let changed = 0,
      escaped = 0,
      error = 0,
      blank = 0;
    for (let i = 0; i < composite.data.length; i++) {
      const x = (i % bounds.w) + bounds.x,
        y = Math.floor(i / bounds.w) + bounds.y,
        j = at(x, y);
      if (result[4 * j] !== prior[4 * j]) {
        changed++;
        if (!composite.data[local(x, y)] || !c.pageMask[j]) escaped++;
      }
      blank += Math.abs(prior[4 * j] - paper[4 * j]);
      error += Math.abs(result[4 * j] - paper[4 * j]);
    }
    expect(changed).toBeGreaterThan(480);
    expect(escaped).toBe(0);
    expect(error).toBeLessThan(0.1 * blank);
    expect(result[4 * at(200, 111)]).toBe(80);
    expect(result[4 * at(195, 142)]).toBe(244);
    expect(result[4 * at(195, 143)]).toBe(40);
    expect(bitmap.equals(saved)).toBe(true);
    const first = Buffer.from(result);
    pasteMeasuredPaper(c, result, width, edit);
    expect(result.equals(first)).toBe(true);
  },
);
type Screen = ReturnType<typeof screen>;
function unchanged({ run, result, c }: Screen) {
  const saved = Buffer.from(result);
  run();
  expect(result.equals(saved)).toBe(true);
  expect(c.pageMask.some(Boolean)).toBe(false);
}

it.each([
  ["unprinted white paper", () => 255],
  ["solid grey", () => 172],
  ["vertical speed lines", (x: number) => (x % 9 === 0 ? 70 : 255)],
  [
    "sparse print",
    (x: number, y: number) => (x % 13 < 2 && y % 13 < 2 ? 70 : 255),
  ],
  [
    "very light print",
    (x: number, y: number) => (x % 5 < 2 && y % 5 < 2 ? 178 : 255),
  ],
  [
    "screen wider than the missing area",
    (x: number, y: number) => (x % 17 < 6 && y % 17 < 6 ? 120 : 255),
  ],
  [
    "unrelated marks",
    (x: number, y: number) =>
      (x * y * 53 + x * 13 + y * 17) % 43 < 6 ? 50 : 255,
  ],
] as const)("does not infer a replacement from %s", (_, print) =>
  unchanged(screen(print)),
);

it("never stacks additional dots on a model screen with its own shifted phase", () => {
  const s = screen();
  const { result, at, composite, bounds } = s;
  for (let i = 0; i < composite.data.length; i++)
    if (composite.data[i]) {
      const x = (i % bounds.w) + bounds.x,
        y = Math.floor(i / bounds.w) + bounds.y;
      mark(result, at(x, y), dots(x + 2, y - 1));
    }
  unchanged(s);
});

it("keeps existing dark texture in part of the word and never samples a hole in the owner", () => {
  const s = screen();
  const { result, at, local, owner, run } = s;
  owner.data[local(200, 111)] = 0;
  owner.data[local(211, 143)] = 0;
  for (let y = 175; y <= 215; y++)
    for (let x = 186; x <= 217; x++) mark(result, at(x, y), dots(x + 1, y + 1));
  const before = Buffer.from(result);
  run();
  expect(result[4 * at(195, 120)]).toBe(80);
  expect(result[4 * at(200, 111)]).toBe(255);
  expect(result[4 * at(211, 143)]).toBe(35);
  expect(
    result.subarray(4 * at(0, 183)).equals(before.subarray(4 * at(0, 183))),
  ).toBe(true);
});

it("requires a fresh full translation with a detected and unshared owner", () => {
  const s = screen();
  const { edit, b, owner, bounds, page } = s;
  const defaults = edit.options;
  const no = (option: Partial<SoundEdit["options"]>) => {
    edit.options = { ...defaults, ...option };
    unchanged(s);
  };
  no({ blockId: b.id });
  no({ workflowDialogueRunId: "old" });
  no({ excludedBlockIds: ["aside"] });
  no({ protectedMask: new Uint8Array(page.width * page.height) });
  no({ inpaintingEngine: { model: "flux-klein" } });
  no({ bubbleLayoutConstraintBlockIds: [] });
  no({ sourceEraseConstraintsByBlock: {} });
  no({ sharedInpaintGroupIdsByBlock: { [b.id]: ["two"] } });
  no({
    sourceEraseConstraintsByBlock: { [b.id]: owner, elsewhere: plane(bounds) },
  });
  no({
    sourceEraseConstraintsByBlock: {
      [b.id]: { ...owner, splitReading: bounds },
    },
  });
  no({
    sourceEraseConstraintsByBlock: {
      [b.id]: { ...owner, outlinedReading: owner },
    },
  });
  edit.options = defaults;
  page.inpaintedImagePath = "stored.png";
  unchanged(s);
});
it("checks the original, the result, the detector and the complete set of mask bindings", () => {
  const s = screen();
  const {
    c,
    b,
    at,
    local,
    core,
    composite,
    hard,
    bitmap,
    result,
    logit,
    detect,
    word,
  } = s;
  const spot = local(200, 111);
  c.inpaintSpeechBubbleWindows[0] = false;
  unchanged(s);
  c.inpaintSpeechBubbleWindows[0] = true;
  c.validationBlockIds[0] = "other";
  unchanged(s);
  c.validationBlockIds[0] = b.id;
  c.inpaintWindowGroupIds[0] = ["group"];
  unchanged(s);
  c.inpaintWindowGroupIds[0] = [];
  c.inpaintWindowConstraints[0] = null;
  unchanged(s);
  c.inpaintWindowConstraints[0] = hard;
  hard.data[spot] = 0;
  unchanged(s);
  hard.data[spot] = 1;
  composite.data[spot] = 0;
  unchanged(s);
  c.validationWindowMasks[0].data[spot] = 0;
  unchanged(s);
  composite.data[spot] = c.validationWindowMasks[0].data[spot] = 1;
  core.data[spot] = 0;
  unchanged(s);
  core.data[spot] = 1;
  const z = 4 * at(201, 111);
  bitmap[z] = 50;
  unchanged(s);
  bitmap[z] = 5;
  result[z + 3] = 182;
  unchanged(s);
  result[z + 3] = 255;
  logit[at(201, 111)] = -10;
  core.data.fill(1, local(188, 161), local(193, 161));
  core.data.fill(1, local(188, 162), local(193, 162));
  unchanged(s);
  core.data.fill(0, local(188, 161), local(193, 161));
  core.data.fill(0, local(188, 162), local(193, 162));
  detect("text", word, false);
  unchanged(s);
});
it("never paints over words that the model did not actually remove", () => {
  const s = screen();
  s.bitmap.copy(s.result);
  unchanged(s);
});
it("leaves an absent stroke untouched while repairing the blanks above it", () => {
  const { result, at, run } = screen();
  for (let x = 186; x <= 217; x++)
    for (let y = 142; y <= 144; y++) mark(result, at(x, y), 255);
  run();
  expect(result[4 * at(200, 111)]).toBe(80);
  expect(result[4 * at(200, 143)]).toBe(255);
});
