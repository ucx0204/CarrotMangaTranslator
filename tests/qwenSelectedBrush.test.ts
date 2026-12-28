import { expect, it, vi } from "vitest";
import * as plans from "../src/main/inpainting/patternFluxCompositePlan";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { completeSelectedBrush } from "../src/main/inpainting/ideogramBrushEdges";
import { selectedInkPlan } from "../src/main/inpainting/qwenSelectedPlan";
import {
  readWindowMaskPixel,
  trimWindowMask,
} from "../src/main/inpainting/koharuTypographyMask";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";

// Simulate the measured plan after a panel rule has clipped the model and
// composite at the same row. Rotate the scene, including its mask origins.
function brush(tap = false, turns = 0, descending = true) {
  const width = 320,
    height = 320;
  const point = (x: number, y: number): [number, number] => {
    for (let i = 0; i < turns; i++) [x, y] = [width - 1 - y, x];
    return [x, y];
  };
  const box = (x: number, y: number, w: number, h: number) => {
    const [a, b] = point(x, y),
      [c, d] = point(x + w - 1, y + h - 1);
    return {
      x: Math.min(a, c),
      y: Math.min(b, d),
      w: Math.abs(a - c) + 1,
      h: Math.abs(b - d) + 1,
    };
  };
  const page = makePage();
  page.width = width;
  page.height = height;
  const block = page.blocks[0],
    r = box(60, 40, 200, tap ? 260 : 200);
  block.textRole = "sound";
  block.sourceText = tap ? "ガッ" : "カン";
  block.bbox = {
    x: (r.x * 1000) / width,
    y: (r.y * 1000) / height,
    w: (r.w * 1000) / width,
    h: (r.h * 1000) / height,
  };
  const sound = makeFilledDetection("onomatopoeia", 1, [
    r.x,
    r.y,
    r.x + r.w,
    r.y + r.h,
  ]);
  const logits = new Float32Array(width * height).fill(tap ? -10 : 10);
  sound.mask = { width, height, logits };
  const segmentation = {
    imageWidth: width,
    imageHeight: height,
    detections: [sound],
  };
  const bitmap = Buffer.alloc(width * height * 4, 255);
  function draw(x: number, y: number, w: number, h: number, level: number) {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) {
        const [u, v] = point(i, j),
          k = 4 * (v * width + u);
        bitmap.fill(level, k, k + 3);
      }
  }
  const field = (bounds: typeof r) => ({
    bounds,
    data: new Uint8Array(bounds.w * bounds.h).fill(tap ? 0 : 1),
  });
  const core = field(box(80, 64, 160, 165));
  const owner = field(box(75, 64, 170, 170));
  function ink(x: number, y: number, selected: boolean) {
    logits[y * width + x] = 10;
    draw(x, y, 1, 1, 0);
    if (selected)
      for (const { bounds: b, data } of [core, owner])
        data[(y - b.y) * b.w + x - b.x] = 1;
  }
  function diagonal(left: number) {
    for (let x = 0; x < 20; x++) {
      const row =
        199 + (descending ? Math.floor(x / 2) : 9 - Math.floor(x / 2));
      for (let y = row; y <= row + 6; y++) ink(x + left, y, x < 3 || x >= 17);
    }
  }
  if (tap) {
    for (const start of [90, 130, 180])
      for (let y = 106; y < 148; y++)
        for (let x = 0; x < 15; x++) ink(start + x, y, true);
    diagonal(132);
  } else {
    draw(0, 0, width, height, 0);
    draw(125, 55, 26, 4, 255);
    draw(125, 55, 4, 16, 255);
    draw(147, 55, 4, 16, 255);
  }
  const plan = selectedInkPlan(
    { ...core, measuredBrush: true, measuredSoundOutline: true },
    owner,
  );
  const image = {
    page,
    block,
    width,
    height,
    bitmap,
    sourceRect: r,
    conditionOnTypography: true,
    regionMask: owner,
    fallbackConstraint: null,
    segmentation,
  };
  const request: Parameters<typeof completeSelectedBrush>[2] = {
    page,
    typographySegmentation: segmentation,
  };
  function review() {
    const region = {
      id: "sound",
      bbox: { ...block.bbox },
      sourceDetectionIds: ["first"],
      detectorConfidence: sound.score,
    };
    request.blockId = block.id;
    page.soundEffectReview = {
      contractVersion: 3,
      producer: "hayai-regions-v1",
      regions: [region],
      manualRegions: [],
      regionOverrides: [],
      resolvedRegions: [
        { regionId: region.id, blockId: block.id, resolvedAt: page.createdAt },
      ],
    };
    return page.soundEffectReview;
  }
  const finish = () => completeSelectedBrush(image, plan, request);
  return {
    sound,
    plan,
    draw,
    diagonal,
    block,
    page,
    point,
    logits,
    segmentation,
    image,
    request,
    review,
    finish,
  };
}

