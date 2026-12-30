import { describe, expect, it } from "vitest";
import { buildPromptWorkContextForPage } from "../src/main/pipeline/workContextPrompt";
import { buildPageStoryMemory } from "../src/main/pipeline/storyMemoryBuilder";
import { hasDialogueEcho } from "../src/main/pipeline/dialogueEcho";
import { prunePromptWorkContextForBudget } from "../src/shared/workContextBudget";
import type {
  CharacterProfile,
  PromptWorkContext,
  WorkStyleGuide,
} from "../src/shared/workContextTypes";
import type { OverlayItem } from "../src/main/pipeline/types";
import { makeBlock, makePage } from "./helpers/workspacePointerFixtures";

const fixed =
  require("../src/main/runtime/semantic-ocr/fixed-block-translation.cjs") as {
    buildFixedBlockTranslationPrompt(plan: unknown, options: unknown): string;
  };
const overlay = require("../src/main/runtime/simple-page-prompts.cjs") as {
  getOverlayPrompt(options: unknown): string;
};
const now = "2026-01-01T00:00:00.000Z";
const current = "お兄ちゃん、もう行くの？";

function person(id: string, note: string): CharacterProfile {
  return {
    id,
    displayName: id,
    targetName: id,
    note,
    sourceNames: [],
    enabled: true,
    speechStyle: "neutral",
    origin: "manual",
    createdAt: now,
    updatedAt: now,
  };
}

function example(
  sourceText = "お兄ちゃん、待って。",
  translatedText = "형, 기다려.",
) {
  const page = makePage({ blockPatch: { sourceText, translatedText } });
  page.analysisStatus = "completed";
  const memory = buildPageStoryMemory({ page, pageIndex: 0 });
  const baseStyleGuide: WorkStyleGuide = {
    schemaVersion: 1,
    workId: "w",
    glossary: [],
    characters: [],
    rules: {
      prompt: "",
      honorifics: "adapt",
      sfxMode: "translate",
      defaultTone: "natural_korean",
    },
    createdAt: now,
    updatedAt: now,
  };
  type ContextInput = Parameters<typeof buildPromptWorkContextForPage>[0];
  const options: ContextInput & {
    dialogue: NonNullable<ContextInput["dialogue"]>;
  } = {
    baseStyleGuide,
    pageId: "current",
    pageIndex: 1,
    recentPageCount: 6,
    ocrHints: [{ id: 1, ocrText: current }],
    storyMemory: {
      schemaVersion: 1,
      workId: "w",
      chapterId: "c",
      pages: [memory],
      updatedAt: now,
    },
    dialogue: {
      pages: [page],
      sourceLanguage: "ja",
      targetLanguage: "ko",
      omissionTerms: [],
    },
  };
  return {
    page,
    memory,
    options,
    baseStyleGuide,
    build: () => buildPromptWorkContextForPage(options),
  };
}

function fixedPrompt(
  workContext: PromptWorkContext,
  texts = [current],
  extra = {},
) {
  return fixed.buildFixedBlockTranslationPrompt(
    {
      version: 6,
      blocks: texts.map((jp, i) => ({
        blockId: "B00" + (i + 1),
        candidateIds: [i + 1],
        representativeId: i + 1,
        jp,
        bbox: { x1: 1, y1: 1, x2: 40, y2: 30 },
        direction: "horizontal",
      })),
    },
    {
      workContext,
      keepBlocksMode: true,
      ocrPipeline: "hayai",
      sourceLanguage: "ja",
      targetLanguage: "ko",
      ocrBboxHints: texts.map((ocrText, i) => ({ id: i + 1, ocrText })),
      ...extra,
    },
  );
}

