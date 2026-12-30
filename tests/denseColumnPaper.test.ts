import { assert, expect, it } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { clippedBalloonPrint } from "../src/main/inpainting/clippedBalloonPrint";

type Options = Parameters<typeof buildPatternPageMask>[0];
function scene(mirror = false, source = "今年は雪が降りますか…") {
  const word = { x: 81, y: 70, w: 82, h: 214 };
  const g = paperScene(word, 22),
    { width, height, b, page, bitmap, detect, selection, layout } = g;
  const x0 = (x: number) => (mirror ? 243 - x : x);
  const at = (x: number, y: number) => width * y + x0(x);
  const outer = (y: number) => Math.round(78 + 0.0009 * (y - 184) ** 2);
  b.sourceText = source;
  const owner = plane({ x: mirror ? 72 : 95, y: 52, w: 77, h: 252 });
  const ids = [b.id];
  const run = received(page);
  selection.workflowDialogueRunId = run;
  selection.blockIds = selection.bubbleLayoutConstraintBlockIds = ids;
  selection.sourceEraseConstraintsByBlock = { [b.id]: owner };
  b.renderBbox = pixelsToBbox(owner.bounds, width, height);
  b.renderBboxSpace = "normalized_1000";
  b.bubbleLayout = {
    ...layout,
    sourceImageRevision: "first",
    modelId: "lettering",
    regions: [
      { spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }] },
    ],
  };
  const balloon = detect("bubble", { x: 60, y: 33, w: 144, h: 282 });
  const print = detect("text", word, false);
  function draw(
    x: number,
    y: number,
    w: number,
    h: number,
    tone = 18,
    hits = w,
  ) {
    for (let i = 0; i < w; i++)
      for (let j = 0; j < h; j++) {
        const n = at(x + i, y + j);
        bitmap.fill(tone, 4 * n, 4 * n + 3);
        print[n] = i < hits ? 10 : -10;
      }
  }
  for (let y = 40; y < 307; y++) {
    const x = outer(y);
    draw(x, y, 2, 1, 19, 0);
    draw(x + 2, y, 1, 1, 222, 0);
  }
  for (let y = 73; y <= 249; y += 22) {
    for (const x of [103, 132]) {
      draw(x + 4, y, 5, 14);
      draw(x, y + 4, 14, 5);
    }
  }
  draw(149, 122, 6, 8, 19, 2);
  draw(152, 141, 5, 7, 27, 2);
  draw(108, 264, 4, 4);
  draw(108, 271, 4, 4, 19, 0);
  draw(108, 278, 4, 4);
  draw(99, 126, 1, 1, 231, 0);
  const o: Options = {
    page,
    bitmap,
    width,
    height,
    conditionOnTypography: true,
    mode: "flux-region",
    blockIds: ids,
    measureIdeogramOutline: true,
    measureQwenBrush: false,
    typographySegmentation: g.segmentation,
    sourceEraseConstraintsByBlock: selection.sourceEraseConstraintsByBlock,
    bubbleLayoutConstraintBlockIds: ids,
    workflowDialogueRunId: run,
  };
  const execute = () => clippedBalloonPrint(selection, b, word);
  return { ...g, owner, o, at, outer, draw, print, balloon, execute };
}

it.each([false, true])(
  "separates dense columns from the entire touching rim (mirror %s)",
  (mirror) => {
    const g = scene(mirror),
      { bitmap, o, b, width, height, at, outer } = g;
    const source = Buffer.from(bitmap),
      before = g.owner.data.slice();
    const ctx = buildPatternPageMask(o);
    expect(ctx.inpaintWindows).toHaveLength(0);
    const patch = ctx.measuredPaper?.find((m) => m.blockId === b.id)?.patch;
    assert.isDefined(patch);
    const result = Buffer.from(bitmap);
    pasteQwenPaperGradient(patch, result, width);
    let changed = 0,
      edge = 0,
      outside = 0;
    for (let i = 0; i < width * height; i++) {
      const x = i % width,
        y = Math.floor(i / width);
      if (source[4 * i] === result[4 * i]) continue;
      changed++;
      const k = mirror ? 243 - x : x;
      if (k <= outer(y) + 4) edge++;
      if (!ctx.pageMask[i] || k < 95 || k >= 172 || y < 52 || y >= 304)
        outside++;
    }
    expect(changed).toBeGreaterThan(1980);
    expect(edge).toBe(0);
    expect(outside).toBe(0);
    for (const x of [103, 132]) expect(result[4 * at(x, 165)]).toBe(255);
    for (const y of [264, 271, 278]) expect(result[4 * at(109, y)]).toBe(255);
    expect(result[4 * at(154, 123)]).toBe(255);
    expect(result[4 * at(99, 126)]).toBe(255);
    const once = Buffer.from(result);
    pasteQwenPaperGradient(patch, result, width);
    expect(result.equals(once)).toBe(true);
    expect(source.equals(bitmap)).toBe(true);
    expect(Buffer.from(g.owner.data).equals(before)).toBe(true);
  },
);
type Scene = ReturnType<typeof scene>;
const exclude: Record<string, (s: Scene) => void> = {
  "a visible peer in the frame": (s) =>
    s.page.blocks.push({ ...s.b, id: "peer" }),
  "a broken rim": (s) => s.draw(s.outer(175), 175, 3, 5, 255, 0),
  "no gap between the rim and the letters": (s) =>
    s.draw(81, 160, 21, 3, 15, 0),
  "a disjoint decoration": (s) => s.draw(124, 138, 3, 3, 8, 0),
  "a stale reading": (s) => (s.b.translatedText = "다른 대사"),
  "a horizontal column": (s) => (s.b.sourceDirection = "horizontal"),
  "nonuniform stock": (s) => s.draw(118, 64, 12, 226, 234, 0),
  "a second rim": (s) => s.draw(160, 44, 2, 272, 12, 0),
  "the wrong owner": (s) => s.owner.data.fill(0),
  "a signal outside the balloon": (s) => (s.balloon[s.at(145, 169)] = -10),
  "an excessive width": (s) => (s.b.sourceFontFacePx = 14),
  "an unsupported radical": (s) => s.draw(121, 160, 10, 11, 12, 1),
  "a misplaced second stop": (s) => {
    s.draw(108, 271, 4, 4, 255, 0);
    s.draw(112, 271, 4, 4, 11, 0);
  },
  "a missing anchor": (s) => s.draw(108, 264, 4, 4, 22, 0),
  "a printed frame outside the bubble": (s) => (s.print[s.at(83, 93)] = 10),
  "a mixed ink color": (s) => (s.bitmap[4 * s.at(149, 124)] = 191),
  "a broad model mask": (s) => s.print.fill(10),
  "a weak text detector": (s) => (s.segmentation.detections[1].score = 0.16),
  "a symbol mistaken for a ruby": (s) => s.draw(151, 183, 6, 8, 16, 1),
  "a title overlay": (s) => (s.b.bubbleLayout = undefined),
  "an existing background": (s) => (s.page.inpaintedImagePath = "done.png"),
};
it.each(Object.keys(exclude))(
  "does not infer a white field from %s",
  (name) => {
    const g = scene();
    exclude[name](g);
    const source = Buffer.from(g.bitmap);
    expect(!!g.execute()).toBe(false);
    expect(source.equals(g.bitmap)).toBe(true);
  },
);
it("leaves an unmeasured dot alone when the transcription lacks the pause", () => {
  const g = scene(false, "君を探していたんです");
  expect(!!g.execute()).toBe(false);
});
