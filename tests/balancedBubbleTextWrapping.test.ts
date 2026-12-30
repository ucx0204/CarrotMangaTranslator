import { assert, describe, expect, it, vi } from "vitest";
import {
  compareBalancedParagraphs,
  measureBalancedBubbleParagraph,
} from "../src/renderer/src/lib/balancedBubbleTextWrapping";
import type { TextLineSlot } from "../src/renderer/src/lib/textLineTypes";
import type { StyledGrapheme } from "../src/renderer/src/lib/overlayTextWrapping";

const glyphs = (text: string): StyledGrapheme[] =>
  Array.from(text).map((text, i) => ({
    text,
    width: text === " " ? 8 : 20,
    bold: i === 0,
    italic: false,
  }));
const slots = (widths: number[]): TextLineSlot[] =>
  widths.map((availableWidth, i) => ({
    availableWidth,
    blockOffsetPx: i * 24,
    inlineOffsetPx: 0,
    regionIndex: 0,
  }));

describe("balanced source-matched paragraph", () => {
  it("trims multiple spaces with negative tracking without skipping an overfull final slot", () => {
    const paragraph = glyphs("안녕   누구야");
    const measure = (last: number) =>
      measureBalancedBubbleParagraph(
        paragraph,
        slots([38, last]),
        24,
        -2,
        "keep-all-overflow",
      );
    const result = measure(56);
    expect(result?.lines.map((line) => line.width)).toEqual([38, 56]);
    expect(result?.lines[0].sourceTextLength).toBe(5);
    expect(result?.lines[1].runs[0].text).toBe("누구야");
    expect(measure(55)).toBeNull();
    paragraph[1].spacingPx = 3;
    paragraph[7].width = 19;
    expect(measure(55)?.lines.map((line) => line.width)).toEqual([38, 55]);
  });

  it("keeps a short exclamation with its punctuation even in a narrow first line", () => {
    const phrase = glyphs("어라!");
    const measure = (widths: number[]) =>
      measureBalancedBubbleParagraph(
        phrase,
        slots(widths),
        24,
        0,
        "break-all",
        true,
      );
    expect(measure([40, 20])).toBeNull();
    expect(measure([20, 40])?.lines.map((line) => line.width)).toEqual([
      20, 40,
    ]);
    const single = measure([60]);
    assert(single);
    expect(single.fragmentLineCount).toBe(0);
    expect(
      compareBalancedParagraphs(single, {
        ...single,
        layoutCost: single.layoutCost + 1,
      }),
    ).toBeLessThan(0);
  });
  it("maps protected source offsets across a surrogate pair without changing ordinary wrapping", () => {
    const paragraph = glyphs("🎵가나");
    const measure = (offsets?: ReadonlySet<number>) =>
      measureBalancedBubbleParagraph(
        paragraph,
        slots([40, 20]),
        24,
        0,
        "break-all",
        true,
        offsets,
      );
    const original = measure();
    assert(original);
    expect(measure(new Set([3]))).toBeNull();
    expect(measure(new Set([2]))).toEqual(original);
    expect(measure()).toEqual(original);
  });

  it("does not spend a text slot on invisible whitespace", () => {
    expect(
      measureBalancedBubbleParagraph(
        glyphs("가  "),
        slots([40, 40]),
        24,
        0,
        "break-all",
      ),
    ).toBeNull();
    expect(
      measureBalancedBubbleParagraph(
        glyphs("  "),
        slots([40]),
        24,
        0,
        "break-all",
      ),
    ).toBeNull();
    const visible = measureBalancedBubbleParagraph(
      glyphs("가 나"),
      slots([40, 40]),
      24,
      0,
      "break-all",
    );
    expect(visible?.lines.map((line) => line.width)).toEqual([20, 20]);
  });

  it("reuses only word boundaries across slot plans and invalidates in-place edits", () => {
    const text = glyphs("가 다라");
    const lines = slots([40, 40]);
    const strict = () =>
      measureBalancedBubbleParagraph(text, lines, 24, 0, "keep-all");
    const segment = vi.spyOn(Intl.Segmenter.prototype, "segment");
    try {
      expect(strict()?.wordSplitCount).toBe(0);
      text[3].width = 21;
      expect(strict()).toBeNull();
      lines[1].availableWidth = 42;
      text[3].italic = true;
      const adjusted = strict();
      expect(adjusted?.lines[1].width).toBe(41);
      expect(adjusted?.lines[1].runs.at(-1)?.italic).toBe(true);
      expect(segment).toHaveBeenCalledTimes(1);
      text[1].text = "나";
      expect(strict()).toBeNull();
      expect(
        measureBalancedBubbleParagraph(text, lines, 24, 0, "normal")
          ?.wordSplitCount,
      ).toBe(1);
      text[1] = glyphs(" ")[0];
      expect(strict()?.wordSplitCount).toBe(0);
      text[1].text = "\n";
      expect(strict()).toBeNull();
      text.splice(1, 1);
      expect(strict()).toBeNull();
    } finally {
      segment.mockRestore();
    }
  });

  it("follows the shared default locale segmenter when the platform changes", () => {
    const text = glyphs("abcd");
    const strict = () =>
      measureBalancedBubbleParagraph(text, slots([40, 40]), 24, 0, "keep-all");
    expect(strict()).toBeNull();
    const segment = vi.fn(() => [
      { index: 0, segment: "ab", isWordLike: true },
      { index: 2, segment: "cd", isWordLike: true },
    ]);
    class TestSegmenter {
      segment = segment;
    }
    try {
      vi.stubGlobal(
        "Intl",
        Object.create(Intl, { Segmenter: { value: TestSegmenter } }),
      );
      expect(strict()?.wordSplitCount).toBe(0);
      expect(strict()?.wordSplitCount).toBe(0);
      expect(segment).toHaveBeenCalledTimes(1);
      vi.stubGlobal(
        "Intl",
        Object.create(Intl, { Segmenter: { value: undefined } }),
      );
      expect(strict()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(strict()).toBeNull();
  });

  it("uses fewer complete rows before rewarding a thin column's equal widths", () => {
    const text = glyphs("작은 문단을 온전히 배치해 주세요");
    const compact = measureBalancedBubbleParagraph(
      text,
      slots([160, 160, 160]),
      24,
      0,
      "keep-all-overflow",
    );
    const thin = measureBalancedBubbleParagraph(
      text,
      slots([160, 160, 160, 160, 160]),
      24,
      0,
      "keep-all-overflow",
    );
    assert(compact);
    assert(thin);
    expect(compact.wordSplitCount).toBe(0);
    expect(compareBalancedParagraphs(compact, thin)).toBeLessThan(0);
  });

  it("protects a whole word before a forced punctuation row", () => {
    const result = measureBalancedBubbleParagraph(
      glyphs("아아! 성녀님!!"),
      slots([80, 80, 80]),
      24,
      0,
      "keep-all-overflow",
    );
    expect(
      result?.lines.map((line) => line.runs.map((run) => run.text).join("")),
    ).toEqual(["아아!", "성녀님", "!!"]);
    expect(result?.wordSplitCount).toBe(0);
    expect(result?.fragmentLineCount).toBe(1);
  });
  it("keeps inter-sentence punctuation attached to its preceding word", () => {
    const source = "어라. 성녀님";
    const result = measureBalancedBubbleParagraph(
      glyphs(source),
      slots([40, 90, 90]),
      24,
      0,
      "keep-all-overflow",
    );
    assert(result);
    const lines = result.lines.map((line) =>
      line.runs.map((run) => run.text).join(""),
    );
    expect(lines).not.toContain(". 성녀님");
    expect(lines.every((line) => !/^[.,!?]/u.test(line))).toBe(true);
    expect(lines.join("").replace(/\s/gu, "")).toBe(source.replace(/\s/gu, ""));
  });

  it("keeps short words together and distributes an unavoidable long-word split", () => {
    const source = "옷장에 있는 것 중에서 고르겠습니다만…";
    const result = measureBalancedBubbleParagraph(
      glyphs(source),
      slots([90, 90, 90, 90, 90, 90]),
      24,
      0,
      "keep-all-overflow",
    );
    assert(result);
    const lines = result.lines.map((line) =>
      line.runs.map((run) => run.text).join(""),
    );
    expect(lines.join("").replace(/\s/gu, "")).toBe(source.replace(/\s/gu, ""));
    expect(
      result.lines.reduce(
        (sum, line) =>
          sum +
          (line.sourceTextLength ??
            line.runs.map((r) => r.text).join("").length),
        0,
      ),
    ).toBe(source.length);
    expect(result.lines[0].runs[0].bold).toBe(true);
    expect(
      result.lines.every(
        (line) => line.width <= (line.slot?.availableWidth ?? 0),
      ),
    ).toBe(true);
  });

  it("keeps a fitting word whole when only its trailing space exceeds the slot", () => {
    const result = measureBalancedBubbleParagraph(
      glyphs("상관없어! 정말"),
      slots([100, 60]),
      24,
      0,
      "keep-all-overflow",
    );
    expect(
      result?.lines.map((line) => line.runs.map((run) => run.text).join("")),
    ).toEqual(["상관없어!", "정말"]);
    expect(result?.wordSplitCount).toBe(0);
    expect(result?.lines[0].width).toBe(100);
  });

  it("does not orphan closing punctuation or violate strict keep-all", () => {
    const text = "수상한 무리라고?";
    const result = measureBalancedBubbleParagraph(
      glyphs(text),
      slots([90, 100]),
      24,
      0,
      "keep-all",
    );
    assert(result);
    expect(
      result.lines
        .at(-1)
        ?.runs.map((run) => run.text)
        .join(""),
    ).toBe("무리라고?");
    expect(
      measureBalancedBubbleParagraph(
        glyphs("감사합니다만"),
        slots([80, 80]),
        24,
        0,
        "keep-all",
      ),
    ).toBeNull();
    expect(
      measureBalancedBubbleParagraph(
        glyphs("수동\n개행"),
        slots([90, 90]),
        24,
        0,
        "keep-all-overflow",
      ),
    ).toBeNull();
  });
});
