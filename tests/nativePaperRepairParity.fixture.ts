import { expect, it } from "vitest";
import { deepStrictEqual } from "node:assert/strict";
import { registerHatchedSound } from "../src/main/inpainting/qwenHatchedSound";
import { hatchBankSampler } from "../src/main/inpainting/qwenHatchBanks";
import { measureRepeatingDialoguePaper } from "../src/main/inpainting/repeatingDialoguePaper";
import {
  sample,
  framed,
  striped,
  height,
  width,
  box,
  at,
  softPaper,
} from "./repeatingPaperScene.fixture";
import {
  tryHatchedBrush,
  tryHatchedDialogue,
  tryRepeatingPaper,
  tryBalloonEllipsis,
  tryRimLetters,
  tryRimStock,
} from "../src/main/runtimeSupport/nativePaperRepair";
import { compare } from "./nativeRasterCompare.fixture";
import { verifyPaperStock } from "./nativePaperStockParity.fixture";
import { printedPanel, stipple } from "./hatchPaperScene.fixture";
import { registerBalloonEllipsis } from "../src/main/inpainting/qwenBalloonEllipsis";
import { fixture as rimScene, sideMarks, local } from "./rimPaperScene.fixture";

function verifyRepeatingPaper() {
  const patch = (bitmap: Buffer) =>
    compare(["paperPeriods", "repeatPatch"], () =>
      measureRepeatingDialoguePaper(bitmap, width, height, box),
    );
  it("keeps the shortest verified period, partial repeats and independent two-axis estimates", () => {
    for (const input of [
      sample(striped),
      sample(framed, 9),
      sample(softPaper, 9),
      sample(softPaper, 242),
      sample((_, y) => [y + 40, y + 60, y + 68]),
    ]) {
      const before = Buffer.from(input.bitmap);
      expect(patch(input.bitmap)?.data.some(Boolean)).toBe(true);
      deepStrictEqual(input.bitmap, before);
    }
    for (const rows of [true, false]) {
      const input = sample((x, y) => {
        const v = rows ? x : y;
        return [40 + v, 60 + v, 68 + v];
      });
      for (let y = 30; y < 60; y++) {
        const i = at(27, y);
        for (let c = 0; c < 3; c++)
          input.bitmap[i + c] = Math.round((input.clean[i + c] + 242) / 2);
      }
      expect(patch(input.bitmap)?.repeat).toBe(rows ? "rows" : "columns");
      input.bitmap[at(27, 31)] -= 9;
      expect(patch(input.bitmap)).toBeUndefined();
    }
  });
  it("declines mixed polarity, alpha, uncertain support and invalid source dimensions", () => {
    const { bitmap } = sample(striped);
    bitmap.fill(0, at(30, 30), at(30, 30) + 3);
    expect(patch(bitmap)).toBeUndefined();
    expect(tryRepeatingPaper(bitmap, width, height + 1, box)).toBeUndefined();
    const smooth = sample(softPaper).bitmap;
    smooth[at(65, 30) + 3] = 192;
    expect(patch(smooth)).toBeUndefined();
    smooth[at(66, box.y - 1)] -= 12;
    expect(
      compare(["paperPeriods"], () =>
        measureRepeatingDialoguePaper(smooth, width, height, box),
      ),
    ).toBeUndefined();
  });
}

