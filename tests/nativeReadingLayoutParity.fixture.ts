import { deepStrictEqual } from "node:assert/strict";
import { expect, it, vi } from "vitest";
import { measureLineFaces } from "../src/main/pipeline/sourceFontSizeProjection";
import { measureMajorAxisPitch } from "../src/main/pipeline/sourceFontSizeMajorPitch";
import {
  forAffinityTrials,
  measureComponentAffinity,
} from "../src/main/pipeline/sourceFontSizeComponentAffinity";
import { estimateSourceFontFace } from "../src/main/pipeline/sourceFontSizeGeometry";
import type { SourceFontCoreMask } from "../src/main/pipeline/sourceFontSizeRaster";
import {
  trySourceComponentAffinity,
  trySourceLineFaces,
  trySourceMajorPitch,
} from "../src/main/runtimeSupport/nativeReadingLayoutFont";
import {
  compare,
  useRuntime as stubRaster,
} from "./nativeRasterCompare.fixture";
import { verifyReadingRegions } from "./nativeReadingLayoutRegions.fixture";
import { verifyReadingOwners } from "./nativeReadingLayoutOwners.fixture";

function printedColumns(vertical: boolean, bridge: boolean) {
  const [width, height] = vertical ? [119, 193] : [193, 119];
  const mask = new Uint8Array(width * height + 3).subarray(3);
  let n = 0;
  function dot(x: number, y: number) {
    const i = vertical ? y * width + x : x * width + y;
    if (!mask[i]) n++;
    mask[i] = 1 + ((x + y) % 255);
  }
  function glyph(x: number, y: number, w: number, h: number) {
    for (let i = x; i < x + w; i++) for (let j = y; j < y + h; j++) dot(i, j);
  }
  for (const x of [10, 48, 86])
    for (let i = 0; i < 5; i++) glyph(x, 5 + i * 37, 20, 25);
  for (const x of [3, 108])
    for (let i = 0; i < 3; i++) glyph(x, 12 + i * 55, 5, 8);
  if (bridge) {
    glyph(68, 92, 18, 1);
    glyph(111, 180, 4, 1);
  }
  return {
    width,
    height,
    mask,
    componentCount: 21,
    foregroundRatio: n / mask.length,
  };
}

function observations(
  core: SourceFontCoreMask,
  direction: "horizontal" | "vertical",
  lines: number,
) {
  return {
    faces: measureLineFaces(core, direction, lines),
    component: measureComponentAffinity(core, direction, lines),
    pitch: measureMajorAxisPitch(core, direction, 15, lines),
  };
}

