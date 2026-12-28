import { expect, it } from "vitest";
import type { ComicPageDetection } from "../src/main/bubbleLayout/contracts";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import {
  mergeMaskIntoPage,
  resolveBlockSourceBboxInPixels as sourceBox,
} from "../src/main/inpainting/maskGeometry";
import { printMaskGrid } from "../src/main/inpainting/qwenPrintedPigment";
import { measureSmallSelectedSound } from "../src/main/inpainting/qwenSmallSound";
import {
  extendVocalContour,
  type VocalSurface,
} from "../src/main/inpainting/qwenVocalContour";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import type { TranslationBlock } from "../src/shared/textTypes";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

const width = 164,
  height = 212;
const rect = { x: 28, y: 24, w: 96, h: 150 };
const grid = printMaskGrid(width, height);
const size = { width, height };
type Review = NonNullable<VocalSurface["vocalReview"]>;

function detection(
  props: Partial<ComicPageDetection> = {},
): ComicPageDetection {
  return {
    label: "onomatopoeia",
    labelId: 1,
    score: 0.9,
    mask: { width: 1, height: 1, logits: Float32Array.of(1) },
    box: [30, 28, 110, 170],
    ...props,
  };
}

function review(detections = [detection()]): Review {
  const block: TranslationBlock = {
    ...makeBlock(),
    textRole: "sound",
    sourceText: "わーっ",
    bbox: pixelsToBbox(rect, width, height),
    bboxSpace: "normalized_1000",
  };
  return {
    block,
    source: {
      page: { ...makePage(), ...size, blocks: [block] },
      typographySegmentation: {
        imageWidth: width,
        imageHeight: height,
        detections,
      },
    },
  };
}

// Three separate marks with one continuous printed contour, interrupted by
// a narrow waist at the elongated vowel. The lower balloon is unrelated.
function specimen() {
  const face = new Uint8Array(width * height);
  const stroke = (x: number, y: number, w: number, h: number) => {
    for (let j = y; j < y + h; j++)
      face.fill(1, j * width + x, j * width + x + w);
  };
  stroke(57, 42, 8, 45);
  stroke(41, 52, 49, 8);
  stroke(83, 57, 7, 15);
  stroke(45, 65, 24, 7);
  stroke(45, 64, 6, 12);
  for (let j = 0; j < 39; j++) stroke(66 + Math.floor(j / 6), 91 + j, 6, 1);
  stroke(76, 142, 20, 6);
  stroke(90, 147, 6, 12);
  stroke(84, 153, 11, 6);
  const distance = grid.distance(face);
  const rim = Uint8Array.from(distance, (d) => Number(d >= 7 && d < 10));
  const gray = face.map((v, p) => (v || rim[p] ? 10 : 255));
  gray.fill(10, 174 * width, 174 * width + 115);
  const bitmap = Buffer.alloc(4 * gray.length, 255);
  gray.forEach((g, p) => bitmap.fill(g, 4 * p, 4 * p + 3));
  return { face, rim, gray, bitmap, distance };
}

const count = (data: Uint8Array) => data.reduce((a, v) => a + Number(!!v), 0);

it.each(["Ideogram", "Qwen"])(
  "adds only the enclosed line and one-pixel fringe to every %s mask",
  (model) => {
    const { block, source } = review([
      detection({ label: "panel", labelId: 3, box: [0, 0, width, height] }),
      detection(),
      detection({ label: "bubble", labelId: 2, box: [12, 172, 118, 200] }),
      detection({ label: "text", labelId: 0, box: [28, 184, 100, 197] }),
    ]);
    source.page.blocks.push({
      ...makeBlock(),
      id: "lower",
      bbox: { x: 28, y: 184, w: 72, h: 13 },
      bboxSpace: "pixels",
    });
    const { bitmap, rim } = specimen();
    const before = Buffer.from(bitmap);
    const plan = (hasProtectedMask: boolean) =>
      buildPatternPageMask({
        ...source,
        ...size,
        bitmap,
        mode: "flux-region",
        conditionOnTypography: true,
        measureIdeogramOutline: model === "Ideogram",
        measureQwenBrush: model === "Qwen",
        blockIds: [block.id],
        hasProtectedMask,
      });
    const original = plan(true);
    const prior = original.inpaintWindowMasks[0];
    expect(count(prior.data)).toBe(4338);
    const after = plan(false);
    const mask = after.inpaintWindowMasks[0];
    expect(count(mask.data)).toBe(5661);
    const border = grid.distance(rim);
    const expected = prior.data.map((v, p) => {
      const { x, y, w } = prior.bounds;
      const index = (y + Math.floor(p / w)) * width + x + (p % w);
      return Number(v || border[index] < 1.5);
    });
    expect(mask.bounds).toEqual(prior.bounds);
    expect(mask.data).toEqual(expected);
    for (const plane of [
      after.inpaintCompositeMasks[0],
      after.inpaintWindowConstraints[0],
      after.validationWindowMasks[0],
    ])
      expect(plane?.data).toEqual(expected);
    expect(after.pageMask[174 * width + 86]).toBe(0);
    expect(after.pageMask[167 * width + 86]).toBe(1);
    expect(original.pageMask[167 * width + 86]).toBe(0);
    expect(bitmap.equals(before)).toBe(true);
  },
);

