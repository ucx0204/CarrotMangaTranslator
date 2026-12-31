import { captionStrip } from "./fixtures/printedScreen";
import {
  measureQwenCaptionStock,
  measurePublisherRibbon,
  refineQwenCaptionStock,
} from "../src/main/inpainting/qwenCaptionStock";
import { measuredQwenSubtitle } from "../src/main/inpainting/qwenPrintedSubtitle";
import { registerEnclosedType } from "../src/main/inpainting/qwenDetectedPrintEdge";
import { isIsolatedBalloonType } from "../src/main/inpainting/qwenPaperBank";
import { makePage } from "./koharuTypographyMask.fixture";
import { clippedCaptionColumn } from "./fixtures/outlinedPages";
import { completeSelectedCaptionColumn } from "../src/main/inpainting/qwenSelectedPrint";
import { trimWindowMask } from "../src/main/inpainting/koharuTypographyMask";
import {
  measureJointBalloonPrint,
  measurePeerTips,
} from "../src/main/inpainting/sharedBubbleTextBridge";
import { width, n, frame } from "./nativeRasterCompare.fixture";
import { pairedCaptionStrips } from "./fixtures/outlinedPages";
import {
  measureSceneCaptionRings,
  measureVerticalCaptions,
} from "../src/main/inpainting/qwenVerticalCaptionStock";
import { assert, it, expect, vi } from "vitest";
import { deepStrictEqual } from "node:assert/strict";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import {
  compare,
  useRuntime as setRuntime,
} from "./nativeRasterCompare.fixture";
import {
  measuredCaptionEnvelope,
  completeOutlinedWhitePrint,
  measureLayeredTitle,
  measuredColouredCaption,
} from "../src/main/inpainting/qwenCaptionEnvelope";
import { distanceToMask } from "../src/main/inpainting/pageMaskComposite";

function compareCaption<T>(
  method: "captionReading" | "whiteReading",
  read: () => T,
) {
  const found = compare([method], read);
  const runtime = acquireRaster();
  assert(runtime);
  const captionEnvelope = vi.fn(runtime.captionEnvelope);
  const whitePrint = vi.fn(runtime.whitePrint);
  const earlier = setRuntime({
    ...runtime,
    captionReading: undefined,
    whiteReading: undefined,
    captionEnvelope,
    whitePrint,
  });
  try {
    deepStrictEqual(read(), found);
    expect(
      method === "captionReading" ? captionEnvelope : whitePrint,
    ).toHaveBeenCalledTimes(1);
  } finally {
    earlier.mockRestore();
  }
  return found;
}

