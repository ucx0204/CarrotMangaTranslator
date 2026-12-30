import { expect, it } from "vitest";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import {
  createEmptyPatternMaskContext,
  repairCaptionPaper,
} from "../src/main/inpainting/patternMaskContext";
import type { CaptionEdit } from "../src/main/inpainting/qwenCaptionPaper";
import { runPatternInpaintingEngine } from "../src/main/inpainting/patternEngineRunner";
import type { InpaintingEngine } from "../src/main/inpainting/inpaintingEngine";

function beyond(x: number, y: number) {
  return x < 0 || y < 0 || x >= 24 || y >= 22;
}
function gleam(flip = false) {
  const word = { x: 90, y: 110, w: 93, h: 160 },
    f = paperScene(word, 32);
  const {
    page,
    b,
    bitmap: source,
    width,
    height,
    detect,
    selection,
    paint,
  } = f;
  b.sourceText = "偶然みんなが集まった";
  b.translatedText = "우연히 모두가 모였다";
  const ctx = createEmptyPatternMaskContext(width, height);
  const run = received(page);
  detect("text", word);
  const xAt = (x: number) => (flip ? 151 - x : 122 + x);
  const at = (x: number, y: number) => width * (151 + y) + xAt(x);
  const pAt = (x: number, y: number) =>
    word.w * (151 + y - word.y) + xAt(x) - word.x;
  const model = plane(word, 0),
    active = plane(word, 0),
    hard = plane(word, 0);
  paint(word.x, word.y, word.w, word.h, 193);
  for (let y = -4; y < 26; y++)
    for (let x = -4; x <= 26; x++) {
      const j = pAt(x, y),
        bright = x >= 0 && x < 24 && y >= 0 && y < 22 && x + y < 29;
      const clipped = x < 10 && y > 3 && y < 17;
      if (bright) paint(xAt(x), 151 + y, 1, 1, 253);
      if (beyond(x, y) || clipped) {
        active.data[j] = hard.data[j] = 1;
        ctx.pageMask[at(x, y)] = 1;
      }
      if (y >= 7 && y <= 13 && (x === 3 || x === 7)) {
        paint(xAt(x), 151 + y, 1, 1, 35);
        model.data[j] = 1;
      }
    }
  const result = Buffer.from(source);
  for (let y = 0; y < word.h; y++)
    for (let x = 0; x < word.w; x++) {
      if (!active.data[y * word.w + x]) continue;
      const i = 4 * ((word.y + y) * width + x + word.x);
      result.fill(193, i, i + 3);
    }
  Object.assign(ctx, {
    usesKoharuTypographyComposite: true,
    inpaintWindows: [word],
    inpaintWindowMasks: [model],
    inpaintCompositeMasks: [active],
    inpaintWindowConstraints: [hard],
    inpaintWindowGroupIds: [
      ["qwen-caption-outline:" + b.id, "qwen-illustrated-caption"],
    ],
    inpaintCompositeFeatherPx: [2],
    inpaintSpeechBubbleWindows: [false],
    validationBlockIds: [b.id],
    validationWindowMasks: [active],
    blocksErased: 1,
  });
  const edit: CaptionEdit = {
    ...selection,
    blockIds: [b.id],
    workflowDialogueRunId: run,
    maskContext: ctx,
    bitmap: result,
  };
  const repair = () =>
    repairCaptionPaper(edit, page, source, "ideogram-4.6-q4");
  return {
    word,
    width,
    height,
    page,
    b,
    source,
    result,
    detection: f.segmentation.detections[0],
    ctx,
    edit,
    repair,
    at,
    pAt,
    model,
    hard,
    active,
  };
}

