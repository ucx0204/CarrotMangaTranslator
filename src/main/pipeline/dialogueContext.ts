import { resolvePageBlocksForReading } from "../../shared/blockReadingOrder";
import { describeLetteringText } from "../../shared/letteringTextStructure";
import {
  applyGlossaryOmissionToTranslation,
  omitGlossaryTermsFromSource,
} from "../../shared/glossaryOmission";
import {
  isJapaneseLanguageCode,
  isKoreanLanguageCode,
  resolveSourceReadingDirection,
} from "../../shared/translationLanguages";
import { DEFAULT_TARGET_LANGUAGE } from "../../shared/translationLanguageDefaults";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import type {
  CharacterProfile,
  PageStoryMemory,
  PromptWorkContext,
  WorkStyleGuide,
} from "../../shared/workContextTypes";
import { evidenceContains } from "./pageContextEvidence";
import { buildPageStoryMemory } from "./storyMemoryBuilder";
import {
  isGenericSiblingTitle,
  missingAddressExample,
} from "./dialogueAddress";
import { dialogueStyleHints } from "./dialogueStyle";

export type DialoguePageInput = {
  pages: readonly (MangaPage | null)[];
  fixedBlocks?: readonly TranslationBlock[];
  sourceLanguage?: string;
  targetLanguage?: string;
  omissionTerms: string[];
  sources?: string[];
};

type Dialogue = NonNullable<PromptWorkContext["dialogue"]>;
type Turn = Dialogue["turns"][number];

// Titles help retrieve examples, never establish a speaker or decide the translation.
const BROTHER =
  /兄(?!弟)|(?:お|あ)にい|(?:に[いぃー]|ニ[イィー])(?:さん|ちゃん|様|さま|チャン|サン|サマ)/u;
const SISTER =
  /姉(?!妹)|おねえ|(?:ね[えぇー]|ネ[エェー])(?:さん|ちゃん|様|さま|チャン|サン|サマ)/u;
const MAX_TURNS = 4;
const MAX_TURN_CHARS = 240;

export function adaptDialogueContext(
  context: PromptWorkContext,
  input: DialoguePageInput,
  pageIndex: number,
  pageId: string,
  evidence: string[],
): PromptWorkContext {
  if (!isKoreanLanguageCode(input.targetLanguage ?? DEFAULT_TARGET_LANGUAGE))
    return context;
  const guide = filterGenericAiTitles(context.styleGuide);
  const characters = guide.characters.filter(
    (entry) => entry.enabled !== false,
  );
  const names = speakerNames(characters);
  const speakers: Dialogue["speakers"] = {};
  input.fixedBlocks?.forEach((block, index) => {
    const speaker = names.get(block.speakerId ?? "");
    if (speaker) speakers[index + 1] = speaker;
  });
  const sources = sourceLines(input);
  const history = collectTurns(
    input,
    names,
    pageIndex,
    pageId,
    context.recentPageCount,
  );
  const turns = selectTurns(
    history,
    speakers,
    evidence,
    input.fixedBlocks?.length,
  );
  const relationships = relevantNotes(characters, speakers, turns, evidence);
  const hints = dialogueStyleHints(
    guide,
    speakers,
    turns,
    sources,
    names,
    history[0],
    input.fixedBlocks,
  );
  const examples =
    hints.styleHints.length || input.fixedBlocks?.some((b) => b.speakerId)
      ? turns
      : preferNameExample(turns, history, sources, guide);
  return {
    ...context,
    styleGuide: guide,
    storyMemory: {
      ...context.storyMemory,
      pages: context.storyMemory.pages.flatMap((memory) =>
        sceneNotes(memory, input.pages[memory.pageIndex]),
      ),
    },
    ...(turns.length ||
    relationships.length ||
    Object.keys(speakers).length ||
    hints.styleHints.length
      ? { dialogue: { turns: examples, speakers, relationships, ...hints } }
      : {}),
  };
}

function sourceLines(input: DialoguePageInput) {
  if (
    input.sourceLanguage &&
    input.sourceLanguage !== "auto" &&
    !isJapaneseLanguageCode(input.sourceLanguage)
  )
    return [];
  const nonDialogue = new Set(
    input.fixedBlocks
      ?.filter(nonDialogueRole)
      .map((b) => oneLine(b.sourceText)),
  );
  return (input.sources ?? []).flatMap((source) => {
    if (nonDialogue.has(source)) return [];
    const omitted = omitGlossaryTermsFromSource(source, input.omissionTerms);
    return omitted.matchedTerms.some((term) => /[\p{L}\p{N}]/u.test(term))
      ? []
      : [omitted.text];
  });
}