it.each([0, 1, 2, 3])(
  "restores only the clipped white arch after %i quarter turns",
  (turns) => {
    const { draw, finish, point, plan } = brush(false, turns);
    draw(120, 55, 2, 2, 255);
    draw(100, 48, 60, 2, 255);
    draw(153, 55, 2, 5, 255);
    draw(158, 54, 2, 4, 255);
    const done = finish();
    if (!done) throw new Error("Expected a measured brush extension.");
    expect(done.constraint).toBe(done.compositeMask);
    expect(done.measuredBrush).toBe(true);
    for (const key of ["modelMask", "compositeMask"] as const) {
      const mask = done[key];
      const at = (x: number, y: number) =>
        readWindowMaskPixel(mask, ...point(x, y));
      expect(at(132, 56)).toBe(1);
      expect(at(132, 54)).toBe(1);
      expect(readWindowMaskPixel(plan[key], ...point(132, 56))).toBe(0);
      expect(at(132, 61)).toBe(0);
      expect(at(120, 55)).toBe(0);
      expect(at(126, 49)).toBe(0);
      expect(at(153, 55)).toBe(0);
      expect(at(159, 57)).toBe(0);
      expect(at(124, 77)).toBe(1);
    }
  },
);
it("follows one split diagonal inside the detector without claiming nearby marks", () => {
  const { draw, review, finish, plan } = brush(true);
  draw(155, 204, 3, 6, 0);
  draw(162, 205, 2, 4, 0);
  review();
  const done = finish();
  if (!done) throw new Error("Expected a measured brush extension.");
  expect(done.constraint).toBe(done.compositeMask);
  for (const key of ["modelMask", "compositeMask"] as const) {
    const at = (x: number, y: number) => readWindowMaskPixel(done[key], x, y);
    expect(at(142, 206)).toBe(1);
    expect(readWindowMaskPixel(plan[key], 142, 206)).toBe(0);
    expect(at(155, 205)).toBe(0);
    expect(at(162, 206)).toBe(0);
    expect(at(90, 140)).toBe(1);
  }
});

it("keeps the opposite diagonal untouched", () => {
  expect(brush(true, 0, false).finish()).toBeUndefined();
});

type Sample = ReturnType<typeof brush>;
function refuses(
  cases: Record<string, (sample: Sample) => void>,
  tap: boolean,
) {
  it.each(Object.keys(cases))("keeps the existing mask for %s", (name) => {
    const sample = brush(tap);
    cases[name](sample);
    expect(sample.finish()).toBeUndefined();
  });
}

