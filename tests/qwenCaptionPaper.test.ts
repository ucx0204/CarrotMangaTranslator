import { assert, describe, expect, it, vi } from "vitest";
import {
  automaticQwenPaper,
  makeFilledDetection,
  makePage,
} from "./koharuTypographyMask.fixture";
import { workflowRegionKey } from "../src/shared/pageWorkflowPolicy";
import { completeWorkflowReceipt } from "../src/main/application/pageWorkflowReceipts";
import { initialDialogueRun } from "../src/main/inpainting/qwenAutomaticDialogue";
import { runPatternInpaintingEngine } from "../src/main/inpainting/patternEngineRunner";
import {
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import type { InpaintingWindowMask } from "../src/main/inpainting/inpaintingEngine";

type Edit = Parameters<typeof runPatternInpaintingEngine>[0];
const width = 250,
  height = 320,
  area = width * height;

function fixture(flip = false, thickness = 3, paper = 253) {
  const source = Buffer.alloc(4 * area, 255),
    clean = Buffer.alloc(4 * area, 255);
  const view = (x: number) => (flip ? width - 1 - x : x);
  const pos = (x: number, y: number) => y * width + view(x);
  const textLogits = new Float32Array(area).fill(-1);
  const bubbleLogits = new Float32Array(area).fill(-1);
  const ink = new Uint8Array(area);
  function paint(image: Buffer, x: number, y: number, value: number) {
    const p = pos(x, y) * 4;
    image.fill(value, p, p + 3);
  }
  // Draw the clean background and the two actual ends first. The interval
  // between them is blank even where the handwritten caption crosses it.
  function edge(y: number) {
    const d = Math.max(0, 121 - y, y - 201);
    return 157 + Math.round((d * d) / 350);
  }
  for (let y = 0; y < height; y++) {
    const line = edge(y);
    for (let x = 0; x < width; x++) {
      const arc = (y <= 121 || y >= 201) && x >= line && x < line + thickness;
      paint(clean, x, y, arc ? 42 : paper);
      if (x > line + 1) bubbleLogits[pos(x, y)] = 1;
    }
  }
  clean.copy(source);
  function glyph(x: number, y: number) {
    for (let j = 0; j < 17; j++)
      for (let i = 0; i < 16; i++) {
        if (i >= 3 && i < 13 && j >= 3 && j < 14 && j !== 7) continue;
        paint(source, x + i, y + j, 17);
        ink[pos(x + i, y + j)] = 1;
        textLogits[pos(x + i, y + j)] = 1;
      }
  }
  for (const x of [74, 98, 122])
    for (const y of [80, 106, 132, 158, 184, 210]) glyph(x, y);
  glyph(150, 124);
  glyph(150, 182);

  const page = { ...makePage(), width, height };
  const block = page.blocks[0];
  block.textRole = "ordinary";
  block.bboxSpace = "pixels";
  block.bbox = { x: flip ? 70 : 68, y: 70, w: 112, h: 180 };
  block.workflowOrigin = {
    initialFontSize: 20,
    geometryKey: workflowRegionKey(page, block),
  };
  automaticQwenPaper({ page, bitmap: source, width, height });
  const box = block.bbox;
  const text = makeFilledDetection("text", 0, [
    box.x,
    box.y,
    box.x + box.w,
    box.y + box.h,
  ]);
  const balloon = makeFilledDetection(
    "bubble",
    2,
    flip ? [0, 10, 99, 310] : [151, 10, 250, 310],
  );
  text.mask = { width, height, logits: textLogits };
  balloon.mask = { width, height, logits: bubbleLogits };
  const detections = [text, balloon];
  const context = createEmptyPatternMaskContext(width, height);
  const bounds = { x: 50, y: 60, w: 150, h: 200 };
  function mask(): InpaintingWindowMask {
    const data = new Uint8Array(bounds.w * bounds.h);
    data.fill(1, 5 * bounds.w, 195 * bounds.w);
    return { bounds, data };
  }
  const model = { data: ink, bounds: { x: 0, y: 0, w: width, h: height } };
  const hard = mask(),
    composite = mask(),
    core = mask();
  context.usesKoharuTypographyComposite = true;
  context.inpaintWindows.push(bounds);
  context.inpaintWindowGroupIds.push(["qwen-illustrated-caption"]);
  context.inpaintWindowMasks.push(model);
  context.inpaintCompositeMasks.push(composite);
  context.inpaintWindowConstraints.push(hard);
  context.inpaintSpeechBubbleWindows.push(false);
  context.inpaintCompositeFeatherPx.push(0);
  context.validationBlockIds.push(block.id);
  context.validationWindowMasks.push(core);
  const output = Buffer.from(source);
  for (let y = 65; y < 255; y++)
    for (let x = 50; x < 200; x++) {
      context.pageMask[pos(x, y)] = 1;
      paint(output, x, y, paper);
    }
  // A model can erase both arms and leave several dark flecks near them.
  paint(output, 157, 122, 49);
  paint(output, 154, 124, 90);
  paint(output, 151, 198, 53);
  const inpaint = vi.fn(async (image: Buffer) => {
    output.copy(image);
  });
  const bitmap = Buffer.from(source);
  const edit: Edit = {
    width,
    height,
    bitmap,
    maskContext: context,
    inputImagePath: page.imagePath,
    engine: {
      model: "qwen-image-2.1",
      backend: "cpu",
      runtimePath: "runtime",
      runRootDir: "run",
      inpaint,
      async dispose() {},
    },
    toneReference: { source, page },
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections,
    },
  };
  async function run() {
    const before = Buffer.from(source);
    const masks = structuredClone(context);
    await runPatternInpaintingEngine(edit);
    expect(inpaint).toHaveBeenCalledOnce();
    expect(source.equals(before)).toBe(true);
    expect(context.pageMask.every((v, i) => v === masks.pageMask[i])).toBe(
      true,
    );
    expect(
      model.data.every((v, i) => v === masks.inpaintWindowMasks[0].data[i]),
    ).toBe(true);
    return bitmap;
  }
  return {
    source,
    clean,
    output,
    bitmap,
    edit,
    context,
    hard,
    core,
    model,
    composite,
    edge,
    pos,
    paint,
    block,
    page,
    detections,
    bubbleLogits,
    textLogits,
    text,
    balloon,
    run,
  };
}