// Never promote a single machine translation of お兄ちゃん into a book-wide rule.
// User entries and omissions remain authoritative, including legacy entries.
function filterGenericAiTitles(guide: WorkStyleGuide): WorkStyleGuide {
  const specific = (term: string) => !isGenericSiblingTitle(term);
  return {
    ...guide,
    glossary: guide.glossary.flatMap((entry) => {
      if (entry.origin !== "ai" || !entry.target.trim()) return [entry];
      if (!specific(entry.source)) return [];
      return [{ ...entry, aliases: entry.aliases?.filter(specific) }];
    }),
    characters: guide.characters.flatMap((entry) => {
      if (entry.origin !== "ai") return [entry];
      const sourceNames = entry.sourceNames.filter(specific);
      if (entry.sourceNames.length && !sourceNames.length) return [];
      return [
        { ...entry, sourceNames, aliases: entry.aliases?.filter(specific) },
      ];
    }),
  };
}

function speakerNames(characters: CharacterProfile[]) {
  const names = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const character of characters) {
    const name = oneLine(character.targetName || character.displayName);
    if (!name || name.length > 40) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
    names.set(character.id, name);
  }
  for (const [id, name] of names) if (counts.get(name) !== 1) names.delete(id);
  return names;
}

function oneLine(value: string) {
  return value.replace(/\s+/gu, " ").trim();
}

function relevantNotes(
  characters: CharacterProfile[],
  speakers: Dialogue["speakers"],
  turns: Turn[],
  evidence: string[],
) {
  const current = new Set(Object.values(speakers));
  const prior = new Set(turns.map((turn) => turn.speaker));
  const notes: string[] = [];
  for (const person of characters) {
    const name = oneLine(person.targetName || person.displayName);
    const aliases = person.aliases ?? [];
    const mentioned = [...person.sourceNames, ...aliases].some((term) =>
      evidenceContains(evidence, term),
    );
    if (!current.has(name) && !prior.has(name) && !mentioned) continue;
    const note = oneLine(person.note ?? "");
    const alias = aliases.filter((term) => evidenceContains(evidence, term));
    if (!note && !alias.length) continue;
    const detail = [name, ...alias, note].filter(Boolean).join(" · ");
    notes.push((person.origin === "ai" ? "AI " : "") + detail.slice(0, 96));
    if (notes.length === 3) break;
  }
  return notes;
}

function collectTurns(
  input: DialoguePageInput,
  names: Map<string, string>,
  pageIndex: number,
  pageId: string,
  recentPageCount: number,
) {
  const turns: Turn[] = [];
  const direction = resolveSourceReadingDirection(input.sourceLanguage);
  for (let back = 1; back <= Math.min(2, recentPageCount, pageIndex); back++) {
    const page = input.pages[pageIndex - back];
    if (!page || page.id === pageId || page.analysisStatus !== "completed")
      break;
    const before = turns.length;
    for (const block of resolvePageBlocksForReading(
      page,
      direction,
    ).reverse()) {
      const turn = readTurn(block, pageIndex - back + 1, input.omissionTerms);
      if (!turn) continue;
      const speaker = names.get(block.speakerId ?? "");
      if (speaker) turn.speaker = speaker;
      turns.push(turn);
    }
    // A failed, silent or unverified page is a break in the dialogue.
    if (turns.length === before) break;
  }
  return turns;
}

function nonDialogueRole(block: TranslationBlock): boolean {
  return (
    block.textRole === "sound" ||
    block.fontRole?.startsWith("sfx_") ||
    block.fontRole === "sign_ui_title" ||
    block.fontRole === "narration" ||
    block.reviewStatus === "needs_review"
  );
}

function isExcluded(block: TranslationBlock): boolean {
  return (
    nonDialogueRole(block) ||
    !block.sourceText ||
    !block.translatedText ||
    block.sourceText.length > 160 ||
    block.translatedText.length > 1024
  );
}

