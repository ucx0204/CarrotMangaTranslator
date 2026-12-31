import { assert, expect, it } from "vitest";
import { tryLoosePrint } from "../src/main/runtimeSupport/nativeWorkflowPrint";
import { speedLineColumn } from "./fixtures/workflowSpeedLines";
import { finishBrushFlecks } from "../src/main/inpainting/workflowPrintComponents";
import {
  completeWorkflowRim,
  measureWorkflowPrint,
} from "../src/main/inpainting/workflowPrintPaper";
import type { FluxPlan } from "../src/main/inpainting/qwenSelectedPlan";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { compare } from "./nativeRasterCompare.fixture";
import { makeFilledDetection } from "./koharuTypographyMask.fixture";
import {
  dialogue,
  height,
  mask,
  offset,
  sample,
  sampleRamp,
  terminalSample,
  width,
  word,
} from "./workflowPrint.fixture";

function checked({ bitmap, measure }: ReturnType<typeof sample>) {
  const before = Buffer.from(bitmap);
  const result = compare(["workflowPrint"], measure);
  expect(bitmap.equals(before)).toBe(true);
  return result;
}

function verifyFaintTips() {
  it.each([
    "ruby",
    "exclamation",
    "unmarked",
    "owner",
    "isolated",
    "stain",
  ] as const)(
    "checks the entire source stroke before recovering a faint tip (%s)",
    (kind) => {
      const { o, b } = terminalSample(kind === "exclamation" ? "！" : "？");
      const limit = mask(word);
      o.sourceEraseConstraintsByBlock = { [b.id]: limit };
      const gray = new Uint8Array(limit.data.length).fill(255);
      const mark = new Uint8Array(gray.length);
      const base = new Uint8Array(gray.length);
      const at = (x: number, y: number) => y * word.w + x;
      const h = kind === "exclamation" ? 13 : 6;
      const y = h === 13 ? 109 : 15;
      for (let v = 0; v < h; v++) {
        for (let u = 0; u < 6; u++) {
          const i = at(10 + u, y + v);
          gray[i] = 112;
          if (v < h - 3 || u < 3) base[i] = mark[i] = 1;
        }
      }
      const end = at(15, y + h - 1);
      if (kind !== "unmarked") mark[end] = 1;
      if (kind === "owner") limit.data[end - 1] = 0;
      if (kind === "stain") gray.fill(115, end + 1, end + 13);
      if (kind !== "isolated" && h === 6) {
        const neighbor = at(11, y + h + 3);
        for (let i = neighbor; i < neighbor + 3; i++) {
          base[i] = mark[i] = 1;
          gray[i] = 75;
        }
      }
      const field = {
        o,
        word,
        bounds: word,
        em: 17,
        limit,
        mark,
        gray,
        at: (i: number) =>
          offset(word.x + (i % word.w), word.y + Math.floor(i / word.w)),
        inWord: () => true,
        allowed: (i: number) => !!limit.data[i],
      };
      const patch = compare(["workflowFlecks"], () => {
        const ink = base.slice(),
          data = base.slice();
        finishBrushFlecks(field, ink, data, false, b);
        return { ink, data };
      });
      const added = kind === "ruby" || kind === "exclamation" ? 9 : 0;
      expect(patch.data.reduce((n, v, i) => n + v - base[i], 0)).toBe(added);
      expect(patch.data).toEqual(patch.ink);
    },
  );
}

