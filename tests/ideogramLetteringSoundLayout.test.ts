import { expect, it } from "vitest";
import { reviewedSoundLayout } from "../src/main/pipeline/ideogramLetteringSoundLayout";
import {
  applyFormatDefaultsToBlock,
  DEFAULT_BLOCK_FORMAT_DEFAULTS,
} from "../src/shared/blockFormat";
import {
  createCurvePreset,
  createPerspectivePreset,
  createWarpPreset,
} from "../src/shared/blockTransforms";
import { toPlainSoundEffectBlock } from "../src/shared/soundEffectBlocks";
import type { TranslationBlock } from "../src/shared/textTypes";
import { makeBlock } from "./unifiedInpaintingUiFixtures";

const preset = applyFormatDefaultsToBlock(
  { ...makeBlock(), fontSizeIntent: "manual" },
  {
    ...DEFAULT_BLOCK_FORMAT_DEFAULTS,
    autoFitText: false,
    fontFamily: "nanum-myeongjo",
    outlineWidthPx: 5,
  },
);
const sound = toPlainSoundEffectBlock({
  ...preset,
  sourceText: "ずしっ",
  translatedText: "묵직",
  renderBbox: { ...preset.bbox },
});
const tall = { width: 100, height: 200 };

it("uses the reviewed auto-fit region without rewriting the fallback font", () => {
  const original = structuredClone(sound);
  expect(sound).toMatchObject({
    autoFitText: true,
    fontSizeIntent: "manual",
    outlineWidthPx: 5,
    fontFamily: "nanum-myeongjo",
  });
  expect(reviewedSoundLayout(sound, tall)).toEqual({ vertical: true });
  expect(sound).toEqual(original);
});

it("accepts automatic outlines with either explicit or implicit natural width", () => {
  const defaults = toPlainSoundEffectBlock(
    applyFormatDefaultsToBlock(
      { ...makeBlock(), translatedText: "쾅" },
      DEFAULT_BLOCK_FORMAT_DEFAULTS,
    ),
  );
  expect(reviewedSoundLayout(defaults, tall)).toEqual({ vertical: false });
  expect(
    reviewedSoundLayout({ ...defaults, fontWidthScale: undefined }, tall),
  ).toEqual({ vertical: false });
});

it.each<
  [string, string, TranslationBlock["sourceDirection"], number, number, boolean]
>([
  ["ずしっ", "묵직", "horizontal", 127, 222, true],
  ["わた", "허둥", "horizontal", 80, 45, false],
  ["わたた", "허둥지둥", "horizontal", 65, 101, true],
  ["ぱ", "활", "horizontal", 302, 346, false],
  ["あっ", "짝", "horizontal", 160, 314, false],
  ["バタン", "쾅", "horizontal", 86, 160, false],
  ["みぎ", "오른쪽", "horizontal", 56, 77, true],
  ["トトト…", "도도도…", "vertical", 86, 252, true],
  ["ガッ", "덥석", "horizontal", 190, 293, true],
  ["はぁ～～…", "하아아…", "vertical", 48, 163, true],
  ["はっ", "헉", "horizontal", 104, 110, false],
  ["ドタバタ", "우당탕탕", "vertical", 127, 299, true],
  ["ぬ…", "스윽…", "horizontal", 95, 119, false],
  ["す…", "스윽…", "horizontal", 124, 160, false],
  ["ギクッ", "뜨끔", "vertical", 169, 438, true],
  ["バッ", "휙", "horizontal", 178, 311, false],
  ["ずいっ", "쑥", "horizontal", 71, 119, false],
  ["ドドド", "두두두", "vertical", 220, 100, false],
  ["ドドド", "두두두", "vertical", 100, 115, true],
  ["ギクッ", "헉…?!", "vertical", 40, 250, false],
  ["ドドド", "두둥⋯", "horizontal", 100, 140, false],
  ["ドドド", "두두둥...", "horizontal", 100, 140, true],
  ["ドドド", "두두둥".normalize("NFD"), "horizontal", 100, 140, true],
  ["ぬ…", "스윽…", "horizontal", 100, 160, false],
  ["BOOM!", "우르릉!", "horizontal", 100, 160, false],
  ["BOOM!", "우르릉!", "horizontal", 100, 200, true],
])(
  "lays out %s → %s using the %s source and a %i × %i pixel target",
  (sourceText, translatedText, sourceDirection, width, height, vertical) => {
    const block = { ...sound, sourceText, translatedText, sourceDirection };
    expect(reviewedSoundLayout(block, { width, height })).toEqual({ vertical });
  },
);

const edits: Partial<TranslationBlock>[] = [
  { textRole: "ordinary" },
  { layoutIntent: "horizontal" },
  { layoutIntentSuppressed: true },
  { renderDirection: "vertical" },
  { autoFitText: false },
  { autoFitText: undefined },
  { fontFamily: "registered-user-face" },
  { fontSizeIntent: "source-match" },
  { rotationDeg: -18 },
  { warpTransform: createWarpPreset("bulge") },
  { curveLayout: createCurvePreset("archUp") },
  { perspectiveTransform: createPerspectivePreset("topNarrow") },
  { textAlign: "left" },
  { textColor: "#603314" },
  { outlineColor: "#123456" },
  { outlineWidthScale: 2 },
  { outerOutlineWidthPx: 2 },
  { textOpacity: 0.8 },
  { textBackgroundEnabled: true },
  { fontWeight: 700 },
  { bold: true },
  { italic: true },
  { underline: true },
  { strikethrough: true },
  { emphasisMark: true },
  { letterSpacing: -1 },
  { fontWidthScale: 0.85 },
];
it.each(edits)("preserves an authored layout or style %j", (edit) => {
  expect(reviewedSoundLayout({ ...sound, ...edit }, tall)).toBeUndefined();
});

it.each(["", "!", "…", "두\n둥", "BAAM", "ズシッ", "쿵2", "<b>쿵</b>"])(
  "leaves %j to the existing lettering path",
  (translatedText) => {
    expect(
      reviewedSoundLayout({ ...sound, translatedText }, tall),
    ).toBeUndefined();
  },
);
