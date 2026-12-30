import { expect, it } from "vitest";

const { findFixedBlockTargetLanguageViolations } =
  require("../src/main/runtime/semantic-ocr/fixed-block-quality.cjs") as {
    findFixedBlockTargetLanguageViolations: (
      items: { blockId: string; ko: string }[],
      options: { sourceLanguage?: string; targetLanguage: string },
    ) => { blockId: string; ko: string }[];
  };

it.each([
  ["ko", "待って", "기다려"],
  ["en", "기다려", "WAIT"],
  ["ja", "기다려", "待って"],
  ["zh-Hans", "待って", "等待"],
  ["ar", "待って", "مرحبا"],
  ["uk", "待って", "Привіт"],
])(
  "auto still validates scripts for target %s",
  (targetLanguage, leaked, valid) => {
    const items = [
      { blockId: "bad", ko: leaked },
      { blockId: "good", ko: valid },
      { blockId: "name", ko: "Alice 7" },
    ];
    for (const sourceLanguage of ["auto", undefined])
      expect(
        findFixedBlockTargetLanguageViolations(items, {
          sourceLanguage,
          targetLanguage,
        }),
      ).toEqual([items[0]]);
  },
);

const { buildFixedBlockTranslationResponseFormat } =
  require("../src/main/runtime/semantic-ocr/response-formats.cjs") as {
    buildFixedBlockTranslationResponseFormat(
      ids: string[],
      options: Record<string, unknown>,
    ): {
      schema: {
        properties: {
          items: { items: { properties: { ko: { pattern: string } } } };
          pageContext?: {
            properties: {
              glossary: { items: { properties: { source: unknown } } };
            };
          };
        };
      };
    };
  };

function overlayPattern(
  sourceLanguage: string,
  targetLanguage = "ko",
  modelProvider = "gemma",
) {
  const schema = buildFixedBlockTranslationResponseFormat(["B001"], {
    modelProvider,
    sourceLanguage,
    targetLanguage,
    collectPageContext: true,
  }).schema.properties;
  expect(
    schema.pageContext?.properties.glossary.items.properties.source,
  ).toEqual({ type: "string", minLength: 1 });
  return new RegExp(schema.items.items.properties.ko.pattern, "u");
}

it.each(["auto", "ja", "ja-JP"])(
  "keeps source glyphs out of local Korean overlays from %s while allowing punctuation and identifiers",
  (source) => {
    const pattern = overlayPattern(source, "ko-KR");
    for (const text of [
      "‘A-17’은 3.5kg…!",
      "제４화 「안녕」・②",
      "“달려!”",
      "아, 그렇구나~",
      "Alice 7",
    ])
      expect(text).toMatch(pattern);
    for (const text of [
      "리드와 상성이抜群이었던 무기",
      "이後の 일",
      "まって",
      "ガッ",
      "ー",
      "々",
      "ﾊﾟ",
      "",
      "a\nb",
      String.raw`a\nb`,
      String.raw`\u629c`,
      'a"b',
    ])
      expect(text).not.toMatch(pattern);
  },
);

it("does not apply local Japanese source exclusions to unrelated scripts, targets or providers", () => {
  const chinese = overlayPattern("zh-Hant");
  expect("검査").not.toMatch(chinese);
  expect("かな").toMatch(chinese);
  for (const pattern of [
    overlayPattern("en"),
    overlayPattern("ko"),
    overlayPattern("ja", "zh"),
    overlayPattern("ja", "ja"),
    overlayPattern("ja", "ko", "openai-codex"),
  ]) {
    expect("第2話の夜").toMatch(pattern);
    expect("a\nb").not.toMatch(pattern);
  }
});
