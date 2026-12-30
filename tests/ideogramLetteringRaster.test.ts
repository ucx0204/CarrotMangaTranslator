import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import {
  createIdeogramLetteringGuide,
  ideogramLetteringPrompt,
} from "../src/main/pipeline/ideogramLetteringGuide";
import { extractIdeogramLetteringLayer } from "../src/main/pipeline/ideogramLetteringLayer";
import {
  bounds,
  grow,
  percentile,
} from "../src/main/pipeline/ideogramLetteringPixels";
import { sampleLetteringEdges } from "../src/main/pipeline/ideogramLetteringEdges";
import { labelSoundInk } from "../src/main/pipeline/ideogramLetteringSoundCoverage";
import { suspectHollowLettering } from "../src/main/pipeline/ideogramLetteringStroke";

const white = [255, 255, 255, 255],
  black = [5, 5, 5, 255],
  green = [0, 255, 0, 255];
const standard = { invert: false, chroma: false };

function sample(background: number[], stroke?: number[]) {
  const image = new PNG({ width: 96, height: 96 });
  image.data.fill(Buffer.from(background));
  if (stroke)
    for (let i = 24; i < 72; i++)
      for (let j = 20; j < 76; j++) {
        if (i > 31 && i < 64 && j > 27 && j < 68) continue;
        image.data.set(stroke, 4 * (i * image.width + j));
      }
  return image;
}

function rgba(image: PNG | undefined, x: number, y: number) {
  if (!image) throw new Error("No visible lettering in the result");
  const i = (y * image.width + x) * 4;
  return Array.from(image.data.subarray(i, i + 4));
}

