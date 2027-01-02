import { expect, it } from "vitest";
import type {
  ComicPageDetection,
  ComicPageDetectionResult,
} from "../src/main/bubbleLayout/contracts";
import { reviewMarginColumns } from "../src/main/bubbleLayout/printedMargin";
import { detectKoharuPageLayout } from "../src/main/bubbleLayout/detector";
import { buildHayaiRegionManifest } from "../src/main/textDetection/hayaiRegionGeometry";

import { panelReadingOrder } from "../src/main/textDetection/panelReadingOrder";

function fixture(right = false, top = 100) {
  const width = 400,
    height = 640,
    left = right ? 366 : 14;
  const bitmap = Buffer.alloc(4 * width * height, 255);
  const mark = (x: number, y: number, w: number, h: number, shade = 0) => {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++) {
        const k = 4 * ((top + j) * width + left + i);
        bitmap.fill(shade, k, k + 3);
      }
  };
  const logits = new Float32Array((width * height) / 4);
  for (let row = 0; row < 20; row++) {
    const y = row * 16;
    mark(3, y, 12, 3);
    mark(3, y + 9, 12, 3);
    mark(7, y, 3, 12);
    for (let j = 0; j < 6; j++) {
      const idx = ((top / 2 + y / 2 + j) * width) / 2 + left / 2;
      logits.fill(1, idx + 1, idx + 8);
    }
  }
  const d: ComicPageDetection = {
    label: "text",
    labelId: 0,
    score: 0.44,
    box: [left, top, left + 18, top + 320],
    mask: { width: width / 2, height: height / 2, logits },
  };
  const page: ComicPageDetectionResult = {
    imageWidth: width,
    imageHeight: height,
    detections: [d],
  };
  const review = () => reviewMarginColumns(page, bitmap);
  return { review, bitmap, d, page, mark, logits };
}
it.each([false, true])(
  "qualifies only a continuous line of printed glyphs in the outside margin, right %s",
  (right) => {
    const { review, page, d } = fixture(right);
    // The last glyph may touch the bottom of its detection.
    if (right) d.box[3] -= 4;
    expect(buildHayaiRegionManifest(page).dialogueRegions).toHaveLength(0);
    const verified = review();
    expect(verified.detections[0]).toEqual({ ...d, verifiedColumn: "margin" });
    expect(d.verifiedColumn).toBeUndefined();
    expect(verified.detections[0].mask).toBe(d.mask);
    const plan = buildHayaiRegionManifest(verified);
    expect(plan.dialogueRegions).toHaveLength(1);
    expect(plan.diagnostics.rejectedDialogueCount).toBe(0);
    expect(plan.dialogueRegions[0].sourceDetectionIds).toEqual(["T001"]);
  },
);
it.each([true, false])(
  "isolates raw, crop and transparent inputs on the %s wasm path",
  async (wasm) => {
    const { page, bitmap, d } = fixture();
    const image = {
      getSize: () => ({ width: 400, height: 640 }),
      toBitmap: () => bitmap,
    } as Electron.NativeImage;
    const opts = { imagePath: "page", modelPath: "model" };
    const deps = {
      loadImage: async () => image,
      resolveBackend: () =>
        wasm ? ("wasm-worker" as const) : ("native" as const),
      prepareImage: () => ({
        rgbChw: new Float32Array(),
        imageWidth: 400,
        imageHeight: 640,
        isOpaque: bitmap[3] === 255,
      }),
      runNativeInference: async () => page,
      runWasmInference: async () => page,
    };
    const automatic = { ...opts, reviewLettering: true };
    const actual = await detectKoharuPageLayout(automatic, deps);
    expect(actual.detections[0].verifiedColumn).toBe("margin");
    expect((await detectKoharuPageLayout(opts, deps)).detections).toEqual([d]);
    expect(
      (
        await detectKoharuPageLayout(
          { ...automatic, originalCrop: image },
          deps,
        )
      ).detections,
    ).toEqual([d]);
    bitmap[3] = 240;
    expect((await detectKoharuPageLayout(automatic, deps)).detections).toEqual([
      d,
    ]);
    expect(d.verifiedColumn).toBeUndefined();
  },
);
type Sample = ReturnType<typeof fixture>;
it("distinguishes a dense outer caption behind the panel box from repeated rules", () => {
  const { page, review, mark } = fixture();
  page.detections.push({
    label: "panel",
    labelId: 3,
    score: 0.91,
    box: [24, 10, 390, 540],
  });
  expect(review()).toBe(page);
  for (let i = 0; i < 20; i++) mark(3, i * 16 + 4, 3 + (i % 10), 4);
  expect(review().detections[0].verifiedColumn).toBe("margin");
  // An interrupted frame on the otherwise clean side crosses the gutter.
  mark(0, 45, 1, 8);
  expect(review()).toBe(page);
  mark(0, 45, 1, 8, 255);
  page.detections.push({
    label: "onomatopoeia",
    labelId: 1,
    score: 0.8,
    box: [24, 218, 109, 332],
  });
  expect(review()).toBe(page);
});
const rejects: Array<[string, (x: Sample) => void]> = [
  [
    "separate groups divided by a gutter",
    ({ mark }) => mark(0, 122, 18, 51, 255),
  ],
  ["a panel edge", ({ mark }) => mark(3, 0, 2, 320)],
  [
    "light texture",
    ({ bitmap }) => {
      for (let i = 0; i < bitmap.length; i++) if (!bitmap[i]) bitmap[i] = 125;
    },
  ],
  ["adjacent columns", ({ mark }) => mark(17, 5, 1, 52)],
  ["vertical lines", ({ mark }) => mark(4, 0, 9, 320, 255)],
  ["a blank margin", ({ bitmap }) => bitmap.fill(255)],
  [
    "a panel",
    ({ d, page }) => {
      page.detections.unshift({
        ...d,
        label: "panel",
        labelId: 3,
        box: [22, 118, 160, 220],
      });
    },
  ],
  [
    "a conflicting sound effect",
    ({ d, page }) => {
      page.detections.push({
        ...d,
        label: "onomatopoeia",
        labelId: 1,
        box: [28, 334, 180, 445],
      });
    },
  ],
  ["an unrelated page mask", ({ logits }) => logits.fill(-1)],
  [
    "the central gutter",
    ({ d }) => {
      d.box = [160, 100, 178, 420];
    },
  ],
  [
    "a moved frame",
    ({ d }) => {
      d.box = [-1, 100, 17, 420];
    },
  ],
  [
    "a full-height ad",
    ({ d }) => {
      d.box = [14, 50, 32, 623];
    },
  ],
  [
    "a weightless proposal",
    ({ d }) => {
      d.mask = undefined;
    },
  ],
  [
    "a drawing",
    ({ d }) => {
      d.reviewAsDrawing = true;
    },
  ],
];
it.each(rejects)("keeps %s out of ordinary dialogue", (_s, alter) => {
  const p = fixture();
  alter(p);
  expect(p.review()).toBe(p.page);
});

