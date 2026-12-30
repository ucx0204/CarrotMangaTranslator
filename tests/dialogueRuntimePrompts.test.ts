import { describe, expect, it } from "vitest";

type Section = (options: Record<string, unknown>) => string[];
const { buildPreviousPassSection } =
  require("../src/main/runtime/prompts/previous-pass.cjs") as {
    buildPreviousPassSection: Section;
  };
const { buildOcrBboxHintSection } =
  require("../src/main/runtime/prompts/ocr-bbox-section.cjs") as {
    buildOcrBboxHintSection: Section;
  };
const { buildWorkContextSection } =
  require("../src/main/runtime/prompts/work-context.cjs") as {
    buildWorkContextSection: Section;
  };
const fixed =
  require("../src/main/runtime/semantic-ocr/fixed-block-translation.cjs") as {
    buildFixedBlockPlan(options: unknown): {
      blocks: { blockId: string; candidateIds: number[]; jp: string }[];
    };
    buildFixedBlockTranslationPrompt(plan: unknown, options: unknown): string;
    buildFixedBlockTranslationSystemPrompt(options: unknown): string;
    buildFixedBlockOverlayPayload(plan: unknown, result: unknown): unknown;
  };

const text = "姉ちゃん、どこ？";
const rule = '"姉ちゃん"의 한국어 호칭은 "누나"';
const box = { x1: 15, y1: 20, x2: 105, y2: 75 };
const standard = {
  sourceLanguage: "ja",
  targetLanguage: "ko",
  imageWidth: 500,
  imageHeight: 750,
};
const dialogue = {
  speakers: { 7: "준" },
  slotHints: { 7: { source: text, text: rule } },
  styleHints: [],
  relationships: [],
  turns: [],
};
const context = {
  styleGuide: {
    glossary: [
      { source: "姉ちゃん", target: "누님", enabled: false },
      { source: "姉さん", target: "누나", aliases: ["姉ちゃん"] },
    ],
  },
  dialogue,
};

describe("Korean speaker hints in the OCR prompt", () => {
  it("keeps only valid candidates and addresses them by saved id after an invalid box", () => {
    const invalid = { id: 2, ocrText: "読み取り失敗", x1: NaN };
    const options = {
      ...standard,
      ocrPipeline: "paddle-legacy",
      keepBlocksMode: true,
      workContext: context,
      ocrBboxHints: [
        invalid,
        { ...box, id: 7, ocrText: text, groupId: "G007", score: 0.865 },
      ],
    };
    const lines = buildOcrBboxHintSection(options);
    expect(lines).toContain("Candidate ids to review: 7.");
    const line = lines.find((s) => s.startsWith("candidate 7:"));
    expect(line).toContain("score:0.87 group:G007 orderInGroup:1");
    expect(line).toContain(
      JSON.stringify({ speaker: "준", translationRule: rule }),
    );
    expect(
      buildOcrBboxHintSection({ ...options, ocrBboxHints: [invalid] }),
    ).toEqual([]);
  });

  it("preserves blank geometry and keeps manual text out of the geometry-only pass", () => {
    const options = {
      ...standard,
      modelProvider: "gemma",
      modelFile: "gemma-12b.gguf",
      ocrPipeline: "paddle-legacy",
      ocrBboxHints: [{ ...box, ocrText: "" }],
      workContext: context,
    };
    const lines = buildOcrBboxHintSection(options);
    expect(lines).toContain("Candidate ids to review: 1.");
    expect(lines.at(-1)).toMatch(/^candidate 1: label:text .* y2:100$/u);
    expect(lines.join("\n")).toContain("greater than 1.");
    expect(
      buildWorkContextSection({ ...options, ocrGeometryOnlyMode: true }),
    ).toEqual([]);
  });

  it("keeps the assigned speaker on the correct slot when a stale prior reading is suppressed", () => {
    const bbox = { x: 100, y: 20, w: 120, h: 200 };
    const opts = {
      ...standard,
      modelProvider: "openai-codex",
      workContext: context,
      strictRefineMode: true,
      keepBlocksMode: true,
      previousBlocksForPrompt: [
        {
          bbox,
          candidateId: 9,
          sourceText: text,
          translatedText: "누나, 어디?",
        },
        {
          bbox,
          candidateId: 7,
          sourceText: text,
          translatedText: "언니, 어디?",
        },
        {
          bbox,
          candidateId: 2,
          sourceText: "誤読 abc",
          translatedText: "오독",
        },
        { bbox, candidateId: 4, sourceText: "妹よ", translatedText: "얘야" },
        {
          bbox,
          candidateId: 16,
          sourceText: "S級でMPがない",
          translatedText: "S급인데 MP가 없어",
        },
        { candidateId: 7, sourceText: text },
        { bbox: { ...bbox, x: NaN }, sourceText: text },
      ],
    };
    const previous = buildPreviousPassSection(opts).filter((s) =>
      s.startsWith("previous "),
    );
    expect(previous).toHaveLength(5);
    expect(previous[0]).toContain("bbox:[50,15,110,165]");
    expect(previous[0]).toContain("누나, 어디?");
    expect(previous[0]).not.toContain("speaker");
    expect(previous[1]).toContain('speaker:"준" oldText:omitted');
    expect(previous[1]).toContain("glossary_conflict:누나");
    expect(previous[1]).not.toContain("언니");
    expect(previous[2]).toContain("mixed_latin_ocr_noise");
    expect(previous[2]).not.toContain("오독");
    expect(previous[3]).toContain("얘야");
    expect(previous[4]).toContain("S급인데 MP가 없어");
    expect(previous[4]).not.toContain("mixed_latin_ocr_noise");
  });

  it.each(["hayai", "hunyuan"])(
    "preserves one translated line per region with %s and never substitutes a speaker by index",
    (ocrPipeline) => {
      const options = {
        ...standard,
        workContext: context,
        ocrPipeline,
        ocrBboxHints: [
          { ...box, id: 7, ocrText: text, geometryLocked: true },
          {
            ...box,
            id: 2,
            y1: 170,
            y2: 230,
            ocrText: "",
            geometryLocked: true,
          },
        ],
      };
      const plan = fixed.buildFixedBlockPlan(options);
      expect(plan.blocks.map((b) => [b.blockId, b.candidateIds, b.jp])).toEqual(
        [
          ["B001", [7], text],
          ["B002", [2], ""],
        ],
      );
      const prompt = fixed.buildFixedBlockTranslationPrompt(plan, options);
      expect(prompt.split("fixedBlocks=")[1]).not.toContain("speaker");
      expect(prompt).toContain("Translate every visible main line");
      expect(fixed.buildFixedBlockTranslationSystemPrompt(options)).toContain(
        "immutable ordinary-text slot",
      );
      expect(buildOcrBboxHintSection(options)[0]).toContain(
        ocrPipeline === "hunyuan" ? "HunyuanOCR" : "HayaiOCR",
      );
      expect(() =>
        fixed.buildFixedBlockOverlayPayload(plan, {
          items: [{ blockId: "B002", ko: "여기" }],
        }),
      ).toThrow(/Missing fixed-block translation B001/u);
    },
  );
});