describe("Ideogram Korean lettering", () => {
  it("grows clipped strokes by the exact local alpha maximum including faint pixels", () => {
    for (const [w, h] of [
      [1, 1],
      [1, 13],
      [17, 1],
      [9, 11],
      [16, 17],
    ]) {
      const bytes = new Uint8Array(w * h + 4).fill(255);
      const mask = bytes.subarray(2, -2);
      const stroke = [
        0, 0, 1, 214, 214, 18, 17, 16, 7, 6, 5, 4, 3, 2, 1, 0, 255, 0,
      ];
      for (let i = 0; i < mask.length; i++) mask[i] = stroke[i % stroke.length];
      const original = bytes.slice();
      for (const radius of [0, 1, 2, 7, 19]) {
        const expected = mask.map((_, i) => {
          let maximum = 0;
          for (let j = 0; j < mask.length; j++) {
            const dx = Math.abs((i % w) - (j % w));
            const dy = Math.abs(Math.floor(i / w) - Math.floor(j / w));
            if (dx <= radius && dy <= radius)
              maximum = Math.max(maximum, mask[j]);
          }
          return maximum;
        });
        expect(grow(mask, w, h, radius)).toEqual(expected);
      }
      expect(bytes).toEqual(original);
    }
  });

  it("rejects an empty expanded mask and retains fringe pixels only above the requested threshold", () => {
    const mask = new Uint8Array(8);
    mask[7] = 90;
    const grown = grow(mask, 4, 2, 1);
    expect(() => bounds(grown, 4, 2)).toThrow("Empty lettering");
    expect(bounds(grown, 4, 2, 89)).toEqual({ x: 2, y: 0, w: 2, h: 2 });
  });

  it("keeps edge samples and the exact centered matte limits on both axes", () => {
    const image = new PNG({ width: 200, height: 200 });
    function edges(margin: number, dx = 0, dy = 0) {
      image.data.fill(255);
      image.data[2] = 250;
      for (let y = margin; y < 200 - margin; y++)
        for (let x = margin; x < 200 - margin; x++) {
          if ((x - margin) % 21 < 8 || x >= 200 - margin - 8)
            image.data.set([28, 53, 73, 255], ((y + dy) * 200 + x + dx) * 4);
        }
      return sampleLetteringEdges(image, false, false, true);
    }
    const full = { x: 0, y: 0, w: 200, h: 200 };
    const centered = edges(12);
    expect(centered?.frame).toEqual({ x: 12, y: 12, w: 176, h: 176 });
    expect(centered?.samples[0]).toMatchObject({
      x: 25,
      y: 13,
      color: 0xffffff,
      flank: 0x1c3549,
    });
    expect(edges(12, 0, 2)?.frame).toEqual({ x: 12, y: 14, w: 176, h: 176 });
    expect(edges(12, 3)?.frame).toEqual(full);
    expect(edges(12, 0, 3)?.frame).toEqual(full);
    expect(edges(15)?.frame).toEqual(full);
    expect(edges(9)?.frame).toEqual(full);
    image.data.fill(255);
    expect(sampleLetteringEdges(image, false, false, true)).toBeUndefined();
  });

  it("retains the top tone when a cumulative histogram rank rounds past its endpoint", () => {
    const tones = new Uint32Array(256);
    tones[17] = 4;
    tones[255] = 1;
    expect(percentile(tones, 0.8)).toBe(17);
    expect(percentile(tones, 0.8 + Number.EPSILON)).toBe(255);
    expect(percentile(tones, 1 + Number.EPSILON)).toBe(255);
  });

  it("sees thin subtitle margins on odd rows without accepting a dense field of edges", () => {
    const strip = new PNG({ width: 256, height: 32 });
    strip.data.fill(255);
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 256; x++) {
        const print = y > 3 && y < 28 && x > 3 && x < 252 && x % 16 < 8;
        if (y === 1 || y === 31 || print)
          strip.data.fill(0, (y * 256 + x) * 4, (y * 256 + x) * 4 + 3);
      }
    }
    expect(sampleLetteringEdges(strip)).toBeUndefined();
    const subtitle = sampleLetteringEdges(strip, undefined, true);
    expect(subtitle?.resampled).toBe(true);
    expect(subtitle?.noise).toBe(255);
    expect(subtitle?.samples).toHaveLength(712);

    function screen(height: number) {
      const image = new PNG({ width: 384, height });
      image.data.fill(255);
      for (let i = 0; i < 384 * height; i++)
        if (i % 16 < 8) image.data.fill(0, i * 4, i * 4 + 3);
      return sampleLetteringEdges(image);
    }
    expect(screen(80)?.samples).toHaveLength(3588);
    expect(screen(384)).toBeUndefined();
  });

  it("labels enclosed strokes and counters in row order without merging diagonal contacts", () => {
    const mask = new Uint8Array(40).fill(127);
    const expected = new Uint32Array(mask.length);
    for (const i of [0, 1, 10, 11, 14, 20, 21, 29]) mask[i] = 128;
    expected[10] = expected[11] = 1;
    expected[20] = expected[21] = expected[29] = 2;
    const outside = mask.map((a) => 255 - a),
      before = mask.slice();
    const scratch = new Uint32Array(mask.length);
    const labels = labelSoundInk(mask, 8, true, 2, scratch);
    expect(labels).toEqual({ ids: expected, areas: [0, 2, 3] });
    expect(labelSoundInk(outside, 8, false, 2, scratch)).toEqual(labels);
    expect(mask).toEqual(before);
  });

  it("flags newly hollow strokes but preserves deliberate outlines, transparent styling and color", () => {
    const solid = sample(white);
    const outlined = sample(white);
    for (let x = 10; x < 86; x++) {
      for (let y = 8; y < 88; y++) {
        const row = (y - 8) % 16;
        if (row > 10) continue;
        const i = (y * solid.width + x) * 4;
        solid.data.set(black, i);
        if (row < 2 || row > 8 || x < 12 || x >= 84)
          outlined.data.set(black, i);
      }
    }
    const { stats } = createIdeogramLetteringGuide(
      solid,
      sample([0, 0, 0, 0], black),
      false,
    );
    expect(suspectHollowLettering({}, stats, solid, solid, outlined)).toBe(
      true,
    );
    expect(suspectHollowLettering({}, stats, solid, solid, solid)).toBe(false);
    expect(suspectHollowLettering({}, stats, outlined, solid, outlined)).toBe(
      false,
    );
    expect(suspectHollowLettering({}, stats, solid, outlined, outlined)).toBe(
      false,
    );
    expect(
      suspectHollowLettering(
        { outlineWidthPx: 2 },
        stats,
        solid,
        solid,
        outlined,
      ),
    ).toBe(false);
    expect(
      suspectHollowLettering(
        { textOpacity: 0.3 },
        stats,
        solid,
        solid,
        outlined,
      ),
    ).toBe(false);
    const colored = { ...stats, chroma: true };
    expect(suspectHollowLettering({}, colored, solid, solid, outlined)).toBe(
      false,
    );
  });

  it("preserves foreground colors and transparent counters without modifying the source", () => {
    const red = [205, 50, 20, 255];
    const original = sample(white, red);
    const before = Buffer.from(original.data);
    const template = sample([0, 0, 0, 0], black);
    const result = createIdeogramLetteringGuide(original, template, true);
    expect(original.data.equals(before)).toBe(true);
    expect(result.stats.ink[0]).toEqual(red.slice(0, 3));
    expect(rgba(result.layer, 48, 48)).toEqual([0, 0, 0, 0]);
    expect(rgba(result.layer, 23, 48)).toEqual(red);
    expect(rgba(result.guide, 48, 48)).toEqual(white);
  });

  it("restores white ink in the inverted result and leaves the paper transparent", () => {
    const { layer } = extractIdeogramLetteringLayer(sample(white, black), {
      invert: true,
      chroma: false,
    });
    expect(rgba(layer, 22, 48)).toEqual([250, 250, 250, 255]);
    expect(rgba(layer, 48, 48)).toEqual([0, 0, 0, 0]);
  });

  it("separates white ink from the green matte and removes isolated chroma noise", () => {
    const raw = sample(green, white);
    raw.data.set([0, 195, 0, 255], (raw.width * 3 + 6) * 4);
    raw.data.set([140, 255, 140, 255], (raw.width * 48 + 19) * 4);
    const { layer } = extractIdeogramLetteringLayer(raw, {
      invert: false,
      chroma: true,
    });
    expect(rgba(layer, 6, 3)).toEqual([0, 0, 0, 0]);
    expect(rgba(layer, 19, 48)).toEqual([255, 255, 255, 140]);
    expect(rgba(layer, 20, 48)).toEqual(white);
    expect(rgba(layer, 48, 48)).toEqual([0, 0, 0, 0]);
  });

  it("rejects a changed matte, blank candidate or clipped stroke", () => {
    expect(
      extractIdeogramLetteringLayer(sample(green, black), standard),
    ).toEqual({ issue: "matte" });
    expect(extractIdeogramLetteringLayer(sample(white), standard)).toEqual({
      issue: "coverage",
    });
    const raw = sample(white, black);
    raw.data.set(black, raw.width * 4 * 42);
    expect(extractIdeogramLetteringLayer(raw, standard)).toEqual({
      issue: "edge",
    });
    expect(() =>
      createIdeogramLetteringGuide(raw, sample([0, 0, 0, 0]), true),
    ).toThrow();
  });

  it("retains the exact wording, references, and ordered sections for an edit", () => {
    const { stats } = createIdeogramLetteringGuide(
      sample(white, black),
      sample([0, 0, 0, 0], black),
      false,
    );
    const text = "간다…\n쓱!";
    const { instruction_caption: caption } = ideogramLetteringPrompt(
      text,
      false,
      stats,
    );
    expect(Object.keys(caption)).toEqual([
      "high_level_instruction",
      "content_change_instructions",
      "content_that_stay_the_same",
      "style_change_instructions",
      "style_that_stay_the_same",
    ]);
    expect(caption.content_that_stay_the_same[0]).toMatchObject({
      type: "text_reference:text_same",
    });
    expect(caption.content_that_stay_the_same[0].desc).toContain(
      '"' + text + '"',
    );
    expect(caption.style_change_instructions[0].desc).toContain("image 2");
    const vertical = ideogramLetteringPrompt("쿵!", true, stats);
    expect(
      vertical.instruction_caption.content_that_stay_the_same[0].desc,
    ).toContain("vertical");
  });
});