describe("Korean dialogue context", () => {
  it.each([false, true])(
    "prefers live, reviewed pairs after manual corrections (cumulative %s)",
    (collectPageContext) => {
      const f = example("お兄ちゃん、待って。", "오빠, 기다려.");
      f.memory.visualSummarySource = "manual";
      f.memory.visualSummary = "길에서 마주친다.";
      f.page.blocks[0].translatedText = "**형**,\n기다려.";
      f.page.blocks[0].reviewStatus = "reviewed";
      const context = f.build();
      for (const prompt of [
        fixedPrompt(context, [current], { collectPageContext }),
        overlay.getOverlayPrompt({
          workContext: context,
          sourceLanguage: "ja",
          targetLanguage: "ko",
          collectPageContext,
        }),
      ]) {
        expect(prompt).toContain('검수 "お兄ちゃん、待って。" → "형, 기다려."');
        expect(prompt).toContain("길에서 마주친다.");
        expect(prompt).not.toContain("오빠, 기다려.");
      }
      expect(f.memory.translatedDigest).toBe("오빠, 기다려.");
      expect(JSON.stringify(context)).not.toContain("imagePath");
    },
  );

  it("binds the saved speaker to each fixed candidate, independent of output order", () => {
    const f = example();
    f.baseStyleGuide.characters = [
      person("소라", "렌의 남동생"),
      person("리나", "렌의 여동생"),
    ];
    f.options.dialogue.fixedBlocks = ["소라", "리나"].map((speakerId, index) =>
      makeBlock(false, { id: String(index), speakerId, sourceText: current }),
    );
    const context = f.build();
    expect(context.dialogue?.styleHints).toEqual([]);
    const slots = JSON.parse(
      fixedPrompt(context, [current, current]).split("fixedBlocks=")[1],
    );
    expect(slots[0]).toMatchObject({
      speaker: "소라",
      jp: current,
      translationRule: expect.stringContaining('"형"'),
    });
    expect(slots[1]).toMatchObject({
      speaker: "리나",
      jp: current,
      translationRule: expect.stringContaining('"오빠"'),
    });
    expect(context.dialogue?.turns).toEqual([]);
  });

  it("keeps family titles out of the cumulative candidate lists and requests a Korean summary only in Korean", () => {
    const context = example().build();
    expect(fixedPrompt(context)).not.toContain("pageContext.visualSummary");
    const options = { collectPageContext: true };
    const korean = fixedPrompt(context, [current], options);
    expect(korean).toContain("한국어 한 문장");
    expect(korean).toContain('return "glossary":[],"characters":[]');
    const english = fixedPrompt(context, [current], {
      ...options,
      targetLanguage: "en",
    });
    expect(english).not.toContain("한국어 한 문장");
    expect(english).toContain("target-language visualSummary");
  });

  it("avoids guessing a speaker from a mention and preserves the named voice", () => {
    const f = example();
    const role = {
      ...person("민지", "민수의 여동생"),
      aliases: ["ミナ"],
      speechStyle: "custom" as const,
      customSpeechStyle: "민수에게는 형님이라고 부른다.",
    };
    f.baseStyleGuide.characters = [role];
    f.options.ocrHints = [{ ocrText: "ミナ、聞いて！" }];
    expect(f.build().dialogue?.speakers).toEqual({});
    expect(f.build().dialogue?.relationships).toEqual([
      "민지 · ミナ · 민수의 여동생",
    ]);
    f.options.ocrHints = [{ ocrText: current }];
    f.options.dialogue.fixedBlocks = [
      makeBlock(false, { speakerId: role.id, sourceText: current }),
    ];
    const prompt = fixedPrompt(f.build());
    expect(prompt).toContain(role.customSpeechStyle);
    expect(prompt).not.toContain("translationRule");
    role.enabled = false;
    expect(fixedPrompt(f.build())).not.toContain(role.customSpeechStyle);
  });

  it("isolates fallible generic AI titles from user terminology and keeps omissions", () => {
    const f = example();
    const entry = {
      id: "a",
      source: "お兄ちゃん",
      target: "오빠",
      category: "honorific" as const,
      enabled: true,
      createdAt: now,
      updatedAt: now,
    };
    f.baseStyleGuide.glossary = [{ ...entry, origin: "ai" }];
    expect(f.build().styleGuide.glossary).toEqual([]);
    f.baseStyleGuide.glossary = [{ ...entry, origin: "manual" }];
    expect(f.build().dialogue?.styleHints).toEqual([]);
    expect(fixedPrompt(f.build())).toContain("お兄ちゃん => 오빠");
    f.options.dialogue.omissionTerms = ["。"];
    expect(f.build().dialogue?.turns[0]).toMatchObject({
      source: "お兄ちゃん、待って",
      target: "형, 기다려",
    });
    f.options.dialogue.omissionTerms = ["お兄ちゃん"];
    expect(f.build().dialogue).toBeUndefined();
  });

  it("does not attach a stale scene after reordering or override an explicit address rule", () => {
    const f = example();
    f.memory.pageId = "removed";
    f.memory.visualSummary = "낡은 장면";
    f.memory.visualSummarySource = "manual";
    f.baseStyleGuide.rules.prompt = "お兄ちゃん은 오라버니로 옮긴다.";
    const context = f.build();
    expect(context.storyMemory.pages).toEqual([]);
    expect(context.dialogue?.styleHints).toEqual([]);
    expect(fixedPrompt(context)).toContain("오라버니");
    expect(fixedPrompt(context)).not.toContain("낡은 장면");
  });

  it("keeps the actual name on a mixed AI profile but removes ambiguous title aliases", () => {
    const f = example();
    const ai = {
      ...person("류", ""),
      origin: "ai" as const,
      sourceNames: ["お兄ちゃん", "リュウ"],
      aliases: ["兄さん", "リュウ君"],
    };
    f.baseStyleGuide.characters = [ai];
    expect(f.build().styleGuide.characters[0]).toMatchObject({
      sourceNames: ["リュウ"],
      aliases: ["リュウ君"],
    });
    expect(ai.aliases).toEqual(["兄さん", "リュウ君"]);
  });

  it("does not infer a universal translation from conflicting anonymous titles", () => {
    const f = example();
    f.page.blocks.push(
      makeBlock(false, {
        id: "two",
        sourceText: "お兄ちゃん、どこ？",
        translatedText: "오빠, 어디야?",
      }),
    );
    expect(f.build().dialogue?.styleHints).toEqual([]);
    f.page.blocks[1].reviewStatus = "needs_review";
    expect(f.build().dialogue?.turns).toHaveLength(1);
    f.page.blocks[0].textRole = "sound";
    expect(f.build().dialogue).toBeUndefined();
  });

  it("breaks at a failed or silent page, excludes current/future pages and uses no previous-chapter dialogue", () => {
    const f = example();
    f.options.pageIndex = 2;
    f.options.previousStoryPages = [
      { ...f.memory, pageId: "old", pageIndex: -1 },
    ];
    f.options.storyMemory.pages.push(
      {
        ...f.memory,
        pageId: "current",
        pageIndex: 1,
        summary: "재번역 전 대사",
      },
      { ...f.memory, pageId: "later", pageIndex: 3, summary: "미래 대사" },
    );
    const silent = { ...f.page, id: "silent", blocks: [] };
    for (const page of [
      silent,
      null,
      { ...f.page, id: "failed", analysisStatus: "failed" as const },
    ]) {
      f.options.dialogue.pages = [f.page, page];
      const context = f.build();
      expect(context.dialogue).toBeUndefined();
      expect(context.storyMemory.pages).toEqual([]);
    }
  });

  it("discards a weak register suggestion on a change of addressee or formality", () => {
    const f = example("昨日はありがとう。", "어제는 감사했습니다.");
    f.options.ocrHints = [{ ocrText: "また来てもいい？" }];
    expect(f.build().dialogue?.styleHints[0].text).toContain("존댓말");
    for (const ocrText of ["先生、どうした？", "待ってください。"]) {
      f.options.ocrHints = [{ ocrText }];
      expect(f.build().dialogue?.styleHints).toEqual([]);
    }
  });

  it("bounds the excerpt, respects explicit reading order and removes it first when space is tight", () => {
    const f = example();
    f.page.blocks = Array.from({ length: 40 }, (_, i) =>
      makeBlock(false, {
        id: String(i),
        sourceText: i === 0 ? "お兄ちゃん、待って。" : "行こう" + i,
        translatedText: i === 0 ? "형, 기다려." : "가자" + i,
      }),
    );
    f.page.blockOrder = f.page.blocks.map((block) => block.id).reverse();
    const context = f.build();
    expect(context.dialogue?.turns.map((turn) => turn.target)).toEqual([
      "가자3",
      "가자2",
      "가자1",
      "형, 기다려.",
    ]);
    const pruned = prunePromptWorkContextForBudget(context, {
      ctx: 8500,
      maxTokens: 2048,
    });
    expect(pruned.budget.omittedParts).toContain("storyMemory");
    expect(pruned.budget.effective.storyMemoryTokens).toBe(0);
    expect(pruned.workContext.dialogue).toBeUndefined();
    f.options.dialogue.targetLanguage = "en";
    expect(f.build().dialogue).toBeUndefined();
  });
});