function verifySourceSizeStages() {
  it("preserves both ruby scales, repeated body observations and final projection confidence on either axis", () => {
    for (const direction of ["vertical", "horizontal"] as const) {
      for (const bridge of [false, true]) {
        const core = printedColumns(direction === "vertical", bridge);
        const before = core.mask.slice();
        const result = compare(
          ["sourceLineFaces", "sourceComponentAffinity", "sourceMajorPitch"],
          () => ({
            ...observations(core, direction, 3),
            estimate: estimateSourceFontFace(core, direction, 15, {
              geometryConsensus: true,
            }),
          }),
        );
        if (!bridge) expect(result.component?.secondaryFace).toBe(5);
        expect(result.faces).toHaveLength(3);
        deepStrictEqual(core.mask, before);
      }
    }
  });

  it("matches valley cuts, sparse interpolated ranks, short columns, and empty masks", () => {
    let seed = 31231;
    const next = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    const masks = Array.from({ length: 32 }, (_, i) => {
      const width = 5 + next(47),
        height = 5 + next(59);
      const mask = Uint8Array.from({ length: width * height }, () =>
        Number(next(32) < i),
      );
      return { width, height, mask, componentCount: 1, foregroundRatio: 0.25 };
    });
    const results = compare(
      ["sourceLineFaces", "sourceComponentAffinity", "sourceMajorPitch"],
      () =>
        masks.map((core, i) =>
          observations(core, i % 2 ? "vertical" : "horizontal", 1 + (i % 12)),
        ),
    );
    expect(results[0]).toEqual({ faces: [], component: null, pitch: null });
  });

  it("shares only private crop measurements across line trials and keeps orientation and caller mutations independent", () => {
    const core = printedColumns(true, false);
    const crop = forAffinityTrials(core);
    const body = measureComponentAffinity(crop, "vertical", 3);
    expect(measureComponentAffinity(crop, "vertical", 3)).toBe(body);
    for (const direction of ["horizontal", "vertical"] as const) {
      for (const lines of [1, 2, 3])
        deepStrictEqual(
          measureComponentAffinity(crop, direction, lines),
          measureComponentAffinity(core, direction, lines),
        );
    }
    const separate = printedColumns(true, false);
    expect(measureComponentAffinity(separate, "vertical", 3)).toEqual(body);
    separate.mask.fill(0);
    expect(measureComponentAffinity(separate, "vertical", 3)).toBeNull();
  });

  it("shares one private line observation but recomputes pitch when glyph count changes", () => {
    for (const direction of ["vertical", "horizontal"] as const) {
      const core = printedColumns(direction === "vertical", true);
      const before = core.mask.slice();
      const expected = observations(core, direction, 3);
      const result = compare(["sourceTrial", "sourceMajorPitch"], () => {
        const crop = forAffinityTrials(core);
        const first = measureLineFaces(crop, direction, 3, 15);
        first.fill(99);
        return {
          repeated: observations(crop, direction, 3),
          short: measureMajorAxisPitch(crop, direction, 5, 3),
          changed: measureLineFaces(crop, direction, 2, 15),
          estimate: estimateSourceFontFace(crop, direction, 15, {
            geometryConsensus: true,
          }),
        };
      });
      deepStrictEqual(result.repeated, expected);
      deepStrictEqual(core.mask, before);
    }
  });

  it("does not cache a declined trial or a malformed face, band or component count", () => {
    const core = printedColumns(true, false);
    const expected = measureLineFaces(core, "vertical", 3);
    for (const header of [
      undefined,
      [4, 3, 1],
      [0, 0, 0],
      [0, 4, 0],
      [1, 2, 3],
      [0, 1, 0, NaN],
    ]) {
      const crop = forAffinityTrials(core);
      const spy = stubRaster({
        sourceTrial: (_width, _mask, _plan, out) => {
          if (!header) return;
          out.set(header);
          return 1;
        },
      });
      try {
        expect(measureLineFaces(crop, "vertical", 3, 1)).toEqual(expected);
        expect(measureLineFaces(crop, "vertical", 3, 15)).toEqual(expected);
        expect(trySourceLineFaces(crop, "vertical", 3)).toBeUndefined();
      } finally {
        spy.mockRestore();
      }
    }
  });

  it("declines invalid host dimensions, unsupported trials, non-private planes and incomplete results", () => {
    const core = printedColumns(true, false);
    const reject = (crop: SourceFontCoreMask, lines: number) => {
      expect(
        trySourceComponentAffinity(crop, "vertical", lines),
      ).toBeUndefined();
      expect(trySourceLineFaces(crop, "vertical", lines)).toBeUndefined();
      expect(trySourceMajorPitch(crop, "vertical", 15, lines)).toBeUndefined();
    };
    for (const lines of [0, 1.2, 13]) reject(core, lines);
    reject({ ...core, height: 1 }, 1);
    reject(
      {
        ...core,
        mask: new Uint8Array(new SharedArrayBuffer(core.mask.length)),
      },
      3,
    );
    for (const glyphs of [1, 1.5, 161])
      expect(
        trySourceMajorPitch(core, "horizontal", glyphs, 2),
      ).toBeUndefined();
    const expected = observations(core, "vertical", 3);
    try {
      for (const status of [undefined, 99]) {
        stubRaster({
          sourceLineFaces: () => status,
          sourceComponentAffinity: () => status,
          sourceMajorPitch: () => status,
        });
        reject(core, 3);
        deepStrictEqual(observations(core, "vertical", 3), expected);
      }
      stubRaster({ sourceComponentAffinity: () => 1 });
      expect(trySourceComponentAffinity(core, "horizontal", 1)).toBeUndefined();
    } finally {
      vi.restoreAllMocks();
    }
  });
}

export function verifyReadingLayoutStages() {
  verifySourceSizeStages();
  verifyReadingRegions();
  verifyReadingOwners();
}
