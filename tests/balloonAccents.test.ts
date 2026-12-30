import { expect, it } from "vitest";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { preserveBalloonAccents } from "../src/main/inpainting/balloonAccents";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { pasteMeasuredPaper } from "../src/main/inpainting/patternMaskContext";
import { illustratedTitleOptions } from "../src/main/inpainting/patternEngineRunner";
import type { SoundEdit } from "../src/main/inpainting/ideogramSoundScope";
import type { InpaintingWindowMask as Mask } from "../src/main/inpainting/inpaintingEngine";
import { expandRect } from "../src/main/inpainting/maskGeometry";

// The prepass enlarged the text box towards two drops or three emphasis
// lines. The detector agrees on both complete columns and mistakenly
// includes most of the innermost ray in the same text instance.
function example(rays = false, shift = 0) {
  const word = { x: 110 + shift, y: 63, w: 75, h: 150 };
  const s = paperScene(word, 20),
    { b, page, bitmap, layout, detect, paint, width, height } = s;
  b.sourceText = "お茶にしましょう";
  const workflowDialogueRunId = received(page);
  b.bubbleLayout = layout;
  const bounds = { x: 88 + shift, y: 44, w: 130, h: 198 },
    owner = plane(bounds);
  const native = { x: 123 + shift, y: 65, w: 61, h: 143 };
  detect("bubble", bounds);
  const text = detect("text", native, false);
  const at = (x: number, y: number) => y * width + x + shift;
  function draw(
    x: number,
    y: number,
    w: number,
    h: number,
    registered = false,
  ) {
    paint(x + shift, y, w, h, 10);
    if (registered)
      for (let j = 0; j < h; j++) text.fill(10, at(x, y + j), at(x + w, y + j));
  }
  function drop(x: number, y: number) {
    draw(x, y, 2, 10);
    draw(x + 7, y + 1, 2, 9);
    draw(x + 1, y + 9, 7, 3);
  }
  function ray(
    x: number,
    y: number,
    height: number,
    slant: number,
    share: number,
  ) {
    for (let j = 0; j < height; j++)
      draw(
        x + Math.round((height - 1 - j) * slant),
        y + j,
        3,
        1,
        j < share * height,
      );
  }
  if (rays) {
    ray(110, 178, 14, 0.72, 0);
    ray(123, 185, 12, 0.36, 0.25);
    ray(132, 190, 10, 0, 0.69);
  } else {
    drop(109, 178);
    drop(117, 193);
  }
  const paper = Buffer.from(bitmap);
  for (const x of [129, 158])
    for (let y = 72; y <= 144; y += 24) {
      draw(x, y, 17, 3, true);
      draw(x, y, 3, 18, true);
      draw(x, y + 15, 17, 3, true);
      draw(x + 13, y + 6, 4, 9, true);
    }
  const o = {
    ...s.selection,
    workflowDialogueRunId,
    blockIds: [b.id],
    sourceEraseConstraintsByBlock: { [b.id]: owner },
    bubbleLayoutConstraintBlockIds: [b.id],
    mode: "flux-region" as const,
  };
  const probe = (settings = o) => {
    const patch: Mask = plane(expandRect(word, width, height, 14));
    preserveBalloonAccents(settings, b, word, patch);
    return patch;
  };
  return { ...s, o, draw, drop, ray, paper, owner, native, text, at, probe };
}

it.each(["ideogram-4.6-q4", "qwen-image-2.1", "flux-klein"] as const)(
  "preserves the original artwork through the first mask and the residual pass for %s",
  (model) => {
    for (const [rays, shift] of [
      [false, 0],
      [true, 38],
    ] as const) {
      const s = example(rays, shift);
      const o = {
        ...s.o,
        measureQwenBrush: model === "qwen-image-2.1",
        measureIdeogramOutline: model === "ideogram-4.6-q4",
        conditionOnTypography: model !== "flux-klein",
      };
      const result = Buffer.from(s.bitmap),
        original = Buffer.from(s.bitmap);
      const context = structuredClone(buildPatternPageMask(o));
      expect(context.inpaintWindows).toHaveLength(0);
      const patch = context.measuredPaper?.[0]?.patch;
      expect(patch?.protectedAccents).toBeDefined();
      expect(patch?.protectedAccents?.data.length).toBeLessThan(1100);
      expect(context.pageMask[s.at(130, 72)]).toBe(1);
      expect(context.pageMask[rays ? s.at(133, 192) : s.at(117, 195)]).toBe(0);
      const edit: SoundEdit = {
        page: s.page,
        runner: { illustratedTitleOptions },
        working: { width: s.width, height: s.height, bitmap: s.bitmap },
        options: { ...o, inpaintingEngine: { model } },
      };
      pasteMeasuredPaper(context, result, s.width, edit);
      expect(result.equals(s.paper)).toBe(true);
      expect(s.bitmap.equals(original)).toBe(true);
      expect(context.pageMask[rays ? s.at(133, 192) : s.at(117, 195)]).toBe(0);
      pasteMeasuredPaper(context, result, s.width, edit);
      expect(result.equals(s.paper)).toBe(true);
    }
  },
);

