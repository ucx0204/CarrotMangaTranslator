import { describe, expect, it } from "vitest";
import {
  resolveAutomaticInverseTextStyle,
  type AutomaticInverseTextStyleV1,
} from "../src/main/pipeline/automaticFontMatchingV2Polarity";
import { applyAutomaticFontDecisionV2 } from "../src/main/pipeline/automaticFontMatchingV2Apply";
import type { AutomaticFontDecisionV2 } from "../src/main/pipeline/automaticFontMatchingV2";
import {
  FONT_MATCHING_GLYPH_MORPHOLOGY_CONTRACT_VERSION,
  type FontMatchingGlyphMorphologyV1,
} from "../src/main/pipeline/fontMatchingPagePixelPreprocessing";
import type { TranslationBlock } from "../src/shared/textTypes";

const COLOR_PRESERVATION_CASES: ReadonlyArray<
  readonly [string, Partial<FontMatchingGlyphMorphologyV1>]
> = [
  ["ordinary dark-on-light", { foregroundPolarity: "dark" }],
  ["dim foreground", { foregroundMeanLuma: 209 }],
  ["bright background", { backgroundMeanLuma: 71 }],
  ["weak contrast", { foregroundMeanLuma: 215, backgroundMeanLuma: 66 }],
  ["ambiguous foreground area", { foregroundPixelCount: 4_501 }],
  ["single broad region", { connectedComponentCount: 1 }],
  ["fragmented noise", { connectedComponentCount: 129 }],
  ["sparse linework", { medianComponentFill: 0.179 }],
];

describe("automatic inverse text polarity", () => {
  it("selects off-white text and a dark outline only for a strong light-on-dark crop", () => {
    expect(resolveAutomaticInverseTextStyle(makeMorphology())).toEqual({
      source: "pixel_glyph_morphology_v1",
      textColor: "#f7f7f2",
      outlineColor: "#141414",
    });
  });

  it.each(COLOR_PRESERVATION_CASES)(
    "preserves colors for %s",
    (_label, overrides) => {
      expect(
        resolveAutomaticInverseTextStyle(makeMorphology(overrides)),
      ).toBeUndefined();
    },
  );

  it("preserves readable normal colors and overrides inverse colors on apply", () => {
    const block = makeBlock();
    const normal = applyAutomaticFontDecisionV2(block, makeDecision());
    expect(normal.textColor).toBe("#234567");
    expect(normal.outlineColor).toBe("#abcdef");

    const inverse = applyAutomaticFontDecisionV2(
      block,
      makeDecision(resolveAutomaticInverseTextStyle(makeMorphology())),
    );
    expect(inverse.textColor).toBe("#f7f7f2");
    expect(inverse.outlineColor).toBe("#141414");
  });

  const fine = {
    foregroundMeanLuma: 188,
    backgroundMeanLuma: 15,
    medianComponentDistanceMean: 1.03,
    medianComponentFill: 0.39,
    connectedComponentCount: 58,
    foregroundPixelCount: 900,
  };

  it("prints fine antialiased light strokes without using the crop as a font anchor", () => {
    const morphology = makeMorphology(fine);
    expect(resolveAutomaticInverseTextStyle(morphology)).toBeUndefined();
    const style = resolveAutomaticInverseTextStyle(morphology, "display");
    expect(style?.defaultColorsOnly).toBe(true);
    const block = {
      ...makeBlock(),
      textColor: "#111111",
      outlineColor: "#ffffff",
    };
    const decision = makeDecision(style);
    expect(applyAutomaticFontDecisionV2(block, decision)).toMatchObject({
      textColor: "#f7f7f2",
      outlineColor: "#141414",
    });
    for (const custom of [
      { textColor: "#813442" },
      { outlineColor: "#fff088" },
    ]) {
      expect(
        applyAutomaticFontDecisionV2({ ...block, ...custom }, decision),
      ).toMatchObject(custom);
    }
  });
  it.each([
    { foregroundMeanLuma: 174 },
    { backgroundMeanLuma: 21 },
    { backgroundMeanLuma: -1 },
    { foregroundMeanLuma: Infinity },
    { medianComponentDistanceMean: 0.99 },
    { medianComponentDistanceMean: 1.51 },
    { connectedComponentCount: 3 },
    { connectedComponentCount: 129 },
    { foregroundPixelCount: 399 },
    { foregroundPixelCount: 2501 },
    { medianComponentFill: 0.17 },
  ])("rejects ambiguous fine-stroke evidence %j", (patch) => {
    expect(
      resolveAutomaticInverseTextStyle(
        makeMorphology({ ...fine, ...patch }),
        "display",
      ),
    ).toBeUndefined();
  });

  it("keeps applied colors across repeated automatic decisions", () => {
    const first = applyAutomaticFontDecisionV2(
      makeBlock(),
      makeDecision(resolveAutomaticInverseTextStyle(makeMorphology())),
    );
    const second = applyAutomaticFontDecisionV2(
      first,
      makeDecision(undefined, "jua"),
    );

    expect(second).toMatchObject({
      fontFamily: "jua",
      textColor: "#f7f7f2",
      outlineColor: "#141414",
    });
  });

  it("preserves an existing semantic role", () => {
    const applied = applyAutomaticFontDecisionV2(
      {
        ...makeBlock(),
        fontRole: "sign_ui_title",
        fontRoleConfidence: 0.97,
      },
      makeDecision(undefined, "dohyeon"),
    );

    expect(applied).toMatchObject({
      fontFamily: "dohyeon",
      fontRole: "sign_ui_title",
      fontRoleConfidence: 0.97,
    });
  });

  it("preserves a zero-width automatic outline without forcing a minimum", () => {
    const applied = applyAutomaticFontDecisionV2(
      { ...makeBlock(), outlineWidthScale: 0 },
      makeDecision(
        resolveAutomaticInverseTextStyle(makeMorphology()),
        "dohyeon",
        0,
      ),
    );

    expect(applied).toMatchObject({
      fontFamily: "dohyeon",
      outlineWidthScale: 0,
      textColor: "#f7f7f2",
      outlineColor: "#141414",
    });
  });

  it("never lets automatic font selection overwrite the user's outline thickness", () => {
    const legacyScale = applyAutomaticFontDecisionV2(
      { ...makeBlock(), outlineWidthScale: 1.75 },
      makeDecision(undefined, "dohyeon", 0.5),
    );
    const explicitPixels = applyAutomaticFontDecisionV2(
      { ...makeBlock(), outlineWidthPx: 3.5, outlineWidthScale: 1.75 },
      makeDecision(undefined, "dohyeon", 0.5),
    );

    expect(legacyScale).toMatchObject({
      fontFamily: "dohyeon",
      outlineWidthScale: 1.75,
    });
    expect(explicitPixels).toMatchObject({
      fontFamily: "dohyeon",
      outlineWidthPx: 3.5,
      outlineWidthScale: 1.75,
    });
  });
});

