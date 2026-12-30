import { assert, describe, expect, it, vi } from "vitest";
import {
  measureParallelReading,
  measureSeparatePause,
  measureVerticalCells,
} from "../src/main/pipeline/sourceFontSizeColumnCells";
import { estimatePageSourceFontSizes } from "../src/main/pipeline/sourceFontSizeEstimator";
import { measurePrintedPause } from "../src/main/pipeline/sourceFontSizePausePitch";
import type {
  SourceFontSizeHypothesisCandidate as Candidate,
  SourceFontSizeHypothesisTrial as Trial,
} from "../src/main/pipeline/sourceFontSizePeerGatedTypes";
import type { SourceFontCoreMask } from "../src/main/pipeline/sourceFontSizeRaster";
import type { OverlayItem } from "../src/main/pipeline/types";
import { makeItem, makePage } from "./helpers/automaticFontMatchingV2Fixtures";

const bbox = { x: 0, y: 0, w: 1000, h: 1000 };
function reading(jp = "そうよ", ko = "맞아"): OverlayItem {
  return {
    ...makeItem(undefined, 0),
    bbox,
    jp,
    ko,
    direction: "vertical",
    sourceFontLineGeometry: {
      contractVersion: "source-font-line-geometry-v1",
      source: "ocr-geometry-lock",
      lines: [{ bbox, candidateId: 3, sourceText: jp }],
    },
  };
}

const baseline = {
  confidence: 0.78,
  facePx: 10,
  method: "raster-core-v1" as const,
};
function candidate(lines = 1): Candidate {
  const trialAt = (n: number) => ({
    lineCount: n,
    component: {
      componentCount: 4,
      lineCount: n,
      primaryMassShare: 1,
      primaryFace: 12,
      confidence: 0.73,
    },
    majorPitch: {
      lineCount: n,
      bandFaces: Array<number>(n).fill(16),
      confidence: 0.72,
      face: 16,
    },
    projection: { ...baseline, facePx: n === lines ? 10 : 15, confidence: 0.9 },
  });
  return {
    baseline,
    direction: "vertical",
    bboxCross: lines === 1 ? 22 : 52,
    bboxMajor: 70,
    formulaLineCount: lines,
    glyphCount: lines === 1 ? 3 : 6,
    trialAt,
  };
}
type Band = [number, number];
const printed: Band[] = [
  [5, 16],
  [27, 16],
  [49, 16],
];
function raster(
  cols: Band[] = [[5, 12]],
  rows: Band[] = printed,
  width = 22,
  height = 70,
): SourceFontCoreMask {
  const mask = new Uint8Array(width * height);
  for (const [start, w] of cols)
    for (const [top, h] of rows) {
      for (let y = top; y < top + h; y++) {
        const x = start + Math.floor((w - 3) / 2),
          i = y * width;
        if (y === top + 6 || y === top + 7)
          mask.fill(1, i + start, i + start + w);
        else mask.fill(1, i + x, i + x + 3);
      }
    }
  return {
    mask,
    width,
    height,
    componentCount: rows.length * cols.length,
    foregroundRatio: 0.18,
  };
}
function withTrial(
  c: Candidate,
  diff: Partial<Trial>,
  at = c.formulaLineCount,
) {
  return {
    ...c,
    trialAt: (n: number) => {
      const prior = c.trialAt(n);
      return n === at && prior ? { ...prior, ...diff } : prior;
    },
  };
}