function readTurn(
  block: TranslationBlock,
  page: number,
  omissionTerms: string[],
): Turn | undefined {
  if (isExcluded(block)) return;
  const omitted = omitGlossaryTermsFromSource(block.sourceText, omissionTerms);
  if (omitted.matchedTerms.some((term) => /[\p{L}\p{N}]/u.test(term))) return;
  const source = oneLine(omitted.text);
  const lettering = describeLetteringText(block.translatedText);
  const target = oneLine(
    applyGlossaryOmissionToTranslation({
      sourceText: block.sourceText,
      translatedText: lettering.text,
      terms: omissionTerms,
    }),
  );
  if (
    !/\p{L}/u.test(source) ||
    !lettering.hangul.length ||
    source === target ||
    source.length + target.length > 128 ||
    /[<>]/u.test(source + target) ||
    omissionTerms.some((term) => source.includes(term) || target.includes(term))
  )
    return;
  return {
    page,
    source,
    target,
    ...(block.reviewStatus === "reviewed" ? { reviewed: true } : {}),
  };
}

function mentionsSibling(text: string) {
  return BROTHER.test(text) || SISTER.test(text);
}

function preferNameExample(
  selected: Turn[],
  history: Turn[],
  sources: string[],
  guide: WorkStyleGuide,
) {
  if (
    selected.length !== MAX_TURNS ||
    history.length <= MAX_TURNS ||
    selected.some((turn) => turn.reviewed || turn.speaker) ||
    sources.some(mentionsSibling) ||
    mentionsSibling(selected[0].source)
  )
    return selected;
  const relevant = missingAddressExample(guide, sources, selected);
  if (!relevant) return selected;
  const recent = selected.slice(1);
  const room =
    MAX_TURN_CHARS -
    recent.reduce((n, row) => n + row.source.length + row.target.length, 0);
  const candidate = history.find(
    (turn) =>
      !turn.speaker &&
      turn.source.length + turn.target.length <= room &&
      !mentionsSibling(turn.source) &&
      relevant(turn),
  );
  return candidate ? [candidate, ...recent] : selected;
}

function selectTurns(
  turns: Turn[],
  speakers: Dialogue["speakers"],
  evidence: string[],
  blockCount?: number,
) {
  const known = Object.values(speakers);
  const allKnown = known.length > 0 && known.length === blockCount;
  const titles = [BROTHER, SISTER].filter((pattern) =>
    evidence.some((text) => pattern.test(text)),
  );
  const ranked = turns
    .map((turn, index) => {
      const sameSpeaker = turn.speaker && known.includes(turn.speaker);
      const title = titles.some((pattern) => pattern.test(turn.source));
      const score =
        (sameSpeaker ? 8 : 0) +
        (title ? 4 : 0) +
        (turn.reviewed ? 2 : 0) +
        (turn.page === turns[0].page ? 1 : 0);
      return { turn, index, score, skip: allKnown && !sameSpeaker };
    })
    .sort((a, b) => b.score - a.score || a.index - b.index);
  let remaining = MAX_TURN_CHARS;
  const chosen = new Map<string, (typeof ranked)[number]>();
  for (const row of ranked) {
    const { speaker, source, target } = row.turn;
    const size = (speaker?.length ?? 0) + source.length + target.length;
    const key = JSON.stringify([speaker, source, target]);
    if (row.skip || size > remaining || chosen.has(key)) continue;
    chosen.set(key, row);
    remaining -= size;
    if (chosen.size >= MAX_TURNS) break;
  }
  return [...chosen.values()]
    .sort((a, b) => b.index - a.index)
    .map(({ turn }) => turn);
}

// Text digests are independently compacted and cannot safely be zipped. Retain
// actual scene notes but do not replay stale or duplicate raw translations.
function sceneNotes(
  memory: PageStoryMemory,
  live: MangaPage | null | undefined,
) {
  if (!live && memory.pageIndex >= 0) return [memory];
  const stale = live && changedSinceSummary(memory, live);
  const visualSummary =
    stale && memory.visualSummarySource === "ai"
      ? undefined
      : memory.visualSummary;
  const summary = !stale && hasSceneSummary(memory) ? memory.summary : "";
  if (!summary && !visualSummary) return [];
  return [{ ...memory, visualSummary, summary, translatedDigest: "" }];
}

function hasSceneSummary(memory: PageStoryMemory) {
  return (
    memory.textEvidence?.method === "reviewed-page-text" ||
    !memory.translatedDigest.startsWith(memory.summary.replace(/\.\.\.$/u, ""))
  );
}

function changedSinceSummary(
  memory: PageStoryMemory,
  page: MangaPage,
): boolean {
  const fresh = buildPageStoryMemory({ page, pageIndex: memory.pageIndex });
  return (
    memory.sourceDigest !== fresh.sourceDigest ||
    memory.translatedDigest !== fresh.translatedDigest
  );
}
