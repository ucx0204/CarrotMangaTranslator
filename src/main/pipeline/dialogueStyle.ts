import type {
  CharacterProfile,
  PromptWorkContext,
  WorkStyleGuide,
} from "../../shared/workContextTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import { characterVoiceText } from "../../shared/workContextInstructions";
import { buildNameIndex, normalizeEvidence } from "./pageContextEvidence";
import { addressHints } from "./dialogueAddress";

type Dialogue = NonNullable<PromptWorkContext["dialogue"]>;
type Turn = Dialogue["turns"][number];

function participantIndex(guide: WorkStyleGuide, names: Map<string, string>) {
  const people = guide.characters.filter((person) => person.enabled !== false);
  const byId = new Map(people.map((person) => [person.id, person]));
  const byName = new Map([...names].map(([id, name]) => [name, byId.get(id)]));
  const aliases = buildNameIndex(people, (person) => [
    ...person.sourceNames,
    ...(person.aliases ?? []),
  ]);
  function resolve(label: string) {
    if (/^(?:俺|私|僕|わたし|ぼく|あなた|君|兄|姉|先生|先輩)$/u.test(label))
      return;
    const matches = aliases.get(normalizeEvidence(label));
    if (matches?.size !== 1) return;
    const id = [...matches][0];
    if (byId.get(id)?.origin !== "ai") return names.get(id);
  }
  return { byName, resolve };
}
type Participants = ReturnType<typeof participantIndex>;

/** A name mentioned in a speech balloon does not identify its speaker. Only
 * use an explicit label for an unambiguous enabled character. A saved editor
 * assignment always wins, even if the source has a conflicting label. */
function lineInfo(people: Participants, source: string, speaker?: string) {
  const labelled =
    source.match(/^(\p{L}{1,24})\s*[：:]\s*(.+)$/u) ??
    source.match(/^(\p{L}{1,24})\s*「([^「」]+)」$/u);
  const name = labelled && people.resolve(labelled[1]);
  const text = name && labelled ? labelled[2] : source;
  const dialogue = text.match(/^「([^「」]+)」$/u)?.[1] ?? text;
  const vocative = dialogue.match(/^(\p{L}{1,24})[、!！]/u)?.[1];
  return {
    speaker: speaker ?? name ?? undefined,
    source: dialogue,
    listener: vocative && people.resolve(vocative),
  };
}
type Line = ReturnType<typeof lineInfo>;
type Evidence = Line & Turn;

function inferHints(
  guide: WorkStyleGuide,
  line: Line,
  examples: Evidence[],
  person: CharacterProfile | undefined,
  allowRegister: boolean,
) {
  // A manual voice can depend on the addressee.
  if (person && characterVoiceText(person).trim()) return [];
  const sameSpeaker = line.speaker
    ? examples.filter((turn) => turn.speaker === line.speaker)
    : examples;
  const paired = sameSpeaker.filter(
    (turn) =>
      !line.listener || !turn.listener || turn.listener === line.listener,
  );
  const hints = addressHints(guide, line.source, paired, person);
  if (
    allowRegister &&
    !/존댓?말|존대|높임|반말|말투|해요체|하십시오체/u.test(
      guide.rules.prompt ?? "",
    )
  ) {
    const register = registerForContinuation(sameSpeaker, line);
    if (register) hints.push(register);
  }
  return hints;
}

function followsLastTurn(
  count: number,
  fixed: readonly TranslationBlock[] | undefined,
  turns: Turn[],
  lastTurn: Turn | undefined,
) {
  return (
    count === 1 && (!fixed || fixed.length === 1) && turns.at(-1) === lastTurn
  );
}

/** Only locked editor slots have trustworthy sequential IDs. Automatic OCR
 * can regroup or reorder candidates, so its conditional hints travel with
 * the exact matching source line, never an assumed output position. */
export function dialogueStyleHints(
  guide: WorkStyleGuide,
  speakers: Dialogue["speakers"],
  turns: Turn[],
  sources: string[],
  names: Map<string, string>,
  lastTurn: Turn | undefined,
  fixed?: readonly TranslationBlock[],
): Pick<Dialogue, "styleHints" | "slotHints"> {
  const slotHints: Dialogue["slotHints"] = {};
  const styleHints: Dialogue["styleHints"] = [];
  if (sources.length === 0) return { styleHints, slotHints };
  const people = participantIndex(guide, names);
  const examples = turns.map((turn) => ({
    ...turn,
    ...lineInfo(people, turn.source, turn.speaker),
  }));
  let remaining = 240;
  const lines = activeLines(sources, speakers, people, fixed);
  const followsLast = followsLastTurn(lines.length, fixed, turns, lastTurn);
  // Where registers vary on the page, an unlabelled casual address is
  // weak evidence for a shared speaker. Keep dialogue examples as context.
  const hasPolite = lines.some(({ line }) => POLITE.test(line.source));
  const eligible = lines.filter(
    ({ line }) => line.speaker || !hasPolite || POLITE.test(line.source),
  );
  for (const { source, speaker, id, line } of eligible) {
    if (source.length > 160) continue;
    const person = people.byName.get(line.speaker ?? "");
    const hints = inferHints(
      guide,
      line,
      examples,
      person,
      Boolean(line.speaker) || followsLast,
    );
    const text = hints.join(". ");
    const cost = text.length + source.length;
    if (!text || cost > remaining) continue;
    if (speaker) slotHints[id] = { source, text };
    else styleHints.push({ source, text, speaker: line.speaker });
    remaining -= cost;
  }
  // The whole-page path also reads the single speaker's instruction.
  // Never turn one slot's rule into a page-wide rule on multi-slot pages.
  if (fixed?.length === 1 && slotHints[1]) styleHints.push(slotHints[1]);
  return { styleHints: distinctSpeakerHints(styleHints), slotHints };
}

