import { expect, it } from "vitest";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { emptySoundEffectReview } from "../src/shared/soundEffectReview";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { sharedBalloonPaper } from "../src/main/inpainting/sharedBalloonPaper";
import { completePaperOwners } from "../src/main/inpainting/qwenPaperOwnership";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteQwenPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import {
  finishDialogueMarks,
  type PaperEdit,
} from "../src/main/inpainting/qwenPaperStops";

type Options = Parameters<typeof buildPatternPageMask>[0];
function scene(transpose = false, model = "ideogram") {
  const rect = (x: number, y: number, w: number, h: number) =>
    transpose ? { x: y, y: x, w: h, h: w } : { x, y, w, h };
  const word = rect(123, 81, 101, 160);
  const s = paperScene(word, 21);
  const { b, page, width, height, layout, bitmap, detect, segmentation } = s;
  const other = rect(206, 30, 72, 92);
  const peer = {
    ...b,
    id: "second",
    bbox: pixelsToBbox(other, width, height),
    sourceText: "もういい",
  };
  page.blocks.push(peer);
  const workflowDialogueRunId = received(page);
  b.bubbleLayout = layout;
  peer.bubbleLayout = layout;
  const point = (x: number, y: number) =>
    transpose ? x * width + y : y * width + x;
  const at = (y: number) => 141 + 0.14 * (y - 100) + 0.00345 * (y - 100) ** 2;
  const bubble = detect("bubble", rect(76, 23, 219, 270), false);
  const print = detect("text", word, false);
  const neighbour = detect("text", other, false);
  const put = (x: number, y: number, g: number) =>
    bitmap.fill(g, 4 * point(x, y), 4 * point(x, y) + 3);
  for (let y = 24; y < 290; y++)
    for (let x = 80; x < 282; x++) {
      const dx = x - at(y);
      if (dx > 0) bubble[point(x, y)] = 10;
      if (y > 100 && y < 197) continue;
      const d = Math.abs(dx) / Math.hypot(1, 0.14 + 0.0069 * (y - 100));
      if (d < 1.35) put(x, y, Math.max(8, Math.round(255 - 247 * (1.35 - d))));
    }
  function bar(
    x: number,
    y: number,
    w: number,
    h: number,
    ink: Float32Array | null = print,
    gray = 12,
  ) {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) {
        put(i, j, gray);
        if (ink) ink[point(i, j)] = 10;
      }
  }
  for (let y = 106; y < 192; y += 15) bar(Math.round(at(y + 5)) - 6, y, 13, 11);
  bar(159, 201, 14, 12);
  bar(159, 218, 14, 12);
  bar(196, 94, 10, 12);
  bar(206, 97, 1, 4, print, 161);
  bar(217, 96, 10, 14, neighbour);
  for (let y = 57; y < 116; y += 11) bar(82, y, 32, 2, null);
  const ids = [b.id, peer.id];
  const owners = [plane(rect(153, 65, 66, 149)), plane(rect(214, 23, 82, 111))];
  const base = ids.map((id, i) => ({
    blockId: id,
    bubbleLayout: layout,
    sourceEraseConstraint: owners[i],
    sharedInpaintGroupIds: ["paired"],
  }));
  const patches =
    model === "flux"
      ? base
      : completePaperOwners(
          page,
          base,
          bitmap,
          new AbortController().signal,
          ids,
          segmentation,
        );
  const o: Options = {
    page,
    width,
    height,
    bitmap,
    mode: "flux-region",
    conditionOnTypography: model !== "flux",
    measureQwenBrush: model === "qwen",
    measureIdeogramOutline: model === "ideogram",
    typographySegmentation: segmentation,
    blockIds: ids,
    bubbleLayoutConstraintBlockIds: ids,
    workflowDialogueRunId,
    sharedInpaintGroupIdsByBlock: { [b.id]: ["paired"], [peer.id]: ["paired"] },
    sourceEraseConstraintsByBlock: Object.fromEntries(
      patches.map((p, i) => [p.blockId, p.sourceEraseConstraint ?? owners[i]]),
    ),
  };
  return {
    o,
    b,
    peer,
    page,
    layout,
    print,
    neighbour,
    bubble,
    point,
    at,
    width,
    bitmap,
    put,
    s,
    rect,
  };
}