function verifyBrushFlecks() {
  it.each(["？", "！"])(
    "finishes detached terminal %s in a clipped automatic balloon",
    (stop) => {
      const s = terminalSample(stop);
      const before = s.owner.data.slice();
      const patch = compare(["workflowPrint", "workflowFlecks"], s.measure);
      assert(patch);
      const pixel = (x: number, y: number) =>
        readWindowMaskPixel(patch, word.x + x, word.y + y);
      expect(pixel(18, 103)).toBe(1);
      expect(pixel(20, 118)).toBe(1);
      expect(pixel(20, 115)).toBe(0);
      expect(pixel(27, 114)).toBe(0);
      expect(s.owner.data).toEqual(before);
    },
  );

  it.each([
    "text",
    "detector",
    "owner",
    "joined",
    "peer",
    "subset",
    "screen",
    "history",
    "layout",
  ] as const)(
    "leaves an uncertain terminal pair untouched when disqualified by %s",
    (reason) => {
      const s = terminalSample();
      if (reason === "text") s.b.sourceText = "残った。";
      if (reason === "history") s.o.page.inpaintedImagePath = "previous.png";
      if (reason === "layout") delete s.b.bubbleLayout;
      if (reason === "screen") s.paint(word.x + 19, word.y + 116, 4, 4, 150);
      if (reason === "detector") s.logits.fill(-10, (word.y + 116) * width);
      if (reason === "owner") s.owner.data.fill(0, 116 * word.w);
      if (reason === "joined") s.paint(word.x, word.y + 103, 16, 1, 5);
      if (reason === "peer") {
        s.o.page.blocks.push({ ...s.b, id: "peer" });
        s.o.selectedDialogue = new Set([s.b.id, "peer"]);
      }
      if (reason === "subset") s.o.selectedDialogue = new Set();
      const patch = compare(
        reason === "subset" || reason === "history"
          ? ["workflowPrint"]
          : ["workflowPrint", "workflowFlecks"],
        s.measure,
      );
      assert(patch);
      expect(readWindowMaskPixel(patch, word.x + 18, word.y + 103)).toBe(0);
      expect(readWindowMaskPixel(patch, word.x + 20, word.y + 118)).toBe(0);
    },
  );

  it("includes a lightly detected dry brush fleck only with complete ownership", () => {
    const s = terminalSample();
    s.b.sourceText = "残った";
    s.paint(word.x + 29, word.y + 23, 4, 3, 4);
    for (let j = 23; j < 26; j++)
      s.logits[(word.y + j) * width + word.x + 29] = 10;
    const at = () => {
      const patch = compare(["workflowPrint", "workflowFlecks"], s.measure);
      assert(patch);
      return readWindowMaskPixel(patch, word.x + 31, word.y + 24);
    };
    expect(at()).toBe(1);
    s.owner.data[23 * word.w + 29] = 0;
    expect(at()).toBe(0);
  });
}

function verifySpeedLines() {
  it.each(["left", "right", "single", "plain", "noise"] as const)(
    "requires a single supported wash behind loose handwriting (%s)",
    (kind) => {
      const { field, measure, px, py, b, bitmap, o } = speedLineColumn(kind);
      const before = Buffer.from(bitmap);
      const loose = tryLoosePrint(field, 0, false);
      const active = tryLoosePrint(field, 0, true);
      const patch = measure();
      assert(loose && active && patch);
      expect(active.ink).toEqual(loose.ink);
      expect(loose.patch.pixels).toEqual(Uint8Array.of(255, 255, 255));
      expect(bitmap.equals(before)).toBe(true);
      if (kind !== "left" && kind !== "right") {
        expect(active.patch).toEqual(loose.patch);
        expect(patch.pixels).toEqual(loose.patch.pixels);
        return;
      }
      const fringe = py(70) * width + px(11);
      const cell =
        (py(70) - patch.bounds.y) * patch.bounds.w + px(11) - patch.bounds.x;
      expect(loose.patch.data[fringe]).toBe(0);
      expect(patch.data[cell]).toBe(1);
      expect(patch.pixels[cell * 3]).toBe(210);
      expect(active.patch.pixels[fringe * 3]).toBe(210);
      expect(readWindowMaskPixel(patch, px(1), py(125))).toBe(0);
      expect(readWindowMaskPixel(patch, px(11), py(25))).toBe(0);
      o.page.blocks.push({ ...b, id: "overlapping" });
      o.selectedDialogue = new Set(o.page.blocks.map((p) => p.id));
      expect(measure()?.pixels).toEqual(loose.patch.pixels);
    },
  );
}

