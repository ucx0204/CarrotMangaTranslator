import { assert, expect, it } from "vitest";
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

import { recoverFadingDots } from "../src/main/inpainting/fadingDialogueScreen";
import { fadingScreenTone } from "../src/main/inpainting/fadingScreenTone";

type Variant = {
  pitch?: number;
  reversed?: boolean;
  drift?: number;
  flat?: boolean;
  hatching?: boolean;
};
function dots(x: number, y: number, z: Variant = {}) {
  const {
    pitch = 3.009,
    reversed = false,
    drift = 0,
    flat = false,
    hatching = false,
  } = z;
  const level = flat ? 158 : 155 + (reversed ? -0.42 : 0.42) * (y - 168);
  const u = (x * 2 * Math.PI) / pitch + drift,
    v = (y * 2 * Math.PI) / 3.007;
  const tone =
    level + 28 * Math.cos(u + v) + (hatching ? 0 : 27 * Math.cos(u - v));
  return Math.max(0, Math.min(255, Math.round(tone)));
}
function paint(s: Buffer, i: number, g: number) {
  s.fill(g, i * 4, i * 4 + 3);
}
function inkAt(x: number, y: number) {
  return (
    x >= 157 && (x - 157) % 34 < 22 && (y - 80) % 33 >= 5 && (y - 80) % 33 < 24
  );
}
function activeAt(x: number, y: number) {
  return x >= 153 && x < 260 && y >= 80 && y < 272;
}
function pageLayer(
  kind: "lobe" | "single" | "art" = "single",
  variant: Variant = {},
) {
  const bRect = { x: 115, y: 37, w: 185, h: 281 };
  const word = { x: 148, y: 75, w: 120, h: 204 };
  const scene = paperScene(word),
    { b, page, width, height, bitmap, detect, layout } = scene;
  const workflowDialogueRunId = received(page);
  const owner = plane(bRect),
    core = plane(bRect, 0),
    composite = plane(bRect, 0),
    hard = plane(bRect);
  const mask = (x: number, y: number) => (y - bRect.y) * bRect.w + x - bRect.x;
  const at = (x: number, y: number) => y * width + x;
  if (kind !== "art") {
    b.bubbleLayout = {
      ...layout,
      regions: [
        {
          spans: [{ blockStart: 0, blockEnd: 1, inlineStart: 0, inlineEnd: 1 }],
        },
      ],
      sourceImageRevision: "original",
      modelId: "balloons",
    };
    b.renderBbox = pixelsToBbox(bRect, width, height);
    b.renderBboxSpace = "normalized_1000";
    detect("bubble", bRect);
  }
  const detector = detect("text", word, false);
  const c = createEmptyPatternMaskContext(width, height);
  const group =
    kind === "lobe" ? ["lobe"] : kind === "art" ? ["qwen-printed-art"] : [];
  const edit: SoundEdit = {
    page,
    runner: { illustratedTitleOptions },
    working: { width, height, bitmap, assetPath: page.imagePath },
    options: {
      inpaintingEngine: { model: "ideogram-4.6-q4" },
      workflowDialogueRunId,
      blockIds: [b.id],
      typographySegmentation: scene.segmentation,
      sharedInpaintGroupIdsByBlock:
        kind === "lobe" ? { [b.id]: group } : undefined,
      sourceEraseConstraintsByBlock:
        kind !== "art" ? { [b.id]: owner } : undefined,
      bubbleLayoutConstraintBlockIds: kind !== "art" ? [b.id] : undefined,
    },
  };
  const result = Buffer.from(bitmap),
    truth = Buffer.from(bitmap);
  const ghost = (x: number, y: number) =>
    x >= 260 && x < 265 && y >= 138 && y <= 154;
  for (let i = 0; i < core.data.length; i++) {
    const x = bRect.x + (i % bRect.w),
      y = bRect.y + Math.floor(i / bRect.w),
      j = at(x, y);
    const active = activeAt(x, y);
    const ink = active && inkAt(x, y);
    const v = dots(x, y, variant);
    if (ink) {
      core.data[i] = 1;
      detector[j] = 10;
    }
    if (active) composite.data[i] = 1;
    paint(bitmap, j, ink ? 4 : active || ghost(x, y) ? 250 : v);
    paint(truth, j, v);
    paint(
      result,
      j,
      active
        ? Math.min(255, dots(x, y, { ...variant, drift: 1.2 }) + 15)
        : ghost(x, y)
          ? 250
          : v,
    );
  }
  const assigned = { bounds: bRect, data: composite.data.slice() };
  appendPatternValidationBinding(c, b.id, assigned, undefined);
  c.inpaintWindowConstraints.push(hard);
  c.inpaintWindowMasks.push(core);
  c.inpaintCompositeMasks.push(composite);
  c.inpaintWindows.push(bRect);
  c.inpaintSpeechBubbleWindows.push(kind !== "art");
  c.inpaintCompositeFeatherPx.push(0);
  c.inpaintWindowGroupIds.push(group);
  const run = () => finishBalloonScreen(edit, result, c);
  return {
    ...scene,
    c,
    edit,
    core,
    composite,
    assigned,
    owner,
    hard,
    result,
    truth,
    at,
    mask,
    detector,
    bRect,
    ghost,
    run,
  };
}
it.each(["single", "lobe", "art"] as const)(
  "reconstructs a drifting, fading screen only on the original %s plate",
  (kind) => {
    const s = pageLayer(kind, {
      reversed: kind === "lobe",
      pitch: kind === "art" ? 2.994 : 3.009,
    });
    const { result, truth, at, mask, composite, c, edit, width, ghost } = s;
    if (kind === "lobe")
      edit.options.inpaintingEngine = { model: "qwen-image-2.1" };
    const source = Buffer.from(s.bitmap),
      prior = Buffer.from(result),
      constraint = s.hard.data.slice();
    pasteMeasuredPaper(c, result, width, edit);
    let edited = 0,
      escaped = 0,
      gap = 0,
      now = 0,
      unmarked = 0;
    for (let i = 0; i < result.length / 4; i++) {
      const x = i % width,
        y = Math.floor(i / width);
      if (composite.data[mask(x, y)] && x >= 153 && x < 260) {
        gap += Math.abs(prior[4 * i] - truth[4 * i]);
        now += Math.abs(result[4 * i] - truth[4 * i]);
      }
      if (prior[4 * i] === result[4 * i]) continue;
      edited++;
      if (!c.pageMask[i]) unmarked++;
      if (!ghost(x, y) && !activeAt(x, y)) escaped++;
    }
    expect(edited).toBeGreaterThan(19000);
    expect(escaped).toBe(0);
    expect(unmarked).toBe(0);
    expect(now).toBeLessThan(0.25 * gap);
    expect(
      Math.abs(result[4 * at(262, 142)] - truth[4 * at(262, 142)]),
    ).toBeLessThan(10);
    expect(source.equals(s.bitmap)).toBe(true);
    expect(Buffer.from(s.hard.data).equals(constraint)).toBe(true);
    const once = Buffer.from(result);
    s.run();
    expect(result.equals(once)).toBe(true);
  },
);