it.each([
  ["ideogram", false],
  ["qwen", true],
  ["flux", false],
] as const)(
  "joins the original line and clears its clipped final word for %s (transpose %s)",
  (model, transpose) => {
    const { o, b, bitmap, point, width, at } = scene(transpose, model);
    expect(o.workflowDialogueRunId).toBe("original");
    const original = Buffer.from(bitmap);
    const context = buildPatternPageMask(o);
    const patch = context.measuredPaper?.find((p) => p.blockId === b.id)?.patch;
    expect(patch).toBeDefined();
    if (!patch) throw Error("Missing shared envelope");
    const result = Buffer.from(bitmap);
    pasteQwenPaperGradient(patch, result, width);
    for (const [x, y] of [
      [163, 205],
      [168, 224],
      [202, 99],
      [206, 98],
    ])
      expect(result[4 * point(x, y)]).toBe(255);
    for (const [x, y] of [
      [221, 98],
      [98, 90],
      [141, 100],
    ])
      expect(result[4 * point(x, y)]).toBe(original[4 * point(x, y)]);
    for (let y = 107; y < 190; y++) {
      const x = Math.round(at(y));
      const row = [-2, -1, 0, 1, 2].map((dx) => result[4 * point(x + dx, y)]);
      expect(Math.min(...row)).toBeLessThan(155);
    }
    const first = Buffer.from(result);
    pasteQwenPaperGradient(patch, result, width);
    expect(result.equals(first)).toBe(true);
    expect(bitmap.equals(original)).toBe(true);
  },
);

type Scene = ReturnType<typeof scene>;
const skip: [string, (s: Scene) => void][] = [
  [
    "a partial retry",
    ({ o, b }) => {
      o.blockIds = [b.id];
    },
  ],
  [
    "a previous run",
    ({ o }) => {
      o.workflowDialogueRunId = "stale";
    },
  ],
  [
    "an edited image",
    ({ page }) => {
      page.inpaintedImagePath = "previous.png";
    },
  ],
  [
    "an existing mask",
    ({ page }) => {
      page.inpaintMaskPath = "previous-mask.png";
    },
  ],
  [
    "a protected drawing",
    ({ o }) => {
      o.hasProtectedMask = true;
    },
  ],
  [
    "an excluded region",
    ({ o, peer }) => {
      o.excludedBlockIds = [peer.id];
    },
  ],
  [
    "a manual neighbour",
    ({ layout, peer }) => {
      peer.bubbleLayout = { ...layout, origin: "manual" };
    },
  ],
  [
    "an unselected neighbour",
    ({ o, b }) => {
      o.bubbleLayoutConstraintBlockIds = [b.id];
    },
  ],
  [
    "the wrong group",
    ({ o, b }) => {
      o.sharedInpaintGroupIdsByBlock = { [b.id]: ["another"] };
    },
  ],
  [
    "an active effect",
    ({ page, b }) => {
      page.soundEffectReview = {
        ...emptySoundEffectReview(),
        regions: [{ id: "other", detectorConfidence: 1, bbox: b.bbox }],
      };
    },
  ],
  [
    "a second bubble",
    ({ s, rect }) => {
      s.detect("bubble", rect(70, 20, 210, 280));
    },
  ],
  [
    "no opposing bank",
    ({ bubble }) => {
      bubble.fill(10);
    },
  ],
  [
    "no native print",
    ({ print }) => {
      print.fill(-10);
    },
  ],
  [
    "a coloured interior",
    ({ bitmap, point }) => {
      bitmap[4 * point(161, 103)] = 15;
    },
  ],
  [
    "a textured interior",
    ({ s }) => {
      s.paint(124, 82, 100, 158, 190);
    },
  ],
  [
    "a missing lower end",
    ({ s }) => {
      s.paint(179, 194, 155, 129, 255);
    },
  ],
  [
    "a disconnected column",
    ({ s }) => {
      s.paint(137, 119, 48, 47, 255);
    },
  ],
];
it.each(skip)("preserves the original plan with %s", (_, edit) => {
  const sample = scene(false, "flux");
  const { o, b } = sample;
  edit(sample);
  const raw = Buffer.from(sample.bitmap);
  expect(sharedBalloonPaper(o, b)).toBeUndefined();
  expect(raw.equals(sample.bitmap)).toBe(true);
});
it("retains an adjacent registered stroke in the overlapping column", () => {
  const { o, b, neighbour, point } = scene();
  for (let y = 97; y <= 100; y++) neighbour[point(206, y)] = 10;
  const measure = sharedBalloonPaper(o, b);
  expect(measure).toBeDefined();
  if (!measure) throw Error("Missing contour");
  const { word: r } = measure.field;
  for (let y = 97; y <= 100; y++)
    expect(measure.data[(y - r.y) * r.w + 206 - r.x]).toBe(0);
});

