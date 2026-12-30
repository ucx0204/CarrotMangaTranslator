import { expect, it } from "vitest";
import { makeFilledDetection, makePage } from "./koharuTypographyMask.fixture";
import { completeTitlePigment } from "../src/main/inpainting/ideogramTitlePigment";
import { createEmptyPatternMaskContext } from "../src/main/inpainting/patternMaskContext";
import { readWindowMaskPixel } from "../src/main/inpainting/koharuTypographyMask";
import { type InpaintingWindowMask } from "../src/main/inpainting/inpaintingEngine";

const width = 256,
  height = 224;
const at = (x: number, y: number) => y * width + x;
const bounds = { x: 0, y: 0, w: width, h: height };
type Input = Parameters<typeof completeTitlePigment>[0];
type Layout = ReturnType<typeof scene>;
function mask(v = 0): InpaintingWindowMask {
  return { bounds, data: new Uint8Array(width * height).fill(v) };
}
function setup() {
  const page = makePage(),
    b = page.blocks[0];
  page.width = width;
  page.height = height;
  page.analysisStatus = "completed";
  b.textRole = "sound";
  b.sourceText = "湖に映る小さな森のはなし 漫画：夕凪 原作：ひかり";
  b.translatedText = "호수에 비친 작은 숲 이야기 만화 유나기 원작 히카리";
  b.bbox = { x: 0, y: 0, w: 1000, h: 1000 };
  b.renderBbox = { ...b.bbox };
  b.renderBboxSpace = "normalized_1000";
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [],
    regionOverrides: [],
    manualRegions: [
      {
        id: "review",
        bbox: b.bbox,
        createdAt: page.createdAt,
        detectorConfidence: 1,
      },
    ],
    resolvedRegions: [
      { blockId: b.id, regionId: "review", resolvedAt: page.createdAt },
    ],
  };
  const detections = [
    makeFilledDetection("text", 0, [21, 150, 229, 216]),
    makeFilledDetection("panel", 3, [0, 0, width, height]),
    makeFilledDetection("text", 0, [4, 3, 215, 126]),
  ];
  const bitmap = Buffer.alloc(width * height * 4, 238);
  const o: Input = {
    page,
    blockIds: [b.id],
    width,
    height,
    bitmap,
    conditionOnTypography: true,
    mode: "flux-region",
    measureIdeogramOutline: true,
    typographySegmentation: {
      imageWidth: width,
      imageHeight: height,
      detections,
    },
  };
  return { o, b, bitmap, detections };
}

function scene(registered = true) {
  const state = setup(),
    { bitmap, b } = state;
  const c = createEmptyPatternMaskContext(width, height),
    model = mask(),
    owner = mask(),
    hard = registered ? owner : mask(1);
  const patch = (
    x0: number,
    y0: number,
    w: number,
    h: number,
    fn: (i: number) => void,
  ) => {
    for (let x = x0; x < x0 + w; x++)
      for (let y = y0; y < y0 + h; y++) fn(at(x, y));
  };
  patch(20, 20, 96, 50, (i) => {
    bitmap.set([29, 152, 201, 255], i * 4);
    model.data[i] = 1;
    owner.data[i] = 1;
  });
  if (!registered) {
    patch(20, 20, 3, 50, (i) => {
      model.data[i] = owner.data[i] = 0;
    });
    patch(62, 36, 7, 7, (i) => {
      model.data[i] = owner.data[i] = 0;
      bitmap.set([246, 246, 246, 255], 4 * i);
    });
  }
  const ink = (x: number, y: number) => {
    patch(x, y, 18, 24, (i) => bitmap.set([6, 6, 6, 255], i * 4));
    patch(x + 3, y + 3, 12, 18, (i) => bitmap.set([248, 248, 248, 255], i * 4));
  };
  if (registered) {
    for (const x of [80, 104, 128, 152]) ink(x, 85);
    patch(80, 85, 42, 24, (i) => {
      model.data[i] = owner.data[i] = 1;
    });
  }
  patch(30, 170, 124, 30, (i) => {
    model.data[i] = owner.data[i] = 1;
  });
  c.inpaintWindowMasks.push(model);
  c.inpaintWindowConstraints.push(hard);
  c.inpaintCompositeMasks.push(owner);
  c.inpaintWindows.push(bounds);
  c.inpaintWindowGroupIds.push(registered ? ["qwen-printed-art"] : []);
  c.validationWindowMasks.push(registered ? model : owner);
  c.inpaintCompositeFeatherPx.push(registered ? 0 : 12);
  c.inpaintSpeechBubbleWindows.push(false);
  c.usesKoharuTypographyComposite = true;
  c.validationBlockIds.push(b.id);
  c.pageMask.set(model.data);
  return { ...state, c, owner, hard, model, ink, patch };
}
function run(z: Layout) {
  completeTitlePigment(z.o, z.c);
  return z.c.inpaintCompositeMasks[0];
}

