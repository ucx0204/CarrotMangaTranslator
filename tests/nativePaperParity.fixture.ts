import { ringingPaper } from "./fixtures/dialoguePaper";
import { buildPatternPageMask } from "../src/main/inpainting/patternPageMask";
import { crossingPaper, crossing } from "./fixtures/dialoguePaper";
import { DialoguePrintMargins } from "../src/main/inpainting/dialoguePrintMargins";
import { createEmptyPatternMaskContext } from "../src/main/inpainting/patternMaskContext";
import { selectedInkPlan } from "../src/main/inpainting/qwenSelectedPlan";
import { shapeAgreement } from "../src/main/inpainting/qwenRepeatedGlyphs";
import {
  measuredPaperStop,
  finishPaperStop,
} from "../src/main/inpainting/qwenPaperStops";
import { tryRestoreMark } from "../src/main/runtimeSupport/nativePrintNoise";
import { printedPage, layeredPage } from "./fixtures/outlinedPages";
import { jpegRingingProbe } from "../src/main/inpainting/jpegDialogueRinging";
import {
  distances,
  attenuated,
} from "../src/main/inpainting/dialogueRingingEvidence";
import { ringingTile } from "./fixtures/ringingTiles";
import { neutralCrop } from "../src/main/inpainting/neutralBitmap";
import {
  darkenedPixels,
  losesInk,
} from "../src/main/inpainting/qwenDialoguePaperRetry";
import { measureDuotoneOverprint } from "../src/main/inpainting/qwenOverprint";
import {
  measurePaperLettering,
  finishPaperLettering,
} from "../src/main/inpainting/qwenPaperLettering";
import { measureDiamondCaption } from "../src/main/inpainting/qwenDiamondStock";
import { registerBalloonDash } from "../src/main/inpainting/qwenBalloonDash";
import { gradientStrokes } from "../src/main/inpainting/dialogueRingingEvidence";
import { includePaperRinging } from "../src/main/inpainting/flatDialoguePaper";
import {
  pasteQwenPaperGradient,
  selectedPaperGradient,
} from "../src/main/inpainting/qwenPaperGradient";
import { paperScene, plane, received } from "./fixtures/dialoguePaper";
import { brushRim } from "../src/main/inpainting/qwenOutlinedLettering";
import { continuePublisherGlow } from "../src/main/inpainting/qwenPublisherGlow";
import { measureQwenPrintGlow } from "../src/main/inpainting/qwenPrintGlow";
import { tryCrossingMargin } from "../src/main/runtimeSupport/nativePrint";
import {
  knockoutRings,
  knockoutWidth,
} from "../src/main/inpainting/qwenPrintedPigment";
import { distanceToMask } from "../src/main/inpainting/pageMaskComposite";
import { smoothPrintTone } from "../src/main/inpainting/qwenPrintTone";

import {
  completeQwenDisplayInk,
  completeQwenOutlinedLettering,
} from "../src/main/inpainting/qwenOutlinedLettering";
import { buildPatternTextMask } from "../src/main/inpainting/patternTextMask";
import { deepStrictEqual } from "node:assert/strict";
import { assert, expect, it, vi } from "vitest";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import {
  compare,
  width,
  height,
  n,
  frame,
  word,
  ink,
  raster,
  useRuntime as setRuntime,
} from "./nativeRasterCompare.fixture";

// Compare the borrowed-page path, then repeat the same detection through
// the previous runtime's projected luminance and owner buffers.
function projectedReading<T>(
  stage: "displayReading" | "columnReading" | "glowReading",
  run: () => T,
) {
  const current = compare([stage], run);
  const runtime = acquireRaster();
  assert(runtime);
  const displayInk = vi.fn(runtime.displayInk);
  const columnInk = vi.fn(runtime.columnInk);
  const printTone = vi.fn(runtime.printTone);
  const measureGlow = vi.fn(runtime.measureGlow);
  const prior = setRuntime({
    ...runtime,
    [stage]: undefined,
    displayInk,
    columnInk,
    printTone,
    measureGlow,
  });
  try {
    deepStrictEqual(run(), current);
    if (stage === "displayReading") expect(displayInk).toHaveBeenCalledOnce();
    else if (stage === "columnReading")
      expect(columnInk).toHaveBeenCalledOnce();
    else {
      expect(printTone).toHaveBeenCalledOnce();
      expect(measureGlow).toHaveBeenCalledOnce();
    }
  } finally {
    prior.mockRestore();
  }
  return current;
}