type Fixture = ReturnType<typeof fixture>;
type Change = (f: Fixture) => void;
function rectangle(
  f: Fixture,
  x: number,
  y: number,
  w: number,
  h: number,
  tone: number,
) {
  for (let i = y; i < y + h; i++)
    for (let j = x; j < x + w; j++) f.paint(f.source, j, i, tone);
}
function cut(mask: InpaintingWindowMask, x: number, y: number) {
  const { bounds: b, data } = mask;
  const i = (y - b.y) * b.w + x - b.x;
  expect(data[i]).toBe(1);
  data[i] = 0;
}
function otherBlock(f: Fixture, x: number) {
  const peer = { ...f.block, id: "peer", bbox: { x, y: 115, w: 12, h: 35 } };
  peer.workflowOrigin = {
    initialFontSize: 20,
    geometryKey: workflowRegionKey(f.page, peer),
  };
  f.page.blocks.push(peer);
  f.context.validationBlockIds.push(peer.id);
  f.context.validationWindowMasks.push({
    bounds: peer.bbox,
    data: new Uint8Array(12 * 35).fill(1),
  });
  automaticQwenPaper({ page: f.page, bitmap: f.source, width, height });
  return peer;
}
function measuredBox(f: Fixture, x: number, y: number, w: number, h: number) {
  f.block.bbox = { x, y, w, h };
  f.block.workflowOrigin = {
    initialFontSize: 20,
    geometryKey: workflowRegionKey(f.page, f.block),
  };
  f.text.box = [x, y, x + w, y + h];
  automaticQwenPaper({ page: f.page, bitmap: f.source, width, height });
}
function paperAt(x: number, y: number) {
  return {
    bounds: { x, y, w: 2, h: 1 },
    data: Uint8Array.of(0, 1),
    pixels: Uint8Array.of(244, 244, 244),
  };
}
function unchanged(group: string, conditions: Record<string, Change>) {
  describe(group, () => {
    for (const [name, modify] of Object.entries(conditions))
      it(name, async () => {
        const f = fixture();
        modify(f);
        expect((await f.run()).equals(f.output)).toBe(true);
      });
  });
}