export function verifyCaptionStages() {
  it("limits the feather on a vertical caption to a confirmed pale bank", () => {
    const w = 126,
      h = 210,
      bounds = { x: 0, y: 0, w, h };
    const mask = new Uint8Array(w * h),
      page = Buffer.alloc(w * h * 4, 255);
    for (const x of [52, 70])
      for (let y = 20; y < 181; y += 17)
        for (let j = y; j < y + 9; j++) mask.fill(1, j * w + x, j * w + x + 6);
    const d = distanceToMask(mask, w, h);
    for (const light of [255, 195]) {
      for (let i = 0; i < d.length; i++)
        page.fill(!d[i] ? 8 : d[i] < 4.1 ? light : 184, i * 4, i * 4 + 3);
      const found = compareCaption("captionReading", () =>
        measuredCaptionEnvelope(
          page,
          { width: w, height: h },
          { x: 45, y: 17, w: 43, h: 176 },
          { bounds, data: mask },
        ),
      );
      const gray = Uint8Array.from(mask, (_, i) => page[4 * i]);
      compare(["captionRings"], () =>
        measureSceneCaptionRings(gray, mask, bounds, {
          x: 45,
          y: 17,
          w: 43,
          h: 176,
        }),
      );
      expect(!!found).toBe(light === 255);
    }
  });

  it("joins only a partially owned white face near other keylined letters", () => {
    const w = 184,
      h = 138,
      bounds = { x: 4, y: 6, w: 170, h: 121 };
    const page = Buffer.alloc(w * h * 4, 55),
      data = new Uint8Array(w * h);
    for (const left of [39, 69, 99, 151])
      for (let y = 48; y < 73; y++) {
        for (let x = left; x < left + 22; x++) {
          const i = y * w + x;
          page.fill(255, i * 4, i * 4 + 3);
          if (x < left + 8 || left < 90) data[i] = 1;
        }
      }
    const run = () =>
      compareCaption("whiteReading", () =>
        completeOutlinedWhitePrint(
          page,
          w,
          { bounds: { x: 0, y: 0, w, h }, data },
          bounds,
        ),
      );
    const filled = run();
    expect(filled.bounds.x).toBe(39);
    data.fill(0);
    expect(run().data).toBe(data);
  });

  it("tracks the luminous end of a colour-changing title on an offset crop", () => {
    const w = 531,
      h = 185,
      page = Buffer.alloc(w * h * 4, 58);
    const fill = (
      x: number,
      y: number,
      width: number,
      height: number,
      bgr: number[],
    ) => {
      for (let j = y; j < y + height; j++)
        for (let i = x; i < x + width; i++) page.set(bgr, (j * w + i) * 4);
    };
    const white = [248, 250, 254];
    for (const x of [72, 190, 294, 417]) {
      fill(x - 10, 55, 31, 68, white);
      fill(x, 65, 9, 45, [114, 38, 18]);
    }
    fill(81, 71, 73, 27, white);
    fill(81, 81, 66, 6, [21, 120, 234]);
    const run = () =>
      compare(["layeredTitle"], () =>
        measureLayeredTitle(
          page,
          { width: w, height: h },
          { x: 52, y: 44, w: 420, h: 96 },
        ),
      );
    const title = run();
    expect(
      title?.data[
        (84 - title.bounds.y) * title.bounds.w + 142 - title.bounds.x
      ],
    ).toBe(1);
    page.fill(132);
    expect(run()).toBeUndefined();
  });

  it("distinguishes coloured keylines from solid artwork in both print polarities", () => {
    const w = 398,
      h = 147,
      ink = new Uint8Array(w * h),
      bounds = { x: 0, y: 0, w, h };
    for (let x = 40; x < 361; x += 24)
      for (let y = 55; y < 90; y++) ink.fill(1, y * w + x, y * w + x + 9);
    const d = distanceToMask(ink, w, h),
      page = Buffer.alloc(w * h * 4, 255);
    for (const light of [true, false]) {
      for (let i = 0; i < d.length; i++)
        page.set(
          d[i] > 11
            ? [152, 154, 157]
            : (ink[i] === 1) === light
              ? [244, 246, 244]
              : [25, 0, 200],
          i * 4,
        );
      const run = () =>
        compare(["colourHalo"], () =>
          measuredColouredCaption(
            page,
            { width: w, height: h },
            { bounds, data: ink },
          ),
        );
      expect(run()?.data[68 * w + 34]).toBe(1);
      page.fill(211);
      expect(run()).toBeUndefined();
    }
  });
  it("restores the screen only within selected strips and checks neutrality", () => {
    const { width, height, source, mask, bounds } = pairedCaptionStrips();
    const read = () =>
      compare(["captionStrips"], () =>
        measureVerticalCaptions(
          source,
          { width, height },
          { x: 39, y: 25, w: 13, h: 162 },
          { bounds, data: mask },
          bounds,
        ),
      );
    const stock = read();
    expect(stock?.levels).toBeDefined();
    expect(stock?.data[25 * width + 39]).toBe(1);
    expect(stock?.data[25 * width + 77]).toBe(0);
    source[4 * (26 * width + 46)] = 100;
    expect(read()).toBeUndefined();
  });

  it("continues a clipped handwritten column without borrowing the rule", () => {
    const { width, height, bounds, original, stencil } = clippedCaptionColumn();
    const selected = trimWindowMask({ bounds, data: stencil });
    const run = () =>
      compare(["captionColumn"], () =>
        completeSelectedCaptionColumn(
          original,
          { width, height },
          { x: 19, y: 8, w: 103, h: 137 },
          selected,
        ),
      );
    expect(run()).toBeDefined();
    selected.data.fill(0, (88 - selected.bounds.y) * selected.bounds.w);
    expect(run()).toBeUndefined();
  });
  it("shares only confirmed print and preserves a stroke tip across the border", () => {
    const raster = Buffer.alloc(n * 4, 255),
      detected = new Uint8Array(n);
    for (const y of [20, 52, 86])
      for (const x of [21, 52, 82])
        for (let row = y; row < y + 5; row++) {
          const start = width * row + x;
          raster.fill(17, start * 4, (start + 10) * 4);
          for (let p = start; p < start + 10; p++) raster[p * 4 + 3] = 255;
          detected.fill(1, start, start + 10);
        }
    const joint = { x: 10, y: 10, w: 102, h: 104 };
    const boxes = [
      { ...joint, w: 60 },
      { ...joint, x: 56, w: 56 },
    ];
    const read = () =>
      compare(["neutralCrop", "sharedBalloon"], () =>
        measureJointBalloonPrint(raster, width, boxes, joint, frame, detected),
      );
    const at = 20 * width + 30;
    raster[at * 4] = 21;
    expect(read()?.data[at]).toBe(1);
    const levels = Uint8Array.from(detected, (_, i) => raster[i * 4 + 1]);
    const tips = compare(["peerTips"], () =>
      measurePeerTips(levels, frame, { ...joint, x: 30, w: 65 }, detected),
    );
    expect(tips[at]).toBe(1);
    detected.fill(0, 20 * width, 25 * width);
    expect(read()).toBeUndefined();
  });

  it("recognises closed holes over ink but preserves cuts connected to the exterior", () => {
    const data = new Uint8Array(n),
      paper = new Uint8Array(n).fill(1);
    const page = makePage(),
      bitmap = Buffer.alloc(4 * n, 255);
    for (let y = 60; y < 80; y++)
      for (let x = 45; x < 56; x++) {
        const i = y * width + x;
        data[i] = 1;
        bitmap.fill(42, i * 4, i * 4 + 3);
        if (y >= 65 && y < 76 && x >= 50 && x <= 54) paper[i] = 0;
      }
    const layout = {
      version: 1 as const,
      direction: "vertical" as const,
      origin: "detected" as const,
      confidence: 1,
      regions: [],
      insetRatio: 0,
    };
    const owner = { bounds: frame, data: paper },
      glyph = { bounds: frame, data };
    const options = {
      block: { ...page.blocks[0], bubbleLayout: layout },
      page,
      width,
      height: frame.h,
      bitmap,
      conditionOnTypography: true,
      sourceRect: frame,
      regionMask: owner,
      fallbackConstraint: owner,
    };
    const run = () =>
      compare(["extendPrint"], () =>
        registerEnclosedType(options, { instance: glyph, core: glyph }, owner),
      );
    const cut = width * 70 + 52;
    expect(run().data[cut]).toBe(1);
    const reach = distanceToMask(data, width, frame.h);
    const isolated = () =>
      compare(["isolatedType"], () =>
        isIsolatedBalloonType(bitmap, width, frame, data, paper, reach),
      );
    expect(isolated()).toBe(true);
    paper.fill(0, 70 * width, cut);
    expect(run()).toBe(owner);
    paper.fill(1);
    paper[cut] = 0;
    expect(isolated()).toBe(true);
    bitmap[cut * 4] = 0;
    expect(isolated()).toBe(false);
  });

  it("only erases title rules sandwiching actual high contrast type", () => {
    const bounds = { x: 0, y: 0, w: 124, h: 82 };
    const tone = Buffer.alloc(bounds.w * bounds.h * 4, 45),
      data = new Uint8Array(bounds.w * bounds.h);
    for (const y of [14, 64])
      data.fill(1, y * bounds.w + 5, y * bounds.w + 118);
    for (const y of [33, 45])
      tone.fill(191, 4 * (y * bounds.w + 10), 4 * (y * bounds.w + 110));
    const read = () =>
      compare(["subtitleRules"], () =>
        measuredQwenSubtitle(tone, bounds.w, bounds, { bounds, data }),
      );
    expect(read()).toBeUndefined();
    for (let i = 38 * bounds.w + 12; i < 38 * bounds.w + 106; i += 3)
      tone.fill(202, i * 4, i * 4 + 3);
    expect(read()?.data[38 * bounds.w + 57]).toBe(1);
  });
  it("matches both polarities of an opaque caption and verifies independent sections after decoding", () => {
    const width = 420,
      height = 112,
      size = { width, height },
      bounds = { x: 0, y: 0, w: width, h: height };
    for (const inverse of [false, true]) {
      const { source, truth, mask } = captionStrip(inverse, width, height);
      const caption = compare(["captionBand"], () =>
        measureQwenCaptionStock(source, size, { bounds, data: mask }),
      );
      expect(caption?.level).toBe(inverse ? 251 : 4);
      const ribbon = compare(["publisherRibbon"], () =>
        measurePublisherRibbon(source, size, { x: 70, y: 44, w: 278, h: 16 }),
      );
      expect(!!ribbon).toBe(!inverse);
      const decoded = Buffer.from(truth);
      const read = () =>
        compare(["refineCaption"], () =>
          refineQwenCaptionStock(source, decoded, mask, width, height),
        );
      expect(read()).toBeDefined();
      for (let y = 39; y < 65; y++)
        for (let x = width / 2; x < width; x++) {
          const i = 4 * (y * width + x);
          decoded.fill(146, i, i + 3);
        }
      expect(read()).toBeDefined();
      for (let y = 39; y < 65; y++)
        source.copy(
          decoded,
          4 * (y * width + width / 2),
          4 * (y * width + width / 2),
          4 * (y + 1) * width,
        );
      expect(read()).toBeUndefined();
    }
  });
}