it("follows an existing black baseline over bright stock without moving the model mask or the byline", () => {
  const z = scene(),
    original = z.model.data.slice();
  const out = run(z);
  expect(out).not.toBe(z.owner);
  expect(z.c.inpaintWindowConstraints[0]).toBe(out);
  expect(z.c.validationWindowMasks[0]).toBe(z.model);
  expect(z.c.inpaintWindowMasks[0]).toBe(z.model);
  expect(z.model.data).toEqual(original);
  expect(z.c.pageMask[at(168, 96)]).toBe(1);
  expect(readWindowMaskPixel(out, 166, 96)).toBe(1);
  expect(readWindowMaskPixel(out, 210, 116)).toBe(0);
  for (const [x, y] of [
    [33, 153],
    [171, 167],
    [47, 196],
  ])
    expect(readWindowMaskPixel(out, x, y)).toBe(z.owner.data[at(x, y)]);
});

it("closes shallow coloured edges and holes, respecting the original hard edge", () => {
  const z = scene(false);
  z.hard.data[at(19, 37)] = 0;
  const out = run(z);
  expect(out).not.toBe(z.owner);
  expect(z.c.inpaintWindowConstraints[0]).toBe(z.hard);
  expect(z.c.validationWindowMasks[0]).toBe(out);
  expect(readWindowMaskPixel(out, 20, 32)).toBe(1);
  expect(readWindowMaskPixel(out, 65, 38)).toBe(1);
  expect(readWindowMaskPixel(out, 19, 37)).toBe(0);
  expect(z.c.inpaintCompositeFeatherPx[0]).toBe(12);
});
function verifySkip(change: (z: Layout) => void, registered = true) {
  const z = scene(registered);
  change(z);
  const before = z.c.pageMask.slice();
  expect(run(z)).toBe(z.owner);
  expect(Buffer.from(z.c.pageMask).equals(before)).toBe(true);
}
it("leaves ordinary, shared, protected and transformed work as it was", () => {
  verifySkip((z) => {
    z.o.measureIdeogramOutline = false;
  });
  verifySkip((z) => {
    z.o.hasProtectedMask = true;
  });
  verifySkip((z) => {
    z.o.mode = "codex-region";
  });
  verifySkip((z) => {
    z.c.inpaintSpeechBubbleWindows[0] = true;
  });
  verifySkip((z) => {
    z.c.validationBlockIds.push("other");
  });
  verifySkip((z) => {
    z.b.textRole = "ordinary";
  });
  verifySkip((z) => {
    z.b.sourceDirection = "vertical";
  });
  verifySkip((z) => {
    z.b.rotationDeg = 7;
  });
  verifySkip((z) => {
    z.b.renderBbox = { ...z.b.bbox, x: 8 };
  });
  verifySkip((z) => {
    z.o.page.inpaintedImagePath = "previous.png";
  });
  verifySkip((z) => {
    z.o.page.blocks.push({ ...z.b, id: "peer" });
  });
  verifySkip((z) => {
    z.b.sourceText = "手をつないで歩く";
  });
  verifySkip((z) => {
    z.o.page.soundEffectReview = undefined;
  });
  verifySkip((z) => {
    z.o.typographySegmentation = undefined;
  });
  verifySkip((z) => {
    z.detections.push(makeFilledDetection("text", 0, [70, 20, 135, 88]));
  });
  verifySkip((z) => {
    z.detections[0] = makeFilledDetection("text", 0, [11, 87, 204, 210]);
  });
  verifySkip((z) => {
    z.c.inpaintWindows[0] = { ...bounds, w: 120 };
  });
});
it("rejects unregistered, detached or ambiguous additions", () => {
  verifySkip((z) => {
    z.model.data.fill(0);
  });
  verifySkip((z) => {
    z.c.inpaintWindowGroupIds[0] = ["other"];
  });
  verifySkip((z) => {
    z.patch(0, 0, 80, 56, (i) => z.bitmap.set([1, 1, 1, 255], i * 4));
  });
  verifySkip((z) => {
    z.patch(128, 85, 44, 24, (i) => {
      z.owner.data[i] = 1;
    });
  });
  verifySkip((z) => {
    z.patch(126, 84, 22, 28, (i) => z.bitmap.set([225, 225, 225, 255], i * 4));
  });
  verifySkip((z) => {
    z.ink(208, 73);
  });
  verifySkip((z) => {
    z.ink(176, 85);
    z.ink(200, 85);
  });
  verifySkip((z) => {
    z.patch(48, 117, 45, 5, (i) => z.bitmap.set([51, 51, 51, 255], i * 4));
  });
  verifySkip((z) => {
    z.hard.data[at(20, 34)] = 0;
  }, false);
  verifySkip((z) => {
    z.owner.data.set(z.hard.data);
  }, false);
  verifySkip((z) => {
    z.patch(7, 39, 12, 6, (i) => z.bitmap.set([92, 35, 190, 255], i * 4));
  }, false);
  verifySkip((z) => {
    z.c.inpaintWindowGroupIds[0] = ["other"];
  }, false);
});