export function verifyWorkflowPrintStages() {
  verifySpeedLines();
  verifyBrushFlecks();
  verifyFaintTips();
  it("finds both leading counters without changing the original paper or detector", () => {
    const { b, bitmap, paint, measure } = sample();
    b.bubbleLayout = dialogue;
    const hollow = (y: number, h: number) => {
      paint(88, y, 12, h + 4, 0);
      paint(90, y + 2, 8, h, 255);
    };
    hollow(39, 5);
    hollow(50, 8);
    hollow(68, 15);
    hollow(93, 13);
    paint(89, 128, 10, 14, 0);
    const before = Buffer.from(bitmap);
    const expanded = compare(["workflowPrint", "workflowPrefix"], measure);
    assert(expanded);
    expect(readWindowMaskPixel(expanded, 89, 41)).toBe(1);
    expect(bitmap.equals(before)).toBe(true);
    paint(87, 48, 15, 15, 255);
    const plain = compare(["workflowPrint", "workflowPrefix"], measure);
    assert(plain);
    expect(readWindowMaskPixel(plain, 89, 41)).toBe(0);
  });

  it.each([false, true])(
    "measures the clipped rim and merged limit on busy art %s",
    (busy) => {
      const { b, o, paint, tiles, detection } = sample();
      b.bubbleLayout = dialogue;
      if (busy) {
        const logits = new Float32Array(width * height).fill(-10);
        for (let y = 74; y < 174; y++)
          logits.fill(10, y * width + 76, y * width + 95);
        detection.mask = { logits, width, height };
        for (const x of [78, 87]) paint(x, 74, 6, 100, 0);
        paint(106, 74, 10, 100, 0);
      } else {
        tiles(3);
        paint(81, 70, 11, 16, 0);
      }
      const owned = mask({ ...word, h: 40 });
      o.sourceEraseConstraintsByBlock = { [b.id]: owned };
      const run = () => {
        const plan: FluxPlan = {
          modelMask: owned,
          compositeMask: owned,
          constraint: owned,
          speechBubble: true,
          usesTypographySegmentation: true,
          featherPx: 2,
        };
        completeWorkflowRim(o, b, word, plan);
        return plan;
      };
      const result = compare(["workflowRim"], run);
      expect(result.modelMask.ideogramPrint).toBe("balloon");
      expect(readWindowMaskPixel(result.compositeMask, 81, 156)).toBe(1);
      expect(readWindowMaskPixel(result.compositeMask, 110, 156)).toBe(0);
      expect(owned.data.every(Boolean)).toBe(true);
      paint(76, 70, 19, 109, 255);
      expect(compare(["workflowRim"], run).compositeMask).toBe(owned);
    },
  );

  it.each([0, 255])(
    "keeps the exact registered mask, solid tone %i and adjacent rules",
    (tone) => {
      const scene = sample();
      scene.paint(0, 0, width, height, tone);
      scene.paint(109, 10, 3, 235, 255 - tone);
      scene.tiles(255 - tone);
      // One text detector covers only two strokes. The second detection
      // extends the ink mask without clearing the upper half.
      scene.detection.box = [68, 64, 130, 118];
      scene.segmentation.detections.push(
        makeFilledDetection("onomatopoeia", 1, [68, 116, 130, 192]),
      );
      const patch = checked(scene);
      expect(patch?.pixels).toEqual(Uint8Array.of(tone, tone, tone));
      scene.bitmap[offset(109, 90) + 3] = 239;
      expect(checked(scene)).toBeUndefined();
    },
  );

  it("keeps sampled row colours even where ownership clears padded pixels", () => {
    const scene = sample();
    const { b, o, paint, tiles } = scene;
    for (let y = 0; y < height; y++)
      paint(0, y, width, 1, 185 + Math.floor(y / 4));
    o.sourceEraseConstraintsByBlock = { [b.id]: mask(word) };
    tiles();
    paint(word.x, 120, 4, 8, 10);
    const patch = checked(scene);
    assert(patch);
    const { bounds, data, pixels } = patch;
    const i = (124 - bounds.y) * bounds.w + word.x - 2 - bounds.x;
    expect(data[i]).toBe(0);
    expect(pixels[3 * i]).toBe(216);
    expect(data.includes(2)).toBe(false);
    o.sourceEraseConstraintsByBlock = { [b.id]: mask({ ...word, w: 2 }) };
    expect(checked(scene)).toBeUndefined();
  });

  it("preserves the unprinted column profile and rejects a diagonal panel stroke", () => {
    const scene = sample();
    scene.paint(120, 0, 3, height, 125);
    for (let j = 0; j < 4; j++) scene.paint(114, 80 + j * 25, 10, 5, 4);
    for (let j = 0; j < 26; j++) scene.paint(73 + j, 115 + j, 2, 1, 4);
    const patch = checked(scene);
    assert(patch);
    const { bounds, data, pixels } = patch;
    const i = (82 - bounds.y) * bounds.w + 120 - bounds.x;
    expect(pixels[3 * i]).toBe(125);
    expect(data[(125 - bounds.y) * bounds.w + 83 - bounds.x]).toBe(0);
  });

  it("selects white ink over a ramp at the left page edge only with local detector support", () => {
    const scene = sampleRamp();
    expect(checked(scene)).toBeDefined();
    scene.logits.fill(10);
    expect(checked(scene)).toBeUndefined();
  });

  it("distinguishes a dark rule from outlined ramp strokes inside the ownership mask", () => {
    const scene = sampleRamp();
    scene.paint(22, 60, 3, 66, 4);
    expect(checked(scene)).toBeDefined();
    const owner = mask({ x: 0, y: 0, w: width, h: height });
    for (const x of scene.columns) {
      scene.paint(x + 3, 65, 2, 56, 4);
      for (let y = 65; y < 121; y++)
        owner.data.fill(0, y * width + x + 3, y * width + x + 5);
    }
    expect(checked(scene)).toBeUndefined();
    scene.o.sourceEraseConstraintsByBlock = { [scene.b.id]: owner };
    expect(checked(scene)).toBeDefined();
    delete scene.o.sourceEraseConstraintsByBlock;
    for (const [i, allowed] of owner.data.entries())
      if (!allowed) scene.logits[i] = -10;
    expect(checked(scene)).toBeDefined();
  });

  it("declines ramp strokes that hide the paper level across pairs of rows", () => {
    const scene = sampleRamp(10);
    expect(checked(scene)).toBeDefined();
    for (const x of scene.columns)
      for (const y of [69, 83, 97, 111]) scene.paint(x, y, 10, 2, 4);
    expect(checked(scene)).toBeUndefined();
  });

  it("distinguishes a bevel, side strips and a lit bank without changing prior measurements", () => {
    const scene = sample();
    scene.paint(63, 50, 76, 166, [8, 116, 244]);
    scene.paint(60, 57, 4, 150, [0, 42, 76]);
    scene.tiles(255);
    const prior = { ...mask(word), pixels: Uint8Array.of(255, 255, 255) };
    const coloured = compare(["workflowPrint"], () =>
      measureWorkflowPrint(scene.o, scene.b, word, prior),
    );
    expect(coloured?.pixels).toEqual(Uint8Array.of(8, 116, 244));
    expect(prior.data.every(Boolean)).toBe(true);

    const strips = sample({ x: 37, y: 93, w: 146, h: 48 });
    for (let y = 70; y < 160; y++)
      strips.paint(6, y, 205, 1, [85 + (y - 70) * 2, 32, y - 70]);
    for (let j = 0; j < 5; j++) strips.paint(52 + j * 26, 106, 16, 18, 254);
    expect(checked(strips)).toBeDefined();
    strips.paint(185, 80, 28, 90, 35);
    expect(checked(strips)).toBeUndefined();

    scene.paint(0, 0, width, height, [246, 243, 241]);
    scene.tiles();
    expect(checked(scene)).toBeDefined();
    expect(
      compare(["workflowPrint"], () =>
        measureWorkflowPrint(scene.o, scene.b, word, prior),
      ),
    ).toBeUndefined();
    scene.paint(79, 73, 13, 16, [8, 31, 186]);
    expect(checked(scene)).toBeUndefined();
  });
}