function verifyHatches() {
  it("preserves every byte of angled knockout repairs and refuses ink outside its balloon", () => {
    for (const slope of [0.9, -0.7]) {
      const out = compare(["hatchedDialogue"], () => {
        const s = stipple(slope, slope < 0);
        s.paint(s.bounds.x + 50, s.bounds.y + 83, 1, 1, 255);
        return s.run();
      });
      expect(out?.data.some(Boolean)).toBe(true);
    }
    expect(
      compare(["hatchedDialogue"], () => {
        const s = stipple();
        s.bubble[s.at(s.bounds.x + 50, s.bounds.y + 83)] = -10;
        return s.run();
      }),
    ).toBeUndefined();
  });

  it("keeps measured ink on mirrored brush strokes and decoded RGB behind obstacles", () => {
    for (const mirror of [false, true]) {
      const crop = printedPanel(mirror);
      const decoded = Buffer.alloc(crop.original.length, 44);
      const result = compare(["hatchedBrush"], () =>
        registerHatchedSound(crop, decoded),
      );
      expect(result).toBeDefined();
    }
  });

  it("matches bicubic sampling with clipped, one-sided and blocked banks in a strided image", () => {
    const width = 41,
      height = 34,
      stride = 57;
    const area = { x: 9, y: 1, w: width, h: height };
    const gray = Uint8Array.from(
      { length: width * height },
      (_, i) => (i * 153 + (i % 119)) & 255,
    );
    const clean = gray.map((_, i) => Number(i % 13 > 2));
    const obstacle = gray.map((_, i) => Number(i % width < 7 || i % 19 < 3));
    const selected = gray.map((_, i) => (i % 5 ? 255 : 0));
    const decoded = Buffer.from(
      Uint8Array.from({ length: (height + 2) * stride * 4 }, (_, i) => i % 256),
    );
    const raster = { width, height, gray, clean, obstacle, selected };
    for (const angle of [0, Math.PI / 2, 1.999, -0.712]) {
      const sample = hatchBankSampler(raster, angle);
      const result = Buffer.alloc(decoded.length, 19),
        expected = Buffer.from(result);
      for (let i = 0; i < gray.length; i++) {
        if (!selected[i]) continue;
        const x = i % width,
          y = Math.floor(i / width);
        const p = 4 * ((y + area.y) * stride + x + area.x);
        const v = sample(x, y);
        if (v === undefined) decoded.copy(expected, p, p, p + 3);
        else expected.fill(Math.max(0, Math.min(255, Math.round(v))), p, p + 3);
      }
      expect(
        tryHatchedBrush(stride, area, raster, angle, decoded, result),
      ).toBe(true);
      deepStrictEqual(result, expected);
    }
    const original = Buffer.from(decoded);
    expect(tryHatchedBrush(stride, area, raster, 1, decoded, decoded)).toBe(
      false,
    );
    const field = {
      gray,
      distance: new Float32Array(gray.length),
      bounds: area,
      center: area,
      core: clean,
      box: [9, 1, 50, 35],
      constraint: { bounds: area, data: clean },
      balloon: { bounds: area, data: obstacle },
      radius: 4,
      allowed: selected,
    };
    expect(
      tryHatchedDialogue(field, 1, field.distance.subarray(1)),
    ).toBeUndefined();
    expect(
      tryHatchedDialogue({ ...field, radius: 1.25 }, 1, field.distance),
    ).toBeUndefined();
    expect(
      tryHatchedDialogue(
        { ...field, center: { ...area, x: -1 } },
        1,
        field.distance,
      ),
    ).toBeUndefined();
    deepStrictEqual(decoded, original);
  });
}

function dotRun(vertical: boolean, split: boolean) {
  const width = 121,
    height = 123,
    bounds = { x: 9, y: 10, w: 94, h: 94 };
  const bitmap = Buffer.alloc(width * height * 4, 255);
  const text = {
    bounds: { x: 4, y: 6, w: 104, h: 110 },
    data: new Uint8Array(104 * 110),
  };
  const balloon = {
    bounds: { x: 6, y: 1, w: 108, h: 116 },
    data: new Uint8Array(108 * 116).fill(1),
  };
  const xy = (u: number, v: number) => [
    bounds.x + (vertical ? v : u),
    bounds.y + (vertical ? u : v),
  ];
  function draw(u: number, v: number, w: number, h: number, detected: boolean) {
    for (let i = 0; i < w; i++)
      for (let j = 0; j < h; j++) {
        const [x, y] = xy(u + i, v + j),
          offset = 4 * (y * width + x);
        bitmap.fill(21, offset, offset + 3);
        text.data[(y - 6) * 104 + x - 4] = detected ? 255 : 0;
      }
  }
  const count = split ? 3 : 6;
  if (split) {
    draw(8, 5, 14, 8, true);
    draw(10, 17, 8, 5, true);
  } else draw(8, 8, 12, 12, true);
  for (let n = 0; n < count; n++)
    draw(29 + n * 8, 12, 3, 3, n === 0 || n === count - 1);
  const [x, y] = xy(38, 13);
  return {
    bitmap,
    width,
    bounds,
    text,
    balloon,
    mid: (y - 1) * 108 + x - 6,
    count,
  };
}