function seamCase() {
  const { o, b, peer, point, width, bitmap, page, s, neighbour } = scene(
    false,
    "flux",
  );
  s.paint(210, 96, 17, 14, 255);
  s.paint(210, 96, 12, 14, 12);
  for (let y = 96; y < 110; y++)
    neighbour.fill(10, point(210, y), point(222, y));
  const context = buildPatternPageMask(o);
  const result = Buffer.from(bitmap);
  context.pageMask.fill(0);
  for (let y = 96; y < 110; y++)
    for (let x = 213; x < 222; x++) {
      const i = point(x, y);
      context.pageMask[i] = 1;
      result.fill(255, i * 4, i * 4 + 3);
    }
  const edit: PaperEdit = {
    page,
    working: { assetPath: page.imagePath, width, height: page.height, bitmap },
    options: { ...o, inpaintingEngine: { model: "flux-klein" } },
    runner: { illustratedTitleOptions: () => ({}) },
  };
  const run = () => finishDialogueMarks(edit, result, context);
  return { context, b, peer, point, result, edit, run, neighbour, bitmap };
}
it("recovers just the remaining quarter of one jointly selected source stroke", () => {
  const { point, result, context, bitmap, run } = seamCase();
  const before = Buffer.from(bitmap),
    planned = Buffer.from(result);
  run();
  const changed = [];
  for (let i = 0; i < context.pageMask.length; i++)
    if (result[4 * i] !== planned[4 * i]) {
      changed.push(i);
      expect(context.pageMask[i]).toBe(1);
      expect(result[4 * i]).toBe(255);
    }
  expect(changed).toEqual(
    Array.from({ length: 42 }, (_, i) =>
      point(210 + (i % 3), 96 + Math.floor(i / 3)),
    ),
  );
  const once = Buffer.from(result);
  run();
  expect(once.equals(result)).toBe(true);
  expect(before.equals(bitmap)).toBe(true);
});
type SeamCase = ReturnType<typeof seamCase>;
it("levels only unchanged grey fringes touching the recovered stroke", () => {
  const { bitmap, result, point, run, context } = seamCase();
  const shade = (x: number, y: number, g: number) => {
    const k = point(x, y);
    for (const image of [bitmap, result]) image.fill(g, 4 * k, 4 * k + 3);
    return k;
  };
  const fringe = shade(209, 101, 230);
  const farther = shade(207, 101, 230);
  const changed = shade(209, 102, 240);
  result.fill(234, 4 * changed, 4 * changed + 3);
  const coloured = shade(209, 103, 240);
  for (const image of [bitmap, result]) image[4 * coloured] = 250;
  const before = Buffer.from(bitmap);
  run();
  expect(result[4 * fringe + 1]).toBe(255);
  expect(context.pageMask[fringe]).toBe(1);
  for (const [i, value] of [
    [farther, 230],
    [changed, 234],
    [coloured, 240],
  ]) {
    expect(result[4 * i + 1]).toBe(value);
    expect(context.pageMask[i]).toBe(0);
  }
  expect(bitmap.equals(before)).toBe(true);
});
const keep: [string, (s: SeamCase) => void][] = [
  ["missing erasure", (s) => s.context.pageMask.fill(0)],
  [
    "partial selection",
    (s) => {
      s.context.validationBlockIds = [s.b.id];
    },
  ],
  [
    "missing shared curve",
    (s) => {
      s.context.measuredPaper = [];
    },
  ],
  [
    "protected content",
    (s) => {
      s.edit.options.protectedMask = new Uint8Array(
        s.context.pageMask.length,
      ).fill(1);
    },
  ],
  [
    "art outside the crop",
    (s) => s.result.fill(14, s.point(209, 101) * 4, s.point(209, 101) * 4 + 3),
  ],
  [
    "changed source",
    (s) => {
      s.result[4 * s.point(211, 99)] = 65;
    },
  ],
  ["a whole unedited glyph", (s) => s.bitmap.copy(s.result)],
  ["missing print", (s) => s.neighbour.fill(-10)],
  [
    "a moved neighbour",
    (s) => {
      s.peer.bubbleLayout = undefined;
    },
  ],
  [
    "a later run",
    (s) => {
      s.edit.options.workflowDialogueRunId = "later";
    },
  ],
  [
    "prior work",
    (s) => {
      s.edit.page.inpaintedImagePath = "before.png";
    },
  ],
];
it.each(keep)("does not infer a clipped tip with %s", (_, change) => {
  const f = seamCase();
  change(f);
  const before = Buffer.from(f.result);
  f.run();
  expect(before.equals(f.result)).toBe(true);
});