it("flags only substantial ordered echoes with unrelated sources", () => {
  const turns = [
    { page: 1, source: "春になったよ。", target: "이제야 봄이 찾아왔구나." },
    {
      page: 1,
      source: "公園で散歩しよう。",
      target: "공원에서 산책이라도 할까?",
    },
  ];
  const items: OverlayItem[] = turns.map((turn, id) => ({
    id,
    type: "nonsolid",
    jp: id ? "時間を守ろう。" : "明日は会議だ。",
    ko: turn.target,
    bbox: { x: 0, y: 0, w: 50, h: 90 },
  }));
  expect(hasDialogueEcho(items, turns)).toBe(true);
  expect(hasDialogueEcho(items.slice().reverse(), turns)).toBe(false);
  items[0].jp = turns[0].source;
  expect(hasDialogueEcho(items, turns)).toBe(false);
  items[0].jp = "了解したよ。";
  items[0].ko = turns[0].target = "알겠어.";
  expect(hasDialogueEcho(items, turns)).toBe(false);
});

describe("Korean forms of address within a dialogue", () => {
  function scene(sources: string[], assigned?: string[]) {
    const f = example("今日は雨だ。", "오늘은 비가 와.");
    f.baseStyleGuide.characters = [
      { ...person("료", "남동생"), sourceNames: ["涼"], aliases: ["リョウ"] },
      {
        ...person("유나", "히로의 여동생"),
        sourceNames: ["由奈"],
        aliases: ["ユナ"],
      },
      { ...person("히로", "선배"), sourceNames: ["ヒロ"] },
    ];
    f.options.ocrHints = sources.map((ocrText, i) => ({ id: i + 1, ocrText }));
    if (assigned)
      f.options.dialogue.fixedBlocks = sources.map((sourceText, i) =>
        makeBlock(false, { id: String(i), speakerId: assigned[i], sourceText }),
      );
    function slots(lines = sources) {
      const prompt = fixedPrompt(f.build(), lines, {
        keepBlocksMode: Boolean(assigned),
      });
      return JSON.parse(prompt.split("fixedBlocks=")[1]) as {
        jp: string;
        speaker?: string;
        translationRule?: string;
        ifSameSpeakers?: string;
      }[];
    }
    return { ...f, slots };
  }

  it("binds repeated text in separate editor slots and keeps the source unaltered", () => {
    const jp = [
      "姉ちゃんも来る？",
      "姉ちゃんも来る？",
      "…兄さんだった。",
      "だって…姉さんじゃない。",
      "「お兄ちゃん」",
    ];
    const f = scene(jp, ["료", "유나", "유나", "료", "료"]);
    const slots = f.slots();
    expect(slots.map((slot) => slot.jp)).toEqual(jp);
    for (const [i, title] of ["누나", "언니", "오빠", "누나", "형"].entries())
      expect(slots[i].translationRule).toContain(JSON.stringify(title));
    expect(f.build().dialogue?.styleHints).toEqual([]);
    expect(f.slots(jp.slice().reverse())[0].translationRule).toBeUndefined();
  });

  it("respects a manual speaker even when an explicit text label disagrees", () => {
    const f = scene(["ユナ「兄さんが先に出た。」"], ["료"]);
    expect(f.slots()[0]).toMatchObject({
      speaker: "료",
      translationRule: expect.stringContaining('"형"'),
    });
    f.baseStyleGuide.characters[0].enabled = false;
    expect(f.slots()[0].translationRule).toBeUndefined();
  });

  it.each(["gemma", "openai-codex", "claude-code", "openai-api"])(
    "passes per-line address hints through whole-page OCR for %s",
    (modelProvider) => {
      const lines = ["姉さんも？", "姉さんも？"];
      const named = ["リョウ「姉さんも？」", "由奈：兄さんも？"];
      for (const [jp, assigned] of [
        [lines, ["료", "유나"]],
        [named, undefined],
      ] as [string[], string[] | undefined][]) {
        const f = scene(jp, assigned);
        const prompt = overlay.getOverlayPrompt({
          modelProvider,
          sourceLanguage: "ja",
          targetLanguage: "ko",
          ocrPipeline: "paddle-legacy",
          keepBlocksMode: Boolean(assigned),
          imageWidth: 100,
          imageHeight: 100,
          workContext: f.build(),
          ocrBboxHints: jp.map((ocrText, i) => ({
            id: i + 1,
            ocrText,
            x1: 1,
            y1: 1 + i * 50,
            x2: 99,
            y2: 49 + i * 50,
          })),
        });
        const slots = f.slots();
        for (const [index, slot] of slots.entries()) {
          const line = prompt
            .split("\n")
            .find((s) => s.startsWith(`candidate ${index + 1}:`));
          expect(line).toContain(
            "dialogue:" +
              JSON.stringify({
                speaker: slot.speaker,
                translationRule: slot.translationRule,
              }),
          );
          expect(slot.translationRule).toBeTruthy();
        }
      }
    },
  );

  it("links only explicit and unambiguous source labels, independently of OCR order", () => {
    const jp = [
      "リョウ「姉さんも？」",
      "由奈：兄さんも？",
      "リョウ、兄さんを呼んで。",
    ];
    const f = scene(jp);
    f.options.dialogue.sourceLanguage = "auto";
    const slots = f.slots(jp.slice().reverse());
    expect(slots[0].speaker).toBeUndefined();
    expect(slots[0].translationRule).toBeUndefined();
    expect(slots[1]).toMatchObject({
      speaker: "유나",
      translationRule: expect.stringContaining('"오빠"'),
    });
    expect(slots[2]).toMatchObject({
      speaker: "료",
      translationRule: expect.stringContaining('"누나"'),
    });
    f.baseStyleGuide.characters[2].aliases = ["リョウ"];
    expect(f.slots()[0].translationRule).toBeUndefined();
    f.baseStyleGuide.characters[1].origin = "ai";
    expect(f.slots()[1].speaker).toBeUndefined();
  });

  it("uses the corrected paired block only for its speaker and never transfers an ambiguous expression", () => {
    const f = scene(
      ["…お姉ちゃんが帰った。", "お姉ちゃんも帰った？"],
      ["료", "유나"],
    );
    f.baseStyleGuide.characters.forEach((c) => {
      c.note = "";
    });
    f.page.blocks = [
      makeBlock(false, {
        id: "first",
        speakerId: "료",
        sourceText: "さっき、お姉ちゃんを見た。",
        translatedText: "아까 **누나**를 봤어.",
        reviewStatus: "reviewed",
      }),
      makeBlock(false, {
        id: "next",
        speakerId: "료",
        sourceText: "お姉ちゃん、待って。",
        translatedText: "언니, 기다려.",
      }),
      makeBlock(false, {
        id: "last",
        speakerId: "유나",
        sourceText: "お姉ちゃん、どこ？",
        translatedText: "언니(누나), 어디야?",
      }),
    ];
    expect(f.slots()[0].translationRule).toContain('"누나"');
    expect(f.slots()[1].translationRule).toBeUndefined();
    f.page.blocks[0].reviewStatus = "draft";
    expect(f.slots()[0].translationRule).toBeUndefined();
  });

  it("limits anonymous continuity to the exact Japanese line and breaks at a silent page", () => {
    const f = scene(["あっ…お兄さんも？", "彼のお兄さんは？"]);
    f.page.blocks = [
      makeBlock(false, {
        sourceText: "お兄さん、こっち。",
        translatedText: "형, 여기.",
        reviewStatus: "reviewed",
      }),
    ];
    expect(f.slots()[0].ifSameSpeakers).toContain('"형"');
    expect(f.slots()[1].ifSameSpeakers).toBeUndefined();
    f.options.dialogue.pages = [{ ...f.page, blocks: [] }];
    expect(f.slots()[0].ifSameSpeakers).toBeUndefined();
  });

  it.each([
    "彼のお兄さんが来た。",
    "「兄ちゃんも」と彼女が言った。",
    "姉さんと姉さん",
    "姉さんって呼ぶな！",
    "お兄さん、いらっしゃいませ！",
    "兄弟だよ。",
    "ねえ、聞いてよ！",
  ])(
    "leaves third parties, reported speech and unrelated titles alone in %s",
    (jp) => {
      const f = scene([jp], ["료"]);
      expect(f.slots()[0].translationRule).toBeUndefined();
    },
  );

  it("keeps manually chosen terms, voices and omissions ahead of suggestions", () => {
    const f = scene(["…お兄さんも来る？"], ["료"]);
    f.baseStyleGuide.rules.prompt = "손님을 맞는 상황이다.";
    expect(f.slots()[0].translationRule).toBeUndefined();
    f.baseStyleGuide.rules.prompt = "형님으로 부른다.";
    expect(f.slots()[0].translationRule).toBeUndefined();
    f.baseStyleGuide.rules.prompt = "";
    f.baseStyleGuide.glossary.push({
      id: "x",
      source: "兄さん",
      target: "오라버니",
      category: "honorific",
      enabled: true,
      createdAt: now,
      updatedAt: now,
    });
    expect(f.slots()[0].translationRule).toBeUndefined();
    f.baseStyleGuide.glossary = [];
    f.options.dialogue.omissionTerms = ["お"];
    expect(f.slots()[0].translationRule).toBeUndefined();
    f.options.dialogue.omissionTerms = [];
    f.options.dialogue.sourceLanguage = "zh";
    expect(f.slots()[0].translationRule).toBeUndefined();
  });

  it("distinguishes both directions of an exchange and a third party", () => {
    const f = scene(
      ["ユナ、もう一度いい？", "涼、裏口は？", "ヒロ、行く？"],
      ["료", "유나", "료"],
    );
    f.page.blocks = [
      makeBlock(false, {
        id: "one",
        speakerId: "료",
        sourceText: "由奈、ありがとう。",
        translatedText: "유나, 고마워요.",
      }),
      makeBlock(false, {
        id: "two",
        speakerId: "유나",
        sourceText: "リョウ、お疲れ！",
        translatedText: "료, 수고했어.",
      }),
      makeBlock(false, {
        id: "three",
        speakerId: "료",
        sourceText: "ヒロ、ありがとう。",
        translatedText: "히로, 고마웠어.",
      }),
    ];
    const [forward, backward, third] = f.slots();
    expect(forward.translationRule).toContain("존댓말");
    expect(backward.translationRule).toContain("반말");
    expect(third.translationRule).toContain("반말");
    f.baseStyleGuide.rules.prompt = "학생회에서는 전부 반말을 유지한다.";
    expect(f.slots().every((slot) => !slot.translationRule)).toBe(true);
  });

  it("uses a reviewed honorific for this speaker instead of the default from their note", () => {
    const f = scene(["あっ…兄さんも来るんだ。"], ["료"]);
    f.page.blocks = [
      makeBlock(false, {
        speakerId: "료",
        sourceText: "兄さん、ありがとう。",
        translatedText: "형님, 고맙습니다.",
        reviewStatus: "reviewed",
      }),
    ];
    expect(f.slots()[0].translationRule).toContain('"형님"');
    f.page.blocks[0].reviewStatus = "draft";
    expect(f.slots()[0].translationRule).toContain('"형"');
  });

  it.each([
    ["성별: 여성", "언니"],
    ["남자", "누나"],
    ["여성", "언니"],
    ["성별：남성", "누나"],
  ])("uses only explicit gender metadata for %s", (note, word) => {
    const f = scene(["…姉さんも帰ったの？"], ["료"]);
    f.baseStyleGuide.characters[0].note = note;
    expect(f.slots()[0].translationRule).toContain(JSON.stringify(word));
    f.baseStyleGuide.characters[0].note = note + "으로 오해받았다";
    expect(f.slots()[0].translationRule).toBeUndefined();
  });

  it("does not turn a quoted competing pair into a rule for the next page", () => {
    const f = scene(["お兄さんも来るの？"]);
    f.page.blocks = [
      makeBlock(false, {
        sourceText: "お兄さん、すごい！",
        translatedText: "형(오빠), 대단해!",
        reviewStatus: "reviewed",
      }),
    ];
    for (const translatedText of [
      "형(오빠), 대단해!",
      "형/오빠, 대단해!",
      "형과 오빠는 다른 호칭이야.",
    ]) {
      f.page.blocks[0].translatedText = translatedText;
      expect(f.slots()[0].ifSameSpeakers).toBeUndefined();
    }
  });
  it.each([
    ["それじゃにいちゃんに渡して。", "ニーチャンっ！", "형"],
    ["やっぱりお姉さんも？", "オネエサン待って！", "언니"],
    ["さっきねぇちゃんもいたよ。", "今日は姉ちゃんしかいない。", "누나"],
    ["お兄様なら知ってる。", "今朝お兄さまに聞いた？", "오라버니"],
  ])(
    "ties an unpunctuated title to the exact current line in %s",
    (previous, current, title) => {
      const f = scene([current, "また明日ね。"]);
      f.page.blocks = [
        makeBlock(false, {
          sourceText: previous,
          translatedText: title + "!",
          reviewStatus: "reviewed",
        }),
      ];
      const slots = f.slots(["また明日ね。", current]);
      expect(slots[0].ifSameSpeakers).toBeUndefined();
      expect(slots[1]).toMatchObject({
        jp: current,
        ifSameSpeakers: expect.stringContaining(JSON.stringify(title)),
      });
      expect(slots[1].speaker).toBeUndefined();
      expect(slots[1].translationRule).toBeUndefined();
      expect(f.page.blocks[0].sourceText).toBe(previous);
      expect(f.build().dialogue?.styleHints.map((hint) => hint.source)).toEqual(
        [current],
      );
    },
  );

  it("honors distinct registers and conflicting corrections across kana spellings", () => {
    const f = scene(["ネエチャンっ！", "姉さんっ！", "お姉ちゃんっ！"]);
    f.page.blocks = [
      makeBlock(false, {
        id: "one",
        sourceText: "姉ちゃん、こっち。",
        translatedText: "누나, 여기.",
        reviewStatus: "reviewed",
      }),
      makeBlock(false, {
        id: "two",
        sourceText: "ねえちゃんも？",
        translatedText: "언니도?",
        reviewStatus: "reviewed",
      }),
      makeBlock(false, {
        id: "three",
        sourceText: "姉さんが来た！",
        translatedText: "누님이 왔다!",
      }),
    ];
    const slots = f.slots();
    expect(slots[0].ifSameSpeakers).toBeUndefined();
    expect(slots[1].ifSameSpeakers).toContain('"누님"');
    expect(slots[2].ifSameSpeakers).toBeUndefined();
  });

  it("uses explicit labels in unassigned editor slots while protecting manual and disabled assignments", () => {
    const f = scene(
      [
        "ユナ「兄ちゃんも？」",
        "由奈：兄ちゃんも？",
        "兄ちゃんも？",
        "リョウ「兄ちゃんも？」",
      ],
      ["료", "", "", "히로"],
    );
    f.baseStyleGuide.characters[2].enabled = false;
    const slots = f.slots();
    expect(slots[0]).toMatchObject({
      speaker: "료",
      translationRule: expect.stringContaining('"형"'),
    });
    expect(slots[1]).toMatchObject({
      speaker: "유나",
      translationRule: expect.stringContaining('"오빠"'),
    });
    expect(slots[2].translationRule).toBeUndefined();
    expect(slots[3].translationRule).toBeUndefined();
  });

  it("keeps a voice tied to its original listener and never infers family from a change of addressee", () => {
    const f = scene(
      ["由奈、姉さんが来るよ。", "ヒロ、姉さんが来るよ。"],
      ["료", "료"],
    );
    f.baseStyleGuide.characters[0].note = "";
    f.page.blocks = [
      makeBlock(false, {
        speakerId: "료",
        sourceText: "ユナ、姉さんは？",
        translatedText: "유나, 누님은?",
        reviewStatus: "reviewed",
      }),
    ];
    expect(f.slots()[0].translationRule).toContain('"누님"');
    expect(f.slots()[1].translationRule).toBeUndefined();
  });

  it.each([
    "兄ちゃん達が来る。",
    "先輩の…お兄さんが来た。",
    "僕が兄さんだ。",
    "健太兄ちゃんも来る。",
    "彼女は姉ちゃんって言った。",
    "お姉さん、ご注文は？",
    "姉さん女房だよ。",
  ])("keeps relationships ambiguous in %s", (jp) => {
    const f = scene([jp], ["료"]);
    expect(f.slots()[0].translationRule).toBeUndefined();
  });

  it("respects a glossary alias in a different script and keeps bare AI titles out of the name glossary", () => {
    const f = scene(["オニーチャンっ！"], ["료"]);
    f.baseStyleGuide.glossary = [
      {
        id: "user",
        source: "お兄ちゃん",
        target: "오라버니",
        category: "honorific",
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "term",
        source: "駅前",
        target: "역 앞",
        aliases: ["オニーチャン", "えきまえ"],
        origin: "ai",
        category: "term",
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
    ];
    expect(f.slots()[0].translationRule).toBeUndefined();
    expect(
      f.build().styleGuide.glossary.find((row) => row.id === "term")?.aliases,
    ).toEqual(["えきまえ"]);
    f.baseStyleGuide.glossary[0].enabled = false;
    expect(f.slots()[0].translationRule).toContain('"형"');
  });

  it("recognizes stored guidance without guessing an ordinal from free text", () => {
    const f = scene(["お兄ちゃんも？", "姉ちゃんは？"]);
    f.baseStyleGuide.rules.prompt =
      "둘째 화자는 남동생이다. 첫 번째는 여동생이다.";
    const lines = fixedPrompt(f.build(), ["お兄ちゃんも？", "姉ちゃんは？"], {
      keepBlocksMode: false,
    });
    expect(lines).toContain("화자 순서");
    expect(lines).toContain(JSON.stringify(f.baseStyleGuide.rules.prompt));
    expect(
      f.slots().every((slot) => !slot.speaker && !slot.translationRule),
    ).toBe(true);
    f.baseStyleGuide.rules.prompt = "고객에게 처음 인사한다.";
    const shop = fixedPrompt(f.build(), ["お兄ちゃんも？", "姉ちゃんは？"], {
      keepBlocksMode: false,
    });
    expect(shop).toContain("손님");
    expect(shop).not.toContain("화자 순서");
  });

  it("ignores a stale summary and turns containing markup after an edit", () => {
    const f = example();
    f.memory.visualSummary = "수정 전 추정 장면";
    f.memory.visualSummarySource = "ai";
    f.page.blocks[0].translatedText = "누나 <skip>";
    const context = f.build();
    expect(context.storyMemory.pages).toEqual([]);
    expect(context.dialogue).toBeUndefined();
  });

  it("never resolves a saved speaker to a duplicate display name, an oversized name or an AI-only title", () => {
    const f = scene(["…兄さんも？"], ["료"]);
    f.baseStyleGuide.characters[0].targetName = "";
    f.baseStyleGuide.characters[1].targetName = "료";
    f.baseStyleGuide.characters[2].targetName = "가".repeat(41);
    f.baseStyleGuide.characters.push({
      ...person("오빠", "추정"),
      origin: "ai",
      sourceNames: ["オニーチャン"],
    });
    expect(f.build().styleGuide.characters).toHaveLength(3);
    expect(f.slots()[0].speaker).toBeUndefined();
    expect(f.slots()[0].translationRule).toBeUndefined();
  });

  it("keeps a reviewed tone for one known listener in a legacy guide without free-text rules", () => {
    const f = scene(
      ["由奈、また来ていい？", "姉さん" + "あ".repeat(160)],
      ["료", "료"],
    );
    delete f.baseStyleGuide.rules.prompt;
    delete f.baseStyleGuide.characters[0].note;
    delete f.options.dialogue.targetLanguage;
    f.page.blocks = [
      makeBlock(false, {
        id: "approved",
        speakerId: "료",
        sourceText: "ユナ、ありがとう。",
        translatedText: "유나, 고마워요.",
        reviewStatus: "reviewed",
      }),
      makeBlock(false, {
        id: "draft",
        speakerId: "료",
        sourceText: "由奈、もう着いた？",
        translatedText: "유나, 도착했어?",
      }),
    ];
    const [first, oversized] = f.slots();
    expect(first.translationRule).toContain("존댓말");
    expect(oversized.translationRule).toBeUndefined();
  });

  it.each([
    [["갑니다.", "뭡니까?"], "합니다체"],
    [["오십시오."], "합니다체"],
    [["알겠어요.", "가시죠."], "해요체"],
    [["알겠어요.", "갑니다."], "존댓말"],
    [["왔어.", "갈게."], "반말"],
    [["갈게.", "갑니다."], ""],
  ] as const)("uses only the shared register in %j", (targets, expected) => {
    const f = scene(["由奈、出ますか？", "ヒロ、出ますか？"], ["료", "료"]);
    f.page.blocks = targets.map((translatedText, i) =>
      makeBlock(false, {
        id: String(i),
        speakerId: "료",
        sourceText: "ユナ、出ます",
        translatedText,
      }),
    );
    const [same, other] = f.slots();
    expect(other.translationRule).toBeUndefined();
    if (!expected) return expect(same.translationRule).toBeUndefined();
    expect(same.translationRule).toContain(expected);
    expect(same.translationRule).not.toContain("반드시");
    if (expected === "존댓말")
      expect(same.translationRule).not.toMatch(/합니다체|해요체/u);
  });

  it("does not pin a formal style to a speaker without an identified listener", () => {
    const f = scene(["また来ますか？"], ["료"]);
    Object.assign(f.page.blocks[0], {
      speakerId: "료",
      sourceText: "また来ます",
      translatedText: "다시 옵니다.",
    });
    const rule = f.slots()[0].translationRule;
    expect(rule).toContain("존댓말");
    expect(rule).not.toMatch(/합니다체|해요체|반드시/u);
  });

  it("does not select one form from a nonfamilial title or quoted correction", () => {
    const f = scene(
      ["오래된 표지", "彼の…兄さんは？", "お兄さん達は？", "姉ちゃんっ！"],
      ["료", "료", "료", "료"],
    );
    f.baseStyleGuide.characters[0].note = "";
    f.page.blocks = [
      makeBlock(false, {
        speakerId: "료",
        sourceText: "姉ちゃんはどこ？",
        translatedText: "누나/언니는 어디야?",
      }),
    ];
    expect(f.slots().every((slot) => !slot.translationRule)).toBe(true);
  });

  it("retains dialogue examples but skips an anonymous casual cue when another line is polite", () => {
    const f = scene(["じゃあ兄さんも来るよ！", "次は音楽です。"]);
    f.page.blocks = [
      makeBlock(false, {
        sourceText: "兄さん、早く！",
        translatedText: "형, 빨리!",
      }),
    ];
    expect(f.build().dialogue?.turns).toHaveLength(1);
    expect(f.slots().every((slot) => !slot.ifSameSpeakers)).toBe(true);
    const formal = ["兄さんは来ますか？", "次は音楽です。"];
    f.options.ocrHints = formal.map((ocrText, i) => ({ id: i + 1, ocrText }));
    expect(f.slots(formal)[0].ifSameSpeakers).toContain('"형"');
    const named = scene(["ユナ「兄さんは？」", "次は音楽です。"]);
    expect(named.slots()[0].translationRule).toContain('"오빠"');
  });

  it("preserves the previous example without selecting one of several anonymous speakers", () => {
    const jp = ["だって兄ちゃんも？", "兄ちゃんはまだだよ。"];
    const f = scene(jp);
    f.page.blocks = [
      makeBlock(false, {
        sourceText: "兄ちゃん、早く！",
        translatedText: "형, 빨리!",
        reviewStatus: "reviewed",
      }),
    ];
    expect(f.build().dialogue?.turns).toHaveLength(1);
    expect(f.slots().every((slot) => !slot.ifSameSpeakers)).toBe(true);
    f.options.ocrHints = [{ id: 1, ocrText: jp[0] }];
    expect(f.slots([jp[0]])[0].ifSameSpeakers).toContain('"형"');
  });
});

describe("selective dialogue examples for the current Japanese line", () => {
  const title = "ミレイ嬢";
  const reading = "미레이 영애";
  function chain(source = "それではミレイ嬢の番だ", earlier = title) {
    const f = example(earlier, reading);
    const blocks = ["その後", "さて", "話を続けて", "わかった"].map(
      (sourceText, i) =>
        makeBlock(false, {
          id: "r" + i,
          sourceText,
          translatedText: ["그 후", "그럼", "계속 말해", "알았어"][i],
        }),
    );
    const previous = {
      ...f.page,
      id: "near",
      blocks,
      blockOrder: blocks.map((b) => b.id),
    };
    f.options.pageIndex = 2;
    f.options.dialogue.pages = [f.page, previous];
    f.options.ocrHints = [{ id: 1, ocrText: source }];
    f.options.dialogue.fixedBlocks = [makeBlock(false, { sourceText: source })];
    const targets = () => f.build().dialogue?.turns.map((t) => t.target);
    return { ...f, blocks, previous, targets };
  }

  it("recovers just the missing name example and keeps the three newest replies and fixed slot", () => {
    const source = "それではﾐﾚｲ嬢の番だ";
    const f = chain(source);
    const saved = structuredClone(f.options);
    const context = f.build();
    expect(f.targets()).toEqual([reading, "그럼", "계속 말해", "알았어"]);
    expect(context.dialogue?.turns.map((t) => t.page)).toEqual([1, 2, 2, 2]);
    expect(context.dialogue?.styleHints).toEqual([]);
    const prompt = fixedPrompt(context, [source]);
    expect(prompt).toContain('"ミレイ嬢" → "미레이 영애"');
    expect(JSON.parse(prompt.split("fixedBlocks=")[1])).toEqual([
      expect.objectContaining({ jp: source }),
    ]);
    expect(f.options).toEqual(saved);
    f.options.dialogue.pages = [f.page, null];
    expect(f.build().dialogue).toBeUndefined();
  });

  it.each([
    ["ミレイさん", title],
    ["大ミレイ嬢のご家族", "アミレイ嬢"],
    ["ミレイ殿", "ミレイ殿下"],
    ["ミレイ様子", "ミレイ様"],
    ["オレ様", "オレ様"],
    ["ニイ君", "ニイ君"],
    ["姉さんも" + title, title],
    ["お兄ちゃんと" + title, title],
    [title, "姉さんが" + title],
    [title, "ミレイちゃんと田中さん"],
  ])("does not infer identities or mix titles for %s / %s", (source, prior) => {
    expect(chain(source, prior).targets()).not.toContain(reading);
  });

  it("preserves selected evidence, reviewed translations, assigned voices and omissions", () => {
    for (const i of [0, 1]) {
      const f = chain();
      f.blocks[i].sourceText = title;
      f.blocks[i].translatedText = "미레이 양";
      expect(f.targets()).toContain("미레이 양");
      expect(f.targets()).not.toContain(reading);
    }
    const f = chain();
    const baseline = ["그 후", "그럼", "계속 말해", "알았어"];
    f.blocks[0].sourceText = "ユリさんも？";
    expect(f.targets()).toContain(reading);
    f.blocks[0].sourceText = "お兄さんは？";
    expect(f.targets()).toEqual(baseline);
    f.blocks[0].sourceText = "その後";
    f.blocks[0].reviewStatus = "reviewed";
    expect(f.targets()).toEqual(baseline);
    f.blocks[0].reviewStatus = "draft";
    f.baseStyleGuide.characters = [person("민지", "")];
    f.blocks[0].speakerId = "민지";
    expect(f.targets()).toEqual(baseline);
    f.blocks[0].speakerId = undefined;
    f.page.blocks[0].speakerId = "민지";
    expect(f.targets()).toEqual(baseline);
    f.page.blocks[0].speakerId = undefined;
    f.options.dialogue.omissionTerms = [title];
    expect(f.targets()).toEqual(baseline);
    f.options.dialogue.omissionTerms = [];
    f.options.dialogue.sourceLanguage = "zh";
    expect(f.targets()).toEqual(baseline);
  });

  it("keeps explicit names and aliases authoritative, including legacy guides", () => {
    const f = chain();
    const char = person("미레이", "");
    f.baseStyleGuide.characters = [{ ...char, sourceNames: ["ミレイ"] }];
    expect(f.targets()).not.toContain(reading);
    f.baseStyleGuide.characters = [{ ...char, aliases: [title] }];
    expect(f.targets()).not.toContain(reading);
    f.baseStyleGuide.characters = [
      { ...char, enabled: false },
      { ...char, id: "ai", origin: "ai" },
    ];
    f.baseStyleGuide.glossary = [
      {
        id: "g",
        source: "ミレイ",
        target: "미레",
        category: "character",
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
    ];
    expect(f.targets()).not.toContain(reading);
    const term = f.baseStyleGuide.glossary[0];
    term.source = "別名";
    term.aliases = ["ﾐﾚｲ嬢"];
    expect(f.targets()).not.toContain(reading);
    term.enabled = false;
    f.baseStyleGuide.rules.prompt = "ミレイ는 미레로 쓴다.";
    expect(f.targets()).not.toContain(reading);
    delete f.baseStyleGuide.rules.prompt;
    f.baseStyleGuide.glossary.push({
      ...term,
      id: "imported",
      enabled: true,
      origin: "ai",
    });
    expect(f.targets()).toContain(reading);
  });

  it("does not add a turn at the expense of the 240-character budget", () => {
    const f = chain();
    for (const b of f.blocks.slice(1))
      b.translatedText = "가".repeat(66) + b.id;
    f.page.blocks[0].translatedText = reading + "에 대해 ".repeat(14);
    expect(f.targets()?.length).toBe(4);
    expect(f.targets()?.[0]).toBe("그 후");
  });

  it.each(["sound", "sign_ui_title", "narration", "needs_review"] as const)(
    "excludes %s from current examples",
    (kind) => {
      const f = chain();
      const block = f.options.dialogue.fixedBlocks?.[0];
      if (!block) throw Error("Missing fixed line");
      if (kind === "sound") block.textRole = kind;
      else if (kind === "needs_review") block.reviewStatus = kind;
      else block.fontRole = kind;
      expect(f.targets()).not.toContain(reading);
    },
  );
});

describe("anonymous register suggestions", () => {
  function follow(
    source: string,
    previous = "聞こえた",
    translation = "알겠어요.",
  ) {
    const f = example(previous, translation);
    f.options.ocrHints = [{ id: 1, ocrText: source }];
    f.options.dialogue.fixedBlocks = [makeBlock(false, { sourceText: source })];
    return f;
  }
  it.each([
    "燃えろ",
    "ギィイイイ！",
    "助けに来たぞ",
    "この状況で眠れるわけないだろー！？",
    "こうして試験は終わった",
    "関所エルマン橋",
    "おおおおおッ",
  ])("avoids forcing a carried-over polite ending for %s", (source) => {
    const ctx = follow(source).build();
    expect(ctx.dialogue?.styleHints).toEqual([]);
    expect(ctx.dialogue?.turns).toHaveLength(1);
    expect(fixedPrompt(ctx, [source])).not.toContain("ifSameSpeakers");
  });
  it.each([
    ["また来てもいい？", "昨日はありがとう", "감사했습니다.", "존댓말"],
    ["また来ますか？", "出ました", "나왔습니다.", "존댓말"],
    ["そこから見えるね", "分かった", "정했어.", "반말"],
    ["迎えに来たぞ", "来るよ", "갈게.", "반말"],
  ])(
    "keeps a conditional reference to adjacent speech in %s",
    (source, previous, target, expected) => {
      const f = follow(source, previous, target);
      const prompt = fixedPrompt(f.build(), [source]);
      expect(prompt).toContain("ifSameSpeakers");
      expect(prompt).toContain(expected);
      expect(prompt).not.toContain("반드시 ‘-요?’");
    },
  );
  it("does not inherit a more distant ending, even from reviewed or named lines", () => {
    const f = follow("今行っていい？");
    const add = makeBlock(false, {
      id: "next",
      sourceText: "それは",
      translatedText: "그건...",
    });
    f.page.blocks.push(add);
    expect(f.build().dialogue?.styleHints).toEqual([]);
    add.sourceText = "由奈、ありがとう";
    add.translatedText = "유나, 고마워요.";
    f.baseStyleGuide.characters = [
      { ...person("유나", ""), sourceNames: ["由奈"] },
    ];
    expect(f.build().dialogue?.styleHints).toEqual([]);
    add.speakerId = "유나";
    add.sourceText = "ありがとう";
    expect(f.build().dialogue?.styleHints).toEqual([]);
    f.page.blocks = Array.from({ length: 4 }, (_, i) =>
      makeBlock(false, {
        id: String(i),
        sourceText: "昔" + i,
        translatedText: "감사해요.",
        reviewStatus: "reviewed",
      }),
    ).concat(add);
    expect(f.build().dialogue?.turns).toHaveLength(4);
    expect(f.build().dialogue?.styleHints).toEqual([]);
  });
  it("skips ambiguous duplicate slots even when OCR deduplicates their source", () => {
    const f = follow("今行っていい？");
    f.options.dialogue.fixedBlocks = [makeBlock(false), makeBlock(false)];
    expect(f.build().dialogue?.styleHints).toEqual([]);
  });

  it.each([
    "갑니다.",
    "됩니다!",
    "봅니까?",
    "뭡니까？",
    "겁니까?",
    "됩니까…?",
    "괜찮습니까?",
    "오셨습니까?".normalize("NFD"),
  ])("recognizes formal endings with the final consonant in %s", (target) => {
    const f = follow("明日も行きますか？", "行きます", target);
    expect(f.build().dialogue?.styleHints[0]?.text).toContain("존댓말");
    expect(f.page.blocks[0].translatedText).toBe(target);
  });

  it.each([
    "보니까...",
    "그러니까!",
    "거기 있으니까",
    "그게 아니니까",
    "다시 보니깐",
  ])(
    "does not mistake the connective in %s for a formal question",
    (target) => {
      expect(
        follow("それでもいい？", "それで", target).build().dialogue?.styleHints,
      ).toEqual([]);
    },
  );
});
