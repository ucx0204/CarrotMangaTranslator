import { expect, it } from "vitest";
import { chromaticReading } from "../src/main/inpainting/jpegDialogueRinging";
import { measureFlatDialoguePaper } from "../src/main/inpainting/flatDialoguePaper";
import {
  tryJpegCast,
  tryShadedStock,
} from "../src/main/runtimeSupport/nativePaperRepair";
import { measureShadedDialogue } from "../src/main/inpainting/shadedDialoguePaper";
import { selectedPaperGradient } from "../src/main/inpainting/qwenPaperGradient";
import { bboxToPixelRect } from "../src/main/inpainting/maskGeometry";
import { shade, quietPair } from "./shadedPaperScene.fixture";
import { compare } from "./nativeRasterCompare.fixture";
import { scene as caption } from "./captionEndScene.fixture";
import {
  tryCaptionEnd,
  tryClippedBalloon,
} from "../src/main/runtimeSupport/nativePaperColumns";
import { clipped, sharedColumn, denseColumn } from "./columnPaperScene.fixture";

function verifyColumns() {
  it("matches closed balloon caps and narrow reading masks without changing owner bytes", () => {
    for (const scene of [clipped, sharedColumn]) {
      const patch = compare(["clippedBalloon"], () => {
        const s = scene();
        const original = Buffer.from(s.bitmap),
          owner = s.owner.data.slice();
        const p = s.run();
        expect(s.bitmap.equals(original)).toBe(true);
        expect(Buffer.from(s.owner.data).equals(owner)).toBe(true);
        return p;
      });
      expect(patch?.data.some(Boolean)).toBe(true);
    }
  });
  it("accepts just the registered middle stop in a dense column on either side of a rim", () => {
    for (const mirror of [true, false]) {
      const patch = compare(["clippedBalloon"], () =>
        denseColumn(mirror).execute(),
      );
      expect(patch?.data.some(Boolean)).toBe(true);
    }
    expect(
      compare(["clippedBalloon"], () =>
        denseColumn(false, "君を探していたんです").execute(),
      ),
    ).toBeUndefined();
    const vetoes: Array<(s: ReturnType<typeof denseColumn>) => void> = [
      (s) => s.draw(s.outer(175), 175, 3, 5, 255, 0),
      (s) => s.draw(118, 64, 12, 226, 234, 0),
      (s) => s.draw(108, 264, 4, 4, 22, 0),
      (s) => s.draw(124, 138, 3, 3, 8, 0),
      (s) => s.owner.data.fill(0),
      (s) => {
        s.bitmap[4 * s.at(149, 124)] = 191;
      },
    ];
    for (const change of vetoes)
      expect(
        compare(["clippedBalloon"], () => {
          const scene = denseColumn();
          change(scene);
          return scene.execute();
        }),
      ).toBeUndefined();
  });
  it("vetoes an unowned cap and a missing outline without returning scratch data", () => {
    expect(
      compare(["clippedBalloon"], () => {
        const s = clipped();
        s.owner.data[s.local(149, 84)] = 0;
        return s.run();
      }),
    ).toBeUndefined();
    expect(
      compare(["clippedBalloon"], () => {
        const s = sharedColumn();
        s.paint(104, 100, 14, 4, 255);
        return s.run();
      }),
    ).toBeUndefined();
    const { owner, word, selection } = clipped();
    const args = {
      o: selection,
      bounds: owner.bounds,
      owner,
      word,
      print: owner,
      em: 21,
    };
    expect(tryClippedBalloon({ ...args, em: NaN })).toBeUndefined();
    expect(
      tryClippedBalloon({ ...args, word: { ...word, w: 0 } }),
    ).toBeUndefined();
    expect(
      tryClippedBalloon({
        ...args,
        owner: { ...owner, data: owner.data.subarray(1) },
      }),
    ).toBeUndefined();
  });
}

function printedInk(sign: number) {
  const width = 100;
  const bitmap = Buffer.alloc(width * 104 * 4, 255);
  const bounds = { x: 6, y: 5, w: 84, h: 88 };
  const word = { x: 14, y: 14, w: 68, h: 71 };
  const n = bounds.w * bounds.h;
  const ink = new Uint8Array(n);
  const pixels = new Uint8Array(n * 3).fill(255);
  const image = (x: number, y: number) => 4 * (y * width + x);
  const at = (x: number, y: number) => (y - bounds.y) * bounds.w + x - bounds.x;
  for (let x = 21; x < 36; x++) {
    for (let y = 40; y < 50; y++) {
      ink[at(x, y)] = 1;
      const v = y === 40 ? 2 : 54;
      bitmap.set(
        [Math.max(0, v - sign * 7), v, Math.max(0, v + sign * 3)],
        image(x, y),
      );
    }
    for (let y = 50; y < 53; y++) bitmap.set([244, 244, 244], image(x, y));
  }
  bitmap.set([255, 254, 251], image(65, 50));
  const sample = {
    bounds,
    pixels,
    ink,
    data: ink.slice(),
    residual: new Uint8Array(n),
  };
  const raw = { bitmap, width, word, sample };
  const measure = () =>
    compare(["jpegCast"], () => {
      const cast = chromaticReading(raw);
      if (!cast) return;
      return [
        cast.read(image(26, 42)),
        cast.read(image(65, 50), true),
        cast.candidate(image(65, 50)),
      ];
    });
  return { raw, measure, image, at };
}

