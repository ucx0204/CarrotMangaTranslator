import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import {
  createIdeogramLetteringGuide,
  ideogramLetteringPrompt,
} from "../src/main/pipeline/ideogramLetteringGuide";
import { extractIdeogramLetteringLayer } from "../src/main/pipeline/ideogramLetteringLayer";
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