function verifyBalloonInk() {
  it("confirms horizontal and vertical runs including two-part kana and a cropped dilation", () => {
    for (const vertical of [false, true])
      for (const split of [false, true]) {
        const { bitmap, width, bounds, text, balloon, mid, count } = dotRun(
          vertical,
          split,
        );
        const read = (fringe: number) =>
          compare(["balloonEllipsis"], () =>
            registerBalloonEllipsis(
              bitmap,
              width,
              text,
              bounds,
              balloon,
              fringe,
            ),
          );
        expect(read(0)?.data.reduce((n, v) => n + v, 0)).toBe(9 * count);
        expect(read(2)?.data.reduce((n, v) => n + v, 0)).toBeGreaterThan(
          9 * count,
        );
        balloon.data[mid] = 0;
        expect(read(0)).toBeUndefined();
      }
  });

  it("preserves cropped vertical rims, owned lettering and side marks at both weights", () => {
    for (const scene of [rimScene, sideMarks]) {
      const s = scene();
      const read = () => compare(["rimStock", "rimLetters"], () => s.retry());
      expect(read()?.data.some(Boolean)).toBe(true);
      s.owner.data[local(49, 50)] = 0;
      expect(read()?.data.some(Boolean)).toBe(true);
      s.owner.data[local(38, 50)] = 0;
      expect(read()).toBeUndefined();
    }
  });

  it("rejects lines, frames, unverified dots, repeated marks and a tinted stock", () => {
    const modifications: Array<(s: ReturnType<typeof rimScene>) => void> = [
      (s) => s.mark(38, 46, 11, 13, 110),
      (s) => s.mark(60, 26, 2, 172, 26),
      (s) => s.mark(78, 68, 3, 4, 64, true),
      (s) => s.mark(32, 40, 3, 144, 20, true),
      (s) => {
        for (let y = 46; y < 111; y += 16) s.mark(64, y, 1, 4, 66, true);
      },
      (s) => {
        for (let y = 42; y < 182; y += 3)
          for (let x = 58; x < 93; x += 3) s.mark(x, y, 1, 1, 55);
      },
    ];
    for (const change of modifications) {
      const scene = rimScene();
      change(scene);
      expect(
        compare(["rimStock", "rimLetters"], () => scene.retry()),
      ).toBeUndefined();
    }
    const scene = rimScene();
    scene.bitmap[(74 * scene.o.width + 77) * 4] = 250;
    expect(compare(["rimStock"], () => scene.retry())).toBeUndefined();
  });

  it("declines invalid paper windows, shapes and scales before reading the crop", () => {
    const { bitmap, width, bounds, text, balloon } = dotRun(false, false);
    const short = { bounds, data: new Uint8Array(5) };
    expect(
      tryBalloonEllipsis(bitmap, width, text, bounds, balloon, 1.5),
    ).toBeUndefined();
    expect(
      tryBalloonEllipsis(bitmap, width, text, bounds, short, 0),
    ).toBeUndefined();
    expect(tryRimStock(bitmap, width, bounds, bounds, short)).toBeUndefined();
    expect(
      tryRimStock(bitmap, width, bounds, { ...bounds, x: -1 }, text),
    ).toBeUndefined();
    const field = {
      frame: bounds,
      word: bounds,
      tone: new Uint8Array(bounds.w * bounds.h),
      owner: balloon,
      text,
      em: 20,
    };
    expect(tryRimLetters({ ...field, em: NaN }, 255)).toBeUndefined();
    expect(tryRimLetters({ ...field, text: short }, 255)).toBeUndefined();
    expect(
      tryRimLetters({ ...field, tone: new Uint8Array(91_000) }, 255),
    ).toBeUndefined();
  });
}

export function verifyPaperRepairStages() {
  verifyHatches();
  verifyBalloonInk();
  verifyRepeatingPaper();
  verifyPaperStock();
}