it.each([true, false])(
  "fills only an interrupted highlight from matching source banks (mirror %s)",
  (mirror) => {
    const g = gleam(mirror),
      before = Buffer.from(g.result),
      saved = Buffer.from(g.source),
      was = g.ctx.pageMask.slice();
    g.repair();
    expect(g.result[4 * g.at(3, 12)]).toBeGreaterThan(241);
    expect(g.result[4 * g.at(7, 12)]).toBeGreaterThan(241);
    expect(g.result[4 * g.at(22, 14)]).toBe(193);
    expect(g.result[4 * g.at(12, 4)]).toBe(253);
    let n = 0;
    for (let i = 0; i < was.length; i++)
      if (before[4 * i] !== g.result[4 * i]) {
        n++;
        expect(was[i]).toBe(1);
        expect(g.result[4 * i + 3]).toBe(255);
      }
    expect(n).toBeGreaterThan(80);
    const after = Buffer.from(g.result);
    g.repair();
    expect(g.result.equals(after)).toBe(true);
    expect(g.source.equals(saved)).toBe(true);
    expect(Buffer.from(g.ctx.pageMask).equals(was)).toBe(true);
  },
);
it("respects the changed pixel bitmap even inside an active cell", () => {
  const g = gleam();
  g.ctx.pageMask[g.at(4, 12)] = 0;
  g.repair();
  expect(g.result[4 * g.at(4, 12)]).toBe(193);
  expect(g.result[4 * g.at(5, 12)]).toBeGreaterThan(240);
});
it("runs after a full constrained page edit", async () => {
  const g = gleam(),
    bitmap = Buffer.from(g.source);
  const engine: InpaintingEngine = {
    model: "ideogram-4.6-q4",
    backend: "cpu",
    runtimePath: "",
    runRootDir: "",
    async inpaint(out) {
      out.set(g.result);
    },
    async dispose() {},
  };
  await runPatternInpaintingEngine({
    ...g.edit,
    maskContext: g.ctx,
    engine,
    bitmap,
    inputImagePath: g.page.imagePath,
    sourceImagePath: g.page.imagePath,
    preserveExistingInpainting: true,
    toneReference: { source: g.source, page: g.page },
  });
  expect(bitmap[4 * g.at(5, 10)]).toBeGreaterThan(240);
});
type Scene = ReturnType<typeof gleam>;
const reject: Record<string, (g: Scene) => void> = {
  protected: (g) => (g.edit.protectedMask = g.ctx.pageMask),
  speech: (g) => (g.ctx.inpaintSpeechBubbleWindows[0] = true),
  missing: (g) => (g.ctx.inpaintWindowConstraints[0] = null),
  inactive: (g) => (g.hard.data[g.pAt(3, 9)] = 0),
  wrongId: (g) =>
    (g.ctx.inpaintWindowGroupIds[0][0] = "qwen-caption-outline:x"),
  group: (g) => g.ctx.inpaintWindowGroupIds[0].pop(),
  letter: (g) => (g.b.fontSizeIntent = "manual"),
  old: (g) => (g.edit.workflowDialogueRunId = "different"),
  peer: (g) => g.ctx.inpaintCompositeMasks.push(g.active),
  detector: (g) => (g.detection.score = 0.3),
  owner: (g) => (g.edit.sourceEraseConstraintsByBlock = { [g.b.id]: g.hard }),
  noModel: (g) => g.model.data.fill(0),
  original: (g) => (g.source[4 * g.at(10, 10)] = 56),
  output: (g) => (g.result[4 * g.at(10, 10)] = 77),
  rough: (g) => g.result.fill(151, 4 * g.at(4, 4), 4 * g.at(4, 4) + 3),
  texture: (g) => g.result.fill(57, 4 * g.at(5, 7), 4 * g.at(5, 7) + 3),
  hole: (g) => g.result.fill(255, 4 * g.at(5, 7), 4 * g.at(5, 7) + 3),
  flat: (g) => g.active.data.fill(1),
  noBank: (g) => {
    for (let y = 1; y < 22; y++)
      for (let x = 0; x < 24; x++)
        if (x + y >= 29) g.active.data[g.pAt(x, y)] = 1;
  },
  blank: (g) => {
    for (let y = 0; y < 22; y++)
      for (let x = 0; x < 24; x++) {
        const j = 4 * g.at(x, y);
        g.source.fill(255, j, j + 3);
      }
  },
};
it.each(Object.keys(reject))(
  "rejects %s evidence and leaves everything intact",
  (key) => {
    const g = gleam();
    reject[key](g);
    const saved = Buffer.from(g.result);
    g.repair();
    expect(g.result.equals(saved)).toBe(true);
  },
);
