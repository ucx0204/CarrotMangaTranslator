import { prepareNaturalParagraph } from "../src/shared/naturalTextLayoutParagraph";
import { deepStrictEqual } from "node:assert/strict";
import { expect, it, vi } from "vitest";
import {
  applyNaturalTextLayout,
  prepareNativeWrap,
} from "../src/main/runtimeSupport/nativeNaturalText";
import { wrapNaturalTextToShapeSlots } from "../src/shared/naturalTextLayoutVariableWrapping";
import { makeBlock } from "./helpers/automaticFontMatchingV2Fixtures";
import { compare, useRuntime } from "./nativeRasterCompare.fixture";

const metrics = {
  fontSizePx: 18,
  fontWidthScale: 1,
  letterSpacingPx: -1.25,
  bold: true,
  italic: true,
};
const slots = [
  { availableWidthPx: 99, regionIndex: 0 },
  { availableWidthPx: 115, regionIndex: 1 },
];
const options = {
  enabled: true,
  pageSize: { width: 1000, height: 1000 },
  locale: "ko",
};
const text = "자연스러운 문장 배치를 여러 단어로 확인합니다";

export function verifyNaturalLines() {
  it("preserves exact costs, widths, break counts and text across irregular and disjoint balloons", () => {
    const results = compare(["naturalLines"], () => {
      const values = [];
      for (const phrase of [
        "이 모험은 끝이었어요!",
        "뭐야?  그럴 수가…",
        "「도와 줘!」 👩‍🚀한테",
        "合計 ￥15,000（税込）",
        "e\u0301cho 50% off-world",
        "A\u2060B\n왕국의 갑옷이었다",
        "아주긴단어하나",
        "\u0301Índice 10.5%",
        "‼‼? …!? ",
      ]) {
        const paragraph = prepareNaturalParagraph(
          phrase,
          "ko",
          prepareNativeWrap,
        );
        for (const mode of ["word", "grapheme"] as const) {
          for (const width of [37, 92, 163]) {
            const bands = [{ ...slots[0], availableWidthPx: width }, slots[1]];
            values.push(
              wrapNaturalTextToShapeSlots(
                paragraph,
                bands,
                metrics,
                mode,
                undefined,
                {
                  minimumLineGraphemes: 2,
                  allowSinglePreferredUnit: width !== 37,
                },
              ),
            );
          }
        }
      }
      return values;
    });
    expect(results).toContain(null);
    expect(results.some((result) => result?.text.includes("\n"))).toBe(true);
    const block = makeBlock({ translatedText: text });
    const actual = compare(["naturalLines"], () =>
      applyNaturalTextLayout(block, options),
    );
    expect(actual.translatedText).toContain("\n");
  });

  it("handles historic defaults and a fixed face too tall for even one line", () => {
    const block = makeBlock({ translatedText: text });
    const defaults = applyNaturalTextLayout(block, options);
    const legacy = compare(["naturalLines"], () =>
      applyNaturalTextLayout(
        { ...block, autoFitText: undefined, lineHeight: 0 },
        options,
      ),
    );
    deepStrictEqual(legacy, defaults);
    const fixed = applyNaturalTextLayout(
      { ...block, fontSizePx: 240, autoFitText: false },
      options,
    );
    expect(fixed.translatedText).toBe(text);
    expect(fixed.diagnostics.baselineEstimatedFontSizePx).toBeUndefined();
  });

  it("keeps manual and source-matched text and retries invalid replies in the portable solver", () => {
    const block = makeBlock({ translatedText: text });
    const run = () => applyNaturalTextLayout(block, options);
    const expected = run();
    const mock = vi.fn((): number | undefined => undefined);
    const use = useRuntime({ naturalLines: mock });
    try {
      for (const item of [
        { ...block, fontSizeIntent: "source-match" as const },
        { ...block, translatedText: "첫째\n둘째" },
      ]) {
        expect(applyNaturalTextLayout(item, options).translatedText).toBe(
          item.translatedText,
        );
      }
      expect(
        prepareNaturalParagraph("가".repeat(513), "ko", prepareNativeWrap)
          .solve,
      ).toBeUndefined();
      const item = prepareNaturalParagraph("가 나", "ko", prepareNativeWrap);
      expect(
        item.solve?.(
          Array.from({ length: 13 }, () => slots[0]),
          new Set([1]),
          metrics,
          "word",
          1,
          false,
        ),
      ).toBeUndefined();
      expect(mock).not.toHaveBeenCalled();
      deepStrictEqual(run(), expected);
      expect(mock).toHaveBeenCalled();
      mock.mockReturnValue(1);
      deepStrictEqual(run(), expected);
      // A plausible prefix that omits the last word must retry as well.
      mock.mockImplementation((...args: unknown[]) => {
        const path = args.at(-1) as Float64Array;
        for (let i = 1; i < path.length; i += 2) path[i] = (i + 1) / 2;
        return 1;
      });
      deepStrictEqual(run(), expected);
      mock.mockReturnValue(0);
      expect(run().changed).toBe(false);
    } finally {
      use.mockRestore();
    }
  });
}