function paused(
  leading = true,
  dots = [4, 13, 22, 31, 40, 49],
  dotWidth = 5,
  gap = 20,
  bodyWidth = 22,
  height = 115,
) {
  const left = leading ? 4 : 4 + gap + dotWidth;
  const core = raster(
    [[left, bodyWidth]],
    [
      [4, 22],
      [32, 22],
      [60, 22],
      [88, 22],
    ],
    70,
    height,
  );
  const x = leading ? left + bodyWidth + gap : 4;
  for (const y of dots)
    for (let row = y; row < y + 4; row++) {
      const start = row * core.width + x;
      core.mask.fill(1, start, start + dotWidth);
    }
  return { ...core, componentCount: core.componentCount + dots.length };
}
describe("vertical word and pause on the same track", () => {
  const source = reading("きょうは...", "오늘...");
  const c = { ...candidate(), glyphCount: 7 };
  const text: Band[] = [
    [3, 14],
    [21, 14],
    [39, 14],
    [57, 14],
  ];
  const dots: Band[] = [
    [74, 3],
    [80, 3],
    [86, 3],
  ];
  const strip = (rows: Band[] = [...text, ...dots], width = 13) =>
    raster([[5, width]], rows, 28, 130);
  it("uses three evenly spaced dots to verify an independent letter pitch without changing the raw estimate", () => {
    const ink = strip();
    const original = structuredClone(ink);
    const expected = {
      ...baseline,
      facePx: Math.sqrt(13 * 14),
      confidence: 0.72,
    };
    expect(measureVerticalCells(source, c, ink)).toEqual(expected);
    expect(ink).toEqual(original);
    expect(c.baseline).toEqual(baseline);
    const first = strip([
      [1, 3],
      [7, 3],
      [13, 3],
      [19, 3],
      [25, 3],
      [31, 3],
      [38, 4],
      [44, 8],
      [56, 14],
      [74, 14],
      [92, 14],
    ]);
    expect(
      measureVerticalCells(
        reading("......きょうは", "……오늘"),
        { ...c, glyphCount: 10 },
        first,
      ),
    ).toEqual(expected);
    const full = {
      ...source,
      sourceText: source.jp,
      translatedText: source.ko,
    };
    expect(measurePrintedPause(full, c, ink)).toEqual(expected);
    expect(
      measureVerticalCells(
        { ...source, sourceFontLineGeometry: undefined },
        c,
        ink,
      ),
    ).toBeUndefined();
    const wide = strip(
      [
        [3, 11],
        [21, 11],
        [39, 11],
        [57, 11],
        [72, 3],
        [78, 3],
        [84, 3],
      ],
      15,
    );
    expect(
      measurePrintedPause(reading("キラキラ...", "반짝반짝..."), c, wide)
        ?.facePx,
    ).toBeCloseTo(Math.sqrt(15 * 11));
  });
  it("requires a matching Japanese/Korean pause and complete evidence from each body column", () => {
    for (const [jp, ko] of [
      ["きょうは", "오늘..."],
      ["きょうは...", "오늘"],
      ["きょうは...", "...오늘"],
      ["...きょうは", "오늘..."],
      ["きょ...うは", "오늘..."],
      ["きょうは...", "오...늘"],
      ["きょうは...", "오늘의이야기..."],
      ["きょうは...", "오 늘..."],
      ["きょうは...", "그러네요..."],
      ["きょうは...", "오늘......"],
      ["今日は何時...", "오늘..."],
      ["きょうは!...", "오늘..."],
      ["きょう...", "오늘..."],
    ]) {
      expect(
        measurePrintedPause(reading(jp, ko), c, strip()),
        jp + "/" + ko,
      ).toBeUndefined();
    }
    const twice = raster(
      [
        [1, 13],
        [22, 13],
      ],
      [...text, ...dots],
      38,
      92,
    );
    for (let y = 72; y < 92; y++) twice.mask.fill(0, y * 38 + 20, (y + 1) * 38);
    expect(
      measurePrintedPause(
        reading("きょうはきょうは...", "오늘 하루..."),
        c,
        twice,
      )?.facePx,
    ).toBeCloseTo(Math.sqrt(13 * 14));
    expect(measurePrintedPause(source, c, twice)).toBeUndefined();
    expect(
      measurePrintedPause(source, c, strip(text.slice(1))),
    ).toBeUndefined();
  });
  it("refuses ambiguous tracks, broken baselines, irregular punctuation, and excess imputation", () => {
    const print = (h: number, w: number) =>
      strip(
        [
          [3, h],
          [21, h],
          [39, h],
          [57, h],
          [58 + Math.round(h / 2) + 10, 3],
          [58 + Math.round(h / 2) + 16, 3],
          [58 + Math.round(h / 2) + 22, 3],
        ],
        w,
      );
    const other = (cols: Band[]) => raster(cols, [...text, ...dots], 100, 108);
    for (const core of [
      { ...strip(), width: 513 },
      { ...strip(), height: 1025 },
      strip(undefined, 11),
      strip(undefined, 18),
      strip(dots),
      strip([...text, [77, 2], [81, 3], [87, 2]]),
      strip([...text, [75, 2], [79, 2], [88, 2]]),
      strip([...text, [74, 5], [80, 5], [86, 5]]),
      strip([...text, [74, 1], [80, 1], [86, 1]]),
      strip([...text, [83, 3], [89, 3], [95, 3]]),
      strip([[10, 13], ...dots]),
      strip([[1, 4], ...text.slice(1), ...dots]),
      strip([[1, 19], ...text.slice(1), ...dots]),
      strip([[9, 10], ...text.slice(1), ...dots]),
      print(9, 13),
      print(10, 16),
      print(16, 17),
      other([
        [2, 9],
        [22, 13],
      ]),
      other([
        [2, 13],
        [22, 13],
        [40, 13],
        [60, 13],
      ]),
    ])
      expect(measurePrintedPause(source, c, core)).toBeUndefined();
  });
  it("abstains when neither the connected strokes nor the projected body support the pitch", () => {
    const trial = c.trialAt(1);
    assert(trial?.component && trial.majorPitch);
    const { component, majorPitch } = trial;
    for (const cand of [
      { ...c, trialAt: () => null },
      withTrial(c, { component: null }),
      withTrial(c, { majorPitch: null }),
      withTrial(c, { component: { ...component, primaryMassShare: 0.6 } }),
      withTrial(c, { majorPitch: { ...majorPitch, confidence: 0.5 } }),
      withTrial(c, { component: { ...component, primaryFace: 9 } }),
      { ...c, baseline: { ...baseline, facePx: 8 } },
    ])
      expect(measurePrintedPause(source, cand, strip())).toBeUndefined();
    expect(
      measurePrintedPause(
        source,
        c,
        strip(
          [
            [3, 10],
            [21, 10],
            [39, 10],
            [57, 10],
            [72, 3],
            [78, 3],
            [84, 3],
          ],
          12,
        ),
      ),
    ).toBeUndefined();
  });
});