function measure(vocalReview?: Review) {
  return measureSmallSelectedSound(
    specimen().bitmap,
    { ...size, vocalReview },
    rect,
    "わーっ",
  );
}

it("requires a single registered effect without competing balloon, lettering or low-confidence marks", () => {
  const baseline = measure();
  expect(baseline).toBeDefined();
  for (const hits of [
    [],
    [detection({ score: 0.22 })],
    [detection({ mask: undefined })],
    [detection({ box: [36, 29, 104, 169] })],
    [detection({ box: [0, 0, 147, 192] })],
    [detection(), detection()],
    [
      detection(),
      detection({ label: "bubble", labelId: 2, box: [17, 168, 113, 204] }),
    ],
    [
      detection(),
      detection({ label: "text", labelId: 0, box: [113, 55, 135, 111] }),
    ],
  ])
    expect(measure(review(hits))).toEqual(baseline);
});

it("keeps the original measured knockout for protected, shared, ordinary and nearby readings", () => {
  const baseline = measure();
  const owner = { bounds: rect, data: new Uint8Array(rect.w * rect.h) };
  const changes: Array<(r: Review) => void> = [
    ({ block }) => {
      block.textRole = "ordinary";
    },
    ({ block }) => {
      block.bubbleLayout = {
        version: 1,
        direction: "vertical",
        origin: "manual",
        insetRatio: 0,
        confidence: 1,
        regions: [],
      };
    },
    ({ source }) => {
      source.hasProtectedMask = true;
    },
    ({ source, block }) => {
      source.sourceEraseConstraintsByBlock = { [block.id]: owner };
    },
    ({ source, block }) => {
      source.bubbleLayoutConstraintBlockIds = [block.id];
    },
    ({ source, block }) => {
      source.sharedInpaintGroupIdsByBlock = { [block.id]: ["neighbor"] };
    },
    ({ source }) => {
      source.typographySegmentation = undefined;
    },
    ({ source }) => {
      source.page.width++;
    },
    ({ source }) => {
      source.page.height++;
    },
    ({ source, block }) => {
      if (source.typographySegmentation)
        source.typographySegmentation.contextualText = new Map([
          [block.id, owner],
        ]);
    },
    ({ source }) => {
      source.page.blocks.push({
        ...makeBlock(),
        id: "near",
        bboxSpace: "pixels",
        bbox: { x: 110, y: 65, w: 12, h: 40 },
      });
    },
  ];
  for (const change of changes) {
    const r = review();
    change(r);
    expect(measure(r)).toEqual(baseline);
  }
});

function complete({ face, rim, gray, distance }: ReturnType<typeof specimen>) {
  const strokes = grid.components(face, 3);
  const parts = [...strokes, ...grid.components(rim, 3)];
  const field = {
    gray,
    distance,
    strokes,
    bounds: { x: 0, y: 0, w: width, h: height },
  };
  const data = Uint8Array.from(distance, (d) => Number(d < 6.75));
  const before = data.slice();
  extendVocalContour(
    field,
    { page: { ...size, vocalReview: review() }, parts },
    data,
    { printMaskGrid, mergeMaskIntoPage, sourceBox },
  );
  return count(data) - count(before);
}

it("does not interpret a round, long oval or rectangular border as a printed vocal contour", () => {
  expect(complete(specimen())).toBeGreaterThan(0);
  for (const shape of ["circle", "oval", "rectangle"]) {
    const f = specimen();
    f.rim = f.rim.map((_, p) => {
      const x = Math.abs((p % width) - 68);
      const y = Math.abs(Math.floor(p / width) - 100);
      const r =
        shape === "rectangle"
          ? Math.max(x / 36, y / 68)
          : Math.hypot(x / 36, y / (shape === "circle" ? 36 : 68));
      return Number(r >= 0.92 && r <= 1);
    });
    expect(complete(f)).toBe(0);
  }
});

it("leaves a broken outline, an attached pen, an extra feature and dirty or thin paper unchanged", () => {
  const changes: Array<(s: ReturnType<typeof specimen>) => void> = [
    ({ rim }) => {
      rim.fill(0, 58 * width + 31, 58 * width + 38);
    },
    ({ rim }) => {
      rim.fill(1, 58 * width + 29, 58 * width + 33);
    },
    ({ rim }) => {
      rim.fill(1, 58 * width + 20, 58 * width + 25);
    },
    ({ gray }) => {
      gray[58 * width + 30] = 50;
    },
    ({ gray }) => {
      gray[58 * width + 38] = 80;
    },
    ({ gray }) => {
      for (let i = 0; i < gray.length; i++) if (gray[i] > 200) gray[i] = 225;
    },
    ({ distance }) => {
      distance[0] = 0;
    },
    ({ distance }) => {
      distance[58 * width + 33] = 1;
    },
    ({ distance }) => {
      distance[58 * width + 33] = 22;
    },
    ({ face }) => {
      face.fill(1, 161 * width + 83, 161 * width + 88);
    },
  ];
  for (const change of changes) {
    const f = specimen();
    change(f);
    expect(complete(f)).toBe(0);
  }
});