// A repeated title in different unlabelled lines can belong to different
// speakers. Keep the exact dialogue examples but do not single out the first
// OCR slot as the one that should inherit the anonymous translation.
function distinctSpeakerHints(hints: Dialogue["styleHints"]) {
  const anonymous = new Map<string, number>();
  for (const hint of hints) {
    if (!hint.speaker)
      anonymous.set(hint.text, (anonymous.get(hint.text) ?? 0) + 1);
  }
  return hints.filter((hint) => hint.speaker || anonymous.get(hint.text) === 1);
}

function activeLines(
  sources: string[],
  speakers: Dialogue["speakers"],
  people: Participants,
  fixed?: readonly TranslationBlock[],
) {
  if (!fixed?.some((block) => block.speakerId))
    return sources.map((source) => ({
      source,
      line: lineInfo(people, source),
      speaker: undefined,
      id: 0,
    }));
  const evidence = new Set(sources);
  return fixed.flatMap((block, i) => {
    const speaker = speakers[i + 1];
    const source = block.sourceText.replace(/\s+/gu, " ").trim();
    // An unassigned slot may have an explicit speaker label. A saved but
    // disabled or ambiguous assignment must never fall back to that label.
    if (!evidence.has(source) || (block.speakerId && !speaker)) return [];
    const line = lineInfo(people, source, speaker);
    return line.speaker ? [{ source, speaker, id: i + 1, line }] : [];
  });
}

const POLITE =
  /(?:です|ます|ました|ません|ください|でしょう|ございます|いらっしゃ)/u;
const ADDRESS = /(?:様|ちゃん|さん|くん|君|先輩|先生|社長|部長|課長|殿|閣下)/u;

// Anonymous lines may belong to a different speaker or to a caption.
// Do not infer a voice from a bare name, a sound or an older sentence.
function anonymousContinuation(line: Line, previous: Evidence) {
  const register = ending(previous.target);
  const source = line.source;
  if (previous.speaker || !register || !/\p{Script=Hiragana}/u.test(source))
    return;
  const text = source.replace(/[\s\p{P}\p{S}ー]+$/gu, "");
  if (
    /(?:です|ます|ません|でした|ました|でしょう|ください)[かねよ]?$/u.test(text)
  )
    return register !== "반말";
  if (text.length < 4) return;
  if (/(?:んだ|だろう?|だよ|じゃん|ぞ|ぜ|ろ)$/u.test(text))
    return register === "반말";
  return (
    /[?？][\s\p{P}\p{S}]*$/u.test(source) ||
    (register === "반말" && /[ねよな]$/u.test(text))
  );
}

type Register = "합니다체" | "해요체" | "존댓말" | "반말";

function agreedRegister(
  candidates: Evidence[],
  line: Line,
): Register | undefined {
  const reviewed = candidates.filter((turn) => turn.reviewed);
  const matching =
    line.speaker && line.listener && reviewed.length ? reviewed : candidates;
  const distinct = new Set(
    matching.map((turn) => ending(turn.target)).filter(Boolean),
  );
  if (distinct.size === 1) return [...distinct][0];
  if (distinct.size && !distinct.has("반말")) return "존댓말";
}

function registerHint(line: Line, register: Register) {
  if (line.speaker && line.listener) {
    if (register === "합니다체")
      return "같은 대화가 이어지면 앞선 격식 있는 존댓말(합니다체)을 유지한다";
    if (register === "해요체")
      return "같은 대화가 이어지면 앞선 존댓말(해요체)을 유지한다";
  }
  return register === "반말"
    ? "같은 대화가 이어지면 앞선 반말을 참고한다"
    : "같은 대화가 이어지면 앞선 존댓말을 참고한다";
}

function registerForContinuation(examples: Evidence[], line: Line) {
  // Match A → B independently from A → C or B → A. Never transfer tone
  // from a different listener just because both lines share a speaker.
  if (/[「」『』“”"]/u.test(line.source)) return;
  const candidates = examples.filter((turn) => turn.listener === line.listener);
  const last = candidates.at(-1);
  if (!last) return;
  const previous = last.source;
  if (POLITE.test(line.source) !== POLITE.test(previous)) return;
  if (
    ADDRESS.test(line.source + previous) &&
    line.source.split(/[\s、。!?！？…]/u)[0] !==
      previous.split(/[\s、。!?！？…]/u)[0]
  )
    return;
  const register = agreedRegister(candidates, line);
  if (!register) return;
  if (
    !line.speaker &&
    (last !== examples.at(-1) || !anonymousContinuation(line, last))
  )
    return;
  return registerHint(line, register);
}

function ending(target: string): Register | undefined {
  const line = target.normalize("NFC").replace(/[\s\p{P}\p{S}]+$/gu, "");
  // The formal ending starts with jongseong ㅂ on the preceding syllable.
  // Bare -니까 can instead be a connective, as in 보니까 or 그러니까.
  const formal = /([가-힣])니[다까]$/u.exec(line);
  if (formal?.[1].normalize("NFD").endsWith("\u11b8") || /십시오$/u.test(line))
    return "합니다체";
  if (/(?:요|시죠)$/u.test(line)) return "해요체";
  if (/(?:했어|웠어|줄래|할래|잖아|거야|구나|갈게|할게|했니|해줘)$/u.test(line))
    return "반말";
}