export function verifyPaperStages() {
  it.each([false, true])(
    "matches paper colours where detached red strokes overlap after expansion (equal area %s)",
    (equal) => {
      const bitmap = Buffer.alloc(4 * n, 255),
        selection = { x: 54, y: 34, w: 19, h: 59 };
      for (let y = 0; y < height; y++) {
        const level = Math.min(253, 185 + y);
        for (let x = 0; x < width; x++) {
          const first = y >= 42 && y < 47 && x < 60;
          const second =
            y >= 50 && y < (equal ? 55 : 59) && x < (equal ? 60 : 64);
          const red = x >= 57 && (first || second);
          bitmap.set(
            red ? [54, 43, 207] : [level, level, level],
            4 * (y * width + x),
          );
        }
      }
      const result = compare(["paperLettering"], () =>
        measurePaperLettering({ bitmap, width, bounds: frame, selection }),
      );
      assert(result);
      // The two 3 px margins meet at row 48. A smaller stroke is painted
      // last, and an equal-area tie follows the original reading order.
      const index = 3 * (48 * width + 58);
      const expected = equal ? 237 : 228;
      expect([...result.pixels.subarray(index, index + 3)]).toEqual([
        expected,
        expected,
        expected,
      ]);
    },
  );
  it("preserves both detection strategies on strided color, faint ink, empty paper and fractional focus windows", () => {
    const rect = { x: 3, y: 4, w: 109, h: 111 };
    const focusRect = { x: 14.5, y: 16.9, w: 50.2, h: 82.6 };
    for (const [paper, fg] of [
      [232, 215],
      [22, 247],
      [189, 189],
      [255, 0],
    ]) {
      const page = Buffer.alloc(n * 4 + 1, paper).subarray(1);
      for (let y = 5; y < 121; y++)
        for (let x = 22; x < 104; x++) {
          if (y % 26 < 14 && x % 40 < 26)
            page.fill(fg, 4 * (y * width + x), 4 * (y * width + x) + 3);
        }
      for (const radius of [0, 2, 5]) {
        const result = compare(["detectPrint"], () =>
          buildPatternTextMask(
            page,
            width,
            height,
            rect,
            radius,
            radius ? { focusRect } : {},
          ),
        );
        if (paper === fg) expect(result.strategy).toBe("none");
        if (paper === 232 && radius === 0) expect(result.strategy).toBe("otsu");
      }
    }
  });

  it("completes isolated display lettering and leaves artwork outside the selection", () => {
    const w = 332,
      h = 147,
      bounds = { x: 10, y: 15, w: 302, h: 121 };
    const data = new Uint8Array(bounds.w * bounds.h);
    const page = Buffer.alloc(4 * w * h, 255);
    for (const left of [25, 98, 171, 245])
      for (let y = 45; y < 105; y++)
        for (let x = left; x < left + 50; x++) {
          const p = (y * w + x) * 4;
          page.fill(x - left < 30 ? 20 : 113, p, p + 3);
          if (x - left < 21 || x - left > 30)
            data[(y - bounds.y) * bounds.w + x - bounds.x] = 1;
        }
    const run = (span: number) =>
      projectedReading("displayReading", () =>
        completeQwenDisplayInk(
          page,
          { width: w, height: h },
          { bounds, data },
          { x: 20, y: 36, w: span, h: 85 },
        ),
      );
    const selected = run(206);
    expect(selected?.data[60 * selected.bounds.w + 123]).toBe(1);
    expect(selected?.data[60 * selected.bounds.w + 270]).toBe(0);
    expect(run(150)).toBeUndefined();
  });
  it("retains a partially owned crossbar only over another selected stroke", () => {
    const w = 110,
      h = 404,
      bounds = { x: 0, y: 0, w, h },
      data = new Uint8Array(w * h);
    const page = Buffer.alloc(4 * w * h, 255);
    for (let y = 49; y < 54; y++)
      for (let x = 19; x < 89; x++) {
        const p = (y * w + x) * 4;
        page.fill(19, p, p + 3);
        if (x < 60) data[y * w + x] = 1;
      }
    for (let y = 72; y < 300; y++) {
      data.fill(1, y * w + 19, y * w + 89);
      page.fill(21, 4 * (y * w + 19), 4 * (y * w + 89));
    }
    const selected = projectedReading("displayReading", () =>
      completeQwenDisplayInk(
        page,
        { width: w, height: h },
        { bounds, data },
        bounds,
      ),
    );
    expect(selected?.data[50 * w + 83]).toBe(1);
  });

  it("distinguishes clipped lettering and hollow companions from unrelated art", () => {
    const w = 335,
      h = 203,
      bounds = { x: 0, y: 0, w, h };
    const page = Buffer.alloc(w * h * 4, 255);
    const data = new Uint8Array(w * h);
    const run = (sourceRect?: typeof bounds) =>
      compare(["outlineInk"], () =>
        completeQwenOutlinedLettering(
          page,
          { width: w, height: h, sourceRect },
          { bounds, data },
        ),
      );
    function outline(
      left: number,
      top: number,
      span: number,
      count: number,
      skip: number,
    ) {
      for (let y = 0; y < count; y++)
        for (let x = 0; x < span; x++) {
          const i = (top + y) * w + left + y + x;
          if (x < 2 || x >= span - 2 || y < 2 || y >= count - 2)
            page.fill(21, 4 * i, 4 * i + 3);
          if (y >= skip) data[i] = 1;
        }
    }
    outline(12, 10, 13, 70, 34);
    outline(101, 11, 13, 51, 0);
    expect(run()).toBeUndefined();
    outline(180, 15, 13, 47, 0);
    expect(run()?.bounds).toEqual({ x: 12, y: 10, w: 82, h: 70 });
    page.fill(255);
    data.fill(0);
    for (const x of [14, 94, 174, 254])
      outline(x, 92, 25, 48, x > 200 ? 48 : 0);
    // A nearby detector pixel is not part of the white-filled stroke.
    data[116 * w + 269] = 1;
    const recovered = run(bounds);
    expect(recovered?.data[116 * w + 282]).toBe(1);
    expect(run({ ...bounds, w: 180 })).toBeUndefined();
  });

  it("preserves native screen averaging, strided borders and subpixel fine pens", () => {
    const tone = Float32Array.from(
      { length: n + 4 },
      (_, i) => Math.sin(0.3 * i) * 155 + 0.125,
    ).subarray(4);
    compare(["smoothTone"], () => smoothPrintTone(tone, frame));
    for (const sigma of [0.65, 0.85, 1.55])
      compare(["smoothTone"], () =>
        smoothPrintTone(tone, frame, "fine-pen", sigma),
      );
  });

  it("matches soft and hard printed backing, with and without a detector constraint", () => {
    const w = 196,
      h = 143,
      bounds = { x: 0, y: 0, w, h };
    const bitmap = Buffer.alloc(w * h * 4, 255),
      data = new Uint8Array(w * h);
    for (const background of [47, 61, 181, 255]) {
      for (let i = 0; i < data.length; i++) {
        const x = i % w,
          y = Math.floor(i / w);
        let d = Infinity;
        for (let j = 0; j < 4; j++) {
          const dx = x - 45 - j * 21,
            dy = y - 31 - j * 15;
          d = Math.min(
            d,
            Math.hypot(Math.max(0, -dx, dx - 13), Math.max(0, -dy, dy - 16)),
          );
        }
        data[i] = Number(d === 0);
        const exterior = background === 61 && x % 2 === 1 ? 101 : background;
        bitmap.fill(d === 0 ? 12 : d <= 6 ? 255 : exterior, 4 * i, 4 * i + 3);
      }
      const input = { bounds, data };
      const run = (owned?: Parameters<typeof measureQwenPrintGlow>[3]) =>
        projectedReading("glowReading", () =>
          measureQwenPrintGlow(bitmap, { width: w, height: h }, input, owned),
        );
      const glow = run();
      if (background < 200) expect(glow?.data[34 * w + 41]).toBe(1);
      const owned = run(glow ?? input);
      if (background === 61) expect(owned).toBeDefined();
    }
  });

  it("measures each white band at the lower median and protects a neighboring word", () => {
    const edge = new Uint8Array(n);
    for (const x of [18, 59, 99])
      for (let y = 32; y < 67; y++)
        edge.fill(1, y * width + x, y * width + x + 7);
    const distance = distanceToMask(edge, width, height);
    const gray = Uint8Array.from(distance, (d) =>
      !d ? 20 : d <= 5.1 ? 254 : 184,
    );
    const peer = { x: 10, y: 38, w: 7, h: 13 };
    const expected = edge.slice();
    for (const x of [18, 59, 99]) {
      const radius = knockoutWidth(
        knockoutRings(Float32Array.from(gray), distance, width, {
          x: x - 14,
          y: 18,
          w: 35,
          h: 63,
        }),
      );
      assert(radius);
      for (let i = 0; i < n; i++) {
        const col = i % width,
          row = Math.floor(i / width);
        if (col >= 10 && col < 17 && row >= 38 && row < 51) continue;
        if (distance[i] <= radius && gray[i] >= 220) expected[i] = 1;
      }
    }
    deepStrictEqual(tryCrossingMargin(gray, edge, frame, [peer]), expected);
    expect(tryCrossingMargin(gray, new Uint8Array(n), frame, [])).toBeNull();
  });

  it("follows a shaded credit into a screen only over a measured fade", () => {
    const mask = Uint8Array.from({ length: n }, (_, i) =>
      Number(i % width >= 51 && i % width < 80),
    );
    const d = distanceToMask(mask, width, height);
    for (const offset of [0, 2, 8, 12]) {
      const gray = Uint8Array.from(d, (v, i) => {
        const fade = Math.max(0, 1 - v / Math.max(1, offset));
        const pen = offset > 3 && Math.abs(Math.floor(i / width) - 46) < 2;
        const paper = pen ? 39 : 172 + ((i * 13) % 3);
        return offset ? paper + (255 - paper) * fade : 197;
      });
      const got = compare(["publisherGlow"], () =>
        continuePublisherGlow(gray, mask, frame, d, d.slice()),
      );
      if (!offset) expect(got).toBe(mask);
      if (offset === 12) expect(got[width * 64 + 47]).toBe(1);
    }
  });

  it("finds brush paper at the page edge without claiming a dark figure", () => {
    const w = 294,
      h = 224,
      bounds = { x: 0, y: 0, w, h },
      marks = new Uint8Array(w * h);
    for (const [x, y] of [
      [25, 28],
      [112, 32],
      [167, 38],
      [63, 138],
      [150, 155],
    ])
      for (let j = 0; j < 38; j++)
        marks.fill(1, (y + j) * w + x, (y + j) * w + x + 28);
    const d = distanceToMask(marks, w, h);
    const tone = Uint8Array.from(d, (v) => (v === 0 ? 21 : v < 8 ? 255 : 175));
    const run = () =>
      compare(["brushRim"], () => brushRim(tone, marks, bounds));
    expect(run()).toBeUndefined();
    for (let j = 60; j < 167; j++) {
      tone.fill(9, j * w + 236, j * w + 286);
      marks.fill(1, j * w + 236, j * w + 286);
    }
    const result = run();
    expect(result?.data[w * 34 + 23]).toBe(1);
    expect(result?.data[w * 85 + 242]).toBe(0);
  });

  it("preserves the exact components used by the paper review, including aligned dots", () => {
    const residual = Uint8Array.from(ink, (v) => v * 128);
    const run = () =>
      compare(["gradientInk"], () => gradientStrokes(frame, word, residual));
    expect(run()?.ink.some(Boolean)).toBe(true);
    for (const y of [17, 52, 71, 112])
      for (const x of [17, 105, 115, 122]) residual[y * width + x] = 60;
    expect(run()?.protectedMarks?.size).toBe(16);
    residual.fill(0);
    expect(run()).toBeUndefined();
  });
  it("rejects stale paper across readings and pastes only the selected pixels", () => {
    const build = () => {
      const s = paperScene({ x: 112, y: 64, w: 152, h: 236 });
      const { b, page, word, selection, paint, detect } = s;
      const owner = plane({ x: 88, y: 40, w: 200, h: 284 });
      selection.workflowDialogueRunId = received(page);
      selection.blockId = b.id;
      selection.blockIds = [b.id];
      selection.bubbleLayoutConstraintBlockIds = [b.id];
      selection.sourceEraseConstraintsByBlock = { [b.id]: owner };
      b.bubbleLayout = s.layout;
      detect("bubble", owner.bounds);
      detect("text", word);
      for (let y = 76; y < 284; y += 24)
        for (let x = 131; x < 255; x += 28) paint(x, y, 7, 14, 18);
      return selectedPaperGradient(selection, b, word, {
        x: 98,
        y: 50,
        w: 180,
        h: 264,
      });
    };
    expect(compare(["clipPaper"], build)).toBeDefined();
    const bounds = { x: 3, y: 7, w: 102, h: 89 };
    for (const repeat of [undefined, "rows", "columns"] as const) {
      const pixels = Uint8Array.from(
        { length: 3 * (repeat ? 213 : bounds.w * bounds.h) },
        (_, i) => (i * 13) % 251,
      );
      const data = ink.slice(0, bounds.w * bounds.h);
      compare(["pastePaper"], () => {
        const bitmap = raster();
        pasteQwenPaperGradient({ bounds, data, pixels, repeat }, bitmap, width);
        return bitmap;
      });
    }
  });
  it("keeps JPEG cells aligned to page coordinates when repairing small halos", () => {
    const original = Buffer.alloc(n * 4, 255);
    const bounds = { x: 5, y: 3, w: 114, h: 119 };
    const mask = new Uint8Array(bounds.w * bounds.h);
    const index = (x: number, y: number) =>
      (y - bounds.y) * bounds.w + x - bounds.x;
    original.fill(14, (40 * width + 40) * 4, (40 * width + 40) * 4 + 3);
    mask[index(40, 40)] = 1;
    for (const x of [47, 55])
      original.fill(239, (40 * width + x) * 4, (40 * width + x) * 4 + 3);
    const output = compare(["paperRinging"], () => {
      const data = mask.slice();
      includePaperRinging(
        {
          original,
          stride: width,
          bounds,
          data,
          pixels: Uint8Array.of(255, 255, 255),
          ink: mask,
        },
        word,
      );
      return data;
    });
    expect(output[index(47, 40)]).toBe(1);
    expect(output[index(55, 40)]).toBe(0);
  });

  it.each([false, true])(
    "uses strided paper at the end of a printed word (%s)",
    (vertical) => {
      const w = 174,
        h = 176,
        box = { x: 13, y: 17, w: vertical ? 26 : 140, h: vertical ? 140 : 26 };
      const page = Buffer.alloc(w * h * 4, 255);
      const ink = { bounds: box, data: new Uint8Array(box.w * box.h) };
      const paper = {
        bounds: box,
        data: new Uint8Array(ink.data.length).fill(1),
      };
      const at = (u: number, v: number) =>
        vertical ? v * box.w + u : u * box.w + v;
      for (let v = 16; v < 132; v++)
        for (let u = 6; u < 19; u++) {
          const anchor = v >= 21 && v < 84 && v % 21 >= 6;
          if (!anchor && !(v > 88 && u === 12)) continue;
          const i = at(u, v),
            p = 4 * (box.x + (i % box.w) + (box.y + Math.floor(i / box.w)) * w);
          page.fill(8, p, p + 3);
          ink.data[i] = Number(anchor);
        }
      const run = () =>
        compare(["balloonDash"], () =>
          registerBalloonDash(page, w, ink, box, paper),
        );
      expect(run()?.data[at(12, 124)]).toBe(1);
      paper.data[at(12, 124)] = 0;
      expect(run()).toBeUndefined();
    },
  );

  it("locks bright print on grouped diamond captions to the photographed fill", () => {
    const w = 254,
      h = 138,
      original = Buffer.alloc(w * h * 4, 255),
      mask = new Uint8Array(w * h);
    const selected = { x: 48, y: 56, w: 143, h: 27 },
      bounds = { x: 7, y: 11, w: 229, h: 119 };
    for (let i = 0; i < mask.length; i++) {
      const x = i % w,
        y = Math.floor(i / w);
      const dx = Math.min(...[62, 120, 178].map((p) => Math.abs(x - p))),
        dy = Math.abs(y - 69);
      const face = dx + dy <= 31;
      const tone = face
        ? dy < 9 && (dx <= 2 || (dy < 3 && dx < 10))
          ? 243
          : i % 12
        : 190;
      original.fill(tone, i * 4, i * 4 + 3);
      mask[i] = Number(x >= 48 && x < 191 && y >= 56 && y < 83);
    }
    const hit = { data: mask, bounds: { x: 0, y: 0, w, h } };
    const run = () =>
      compare(
        original[4 * (w * 69 + 120) + 3] === 255
          ? ["diamondPlate", "plateBacking"]
          : ["diamondPlate"],
        () =>
          measureDiamondCaption(original, w, selected, hit, bounds, true, true),
      );
    expect(run()?.backing?.data.some(Boolean)).toBe(true);
    original[4 * (w * 69 + 120) + 3] = 254;
    expect(run()).toBeUndefined();
  });

  it("registers two opaque colors and finishes red glyph fragments on a strided page", () => {
    const w = 144,
      h = 181,
      selection = { x: 47, y: 25, w: 43, h: 114 };
    const bounds = { x: 13, y: 9, w: 116, h: 161 };
    const bitmap = Buffer.alloc(w * h * 4, 248);
    const red = [46, 39, 220],
      yellow = [20, 215, 251];
    for (let i = 0; i < w * h; i++) {
      const x = i % w,
        y = Math.floor(i / w);
      if (x >= 50 && x < 82 && y >= 26 && y < 136 && y % 26 < 20)
        bitmap.set(y % 26 < 12 ? red : yellow, 4 * i);
    }
    const colors = () =>
      compare(["duotone"], () =>
        measureDuotoneOverprint(bitmap, { width: w, height: h }, selection),
      );
    expect(colors()?.data.some(Boolean)).toBe(true);
    for (let i = 0; i < w * h; i++)
      if (bitmap[4 * i] === 20) bitmap.fill(248, 4 * i, 4 * i + 3);
    expect(colors()).toBeUndefined();
    const measured = compare(["paperLettering", "finishLetters"], () => {
      const patch = measurePaperLettering({
        bitmap,
        width: w,
        bounds,
        selection,
      });
      const target = Buffer.from(bitmap);
      if (patch) finishPaperLettering(patch, target, w);
      return { target, patch };
    });
    expect(measured.patch?.data.some(Boolean)).toBe(true);
    expect(measured.target.every((v) => v === 248)).toBe(true);
  });

  it("rejects transparent and coloured paper and detects shadows without counting the margin", () => {
    const bounds = { x: 18, y: 23, w: 98, h: 63 },
      reading = { x: 26, y: 31, w: 61, h: 40 };
    const bitmap = Buffer.alloc(4 * 142 * 106, 255),
      input = { bitmap, width: 142 };
    const wide = {
      bounds,
      data: new Uint8Array(bounds.w * bounds.h).fill(1),
      pixels: new Uint8Array(3 * bounds.w * bounds.h).fill(234),
    };
    const near = {
      bounds: reading,
      data: new Uint8Array(reading.w * reading.h).fill(1),
    };
    const run = () =>
      compare(["neutralCrop", "paperShadow", "lostPaperInk"], () => ({
        tone: neutralCrop(input, bounds),
        n: darkenedPixels(wide, input, reading),
        lost: losesInk(wide, near, input),
      }));
    expect(run()).toMatchObject({ n: 2440, lost: false });
    const p = 4 * (input.width * 40 + 40);
    bitmap[p] = 112;
    expect(run()).toMatchObject({ tone: undefined, n: 2439, lost: false });
    near.data.fill(0);
    expect(run().lost).toBe(true);
    bitmap[p + 3] = 133;
    expect(run().n).toBe(-1);
  });

  it("keeps the linear scan borders, attenuation and white-background veto", () => {
    const bitmap = Buffer.alloc(n * 4, 255);
    const sample = {
      bounds: frame,
      ink,
      pixels: new Uint8Array(3 * n),
      data: ink,
      residual: new Uint8Array(n),
    };
    compare(["printDistances"], () => {
      const s = { ...sample, residual: new Uint8Array(n).fill(99) };
      distances(s);
      return s.residual;
    });
    sample.residual.fill(8);
    for (let y = 26; y < 102; y++) {
      for (let x = 31; x < 43; x++) {
        const i = y * width + x;
        sample.residual[i] = x < 38 ? 2 : 3;
        if (x === 32) bitmap[4 * i] = 242;
      }
    }
    for (const noise of [0, 1]) {
      if (noise) bitmap[4 * (60 * width + 60)] = 254;
      const result = compare(["printAttenuation"], () =>
        [false, true].map((white) =>
          attenuated(
            { bitmap, width, word: { ...word, w: 74 }, sample },
            white,
          ),
        ),
      );
      expect(result).toEqual([noise, noise ? undefined : 0]);
    }
  });
  it("reproduces coarse and refined JPEG cells, edge evidence, sampled channels and rejected grids", () => {
    const offsets = Uint32Array.from(
      { length: 256 },
      (_, i) => 8 * (i % 16) + 8 * width * Math.floor(i / 16),
    );
    for (const key of ["fine", "coarse"] as const) {
      const tile = ringingTile(key);
      const bitmap = Buffer.alloc(n * 4, 255);
      for (let i = 0; i < n; i++)
        bitmap.fill(
          tile[32 * (Math.floor(i / width) % 32) + (i % 32)],
          i * 4,
          i * 4 + 3,
        );
      const answers = compare(["jpegSelect", "jpegRecover"], () =>
        [
          undefined,
          "luminance" as const,
          () => 213.5,
          (p: number, plain?: boolean) => (plain ? 255 : bitmap[p + 1]),
        ].map((channel) => {
          const probe = jpegRingingProbe(bitmap, width, channel);
          return [false, true].map((refine) => {
            const selected = probe.select(offsets, refine);
            if (!selected && !probe.select(new Uint32Array(64).fill(0), refine))
              return;
            return Array.from(offsets.subarray(0, 64), (at) => {
              const ok = probe.test(at, () => true, refine);
              return [
                ok && Array.from({ length: 64 }, (_, j) => ok(j)),
                probe.edge(at),
              ];
            });
          });
        }),
      );
      expect(answers[0][0]).toBeDefined();
      expect(answers[2]).toEqual([undefined, undefined]);
      if (key === "fine") expect(answers[0][1]).toBeDefined();
    }
  });
  it("matches verified multi-column terminals and pale type through the window mask entry point", () => {
    const f = printedPage();
    for (let x = 141; x < 159; x++) f.paint(x, 162, 1, 19, 48 + (x - 141) * 9);
    f.paint(97, 0, 2, 110, 233);
    f.paint(79, 104, 22, 13, 253);
    f.paint(83, 108, 8, 5, 14);
    f.mark(79, 104, 13, 13);
    expect(projectedReading("columnReading", f.complete)).toBeDefined();
    f.data.fill(0);
    expect(projectedReading("columnReading", f.complete)).toBeUndefined();
    f.data.fill(1);
    f.paint(112, 50, 30, 167, 225);
    expect(projectedReading("columnReading", f.complete)).toBeUndefined();
    const g = layeredPage();
    for (let i = 0; i < 5; i++) g.layer(42 + 82 * i, 42 + (i % 2) * 88, 10);
    expect(compare(["layeredInk"], g.detect)).toBeUndefined();
    g.layer(288, 130, 245);
    g.layer(370, 42, 245);
    g.paint(326, 80, 43, 42, 243);
    g.paint(341, 92, 5, 15, 150);
    expect(compare(["layeredInk"], g.detect)).toBeDefined();
  });

  it("preserves detached punctuation until a verified stem has gone", () => {
    const box = { x: 28, y: 8, w: 27, h: 60 },
      owner = plane(frame);
    const bitmap = Buffer.alloc(4 * n, 248);
    for (let y = 44; y < 59; y++)
      if (y < 54 || y >= 56)
        for (let x = 34; x < 37; x++) {
          const pos = 4 * (y * width + x);
          bitmap.fill(y < 54 ? 34 : 45, pos, pos + 3);
        }
    const patch = compare(["paperStop"], () =>
      measuredPaperStop(bitmap, width, box, owner, "あ!"),
    );
    assert(patch);
    const out = Buffer.from(bitmap);
    finishPaperStop(patch, out, width);
    expect(out).toEqual(bitmap);
    for (const i of patch.stem) out.fill(246, 4 * i, 4 * i + 3);
    finishPaperStop(patch, out, width);
    expect(out[4 * (57 * width + 35)]).toBe(248);
    bitmap.fill(255);
    expect(
      compare(["paperStop"], () =>
        measuredPaperStop(bitmap, width, box, owner, "！"),
      ),
    ).toBeUndefined();
  });
  it("checks the entire detached mark before repainting, including the surviving tip", () => {
    const b = { x: 16, y: 20, w: 20, h: 20 },
      mark = { ...plane(b), spread: 4 };
    const bitmap = Buffer.alloc(4 * n, 255),
      changed = new Uint8Array(n);
    const at = (x: number, y: number) => (b.y + y) * width + b.x + x;
    const paint = (x: number, y: number) =>
      bitmap.fill(90, 4 * at(x, y), 4 * at(x, y) + 3);
    paint(1, 2);
    bitmap[4 * at(19, 19)] = 0;
    const snapshot = Buffer.from(bitmap);
    expect(tryRestoreMark(mark, bitmap, changed, width)).toBe(true);
    expect(bitmap).toEqual(snapshot);
    expect(changed.some(Boolean)).toBe(false);
    bitmap.fill(255);
    paint(7, 7);
    paint(8, 7);
    paint(9, 7);
    for (let x = 0; x < 20; x++) paint(x, -1);
    const original = Buffer.alloc(4 * n, 0);
    changed.fill(1, at(0, 11), at(0, 15));
    expect(tryRestoreMark(mark, bitmap, changed, width, original)).toBe(true);
    expect(bitmap[4 * at(8, 7)]).toBe(255);
    expect(changed[at(9, 7)]).toBe(1);
    expect(bitmap[4 * at(8, -1)]).toBe(90);
  });

  it("preserves the exact intersection of fractional ink grids", () => {
    const s = {
      bounds: { x: 0, y: 0, w: 43, h: 33 },
      data: ink.slice(4400, 4400 + 43 * 33),
    };
    const t = {
      bounds: { x: 0, y: 0, w: 39, h: 35 },
      data: ink.slice(4500, 4500 + 39 * 35),
    };
    compare(["normalizedInk"], () => {
      const a = { ...s },
        b = { ...t };
      return { ratio: shapeAgreement(a, b), a, b };
    });
  });
  it("retains registered quote, terminal hook and panel line after a complete margin pass", () => {
    const measure = (kind: "quote" | "detached" | "blank" | "color") =>
      compare(["marginPrint"], () => {
        const { s, core, envelope } = crossingPaper();
        if (kind === "detached") s.paint(182, 88, 15, 1, 10);
        if (kind === "color") s.bitmap[(130 * s.width + 126) * 4] = 153;
        if (kind === "blank") s.bitmap.fill(255);
        const ctx = createEmptyPatternMaskContext(s.width, s.height);
        const margins = new DialoguePrintMargins(s.page.blocks, true);
        const plan = {
          ...selectedInkPlan(core),
          compositeMask: core,
          constraint: envelope,
          usesTypographySegmentation: true,
        };
        ctx.inpaintWindowMasks = [core];
        ctx.inpaintCompositeMasks = [core];
        ctx.inpaintWindowConstraints = [envelope];
        ctx.inpaintCompositeFeatherPx = [13];
        margins.remember(
          { ...s.selection, selectedDialogue: margins.selected },
          s.b,
          plan,
        );
        margins.apply(s.selection, ctx);
        return ctx.inpaintCompositeMasks[0];
      });
    expect(measure("quote").bounds.y).toBeLessThan(70);
    expect(measure("blank").bounds.y).toBe(90);
    expect(measure("color").bounds.y).toBe(90);
    expect(measure("detached").bounds.y).toBeLessThan(70);
  });

  it("checks the original JPEG grid, neutral ink and frame ownership before extending an Ideogram mask", () => {
    for (const key of ["fine", "coarse"] as const) {
      const options = ringingPaper(key);
      const run = () =>
        compare(
          ["paperMono", "paperSurround", "paperCells", "opaqueMask"],
          () => buildPatternPageMask(options).pageMask,
        );
      const result = run();
      expect(result[80 * options.width + 182]).toBe(0);
      expect(result.reduce((a, b) => a + b, 0)).toBe(
        key === "fine" ? 13568 : 13376,
      );
    }
  });

  it("rechecks both the measured and rejected margin at the shared balloon boundary", () => {
    for (const radius of [7, 3]) {
      const extended = compare(["crossingMargin"], () => {
        const sample = crossing(radius);
        const result = sample.apply();
        return { mask: result.data, changed: result !== sample.edge };
      });
      expect(extended.changed).toBe(radius === 7);
    }
  });
}