refuses(
  {
    "broken shoulders": ({ draw }) => draw(134, 54, 6, 6, 0),
    "white centre": ({ draw }) => draw(129, 63, 18, 2, 255),
    "crossing rule": ({ draw }) => draw(110, 52, 68, 1, 255),
    "flat dot": ({ draw }) => {
      draw(100, 48, 80, 23, 0);
      draw(120, 53, 5, 5, 255);
    },
    "exposed dots": ({ draw }) => {
      for (let y = 49; y < 55; y++)
        for (let x = 100; x < 170; x += 2) draw(x + (y % 2), y, 1, 1, 255);
    },
    "grey background": ({ draw }) => draw(100, 50, 70, 5, 136),
    "a clipped selection": ({ image }) => {
      image.sourceRect.y = 54;
    },
    "an internal detector offset": ({ logits }) => {
      for (let y = 41; y < 61; y++)
        logits.fill(-10, y * 320 + 120, y * 320 + 150);
    },
    alpha: ({ image }) => {
      image.bitmap[(54 * 320 + 126) * 4 + 3] = 250;
    },
    "different cut lines": ({ plan }) => {
      plan.compositeMask.bounds.y--;
    },
    "a separate owner": ({ plan }) => {
      plan.constraint = null;
    },
    feathering: ({ plan }) => {
      plan.featherPx = 1;
    },
    "an unmeasured outline": ({ plan }) => {
      plan.measuredSoundOutline = false;
    },
    "an unrelated symbol": ({ block }) => {
      block.sourceText = "！";
    },
    "missing segmentation": ({ request }) => {
      request.typographySegmentation = undefined;
    },
    "old output": ({ page }) => {
      page.inpaintMaskPath = "old.png";
    },
    "a moved block": ({ block }) => {
      block.renderBbox = { ...block.bbox, x: 5 };
    },
    "a distinct text instance": ({ segmentation, sound }) => {
      segmentation.detections.push(makeFilledDetection("text", 0, sound.box));
    },
    "a balloon over the arch": ({ segmentation }) => {
      segmentation.detections.push(
        makeFilledDetection("bubble", 2, [100, 50, 160, 66]),
      );
    },
    "a low score": ({ sound }) => {
      sound.score = 0.49;
    },
    "a stale detector": ({ review }) => {
      review().regions[0].detectorConfidence -= 0.001;
    },
    "an edited review": ({ review }) => {
      review().dismissedRegionIds = ["other"];
    },
    "a missing selection": ({ request, review }) => {
      review();
      request.blockId = undefined;
    },
    "a shared group": ({ request, block }) => {
      request.sharedInpaintGroupIdsByBlock = { [block.id]: ["other"] };
    },
    "an erase constraint": ({ request, block, plan }) => {
      request.sourceEraseConstraintsByBlock = { [block.id]: plan.modelMask };
    },
  },
  false,
);
refuses(
  {
    "a full size kana": ({ block }) => {
      block.sourceText = "ガツ";
    },
    "an isolated stroke": ({ logits }) => {
      logits.fill(-20, 0, 320 * 170);
    },
    "two possible diagonals": ({ diagonal }) => diagonal(172),
    "a single measured end": ({ plan }) => {
      const { bounds: b, data } = plan.modelMask;
      for (let y = 196; y < 218; y++)
        data.fill(0, (y - b.y) * b.w + 145 - b.x, (y - b.y) * b.w + 155 - b.x);
    },
    "a thin crossing line": ({ draw }) => draw(120, 205, 52, 2, 0),
    "translucent paper": ({ image }) => {
      image.bitmap[(205 * 320 + 141) * 4 + 3] = 250;
    },
    "a balloon over the tap": ({ segmentation }) => {
      segmentation.detections.push(
        makeFilledDetection("bubble", 2, [142, 205, 162, 215]),
      );
    },
  },
  true,
);

it("uses the opt-in only on a single selected sound clear of neighbouring blocks", () => {
  const { plan, page, block, image, request, review } = brush();
  review();
  const prior = vi
    .spyOn(plans, "resolvePatternFluxCompositePlan")
    .mockImplementation(() => structuredClone(plan));
  try {
    const mark = (
      measureQwenBrush: boolean,
      mode: "flux-region" | "codex-region" = "flux-region",
    ) => {
      const run = buildPatternPageMask({
        ...image,
        ...request,
        measureQwenBrush,
        mode,
      });
      return run.pageMask[56 * image.width + 132];
    };
    expect(mark(false)).toBe(0);
    expect(mark(true)).toBe(1);
    expect(mark(true, "codex-region")).toBe(0);
    block.textRole = "ordinary";
    expect(mark(true)).toBe(0);
    block.textRole = "sound";
    page.blocks.push({
      ...block,
      id: "near",
      textRole: "ordinary",
      bbox: { ...block.bbox, x: block.bbox.x + block.bbox.w, w: 50 },
    });
    expect(mark(true)).toBe(0);
  } finally {
    prior.mockRestore();
  }
});

it("keeps the original byte values and clips the search margin to the selected window", () => {
  const data = new Uint8Array(17 * 13);
  data[1 * 17 + 2] = 213;
  data[3 * 17 + 5] = 255;
  const mask = { bounds: { x: 300, y: 150, w: 17, h: 13 }, data };
  const before = data.slice();
  const tight = trimWindowMask(mask);
  expect(trimWindowMask(mask, 0)).toEqual(tight);
  expect(tight.bounds).toEqual({ x: 302, y: 151, w: 4, h: 3 });
  expect([tight.data[0], tight.data.at(-1)]).toEqual([213, 255]);
  const padded = trimWindowMask(mask, 4);
  expect(padded.bounds).toEqual({ x: 300, y: 150, w: 10, h: 8 });
  expect([padded.data[12], padded.data[35]]).toEqual([213, 255]);
  expect(trimWindowMask(mask, 16)).toBe(mask);
  expect(mask.data).toEqual(before);
  expect(() =>
    trimWindowMask({ ...mask, data: new Uint8Array(data.length) }, 4),
  ).toThrow(/unexpectedly became empty/);
});
