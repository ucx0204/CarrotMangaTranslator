import {
  printLetteringFinish,
  type LetteringMaterial,
} from "../src/main/pipeline/ideogramLetteringFinish";
import { letteringColorField } from "../src/main/pipeline/ideogramLetteringColors";
import {
  strokeDrawing,
  strengthenEdges,
} from "../src/main/pipeline/ideogramLetteringSoundContour";
import { printWidths } from "../src/main/pipeline/ideogramLetteringSoundInk";
import { letteringDistances } from "../src/main/pipeline/ideogramLetteringEffects";
import { sampleLetteringEdges } from "../src/main/pipeline/ideogramLetteringEdges";
import {
  alignSoundPrint,
  printedDetail,
  soundTopology,
  completeStrokes,
} from "../src/main/pipeline/ideogramLetteringSoundCoverage";
import { joinedLetteringStrokes } from "../src/main/pipeline/ideogramLetteringJoin";
import { PNG } from "pngjs";
import { it, expect } from "vitest";
import { compare, width, height, n, ink } from "./nativeRasterCompare.fixture";
import { estimateLetteringStyle } from "../src/main/pipeline/ideogramLetteringStyle";
import {
  alpha,
  border,
  bounds,
} from "../src/main/pipeline/ideogramLetteringPixels";
import { extractIdeogramLetteringLayer } from "../src/main/pipeline/ideogramLetteringLayer";
import { mismatchedLettering } from "../src/main/pipeline/ideogramLetteringCoverage";
import {
  rejectSoundLayer,
  labelSoundInk,
} from "../src/main/pipeline/ideogramLetteringSoundCoverage";
import { suspectHollowLettering } from "../src/main/pipeline/ideogramLetteringStroke";

function sample(paper: number[], color: number[]) {
  const image = new PNG({ width, height });
  for (let i = 0; i < n; i++) {
    image.data.set(ink[i] ? color : paper, 4 * i);
    image.data[4 * i + 3] = 255;
  }
  return image;
}
const white = [255, 255, 255],
  dark = [17, 17, 17];