type Scene = ReturnType<typeof example>;
function refused(s: Scene, settings = s.o) {
  const patch = s.probe(settings);
  expect(patch.protectedAccents).toBeUndefined();
  expect(patch.data.every((v) => v === 1)).toBe(true);
}

it("never reserves a selected reading, old work, protected area or foreign ownership", () => {
  const s = example(true),
    { o, b } = s;
  const no = (options: Partial<Parameters<typeof preserveBalloonAccents>[0]>) =>
    refused(s, { ...o, ...options } as typeof o);
  expect(s.probe().protectedAccents).toBeDefined();
  no({ workflowDialogueRunId: undefined });
  no({ blockId: b.id });
  no({ excludedBlockIds: ["decor"] });
  no({ hasProtectedMask: true });
  no({ sourceEraseConstraintsByBlock: {} });
  no({
    sourceEraseConstraintsByBlock: {
      ...o.sourceEraseConstraintsByBlock,
      other: plane({ x: 132, y: 191, w: 1, h: 1 }),
    },
  });
  no({ typographySegmentation: undefined });
  s.detect("text", s.native);
  refused(s);
});
it("allows a distant second reading in the other lobe of a joined balloon", () => {
  const s = example(true);
  const patch = s.probe({
    ...s.o,
    sharedInpaintGroupIdsByBlock: { [s.b.id]: ["joint"] },
    sourceEraseConstraintsByBlock: {
      ...s.o.sourceEraseConstraintsByBlock,
      other: plane({ x: 181, y: 103, w: 9, h: 12 }),
    },
  });
  expect(patch.protectedAccents).toBeDefined();
  expect(patch.data.some((v) => !v)).toBe(true);
});

const untrusted: [string, (s: Scene) => void][] = [
  [
    "unrecognized typography",
    (s) => {
      s.b.sourceFontFacePx = undefined;
    },
  ],
  [
    "horizontal reading",
    (s) => {
      s.b.sourceDirection = "horizontal";
    },
  ],
  [
    "trailing punctuation",
    (s) => {
      s.b.sourceText += "///";
    },
  ],
  [
    "unread column",
    (s) => {
      s.b.sourceText = "今はまだ話せないんだよ";
    },
  ],
  ["part of a measured word", (s) => s.text.fill(10)],
  ["another reading beside the mark", (s) => s.draw(142, 168, 11, 25, true)],
  ["empty interior cell", (s) => s.paint(129, 96, 17, 18, 255)],
  ["misaligned column tops", (s) => s.paint(129, 72, 17, 18, 255)],
  [
    "partly clipped by the owner",
    (s) => {
      const p = s.owner.bounds;
      for (let y = 173; y < 206; y++)
        s.owner.data.fill(
          0,
          (y - p.y) * p.w + 106 - p.x,
          (y - p.y) * p.w + 119 - p.x,
        );
    },
  ],
  ["an unregistered character", (s) => s.text.fill(-10)],
  [
    "colour",
    (s) => {
      s.bitmap[4 * s.at(158, 72)] = 1;
    },
  ],
  ["conflicting evidence", (s) => s.draw(109, 173, 11, 3, true)],
  [
    "covered by a different reading",
    (s) => s.detect("text", { x: 121, y: 163, w: 20, h: 36 }),
  ],
];
it.each(untrusted)("keeps normal dialogue erasure for %s", (_, alter) => {
  for (const rays of [true, false]) {
    const s = example(rays);
    alter(s);
    refused(s);
  }
});

it("does not turn two close punctuation stems into ink drops", () => {
  const s = example();
  s.draw(109, 178, 9, 12);
  s.draw(117, 193, 9, 12);
  refused(s);
});
it("keeps a compact repeat, parallel strokes and detector-confirmed emphasis with the reading", () => {
  const a = example();
  a.paint(109, 178, 17, 29, 255);
  a.drop(110, 178);
  a.drop(112, 193);
  refused(a);
  const b = example(true);
  b.paint(109, 178, 27, 32, 255);
  b.ray(110, 178, 14, 0, 0);
  b.ray(121, 178, 14, 0, 0);
  b.ray(132, 178, 14, 0, 0);
  refused(b);
  const c = example(true);
  for (let y = 185; y < 193; y++) c.text.fill(10, c.at(123, y), c.at(130, y));
  refused(c);
});
it("does not protect a detached final kana or diagonal furigana", () => {
  const a = example(true);
  a.paint(132, 189, 5, 12, 255);
  refused(a);
  const b = example(true);
  b.draw(124, 185, 3, 12, true);
  refused(b);
  const c = example();
  c.draw(115, 176, 3, 27);
  refused(c);
});
