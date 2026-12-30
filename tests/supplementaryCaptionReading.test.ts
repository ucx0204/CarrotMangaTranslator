import { expect, it } from "vitest";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { completeCaptionReading } from "../src/main/inpainting/supplementaryCaptionReading";
import type { FluxPlan } from "../src/main/inpainting/qwenSelectedPlan";
import { projectWindowMask } from "../src/main/inpainting/bubbleLayoutConstraintMask";

function column({
  pitch = 14,
  offset = 0,
  count = 10,
  scale = 1,
  repeat = false,
  registered = 4,
  irregular = false,
  body = true,
} = {}) {
  const word = { x: 52, y: 60, w: 84, h: count * pitch + 32 },
    f = paperScene(word, 27);
  const { b, page, selection, detect, paint } = f;
  b.sourceText = "『真夏』という物語が始まる";
  b.translatedText = "한여름이라는 이야기가 시작된다";
  const core = plane(word, 0);
  const pos = (x: number, y: number) => y * word.w + x;
  const add = (x: number, y: number, w: number, h: number, seen: number) => {
    paint(x + word.x, y + word.y, w, h, 15);
    for (let a = 0; a < h; a++)
      for (let d = 0; d < seen; d++) core.data[pos(x + d, a + y)] = 1;
  };
  const axis = 64 + offset;
  const rows = Array.from(
    { length: count },
    (_, i) =>
      16 + i * pitch + (irregular && i % 2 ? Math.floor(pitch * 0.29) : 0),
  );
  for (const [i, y] of rows.entries()) {
    if (body) {
      add(axis - 21, y - 4, 4, 10, 4);
      add(axis - 24, y + 2, 12, 2, 12);
    }
    const w = repeat || i % 3 ? 4 : 2;
    add(axis - Math.floor(w / 2), y - 3, w, 6 * scale, i < registered ? 1 : 0);
  }
  add(axis + 7, rows[1] - 2, 1, 6, 0);
  add(axis + 4, rows[0] - 1, 1, 3, 0);
  const model = core,
    composite = plane(word, 0);
  composite.data.set(core.data);
  detect("text", word);
  const o: Parameters<typeof completeCaptionReading>[0] = {
    ...selection,
    workflowDialogueRunId: received(page),
    blockIds: [b.id],
  };
  const plan: FluxPlan = {
    constraint: plane(word, 0),
    featherPx: 1,
    modelMask: model,
    compositeMask: composite,
    speechBubble: false,
    usesTypographySegmentation: true,
    measuredCaptionOutline: true,
  };
  const run = () => completeCaptionReading(o, b, plan);
  return { ...f, o, run, plan, core, axis, rows, pos };
}

it.each([{ pitch: 14 }, { pitch: 18, offset: 5 }, { pitch: 11, offset: -9 }])(
  "fills partially registered vertical readings, preserving unrelated strokes ($pitch px)",
  (opts) => {
    const { run, plan, bitmap, word, rows, axis, pos, core } = column(opts);
    const before = Buffer.from(bitmap),
      was = core.data.slice();
    run();
    const ink = projectWindowMask(plan.modelMask, word),
      write = projectWindowMask(plan.compositeMask, word);
    expect(plan.constraint).toBeTruthy();
    if (!plan.constraint) return;
    const hard = projectWindowMask(plan.constraint, word);
    for (const y of rows) {
      expect(ink[pos(axis, y)]).toBe(1);
      expect(write[pos(axis, y)]).toBe(1);
      expect(hard[pos(axis, y)]).toBe(1);
      expect(ink[pos(axis - 19, y)]).toBe(1);
    }
    // This free mark at +4.5px belongs to the wider reading only.
    expect(ink[pos(axis + 4, rows[0])]).toBe(Number(opts.pitch === 18));
    expect(write[pos(axis + 7, rows[1])]).toBe(0);
    expect(write[pos(axis + 3, rows[1])]).toBe(1);
    expect(ink[pos(axis + 3, rows[1])]).toBe(0);
    expect(ink[pos(axis, rows[5] + Math.floor(opts.pitch / 2))]).toBe(0);
    expect(core.data).toEqual(was);
    expect(bitmap.equals(before)).toBe(true);
    const after = plan.modelMask;
    run();
    expect(plan.modelMask).toBe(after);
  },
);

it.each([
  { repeat: true },
  { body: false },
  { registered: 0 },
  { registered: 9 },
  { count: 6 },
  { pitch: 7 },
  { irregular: true },
])("ignores decorations or insufficient registration %j", (opts) => {
  const { plan, run, core } = column(opts);
  run();
  expect(plan.modelMask).toBe(core);
});
type Scene = ReturnType<typeof column>;
const rejected: Record<string, (f: Scene) => void> = {
  protected: (f) => (f.o.hasProtectedMask = true),
  owned: (f) => (f.o.sourceEraseConstraintsByBlock = { [f.b.id]: f.core }),
  shared: (f) => (f.o.sharedInpaintGroupIdsByBlock = { [f.b.id]: ["same"] }),
  manual: (f) => (f.o.blockId = f.b.id),
  old: (f) => (f.o.workflowDialogueRunId = "previous"),
  edited: (f) => (f.b.translatedText = "수정됨"),
  balloon: (f) => (f.plan.speechBubble = true),
  engine: (f) => (f.o.measureQwenBrush = true),
  unmeasured: (f) => (f.plan.measuredCaptionOutline = false),
  noConstraint: (f) => (f.plan.constraint = null),
  stale: (f) => f.segmentation.imageWidth++,
  adjacent: (f) => f.detect("text", f.word),
  peer: (f) => (f.o.sourceEraseConstraintsByBlock = { other: f.core }),
  uncertain: (f) => (f.segmentation.detections[0].score = 0.25),
  colour: (f) =>
    (f.bitmap[(f.word.y + 9) * 4 * f.width + 4 * (f.word.x + 2)] = 22),
  shadow: (f) => f.paint(f.word.x + 58, f.word.y + 6, 13, f.word.h - 12, 188),
};
it.each(Object.keys(rejected))(
  "keeps all masks untouched for %s evidence",
  (k) => {
    const f = column(),
      before = { ...f.plan };
    rejected[k](f);
    f.run();
    expect(f.plan.modelMask).toBe(before.modelMask);
    expect(f.plan.compositeMask).toBe(before.compositeMask);
  },
);