type Scene = ReturnType<typeof pageLayer>;
function noTouch(scene: Scene) {
  const before = Buffer.from(scene.result);
  scene.run();
  expect(scene.result.equals(before)).toBe(true);
}
const veto: [string, (s: Scene) => void][] = [
  [
    "an unselected reading in the same window",
    (s) => {
      s.detect("text", { x: 139, y: 158, w: 8, h: 25 });
    },
  ],
  [
    "a separate contextual reading",
    (s) => {
      s.edit.options.typographySegmentation = {
        ...s.segmentation,
        contextualText: new Map([[s.b.id, s.core]]),
      };
    },
  ],
  [
    "not present in validation masks",
    (s) => {
      s.c.validationBlockIds = [];
    },
  ],
  [
    "two matching crops",
    (s) => {
      s.c.inpaintCompositeMasks.push(s.composite);
    },
  ],
  [
    "hard boundary missing",
    (s) => {
      s.c.inpaintWindowConstraints = [null];
    },
  ],
  [
    "hard boundary through the face",
    (s) => {
      s.hard.data[s.mask(202, 145)] = 0;
    },
  ],
  [
    "owner cutout",
    (s) => {
      s.owner.data[s.mask(176, 185)] = 0;
    },
  ],
  [
    "player text crossing the gutter",
    (s) => {
      s.edit.options.sourceEraseConstraintsByBlock = {
        [s.b.id]: { ...s.owner, outlinedReading: s.core },
      };
    },
  ],
  [
    "owner of a second reading",
    (s) => {
      s.edit.options.sourceEraseConstraintsByBlock = {
        [s.b.id]: s.owner,
        other: plane({ x: 176, y: 185, w: 3, h: 4 }),
      };
    },
  ],
  [
    "unverified group",
    (s) => {
      s.c.inpaintWindowGroupIds = [["another"]];
    },
  ],
  [
    "stale detector",
    (s) => {
      s.detector.fill(-10);
    },
  ],
  [
    "missing composite ink",
    (s) => {
      s.composite.data[s.mask(207, 135)] = 0;
    },
  ],
  [
    "missing conditioning stroke",
    (s) => {
      s.core.data[s.mask(162, 88)] = 0;
    },
  ],
  [
    "coloured source",
    (s) => {
      s.bitmap[s.at(171, 173) * 4] = 107;
    },
  ],
  [
    "no actual removal",
    (s) => {
      s.result.set(s.bitmap);
    },
  ],
  [
    "the model retained the original phase",
    (s) => {
      s.result.set(s.truth);
    },
  ],
  [
    "unestablished run",
    (s) => {
      s.edit.options.workflowDialogueRunId = undefined;
    },
  ],
  [
    "a later edit",
    (s) => {
      s.edit.options.protectedMask = new Uint8Array(s.width * s.height);
    },
  ],
];
it.each(veto)("declines a fading screen with %s", (_, change) => {
  const s = pageLayer("lobe");
  change(s);
  noTouch(s);
});
it("keeps artwork with a missing group binding and restores a caption with a distant peer", () => {
  const art = pageLayer("art");
  art.c.inpaintWindowGroupIds = [["unknown"]];
  noTouch(art);
  const t = pageLayer();
  t.edit.options.sourceEraseConstraintsByBlock = {
    [t.b.id]: t.owner,
    outside: plane({ x: 134, y: 66, w: 4, h: 4 }),
  };
  t.run();
  expect(
    Math.abs(t.result[t.at(183, 158) * 4] - t.truth[t.at(183, 158) * 4]),
  ).toBeLessThan(8);
});
it.each(["source", "output"] as const)(
  "preserves a pen line crossing onto the %s screen",
  (mode) => {
    const s = pageLayer("lobe");
    for (let x = 135; x < 213; x++) {
      if (mode === "source" || x < 153) paint(s.bitmap, s.at(x, 188), 9);
      if (mode === "output" || x < 153) paint(s.result, s.at(x, 188), 9);
    }
    noTouch(s);
  },
);
it("retains a white streak crossing the editing boundary, even on an approved screen", () => {
  const s = pageLayer("single");
  for (let y = 138; y <= 154; y++)
    for (let x = 265; x < 281; x++) {
      paint(s.bitmap, s.at(x, y), 250);
      paint(s.result, s.at(x, y), 250);
    }
  s.run();
  expect(
    Math.abs(s.result[s.at(194, 153) * 4] - s.truth[s.at(194, 153) * 4]),
  ).toBeLessThan(8);
  for (let x = 260; x < 281; x++) expect(s.result[s.at(x, 144) * 4]).toBe(250);
});
function chart(opt: Variant = {}) {
  const frame = { x: 0, y: 0, w: 170, h: 235 },
    word = { x: 25, y: 18, w: 120, h: 210 };
  const gray = Uint8Array.from({ length: frame.w * frame.h }, (_, i) =>
    dots(i % frame.w, Math.floor(i / frame.w), opt),
  );
  const active = gray.map((_, i) =>
    Number(i % frame.w > 26 && i % frame.w < 140),
  );
  const field = {
    frame,
    word,
    gray,
    current: gray.slice(),
    owner: gray.map(() => 1),
    active,
    core: active.slice(),
    bank: active.map((v) => 1 - v),
  };
  return field;
}
it.each<Variant>([
  { flat: true },
  { hatching: true },
  { pitch: 3.8 },
  { pitch: 3.03 },
])("rejects an unverified or non-diagonal screen (%j)", (opt) => {
  expect(fadingScreenTone(chart(opt))).toBeUndefined();
});
it("rejects empty samples and missing banks, even on a regular print", () => {
  const t = chart();
  assert.isDefined(fadingScreenTone(t));
  t.bank.fill(0, 0, t.frame.w * 44);
  expect(fadingScreenTone(t)).toBeUndefined();
  t.bank.fill(0);
  expect(fadingScreenTone(t)).toBeUndefined();
  expect(recoverFadingDots(t)).toBeUndefined();
});
