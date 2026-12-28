import { describe, expect, it } from "vitest";
import { refineSourceFontFaceWithBody } from "../src/main/pipeline/sourceFontSizeBodyEvidence";
import { estimateSourceFontFace } from "../src/main/pipeline/sourceFontSizeGeometry";
import { measureComponentAffinity } from "../src/main/pipeline/sourceFontSizeComponentAffinity";
import { measureMajorAxisPitch } from "../src/main/pipeline/sourceFontSizeMajorPitch";
import { measureLineFaces } from "../src/main/pipeline/sourceFontSizeProjection";
import {
  projectionInkSpan,
  quantile,
} from "../src/main/pipeline/sourceFontSizeMath";
import type { SourceFontCoreMask } from "../src/main/pipeline/sourceFontSizeRaster";

describe("source font-size projection geometry", () => {
  it("preserves sorted ranks across sparse strokes, integer cutoffs and offset bands", () => {
    for (const origin of [0, 17, 203]) {
      for (const counts of [
        [1],
        [1, 0, 17, 0, 1],
        [1, 0, 199, 0, 1],
        [4, 2, 998, 0, 1],
      ]) {
        const positions = counts.flatMap((count, index) =>
          Array<number>(count).fill(origin + index),
        );
        const expected =
          quantile(positions, 0.995) - quantile(positions, 0.005) + 1;
        expect(projectionInkSpan(counts, positions.length, origin)).toBe(
          expected,
        );
        expect(
          projectionInkSpan(Uint32Array.from(counts), positions.length, origin),
        ).toBe(expected);
      }
    }
    expect(quantile([], 0.5)).toBe(0);
    expect(
      measureLineFaces(
        createCore(12, 12, (set) => set(4, 7), 1),
        "horizontal",
        1,
      ),
    ).toEqual([]);
  });

  it.each(["vertical", "horizontal"] as const)(
    "preserves fractional ink ranks in offset %s lines and their component clusters",
    (direction) => {
      const vertical = direction === "vertical";
      const core = createCore(
        vertical ? 42 : 25,
        vertical ? 25 : 42,
        (set) => {
          const dot = (x: number, y: number) =>
            vertical ? set(x, y) : set(y, x);
          for (const start of [3, 26]) {
            fillRect(dot, start, 2, 10, 6);
            fillRect(dot, start, 12, 10, 6);
            dot(start - 1, 2);
            dot(start + 10, 12);
          }
        },
        4,
      );
      const before = core.mask.slice();
      // Each line has 122 ink pixels. Its two isolated bearings make the
      // interpolated component span wider than the 85% dense line span.
      expect(measureLineFaces(core, direction, 2)).toEqual([
        9 / 0.85,
        9 / 0.85,
      ]);
      expect(measureComponentAffinity(core, direction, 2)).toEqual({
        componentCount: 4,
        confidence: 0.7563303269351934,
        lineCount: 2,
        primaryFace: 10.789999999999996,
        primaryMassShare: 1,
      });
      expect(core.mask).toEqual(before);
    },
  );

  it("nudges a narrow projection toward independently agreeing repeated glyph bodies", () => {
    const core = createCore(
      30,
      110,
      (set) => {
        for (let i = 0; i < 4; i++) fillRect(set, 4, 2 + i * 26, 20, 20);
      },
      4,
    );
    const estimate = {
      facePx: 17,
      confidence: 0.9,
      method: "raster-core-v1" as const,
    };
    const refined = refineSourceFontFaceWithBody(core, "vertical", 4, estimate);
    expect(refined.facePx).toBeGreaterThan(18);
    expect(refined.facePx).toBeLessThan(20);
    expect(refined.confidence).toBeLessThanOrEqual(estimate.confidence);
    const normal = { ...estimate, facePx: 20 };
    expect(refineSourceFontFaceWithBody(core, "vertical", 4, normal)).toBe(
      normal,
    );
  });

  it("preserves projection when the repeated body axes disagree or evidence is empty", () => {
    const narrow = createCore(
      30,
      110,
      (set) => {
        for (let i = 0; i < 4; i++) fillRect(set, 4, 2 + i * 26, 8, 20);
      },
      4,
    );
    const estimate = {
      facePx: 12,
      confidence: 0.9,
      method: "raster-core-v1" as const,
    };
    expect(refineSourceFontFaceWithBody(narrow, "vertical", 4, estimate)).toBe(
      estimate,
    );
    expect(
      refineSourceFontFaceWithBody(
        createCore(30, 110, () => undefined, 0),
        "vertical",
        4,
        estimate,
      ),
    ).toBe(estimate);
  });

  it("rejects impossible glyph counts and an empty foreground mask", () => {
    const regularCore = createCore(
      46,
      168,
      (set) => fillRect(set, 13, 4, 20, 18),
      1,
    );
    const emptyCore = createCore(46, 168, () => undefined, 0);

    expect(estimateSourceFontFace(regularCore, "vertical", 1)).toBeNull();
    expect(estimateSourceFontFace(regularCore, "vertical", 161)).toBeNull();
    expect(estimateSourceFontFace(emptyCore, "vertical", 7)).toBeNull();
  });

  it("recovers three vertical columns despite a joined run and tiny edge fragment", () => {
    const core = createCore(
      105,
      189,
      (set) => {
        for (const left of [5, 35, 65]) {
          for (let glyph = 0; glyph < 5; glyph += 1) {
            fillRect(set, left, 5 + glyph * 36, 20, 24);
          }
        }
        // A thin bridge makes the second and third columns one binary run.
        fillRect(set, 55, 92, 10, 1);
        // Four low-mass pixels look like a separate fourth line to a binary run
        // detector, matching the real Hayai merged-region failure shape.
        fillRect(set, 101, 184, 4, 1);
      },
      15,
    );

    const estimate = estimateSourceFontFace(core, "vertical", 15);

    expect(estimate).not.toBeNull();
    expect(estimate?.facePx).toBeGreaterThan(19);
    expect(estimate?.facePx).toBeLessThan(25);
  });

  it("trims sparse side satellites without turning them into the font face", () => {
    const core = createCore(
      119,
      193,
      (set) => {
        for (const left of [10, 48, 86]) {
          for (let glyph = 0; glyph < 5; glyph += 1) {
            fillRect(set, left, 5 + glyph * 37, 20, 25);
          }
        }
        // Ruby-like satellites and crop residue broaden two bands but contain
        // much less projection mass than the repeated main glyph column.
        for (let glyph = 0; glyph < 3; glyph += 1) {
          fillRect(set, 3, 12 + glyph * 55, 5, 8);
          fillRect(set, 108, 20 + glyph * 54, 5, 8);
        }
      },
      15,
    );

    const estimate = estimateSourceFontFace(core, "vertical", 15);

    expect(estimate).not.toBeNull();
    expect(estimate?.facePx).toBeGreaterThan(19);
    expect(estimate?.facePx).toBeLessThan(27);
  });

  it("keeps a single body column measurable in a very narrow tall crop", () => {
    const core = createCore(
      46,
      168,
      (set) => {
        for (let glyph = 0; glyph < 7; glyph += 1) {
          fillRect(set, 13, 4 + glyph * 23, 20, 18);
        }
      },
      7,
    );

    const estimate = estimateSourceFontFace(core, "vertical", 7);

    expect(estimate).not.toBeNull();
    expect(estimate?.facePx).toBeGreaterThan(18);
    expect(estimate?.facePx).toBeLessThan(23);
  });

  it("records ruby as a secondary component scale instead of mixing it into body", () => {
    const core = createCore(
      119,
      193,
      (set) => {
        for (const left of [10, 48, 86]) {
          for (let glyph = 0; glyph < 5; glyph += 1) {
            fillRect(set, left, 5 + glyph * 37, 20, 25);
          }
        }
        for (let glyph = 0; glyph < 3; glyph += 1) {
          fillRect(set, 3, 12 + glyph * 55, 5, 8);
          fillRect(set, 108, 20 + glyph * 54, 5, 8);
        }
      },
      21,
    );

    const measurement = measureComponentAffinity(core, "vertical", 3);

    expect(measurement).not.toBeNull();
    expect(measurement?.primaryFace).toBeGreaterThan(19);
    expect(measurement?.primaryFace).toBeLessThan(22);
    expect(measurement?.secondaryFace).toBeGreaterThanOrEqual(5);
    expect(measurement?.secondaryFace).toBeLessThan(9);
  });

  it("blends a compatible component-affinity face into projection", () => {
    const core = createCore(
      105,
      189,
      (set) => {
        for (const left of [5, 35, 65]) {
          for (let glyph = 0; glyph < 5; glyph += 1) {
            fillRect(set, left, 5 + glyph * 36, 20, 24);
          }
        }
      },
      15,
    );

    const projection = estimateSourceFontFace(core, "vertical", 15);
    const componentBlend = estimateSourceFontFace(core, "vertical", 15, {
      componentAffinity: true,
    });

    expect(componentBlend).not.toBeNull();
    expect(componentBlend?.facePx).toBeGreaterThan(19);
    expect(componentBlend?.facePx).toBeLessThan(25);
    expect(componentBlend?.confidence).toBeGreaterThanOrEqual(
      projection?.confidence ?? 0,
    );
  });

  it("measures visible face from repeated writing-axis glyph runs", () => {
    const core = createCore(
      73,
      225,
      (set) => {
        for (let glyph = 0; glyph < 8; glyph += 1) {
          fillRect(set, 26, 14 + glyph * 25, 20, 20);
        }
      },
      8,
    );

    const measurement = measureMajorAxisPitch(core, "vertical", 8, 1);

    expect(measurement).not.toBeNull();
    expect(measurement?.face).toBeGreaterThan(19);
    expect(measurement?.face).toBeLessThan(21);
  });

  it.each(["horizontal", "vertical"] as const)(
    "measures dense %s glyphs without exceeding the JavaScript argument limit",
    (direction) => {
      const core = createCore(
        1000,
        1000,
        (set) => {
          for (let glyph = 0; glyph < 8; glyph += 1) {
            if (direction === "vertical")
              fillRect(set, 300, 20 + glyph * 120, 350, 90);
            else fillRect(set, 20 + glyph * 120, 300, 90, 350);
          }
        },
        8,
      );
      expect(core.foregroundRatio).toBeGreaterThan(0.2);
      const result = measureMajorAxisPitch(core, direction, 8, 1);
      expect(result).not.toBeNull();
      expect(result?.face).toBeCloseTo(90);
      expect(result?.lineCount).toBe(1);
    },
  );

  it("recovers a long single column only when three geometry views agree", () => {
    const core = createCore(
      73,
      225,
      (set) => {
        for (let glyph = 0; glyph < 8; glyph += 1) {
          fillRect(set, 26, 14 + glyph * 25, 20, 20);
        }
      },
      8,
    );

    const projection = estimateSourceFontFace(core, "vertical", 8);
    const consensus = estimateSourceFontFace(core, "vertical", 8, {
      geometryConsensus: true,
    });

    expect(projection).toBeNull();
    expect(consensus).not.toBeNull();
    expect(consensus?.facePx).toBeGreaterThan(19);
    expect(consensus?.facePx).toBeLessThan(22);
  });

  it("does not infer a writing-axis consensus from short text", () => {
    const core = createCore(
      73,
      225,
      (set) => {
        for (let glyph = 0; glyph < 7; glyph += 1) {
          fillRect(set, 26, 18 + glyph * 27, 20, 20);
        }
      },
      7,
    );

    const projection = estimateSourceFontFace(core, "vertical", 7);
    const consensus = estimateSourceFontFace(core, "vertical", 7, {
      geometryConsensus: true,
    });

    expect(consensus).toEqual(projection);
  });
});

function createCore(
  width: number,
  height: number,
  draw: (set: (x: number, y: number) => void) => void,
  componentCount: number,
): SourceFontCoreMask {
  const mask = new Uint8Array(width * height);
  let foreground = 0;
  draw((x, y) => {
    const offset = y * width + x;
    if (mask[offset]) return;
    mask[offset] = 1;
    foreground += 1;
  });
  return {
    componentCount,
    foregroundRatio: foreground / (width * height),
    height,
    mask,
    width,
  };
}

function fillRect(
  set: (x: number, y: number) => void,
  left: number,
  top: number,
  width: number,
  height: number,
): void {
  for (let y = top; y < top + height; y += 1) {
    for (let x = left; x < left + width; x += 1) set(x, y);
  }
}