export function verifyLetteringStages() {
  it("retains style, grid alignment and original ink with distinct ground and border colors", () => {
    for (const [paper, color] of [
      [white, dark],
      [dark, white],
      [
        [174, 175, 184],
        [202, 74, 18],
      ],
      [white, white],
    ]) {
      const image = sample(paper, color);
      const halo = compare(
        ["letterStyle", "letterBorder", "letterBounds", "letterAlpha"],
        () => {
          const a = alpha(image);
          return {
            a,
            box: bounds(a, width, height),
            rim: border(image),
            style: estimateLetteringStyle(image),
          };
        },
      );
      expect(halo.rim.paper).toEqual(paper);
    }
  });
  it.each([false, true])(
    "compares green and white cutouts including weak fringe pixels, chroma %s",
    (chroma) => {
      const guide = sample(chroma ? [0, 255, 0] : white, dark);
      const draw = sample(chroma ? [0, 255, 0] : white, dark);
      draw.data.set(
        chroma ? [14, 204, 18, 255] : [179, 184, 180, 255],
        4 * (width * 40 + 35),
      );
      const read = () =>
        compare(["letterMatte", "separateLetters"], () => {
          const v = extractIdeogramLetteringLayer(
            draw,
            { chroma, invert: false },
            guide,
          );
          return { issue: v.issue, mismatch: v.mismatch, bytes: v.layer?.data };
        });
      expect(read().bytes).toBeDefined();
      draw.data.set([0, 0, 0, 255], 4 * 12);
      expect(read().issue).toBe("edge");
    },
  );
  it("preserves counters, long missing strokes and isolated marks, even on inverted ink", () => {
    const guide = sample(white, dark),
      layer = sample(white, dark);
    for (let i = 0; i < n; i++)
      layer.data[i * 4 + 3] = ink[i] && i % width > 49 ? 186 : 0;
    const style = estimateLetteringStyle(guide).stats;
    const mask = alpha(layer);
    for (const inside of [true, false]) {
      compare(["letterCoverage", "soundLabels", "letterHoles"], () => ({
        labels: labelSoundInk(mask, width, inside, 3.5, new Uint32Array(n)),
        letter: mismatchedLettering(
          guide,
          layer,
          false,
          new Uint8Array(n),
          inside,
        ),
        sound: rejectSoundLayer(guide, { layer }, false, false),
        hollow: suspectHollowLettering({}, style, guide, guide, guide),
      }));
    }
  });

  it("checks whether a generated crossbar joins two separate strokes", () => {
    const src = new PNG({ width: 230, height: 225 }),
      mask = new PNG({ width: 230, height: 225 });
    src.data.fill(255);
    const line = (
      l: number,
      t: number,
      r: number,
      b: number,
      extra = false,
    ) => {
      for (let y = t; y < b; y++)
        for (let x = l; x < r; x++) {
          const k = 4 * (y * 230 + x);
          if (!extra) src.data.fill(0, k, k + 3);
          mask.data[k + 3] = 255;
        }
    };
    line(42, 36, 54, 126);
    line(72, 42, 84, 132);
    line(143, 40, 162, 98);
    line(92, 162, 187, 174);
    const check = () =>
      compare(["joinedLetters"], () =>
        joinedLetteringStrokes(src, mask, new Uint8Array(230 * 225), 4),
      );
    expect(check()).toBe(false);
    line(18, 60, 84, 99, true);
    expect(check()).toBe(true);
  });
  it.each([1, 2, 3])(
    "corrects orientation %i while retaining all channel bytes",
    (mode) => {
      const a = sample(white, white),
        b = sample(white, white);
      for (let i = 0; i < n; i++) {
        const x = i % width,
          y = Math.floor(i / width);
        const j =
          (mode & 2 ? height - y - 1 : y) * width +
          (mode & 1 ? width - x - 1 : x);
        if (x > 21 && x < 43 && y >= 11 && y < 45)
          a.data.fill(48, 4 * i, 4 * i + 3);
        a.data[4 * i + 3] = i % 256;
        b.data.set(a.data.subarray(4 * i, 4 * i + 4), 4 * j);
      }
      const { out } = compare(
        ["soundOrientation", "soundReflect", "printDetail"],
        () => ({
          out: alignSoundPrint(a, b).data,
          detail: printedDetail(a, b),
        }),
      );
      expect(out.equals(a.data)).toBe(true);
    },
  );

  it("records opposed edges in scan order with the same hue and confidence on a cropped original", () => {
    const w = 268,
      h = 248;
    const src = new PNG({ width: w, height: h });
    src.data.fill(248);
    for (let y = 14; y < h - 14; y++)
      for (let x = 15; x < w - 15; x++) {
        const tone =
          x % 30 < 10 && y % 36 < 26 ? [228, 56, 98] : [182, 196, 182];
        src.data.set(tone, 4 * (y * w + x));
      }
    const sample = (cleared: boolean, vertical?: boolean) =>
      compare(["letterEdges"], () =>
        sampleLetteringEdges(src, vertical, true, cleared),
      );
    expect(sample(true)?.samples.length).toBeGreaterThan(256);
    expect(sample(true, false)?.frame).toEqual({
      x: 15,
      y: 14,
      w: 238,
      h: 220,
    });
    sample(false, true);
    src.data.fill(239);
    expect(sample(false)).toBeUndefined();
  });
  it("preserves counters and stem registration, including rejection, reduced sizes and a second pass", () => {
    const mask = ink.map((v) => v * 255);
    const trial = (shift: number, scale: number) => {
      const a = sample(white, dark),
        b = sample(white, dark);
      for (let i = 0; i < n; i++) {
        a.data[4 * i + 3] = mask[i];
        b.data[4 * i + 1] = ink[i - shift] ? 15 : 255;
      }
      const { base, fit, press, loss } = strokeDrawing(a);
      const match = fit(b);
      const lossAtScale = loss("쿵…?!", scale);
      const d = letteringDistances(mask, width),
        outline = mask.slice();
      strengthenEdges(outline, width, d, 2.1, 2);
      const q = printWidths(outline, width);
      press(3.5, scale, true);
      return {
        base,
        lossAtScale,
        qs: [q(0.1), q(0.92)],
        outline,
        image: a.data,
        fit: match && { ...match, layer: match.layer.data },
      };
    };
    for (const [shift, scale] of [
      [0, 1],
      [2, 0.82],
      [13, 0.37],
      [width * 14, 0.42],
      [n, 0.19],
    ]) {
      const run = compare(
        [
          "strokeWidths",
          "strokeFit",
          "strokeCounts",
          "strokePress",
          "strokeStrengthen",
          "strokeWidthBins",
          ...(shift === 0 ? ["setLetterAlpha" as const] : []),
        ],
        () => trial(shift, scale),
      );
      if (!shift) expect(run.fit?.strength).toBe(1);
      if (shift === n) expect(run.fit).toBeUndefined();
    }
  });

  it("keeps the full colour field and both flanks of a multicolour title", () => {
    const samples = Array.from({ length: 236 }, (_, i) => ({
      x: (i % 41) * 4 + 5.1,
      y: Math.floor(i / 41) * 9 + 11.5,
      weight: (i % 10) / 10 + 0.24,
      color: i % 2 ? 0xd1a4ff : 0x9367ab,
      flank: i % 3 ? 0xffffff : 0x556677,
      opposite: i % 4 ? 0x113355 : 0x091abb,
    }));
    for (const h of [1, 55, 214]) {
      const f = compare(["inkField"], () =>
        letteringColorField(samples, { x: 7, y: 13, w: 181, h }),
      );
      expect(f.values.length).toBe(6 * (f.nx + 1) * (f.ny + 1));
    }
  });

  it("matches lettering relief and grain in cropped coordinates with an independent mask", () => {
    const rect = { x: 3, y: 4, w: width - 17, h: height - 9 };
    const mask = ink.map((v) => v * 255);
    for (const mapped of [false, true]) {
      const paint: LetteringMaterial = {
        colors: {
          values: new Uint8Array(24),
          nx: 1,
          ny: 1,
          split: undefined,
          rows: undefined,
        },
        effects: { rim: 3, blur: 1, soft: true, white: false },
        finish: {
          geometry: true,
          wire: {
            radius: 4.2,
            dx: 0.8,
            dy: -0.6,
            directional: !mapped,
            light: [245, 223, 218],
            shadow: [82, 48, 14],
            accent: 0.83,
          },
          grainAngle: mapped,
          line: 0.78,
          width: 9.2,
          scale: 0.82,
          fill: 15.32,
          rim: 12.22,
          body: [118, 38, 181],
          outer: [32, 27, 111],
          mean: 178,
          ...(mapped
            ? {
                base: [5, 17, 46] as [number, number, number],
                luma: Uint32Array.from({ length: 256 }, (_, i) => (i % 27) + 1),
              }
            : {}),
        },
      };
      const original = Buffer.from(
        Array.from(
          { length: rect.w * rect.h * 4 },
          (_, i) => (i * 13 + 51) % 256,
        ),
      );
      const output = compare(["printFinish"], () => {
        const layer = new PNG({ width: rect.w, height: rect.h });
        layer.data.set(original);
        const d = letteringDistances(mask, width);
        printLetteringFinish(layer, mask, width, rect, paint, d);
        return { rgba: layer.data, d };
      });
      expect(output.rgba.equals(original)).toBe(false);
      expect(
        output.rgba.every((value, i) => i % 4 !== 3 || value === original[i]),
      ).toBe(true);
    }
  });

  it("distinguishes a detailed print from white paper and rejects an empty layer", () => {
    const src = sample(white, dark);
    const blank = sample(white, white);
    expect(
      compare(["printDetail"], () => [
        printedDetail(src, src),
        printedDetail(src, blank),
      ]),
    ).toEqual([true, false]);
    compare(["letterBounds"], () => {
      expect(() => bounds(new Uint8Array(n), width, height)).toThrow(
        "Empty lettering",
      );
    });
  });
  it("rejects a split or a join even if there are still two strokes", () => {
    const rows = Uint8Array.from({ length: n }, (_, i) => {
      const x = i % width,
        y = Math.floor(i / width);
      return (
        255 *
        Number(
          x >= 16 && x < 110 && ((y >= 25 && y < 35) || (y >= 80 && y < 90)),
        )
      );
    });
    const split = rows.map((v, i) =>
      i / width < 35 && (i % width < 56 || i % width > 65) ? v : 0,
    );
    expect(
      compare(["soundLabels"], () => [
        soundTopology(rows, width, 4)(split),
        soundTopology(split, width, 4)(rows),
        completeStrokes(rows, new Uint8Array(n), width, 4),
      ]),
    ).toEqual([false, false, undefined]);
  });
}