function pairedFixture() {
  const a = fixture(),
    b = fixture(true, 110);
  for (let i = 0; i < a.bitmap.length; i++) if (!b.bitmap[i]) a.bitmap[i] = 0;
  a.d.score = b.d.score = 0.7;
  const panel: ComicPageDetection = {
    label: "panel",
    labelId: 3,
    score: 0.98,
    box: [5, 34, 395, 560],
  };
  a.page.detections.push(b.d, panel);
  return { ...a, right: b.d, panel };
}
it("keeps twin captions inside their source height and reads the right column first", () => {
  const { page, review, logits } = pairedFixture();
  for (let j = 210; j < 237; j++) logits.fill(1, j * 200 + 9, j * 200 + 15);
  expect(buildHayaiRegionManifest(page).dialogueRegions).toHaveLength(0);
  const result = review();
  expect(result.detections.slice(0, 2).map((d) => d.verifiedColumn)).toEqual([
    "pair",
    "pair",
  ]);
  const plan = buildHayaiRegionManifest(result);
  expect(plan.dialogueRegions).toHaveLength(2);
  const [first, second] = plan.dialogueRegions;
  expect(first.sourceDetectionIds).toEqual(["T001"]);
  expect(first.bbox[3]).toBeLessThanOrEqual(426);
  expect(panelReadingOrder(plan, result.detections)).toEqual([
    second.id,
    first.id,
  ]);
  expect(panelReadingOrder(plan, page.detections)).toBeUndefined();
  first.sourceDetectionIds.push("T003");
  expect(panelReadingOrder(plan, result.detections)).toBeUndefined();
});
type Pair = ReturnType<typeof pairedFixture>;
const ambiguous: Array<[string, (x: Pair) => void]> = [
  [
    "different owners",
    ({ panel, page }) => {
      panel.box[2] = 200;
      page.detections.push({ ...panel, box: [201, 34, 395, 560] });
    },
  ],
  [
    "clipped frame",
    ({ panel }) => {
      panel.box[0] = 20;
    },
  ],
  [
    "unreliable frame",
    ({ panel }) => {
      panel.score = 0.63;
    },
  ],
  [
    "unreliable column",
    ({ right }) => {
      right.score = 0.48;
    },
  ],
  [
    "competing owners",
    ({ panel, page }) => {
      page.detections.push({ ...panel });
    },
  ],
  ["interrupted caption", ({ mark }) => mark(0, 125, 18, 46, 255)],
  ["solid black fill", ({ mark }) => mark(0, 0, 18, 320)],
  [
    "narrow vertical rules",
    ({ mark }) => {
      mark(0, 0, 18, 320, 255);
      mark(7, 0, 4, 320);
    },
  ],
  [
    "height mismatch",
    ({ right }) => {
      right.box[3] = 378;
    },
  ],
];
it.each(ambiguous)("declines twin correction with %s", (_s, alter) => {
  const x = pairedFixture();
  alter(x);
  expect(x.review()).toBe(x.page);
});
it("permits only a shallow overlap with the empty corner of a speech balloon", () => {
  const { review, page, d, logits } = fixture();
  const bubble: ComicPageDetection = {
    label: "bubble",
    labelId: 2,
    score: 0.94,
    box: [30, 260, 170, 500],
  };
  page.detections.push(bubble);
  expect(review()).toBe(page);
  if (!d.mask) throw new Error("missing source mask");
  bubble.mask = { ...d.mask, logits: new Float32Array(logits.length) };
  expect(review().detections[0].verifiedColumn).toBe("margin");
  bubble.box[0] = 21;
  expect(review()).toBe(page);
  bubble.box[0] = 30;
  bubble.mask.logits.set(logits);
  expect(review()).toBe(page);
});
it("allows a narrow trailing exclamation stroke without accepting broad rules", () => {
  const { review, page, mark } = fixture();
  mark(0, 288, 18, 32, 255);
  mark(8, 288, 3, 28);
  expect(review().detections[0].verifiedColumn).toBe("margin");
  mark(5, 288, 8, 28);
  expect(review()).toBe(page);
  mark(0, 288, 18, 32, 255);
  mark(8, 288, 3, 32);
  expect(review()).toBe(page);
});
it("permits a tiny panel edge incursion only in an outside gutter", () => {
  const { page, review, d } = fixture();
  page.detections.push({
    label: "panel",
    labelId: 3,
    score: 0.97,
    box: [30, 21, 370, 605],
  });
  expect(review().detections[0].verifiedColumn).toBe("margin");
  d.box = [58, 100, 76, 420];
  expect(review()).toBe(page);
});