describe("Qwen captions crossing an open balloon on plain paper", () => {
  it("preserves the opening on the first workflow pass with explicit ids", async () => {
    const f = fixture();
    const { page, block, edit } = f;
    const receipt = page.pageWorkflow;
    assert(receipt);
    receipt.stages = ["detect", "ocr", "translate", "typography", "erase"];
    const read = { ...page, blocks: [{ ...block, translatedText: "" }] };
    block.translatedText = "result";
    const translation = completeWorkflowReceipt(
      receipt,
      read,
      page,
      "translate",
    );
    assert(translation.pageWorkflow);
    page.pageWorkflow = completeWorkflowReceipt(
      translation.pageWorkflow,
      translation,
      page,
      "typography",
    ).pageWorkflow;
    edit.blockIds = [block.id];
    edit.preserveExistingInpainting = true;
    assert(page.pageWorkflow);
    edit.workflowDialogueRunId = initialDialogueRun(
      page,
      page.pageWorkflow,
      edit.blockIds,
    );
    expect(edit.workflowDialogueRunId).toBe("auto");
    expect((await f.run()).equals(f.clean)).toBe(true);
  });
  it.each([false, true])(
    "recovers only the two original arms on either side, mirrored %s",
    async (flip) => {
      for (const [line, shade] of [
        [2, 252],
        [3, 253],
        [4, 255],
      ]) {
        const f = fixture(flip, line, shade);
        expect(f.output.equals(f.clean)).toBe(false);
        expect((await f.run()).equals(f.clean)).toBe(true);
      }
    },
  );
  unchanged("edits outside automatic Qwen caption removal", {
    "single block": (f) => (f.edit.blockId = f.block.id),
    "all ids explicitly selected": (f) => {
      f.edit.blockIds = [f.block.id];
      f.edit.preserveExistingInpainting = true;
    },
    "partial selection": (f) => (f.edit.blockIds = []),
    "previous render": (f) => (f.page.inpaintedImagePath = "previous.png"),
    "stored mask": (f) => (f.page.inpaintMaskPath = "mask.png"),
    "existing provenance": (f) => (f.page.maskProvenance = "derived-diff"),
    "input change": (f) => (f.edit.inputImagePath = "new.png"),
    "preserve on retry": (f) => (f.edit.preserveExistingInpainting = true),
    "excluded owner": (f) => (f.block.inpaintExcluded = true),
    "excluded peer": (f) => (f.edit.excludedBlockIds = ["peer"]),
    "manual type": (f) => (f.block.fontSizeIntent = "manual"),
    "moved source": (f) => f.block.bbox.x++,
    "changed OCR": (f) => (f.block.sourceText += "."),
    "missing receipt": (f) => delete f.page.pageWorkflow,
    effect: (f) => (f.block.textRole = "sound"),
    "empty source": (f) => (f.block.sourceText = " "),
    "owned bubble": (f) =>
      (f.block.bubbleLayout = {
        origin: "detected",
        version: 1,
        direction: "vertical",
        regions: [],
        insetRatio: 0,
        confidence: 1,
      }),
    "manual neighbour": (f) =>
      (otherBlock(f, 222).bubbleLayout = {
        origin: "manual",
        version: 1,
        direction: "vertical",
        regions: [],
        insetRatio: 0,
        confidence: 1,
      }),
    "second source box": (f) => otherBlock(f, 90),
    "incomplete validation": (f) => (f.context.validationBlockIds = []),
    "missing bound core": (f) => (f.context.validationBlockIds[0] = "peer"),
    "shared group": (f) =>
      (f.edit.sharedInpaintGroupIdsByBlock = { [f.block.id]: ["group"] }),
    "owner constraint": (f) =>
      (f.edit.sourceEraseConstraintsByBlock = { [f.block.id]: f.hard }),
    "layout constraint": (f) =>
      (f.edit.bubbleLayoutConstraintBlockIds = [f.block.id]),
    "contextual selection": (f) => {
      if (f.edit.typographySegmentation)
        f.edit.typographySegmentation.contextualText = new Map([
          [f.block.id, f.core],
        ]);
    },
  });
  it.each(["ideogram-4.6-q4", "flux-klein", "codex"] as const)(
    "preserves the %s pass",
    async (model) => {
      const f = fixture();
      if (f.edit.engine) f.edit.engine.model = model;
      expect((await f.run()).equals(f.output)).toBe(true);
    },
  );
  it("stops before touching a just-cancelled model output", async () => {
    const f = fixture(),
      controller = new AbortController();
    f.edit.signal = controller.signal;
    if (f.edit.engine)
      f.edit.engine.inpaint = async (image) => {
        f.output.copy(image);
        controller.abort(new Error("cancelled"));
      };
    await expect(runPatternInpaintingEngine(f.edit)).rejects.toThrow(
      "cancelled",
    );
    expect(f.bitmap.equals(f.output)).toBe(true);
  });
  unchanged("detector identity, independent binding and model geometry", {
    "missing detector": (f) => delete f.edit.typographySegmentation,
    "different grid": (f) => {
      if (f.edit.typographySegmentation)
        f.edit.typographySegmentation.imageWidth++;
    },
    "neighbouring sound": (f) =>
      f.detections.push(
        makeFilledDetection("onomatopoeia", 1, [70, 88, 90, 98]),
      ),
    "two text detections": (f) => (f.detections[1] = f.text),
    "two bubbles": (f) => (f.detections[0] = f.balloon),
    "weak balloon": (f) => (f.balloon.score = 0.5),
    "weak text": (f) => (f.text.score = 0.4),
    "no text ink": (f) => f.textLogits.fill(0),
    "clipped text": (f) => (f.text.box[0] += 15),
    "no bubble mask": (f) => delete f.balloon.mask,
    "empty bubble": (f) => f.bubbleLogits.fill(-1),
    "wrong side": (f) => {
      f.balloon.box = [30, 10, 250, 310];
    },
    "unrelated group": (f) =>
      (f.context.inpaintWindowGroupIds = [["qwen-printed-art"]]),
    "shared model": (f) =>
      f.context.inpaintWindowGroupIds[0].push("illustration"),
    "missing hard boundary": (f) =>
      (f.context.inpaintWindowConstraints = [null]),
    "speech window": (f) => (f.context.inpaintSpeechBubbleWindows = [true]),
    feather: (f) => (f.context.inpaintCompositeFeatherPx = [3]),
    "short frame": (f) =>
      (f.composite.bounds = { ...f.composite.bounds, h: 55 }),
    "horizontal frame": (f) =>
      (f.composite.bounds = { ...f.composite.bounds, w: 195 }),
    "narrow frame": (f) =>
      (f.composite.bounds = { ...f.composite.bounds, w: 28 }),
    "direct patch": (f) =>
      (f.context.measuredPaper = [
        { blockId: "peer", patch: paperAt(85, 100) },
      ]),
    "same direct owner": (f) =>
      (f.context.measuredPaper = [
        { blockId: f.block.id, patch: paperAt(4, 5) },
      ]),
    "supplemental patch": (f) =>
      (f.context.supplementalPaper = [paperAt(76, 103)]),
    "other model window": (f) =>
      f.context.inpaintCompositeMasks.push(f.composite),
    "model selects the contour": (f) =>
      (f.model.data[f.pos(f.edge(95), 95)] = 1),
    "unregistered ink": (f) => f.model.data.fill(0),
    "hard-mask gap": (f) => cut(f.hard, 74, 80),
    "validation gap": (f) => cut(f.core, 74, 80),
    "composite gap": (f) => cut(f.composite, 74, 80),
    "page mask gap": (f) => (f.context.pageMask[f.pos(74, 80)] = 0),
  });
  it("leaves a disjoint direct patch for the regular paste step", async () => {
    const f = fixture();
    const peer = otherBlock(f, 222),
      patch = paperAt(222, 118);
    f.context.measuredPaper = [{ blockId: peer.id, patch }];
    f.context.pageMask[f.pos(223, 118)] = 1;
    f.detections.push(makeFilledDetection("panel", 3, [0, 0, width, height]));
    const result = await f.run();
    expect(result.equals(f.clean)).toBe(true);
    await pasteMeasuredPaper(f.context, result, width);
    f.paint(f.clean, 223, 118, 244);
    expect(result.equals(f.clean)).toBe(true);
  });
  it("repairs independent windows with different detector and mask origins", async () => {
    const top = fixture(),
      bottom = fixture(true, 2, 255),
      { page, context: c, edit } = top;
    const source = Buffer.concat([top.source, bottom.source]);
    const output = Buffer.concat([top.output, bottom.output]);
    const clean = Buffer.concat([top.clean, bottom.clean]);
    page.height = height * 2;
    bottom.block.id = "bottom";
    bottom.block.bbox.y += height;
    page.blocks.push(bottom.block);
    for (const b of page.blocks)
      b.workflowOrigin = {
        initialFontSize: 20,
        geometryKey: workflowRegionKey(page, b),
      };
    automaticQwenPaper({ page, bitmap: source, width, height: page.height });
    function shifted(mask: InpaintingWindowMask) {
      return { ...mask, bounds: { ...mask.bounds, y: mask.bounds.y + height } };
    }
    c.inpaintWindows.push(shifted(bottom.composite).bounds);
    c.inpaintWindowGroupIds.push(["qwen-illustrated-caption"]);
    c.inpaintWindowMasks.push(shifted(bottom.model));
    c.inpaintCompositeMasks.push(shifted(bottom.composite));
    c.inpaintWindowConstraints.push(shifted(bottom.hard));
    c.inpaintSpeechBubbleWindows.push(false);
    c.inpaintCompositeFeatherPx.push(0);
    c.validationBlockIds.push(bottom.block.id);
    c.validationWindowMasks.push(shifted(bottom.core));
    c.pageMask = Buffer.concat([c.pageMask, bottom.context.pageMask]);
    for (const d of bottom.detections) {
      d.box[1] += height;
      d.box[3] += height;
    }
    for (const kind of ["text", "balloon"] as const) {
      const logits = new Float32Array(2 * area);
      const a = top[kind],
        b = bottom[kind];
      if (!a.mask || !b.mask) throw Error("missing test detection");
      logits.set(a.mask.logits);
      logits.set(b.mask.logits, area);
      a.mask = b.mask = { logits, width, height: page.height };
    }
    edit.typographySegmentation = {
      imageWidth: width,
      imageHeight: page.height,
      detections: [...top.detections, ...bottom.detections],
    };
    edit.toneReference = { source, page };
    edit.height = page.height;
    edit.bitmap = Buffer.from(source);
    const inpaint = vi.fn(async (bitmap: Buffer) => {
      output.copy(bitmap);
    });
    if (edit.engine) edit.engine.inpaint = inpaint;
    await runPatternInpaintingEngine(edit);
    expect(inpaint).toHaveBeenCalledOnce();
    expect(edit.bitmap.equals(clean)).toBe(true);
  });
  unchanged("ambiguous stock and drawing", {
    "source transparency": (f) => (f.source[4 * f.pos(83, 83) + 3] = 190),
    "result transparency": (f) => (f.output[4 * f.pos(83, 83) + 3] = 205),
    "coloured paper": (f) => (f.source[4 * f.pos(93, 81) + 2] = 201),
    "coloured result": (f) => (f.output[4 * f.pos(93, 81)] = 202),
    gradient: (f) => {
      for (let x = 40; x < 74; x++) rectangle(f, x, 50, 1, 220, 252 + (x % 4));
    },
    "dense dark field": (f) => rectangle(f, 45, 52, 75, 170, 0),
    "grey field": (f) => rectangle(f, 45, 52, 128, 170, 238),
    "blank image": (f) => f.source.fill(255),
    "unremoved text": (f) => f.source.copy(f.output),
    "halftone dots": (f) => {
      for (let y = 76; y < 240; y += 5)
        for (let x = 70; x < 178; x += 5) f.paint(f.source, x, y, 185);
    },
    "dash pattern": (f) => {
      for (let x = 96; x < 120; x += 6) rectangle(f, x, 101, 4, 1, 47);
    },
    "panel rule": (f) => rectangle(f, 40, 105, 60, 2, 60),
    "long vertical decoration": (f) => rectangle(f, 145, 77, 1, 160, 20),
    "outside OCR": (f) => rectangle(f, 65, 121, 2, 5, 15),
    "unassociated pale mark": (f) => rectangle(f, 94, 142, 3, 3, 200),
    "isolated punctuation": (f) => rectangle(f, 94, 142, 2, 2, 60),
    "one arm missing": (f) => rectangle(f, 150, 40, 40, 83, 253),
    "ink touching the upper contour": (f) => rectangle(f, 157, 122, 2, 3, 42),
    "ink touching the lower contour": (f) => rectangle(f, 157, 199, 2, 3, 42),
    "straight rule": (f) => {
      rectangle(f, 149, 50, 40, 73, 253);
      rectangle(f, 157, 50, 3, 72, 42);
    },
    "faint rule": (f) => {
      for (let y = 54; y < 104; y++) rectangle(f, f.edge(y), y, 3, 1, 180);
    },
    "gap wider than the reading": (f) => measuredBox(f, 68, 95, 112, 100),
    "one end barely inside the reading": (f) =>
      measuredBox(f, 68, 116, 112, 132),
    "two ends in the middle of the reading": (f) =>
      measuredBox(f, 102, 70, 94, 180),
    "wide branch": (f) => rectangle(f, 154, 106, 15, 1, 57),
    "truncated arm": (f) => rectangle(f, 150, 78, 48, 45, 253),
    "end outside paste": (f) => cut(f.hard, 158, 121),
    "no nearby upper text": (f) => rectangle(f, 147, 123, 21, 20, 253),
    "no nearby lower text": (f) => rectangle(f, 147, 181, 21, 19, 253),
  });
  it("preserves unchanged ink, unsupported flecks and residue outside validation", async () => {
    const f = fixture();
    f.paint(f.source, 94, 142, 218);
    f.paint(f.output, 94, 142, 218);
    f.paint(f.clean, 94, 142, 218);
    f.paint(f.source, 74, 80, 212);
    f.paint(f.output, 74, 80, 212);
    f.paint(f.clean, 74, 80, 212);
    for (const [x, y] of [
      [92, 82],
      [70, 82],
      [171, 140],
    ]) {
      f.paint(f.output, x, y, 60);
      f.paint(f.clean, x, y, 60);
    }
    cut(f.core, 92, 82);
    cut(f.composite, 70, 82);
    expect((await f.run()).equals(f.clean)).toBe(true);
  });
});