describe("paired vertical pauses", () => {
  const item = reading("...でもねえ", "......그렇지만");
  it("only recovers the adjacent word for an automatic Korean pass after abstention", async () => {
    const { mask, width, height } = paused();
    const bgra = new Uint8Array(mask.length * 4).fill(255);
    for (const [i, v] of mask.entries()) if (v) bgra.fill(0, 4 * i, 4 * i + 3);
    const loadRaster = vi.fn(async () => ({ bgra, width, height }));
    const input = {
      page: { ...makePage(), width, height },
      items: [item],
      enabled: true,
      loadRaster,
    };
    const raw = await estimatePageSourceFontSizes(input);
    expect(raw).toEqual([undefined]);
    const app = await estimatePageSourceFontSizes({
      ...input,
      matchKoreanReading: true,
    });
    expect(app[0]?.facePx).toBeCloseTo(22);
    expect(app[0]?.confidence).toBeGreaterThanOrEqual(0.7);
    expect(loadRaster).toHaveBeenCalledTimes(2);
    expect(await estimatePageSourceFontSizes(input)).toEqual(raw);
  });

  it("uses exactly the original line and never changes a user-selected or nonvoting reading", () => {
    const source = paused();
    const geometry = item.sourceFontLineGeometry;
    assert(geometry);
    const voter: NonNullable<OverlayItem["sourceCandidateMembership"]> = {
      contractVersion: "font-matching-ocr-candidate-membership-v2",
      source: "semantic_ocr_fixed_block_request_v6",
      bindingId: "print-1",
      originalCandidateIds: [1, 3],
      voterCandidateIds: [3],
    };
    const ok = {
      ...item,
      sourceCandidateMembership: voter,
      sourceText: item.jp,
      translatedText: item.ko,
    };
    expect(measureSeparatePause(ok, source, true)?.facePx).toBe(22);
    expect(measureSeparatePause(ok, source, false)).toBeUndefined();
    const changes: Partial<OverlayItem>[] = [
      { confidence: 0.4 },
      { direction: "horizontal" },
      { fontRole: "dialogue" },
      { jp: "...だが", sourceText: "...だが" },
      { sourceFontLineGeometry: undefined },
      {
        sourceFontLineGeometry: {
          ...geometry,
          lines: [{ ...geometry.lines[0], candidateId: 0 }],
        },
      },
      { sourceCandidateMembership: { ...voter, voterCandidateIds: [1] } },
      { translatedText: "그렇지만......" },
      { translatedText: "......그\n렇지만" },
    ];
    for (const change of changes)
      expect(
        measureSeparatePause({ ...ok, ...change }, source, true),
      ).toBeUndefined();
  });

  it("can read a trailing vertical pair even with a detached stroke but rejects a dotted rule, touching lines and unpaired marks", () => {
    const after = paused(false);
    after.mask.fill(0, after.width * 17, after.width * 18);
    expect(
      measureSeparatePause(reading("そうだね......", "그렇네요……"), after, true)
        ?.facePx,
    ).toBe(22);
    // Isolated dust can occupy the same projected rows as actual type.
    const noise = paused();
    for (let y = 4; y < 110; y++) {
      const offset = y * noise.width + 4;
      const row = (y - 4) % 28;
      noise.mask.fill(0, offset, offset + 22);
      if (row < 22) noise.mask[offset + ((row * 7) % 22)] = 1;
    }
    for (const wrong of [
      noise,
      after,
      raster(),
      paused(true, [4, 13, 22]),
      paused(true, undefined, 1),
      paused(true, undefined, 9),
      paused(true, [4, 13, 22, 31, 40, 56]),
      paused(true, [4, 13, 22, 31, 40, 49], 5, 2),
      paused(true, [16, 25, 34, 43, 52, 61]),
      paused(true, undefined, 5, 20, 14),
      paused(true, undefined, 5, 20, 40),
    ])
      expect(measureSeparatePause(item, wrong, true)).toBeUndefined();
  });
  it("only enlarges a same-length reading when it has a clean break between compact Korean words", () => {
    const core = raster(
      [[5, 12]],
      [
        [5, 16],
        [27, 16],
        [49, 16],
        [71, 16],
      ],
      22,
      92,
    );
    const score = { ...candidate(), glyphCount: 4 };
    expect(
      measureVerticalCells(reading("そうそう", "맞아, 맞아."), score, core)
        ?.facePx,
    ).toBeCloseTo(Math.sqrt(12 * 16));
    for (const text of ["그렇군요", "맞아요 정말", "정말이 야", "네 네 네 네"])
      expect(
        measureVerticalCells(reading("そうそう", text), score, core),
      ).toBeUndefined();
  });
});

