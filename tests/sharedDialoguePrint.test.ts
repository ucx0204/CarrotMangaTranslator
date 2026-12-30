import { expect, it } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { DialoguePrintMargins } from "../src/main/inpainting/dialoguePrintMargins";
import type { InpaintingWindowMask } from "../src/main/inpainting/inpaintingEngine";
import {
  appendPatternValidationBinding,
  createEmptyPatternMaskContext,
} from "../src/main/inpainting/patternMaskContext";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";

// Two owners in one job-local balloon. The right reading's final two
// characters have a detached left stroke, split off by the layout boundary.
function shared(gap = 24) {
  const scene = paperScene({ x: 182, y: 100, w: 76, h: 146 }, 22);
  const { b, page, width, height, selection, layout, detect, paint, word } =
    scene;
  const other = { x: 90, y: 152, w: 110, h: 150 };
  const left = {
    ...b,
    id: "second",
    sourceText: "どうやって来たの",
    bbox: pixelsToBbox(other, width, height),
  };
  page.blocks.push(left);
  const bounds = { x: 65, y: 65, w: 260, h: 260 };
  const first: InpaintingWindowMask = plane(bounds),
    second = plane(bounds);
  selection.workflowDialogueRunId = received(page);
  const ids = [b.id, left.id];
  selection.bubbleLayoutConstraintBlockIds = ids;
  selection.sharedInpaintGroupIdsByBlock = {
    [b.id]: ["joined"],
    [left.id]: ["joined"],
  };
  selection.sourceEraseConstraintsByBlock = {
    [b.id]: first,
    [left.id]: second,
  };
  selection.blockIds = ids;
  const c = createEmptyPatternMaskContext(width, height);
  for (const block of page.blocks) {
    block.bubbleLayout = {
      ...layout,
      regions: [
        {
          spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }],
        },
      ],
      sourceImageRevision: "original",
      modelId: "balloons",
    };
    block.renderBbox = pixelsToBbox(bounds, width, height);
    block.renderBboxSpace = "normalized_1000";
    appendPatternValidationBinding(c, block.id, plane(bounds), undefined);
  }
  const balloon = detect("bubble", bounds);
  const right = detect("text", word, false);
  const peer = detect("text", { ...other, w: 94 }, false);
  const core = plane(bounds, 0),
    hard = plane(bounds),
    composite = plane(bounds);
  const at = (x: number, y: number) => y * width + x;
  const local = (x: number, y: number) =>
    (y - bounds.y) * bounds.w + x - bounds.x;
  const expected = plane(bounds, 0);
  function ink(x: number, y: number) {
    const k = local(x, y),
      i = at(x, y);
    paint(x, y, 1, 1, 15);
    expected.data[k] = 1;
    if (x >= 188 && x < 198) {
      first.data[k] = Number(y < 180);
      second.data[k] = Number(y >= 180);
      if (x > 188) return;
    }
    core.data[k] = c.pageMask[i] = 1;
    if (x < 185) peer[i] = 10;
    else right[i] = 10;
  }
  for (const top of [174, 174 + gap]) {
    for (let j = 0; j < 19; j++) {
      for (let i = 0; i < 10; i++)
        if (i < 3 || j < 3 || j >= 16) ink(188 + i, top + j);
      for (let i = 0; i < 5; i++) {
        ink(170 + i, top + j);
        ink(202 + i, top + j);
      }
    }
  }
  c.inpaintWindows.push(bounds);
  c.inpaintWindowGroupIds.push(["joined"]);
  c.inpaintSpeechBubbleWindows.push(true);
  c.inpaintWindowMasks.push(core);
  c.inpaintWindowConstraints.push(hard);
  c.inpaintCompositeMasks.push(composite);
  const run = () => {
    const margins = new DialoguePrintMargins(
      page.blocks,
      selection.conditionOnTypography,
    );
    margins.apply({ ...selection, selectedDialogue: margins.selected }, c);
  };
  return {
    ...scene,
    c,
    run,
    at,
    local,
    balloon,
    right,
    left,
    first,
    second,
    expected,
    core,
    hard,
    composite,
  };
}
type Scene = ReturnType<typeof shared>;
function unchanged(s: Scene) {
  const before = s.c.pageMask.slice(),
    core = s.core.data.slice();
  s.run();
  expect(s.c.inpaintWindowMasks[0]).toBe(s.core);
  expect(Buffer.from(s.core.data).equals(core)).toBe(true);
  expect(Buffer.from(s.c.pageMask).equals(before)).toBe(true);
}
it("completes only both verified half-glyphs in the same combined speech window", () => {
  const s = shared();
  const original = s.core.data.slice();
  s.run();
  expect(
    Buffer.from(s.c.inpaintWindowMasks[0].data).equals(s.expected.data),
  ).toBe(true);
  expect(s.core.data).toEqual(original);
  expect(s.c.pageMask[s.at(190, 182)]).toBe(1);
  expect(s.c.pageMask[s.at(195, 181)]).toBe(0);
  const after = s.c.inpaintWindowMasks[0];
  s.run();
  expect(s.c.inpaintWindowMasks[0]).toBe(after);
});
const rejected: [string, (s: Scene) => void][] = [
  [
    "unrelated groups",
    (s) => {
      s.c.inpaintWindowGroupIds[0] = ["other"];
    },
  ],
  [
    "ambiguous group",
    (s) => {
      s.c.inpaintWindowGroupIds[0].push("more");
    },
  ],
  [
    "not a balloon",
    (s) => {
      s.c.inpaintSpeechBubbleWindows[0] = false;
    },
  ],
  [
    "no hard owner",
    (s) => {
      s.c.inpaintWindowConstraints[0] = null;
    },
  ],
  [
    "another region",
    (s) => {
      s.page.blocks.push({ ...s.b, id: "foreign" });
    },
  ],
  [
    "incomplete run",
    (s) => {
      s.selection.workflowDialogueRunId = undefined;
    },
  ],
  [
    "unguided",
    (s) => {
      s.selection.conditionOnTypography = false;
    },
  ],
  [
    "independent owners",
    (s) => {
      s.selection.sharedInpaintGroupIdsByBlock = undefined;
    },
  ],
  [
    "absent owner",
    (s) => {
      s.selection.sourceEraseConstraintsByBlock = undefined;
    },
  ],
  [
    "missing text instance",
    (s) => {
      s.segmentation.detections.pop();
    },
  ],
  [
    "unknown segmentation",
    (s) => {
      s.selection.typographySegmentation = undefined;
    },
  ],
  [
    "previous erasure",
    (s) => {
      s.page.inpaintedImagePath = "existing.png";
    },
  ],
  [
    "manual reading",
    (s) => {
      s.left.fontSizeIntent = "manual";
    },
  ],
  [
    "stale translation",
    (s) => {
      s.left.translatedText += " 가";
    },
  ],
  [
    "clipped reading",
    (s) => {
      s.first.clippedReading = s.word;
    },
  ],
  [
    "outlined reading",
    (s) => {
      s.first.outlinedReading = plane(s.word);
    },
  ],
  [
    "split reading",
    (s) => {
      s.first.splitReading = s.word;
    },
  ],
  [
    "protected decoration",
    (s) => {
      s.first.protectedAccents = plane(s.word);
    },
  ],
  [
    "effect",
    (s) => {
      s.b.textRole = "sound";
    },
  ],
  [
    "thin margin",
    (s) => {
      s.left.sourceFontFacePx = 8;
    },
  ],
  [
    "unknown print size",
    (s) => {
      s.b.sourceFontFacePx = undefined;
    },
  ],
  [
    "oversized print",
    (s) => {
      s.b.sourceFontFacePx = 120;
    },
  ],
  [
    "missing check",
    (s) => {
      s.c.validationBlockIds.pop();
    },
  ],
  [
    "outside first check",
    (s) => {
      s.c.validationWindowMasks[0].data[s.local(190, 182)] = 0;
    },
  ],
  [
    "outside second check",
    (s) => {
      s.c.validationWindowMasks[1].data[s.local(190, 182)] = 0;
    },
  ],
  [
    "outside balloon",
    (s) => {
      s.balloon[s.at(190, 182)] = -10;
    },
  ],
  [
    "outside composite",
    (s) => {
      s.composite.data[s.local(190, 182)] = 0;
    },
  ],
  [
    "protected stroke",
    (s) => {
      s.hard.data[s.local(190, 182)] = 0;
    },
  ],
  [
    "unowned",
    (s) => {
      s.second.data.fill(0);
    },
  ],
  [
    "not split",
    (s) => {
      s.first.data.fill(0);
      s.second.data.fill(1);
    },
  ],
  [
    "missing registration",
    (s) => {
      s.right.fill(-10);
    },
  ],
  [
    "missing left column",
    (s) => {
      s.paint(170, 174, 5, 19, 255);
    },
  ],
  [
    "missing right half",
    (s) => {
      s.paint(202, 174, 5, 19, 255);
    },
  ],
  [
    "only one radical",
    (s) => {
      s.paint(188, 174, 10, 19, 255);
    },
  ],
  [
    "too pale",
    (s) => {
      s.paint(188, 174, 3, 19, 155);
    },
  ],
  [
    "coloured edge",
    (s) => {
      s.bitmap[4 * s.at(188, 181)] = 55;
    },
  ],
  [
    "continuous line",
    (s) => {
      s.paint(188, 185, 1, 63, 15);
    },
  ],
  [
    "screened stock",
    (s) => {
      s.paint(149, 119, 91, 154, 164);
    },
  ],
];
it.each(rejected)("does not expand a shared mask with %s", (_, mutate) => {
  const s = shared();
  mutate(s);
  unchanged(s);
});
it("requires neighboring strokes on the same character pitch", () => {
  unchanged(shared(32));
});