export function verifyPaperStock() {
  it("uses the largest protruding character for terminal dots and keeps the first on area ties", () => {
    const width = 156,
      height = 180;
    const frame = { x: 12, y: 12, w: 123, h: 154 },
      word = { x: 38, y: 24, w: 75, h: 126 };
    for (const bigger of [false, true]) {
      const bitmap = Buffer.alloc(width * height * 4, 255);
      function draw(x: number, y: number, w: number, h: number) {
        for (let v = y; v < y + h; v++)
          bitmap.fill(
            Buffer.from([19, 19, 19, 255]),
            4 * (v * width + x),
            4 * (v * width + x + w),
          );
      }
      draw(34, 31, 14, 14);
      draw(34, 55, 3, 3);
      draw(34, 82, bigger ? 22 : 14, bigger ? 24 : 14);
      draw(78, 82, 12, 19);
      draw(82, 115, 15, 18);
      const p = compare(["flatDialogue"], () =>
        measureFlatDialoguePaper(bitmap, width, frame, word),
      );
      expect(p?.data[(55 - frame.y) * frame.w + 34 - frame.x]).toBe(
        bigger ? 0 : 1,
      );
    }
  });
  verifyColumns();
  it("adds only clipped caption pixels supported by two previous cells and a protected stencil", () => {
    for (const direction of ["horizontal", "vertical"] as const) {
      const result = compare(["captionEnd"], () => {
        const s = caption(direction, direction === "vertical" ? 132 : 171);
        s.allowed.data[s.pos(5, 18)] = 0;
        s.run();
        const first = s.result();
        s.run();
        const final = s.result();
        return {
          first,
          final,
          stem: first[s.pos(3, 21)],
          curve: first[s.pos(22, 23)],
          protected: first[s.pos(5, 18)],
        };
      });
      expect(result.stem).toBe(1);
      expect(result.curve).toBe(1);
      expect(result.protected).toBe(0);
    }
  });
  it("rejects unregistered, unowned or unsupported cells and pixel grids", () => {
    const vetoes: Array<(s: ReturnType<typeof caption>) => void> = [
      (s) => s.mask.data.fill(0),
      (s) => s.mask.data.fill(0, 0, s.pos(0, -31)),
      (s) => {
        s.allowed.data[s.pos(4, 21)] = 0;
      },
      (s) => s.line(3, 0, 2, 24, 8, 17, 125),
      (s) => {
        s.bitmap[s.sample(0, 1) + 3] = 220;
      },
      (s) => s.paint(121, 180, 45, 37, 155),
    ];
    for (const change of vetoes) {
      const same = compare(["captionEnd"], () => {
        const s = caption();
        change(s);
        s.run();
        return s.plan.compositeMask === s.composite;
      });
      expect(same).toBe(true);
    }
    const { bitmap, o, mask, allowed, composite } = caption();
    const truncated = { ...mask, data: mask.data.subarray(1) };
    expect(
      tryCaptionEnd(
        bitmap,
        o.width,
        mask.bounds,
        truncated,
        allowed,
        composite,
        24,
        106,
      ),
    ).toBeUndefined();
    expect(
      tryCaptionEnd(
        bitmap,
        o.width,
        mask.bounds,
        mask,
        allowed,
        composite,
        24,
        NaN,
      ),
    ).toBeUndefined();
  });
  it("retains both directions of a shaded ramp and the native phase of a joined screen", () => {
    for (const scene of [
      () => shade(),
      () => shade(true, true),
      () => quietPair(194, 4),
    ]) {
      const result = compare(["shadedStock"], () => {
        const { o, b, word, frame } = scene();
        return selectedPaperGradient(o, b, word, frame, bboxToPixelRect);
      });
      expect(result?.data.some(Boolean)).toBe(true);
    }
  });

  it("uses the same fit and residual bytes before the lettering gate, including vetoes", () => {
    for (const scene of [
      () => shade(false, true),
      () => shade(true, false),
      () => quietPair(194, 4),
      () => quietPair(194, 19),
      () => quietPair(244, 0),
    ]) {
      compare(["shadedStock"], () => {
        const { o, b, word, frame } = scene();
        let fit: { pixels: Uint8Array; residual: Uint8Array } | undefined;
        measureShadedDialogue(o, b, word, frame, (_, evidence) => {
          fit = evidence;
          return undefined;
        });
        return fit;
      });
    }
    const bounds = { x: 12, y: 13, w: 80, h: 85 };
    const owner = { bounds, data: new Uint8Array(bounds.w * bounds.h).fill(1) };
    const gray = owner.data.map(() => 155);
    expect(tryShadedStock(bounds, gray, owner, owner, false)).toBeNull();
    expect(
      tryShadedStock(bounds, gray, owner, owner, false, gray.subarray(1)),
    ).toBeUndefined();
    expect(
      tryShadedStock({ ...bounds, w: 0 }, gray, owner, owner, true),
    ).toBeUndefined();
  });
  it("recognizes both signs of a recoverable JPEG cast, clipped whites and clipped blacks", () => {
    for (const sign of [-1, 1]) {
      const { raw, measure, at, image } = printedInk(sign);
      expect(measure()?.[0]).toBe(54);
      raw.sample.pixels[3 * at(24, 40) + 1] = 251;
      expect(measure()).toBeUndefined();
      raw.sample.pixels.fill(255);
      raw.bitmap[image(40, 35) + 3] = 254;
      expect(measure()).toBeUndefined();
      raw.bitmap.set([250, 255, 154, 255], image(40, 35));
      expect(measure()).toBeUndefined();
      expect(tryJpegCast(raw, new Uint8Array(1089))).toBeUndefined();
    }
    const neutral = printedInk(0);
    expect(neutral.measure()).toBeUndefined();
  });
}