describe("Korean dialogue with verifiable vertical cells", () => {
  it("recovers a stem-dominated reading in the application path without feeding the new face back to ranking", async () => {
    const { mask, width, height } = raster(),
      bgra = new Uint8Array(4 * mask.length).fill(255);
    for (const [i, on] of mask.entries())
      if (on) bgra.fill(0, 4 * i, 4 * i + 3);
    const read = vi.fn(async () => ({ bgra, width, height }));
    const page = { ...makePage(), width, height },
      base = reading();
    const items: OverlayItem[] = [
      base,
      { ...base, fontRole: "dialogue" },
      { ...base, ko: "맞\n아" },
      { ...base, ko: "맞아요" },
      { ...base, confidence: 0.58 },
      { ...base, sourceFontLineGeometry: undefined },
      { ...base, textRole: "sound" },
    ];
    const original = structuredClone(items);
    const input = { items, page, enabled: true, loadRaster: read };
    const raw = await estimatePageSourceFontSizes(input);
    read.mockClear();
    const matched = await estimatePageSourceFontSizes({
      ...input,
      matchKoreanReading: true,
    });
    expect(read).toHaveBeenCalledOnce();
    expect(raw[0]?.facePx).toBeCloseTo(9.8482);
    expect(matched[0]?.facePx).toBeCloseTo(Math.sqrt(12 * 16));
    expect(matched.slice(1)).toEqual(raw.slice(1));
    expect(items).toStrictEqual(original);
    expect(await estimatePageSourceFontSizes(input)).toEqual(raw);
  });

  it("recognizes a detached stroke, checks the pitch and counts a preserved three-dot pause only once", () => {
    const c = candidate(),
      t = c.trialAt(1);
    assert(t?.majorPitch);
    const item = reading("...よし", "...좋아");
    const counted = { ...item, sourceText: item.jp, translatedText: item.ko };
    const core = raster(undefined, [
      [5, 3],
      [11, 3],
      [17, 3],
      [27, 16],
      [49, 4],
      [54, 11],
    ]);
    const dotted = withTrial(c, {
      majorPitch: { ...t.majorPitch, face: 3, bandFaces: [3] },
    });
    expect(measureVerticalCells(counted, dotted, core)?.facePx).toBeCloseTo(
      Math.sqrt(12 * 16),
    );
    expect(measureVerticalCells(item, c, core)).toBeUndefined();
    expect(measureVerticalCells(reading(), dotted, raster())).toBeUndefined();
    for (const jp of ["...よし", "よし......", "...う...う..."])
      expect(
        measureVerticalCells(reading(jp, "좋아"), dotted, core),
      ).toBeUndefined();
    for (const spans of [
      [
        [5, 2],
        [11, 4],
        [17, 2],
      ],
      [
        [5, 6],
        [13, 6],
        [21, 6],
      ],
    ] as Band[][]) {
      const wrong = raster(undefined, [...spans, [29, 16], [51, 16]]);
      expect(measureVerticalCells(item, dotted, wrong)).toBeUndefined();
    }
  });

  it("requires recoverable regular cells and agreement from the connected ink", () => {
    const c = candidate(),
      core = raster(),
      item = reading();
    const trial = c.trialAt(1);
    assert(trial?.majorPitch && trial.component);
    for (const copy of [
      reading("私です"),
      reading("はい", "응"),
      reading("あ".repeat(11)),
      reading("あ".repeat(11), "가".repeat(11)),
      { ...item, confidence: 0 },
    ])
      expect(measureVerticalCells(copy, c, core)).toBeUndefined();
    const component = trial.component;
    for (const diff of [
      { primaryMassShare: 0.65 },
      { confidence: 0.63 },
      { primaryFace: 18 },
    ]) {
      expect(
        measureVerticalCells(
          item,
          withTrial(c, { component: { ...component, ...diff } }),
          core,
        ),
      ).toBeUndefined();
    }
    for (const bad of [
      { ...c, trialAt: () => null },
      { ...c, glyphCount: 33 },
      { ...c, baseline: { ...baseline, confidence: 0.55 } },
      { ...c, baseline: { ...baseline, facePx: 8 } },
      withTrial(c, { component: null }),
      withTrial(c, { majorPitch: { ...trial.majorPitch, confidence: 0.55 } }),
    ])
      expect(measureVerticalCells(item, bad, core)).toBeUndefined();
    expect(measureVerticalCells(item, c)).toBeUndefined();
    for (const odd of [
      raster([[4, 9]]),
      raster([
        [1, 12],
        [16, 4],
      ]),
      raster([[4, 14]], printed, 15),
      raster(
        [[4, 12]],
        [
          [1, 16],
          [18, 16],
          [35, 16],
        ],
        22,
        51,
      ),
      raster(undefined, [
        [5, 10],
        [27, 10],
        [49, 10],
      ]),
      raster(undefined, [
        [5, 16],
        [27, 6],
        [49, 16],
      ]),
      raster(undefined, [
        [5, 16],
        [24, 16],
        [51, 16],
      ]),
      raster(undefined, [
        [5, 16],
        [27, 16],
      ]),
      raster(undefined, [
        [5, 16],
        [27, 16],
        [49, 8],
        [62, 4],
      ]),
    ])
      expect(measureVerticalCells(item, c, odd)).toBeUndefined();
  });

  it("isolates a small annotation only if all wide columns agree with the alternate projection", () => {
    const c = candidate(3),
      item = reading("話す話す話す", "얘기하자"),
      core = raster(
        [
          [3, 16],
          [21, 5],
          [30, 16],
        ],
        printed,
        52,
      );
    const t = c.trialAt(3),
      alternate = c.trialAt(2);
    assert(t?.majorPitch && alternate?.projection);
    expect(measureParallelReading(item, c, core)?.facePx).toBeCloseTo(14.5);
    expect(
      measureParallelReading(reading("巻末広告一覧"), c, core),
    ).toBeUndefined();
    for (const text of ["ああああああ", "二列ですか", "空気調整装置"])
      expect(measureVerticalCells(reading(text), c, core)).toBeUndefined();
    for (const n of [2, 5])
      expect(measureVerticalCells(item, candidate(n), core)).toBeUndefined();
    for (const widths of [
      [
        [3, 16],
        [30, 16],
      ],
      [
        [3, 13],
        [21, 5],
        [30, 16],
      ],
      [
        [3, 16],
        [20, 10],
        [31, 16],
      ],
    ] as Band[][]) {
      expect(
        measureVerticalCells(item, c, raster(widths, printed, 52)),
      ).toBeUndefined();
    }
    for (const projection of [
      null,
      { ...alternate.projection, confidence: 0.79 },
      { ...alternate.projection, facePx: 20 },
    ]) {
      expect(
        measureVerticalCells(item, withTrial(c, { projection }, 2), core),
      ).toBeUndefined();
    }
    expect(
      measureVerticalCells(
        item,
        withTrial(c, {
          majorPitch: { ...t.majorPitch, bandFaces: [11, 9, 16] },
        }),
        core,
      ),
    ).toBeUndefined();
  });
});