describe("exact automatic weight application", () => {
  it.each([200, 300, 400, 500, 600, 700, 800, 900])(
    "retains %i instead of quantizing it",
    (fontWeight) => {
      const decision = makeDecision();
      if (!decision.result.selectedStyle)
        throw new Error("missing fixture style");
      decision.result.selectedStyle.fontWeight = fontWeight;
      const result = applyAutomaticFontDecisionV2(makeBlock(), decision);
      expect(result).toMatchObject({ fontWeight, bold: fontWeight >= 600 });
    },
  );

  it("does not carry a previous face weight into a selection with no weight", () => {
    const decision = makeDecision();
    if (!decision.result.selectedStyle)
      throw new Error("missing fixture style");
    delete decision.result.selectedStyle.fontWeight;
    expect(
      applyAutomaticFontDecisionV2(
        { ...makeBlock(), fontWeight: 300 },
        decision,
      ).fontWeight,
    ).toBeUndefined();
  });
});

function makeMorphology(
  overrides: Partial<FontMatchingGlyphMorphologyV1> = {},
): FontMatchingGlyphMorphologyV1 {
  return {
    contractVersion: FONT_MATCHING_GLYPH_MORPHOLOGY_CONTRACT_VERSION,
    maskSource: "raw_grayscale_otsu_minority_area3",
    distanceTransform: "opencv_dist_l2_mask5",
    connectivity: 8,
    maskWidth: 100,
    maskHeight: 100,
    otsuThreshold: 124,
    foregroundPolarity: "light",
    foregroundPixelCount: 2_000,
    connectedComponentCount: 16,
    globalForegroundDistanceMean: 1.9,
    medianComponentDistanceMean: 1.8,
    medianComponentFill: 0.6,
    foregroundMeanLuma: 235,
    backgroundMeanLuma: 14,
    ...overrides,
  };
}

function makeDecision(
  inverseTextStyle?: AutomaticInverseTextStyleV1,
  fontId = "dohyeon",
  outlineWidthScale = 2,
): AutomaticFontDecisionV2 {
  return {
    result: {
      decision: {
        mode: "apply",
        selectedFontId: fontId,
        topCandidateFontIds: [fontId],
        noneAcceptable: false,
        abstainReason: null,
        resolvedBy: "v2_automatic",
      },
      selectedStyle: {
        fontId,
        fontWeight: 700,
        italic: false,
        outlineWidthScale,
      },
      audit: {
        policyVersion: "font-matching-decision-v2.0",
        legacyTitleOrRegexFallbackUsed: false,
        modelReportedNoneAcceptable: false,
        localCalibratedConfidence: 0.93,
        roleConfidence: 0.92,
        genreContributionCap: 0,
        evaluatedCandidates: [],
        rejectedCandidates: [],
        priorityTrace: [],
      },
    },
    role: { primary: "dialogue", confidence: 0.92, alternatives: [] },
    ...(inverseTextStyle ? { inverseTextStyle } : {}),
  };
}

function makeBlock(): TranslationBlock {
  return {
    id: "block-1",
    type: "nonsolid",
    bbox: { x: 100, y: 100, w: 200, h: 100 },
    sourceText: "白い文字",
    translatedText: "흰 글자",
    confidence: 1,
    sourceDirection: "horizontal",
    renderDirection: "horizontal",
    fontFamily: "nanum-gothic",
    fontSizePx: 24,
    lineHeight: 1.18,
    textAlign: "center",
    textColor: "#234567",
    outlineColor: "#abcdef",
    outlineWidthScale: 1.25,
    bold: false,
    italic: true,
    backgroundColor: "#ffffff",
    opacity: 1,
  };
}
