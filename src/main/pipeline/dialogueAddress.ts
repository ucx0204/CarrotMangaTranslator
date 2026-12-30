import type {
  CharacterProfile,
  PromptWorkContext,
  WorkStyleGuide,
} from "../../shared/workContextTypes";
import { normalizeEvidence } from "./pageContextEvidence";

type Turn = NonNullable<PromptWorkContext["dialogue"]>["turns"][number];

const TITLES = [
  {
    source:
      /[お御オ]?(?:兄貴|(?:兄|に[いぃー]|ニ[イィー])(?:ちゃん|チャン|さん|サン|様|さま|サマ|上|君|くん|殿|たん|ちゃま))/gu,
    target:
      /(?<![가-힣])(?:형님|형|오빠|오라버니)(?=[\s\p{P}\p{S}]|$|[이가을를은는의도와과한에께랑만]|였|이었|야|라고|다(?:[!?.…]|$))/gu,
    male: "형",
    female: "오빠",
  },
  {
    source:
      /[お御オ]?(?:姉貴|(?:姉|ね[えぇー]|ネ[エェー])(?:ちゃん|チャン|さん|サン|様|さま|サマ|上|君|くん|殿|たん|ちゃま))/gu,
    target:
      /(?<![가-힣])(?:누님|누나|언니)(?=[\s\p{P}\p{S}]|$|[이가을를은는의도와과한에께랑만]|였|이었|야|라고|다(?:[!?.…]|$))/gu,
    male: "누나",
    female: "언니",
  },
];
// Compare spelling variants only for matching previous evidence. Keep the
// prefix and suffix, since the same page can contrast 姉さん and お姉ちゃん.
function titleKey(term: string) {
  return term
    .normalize("NFKC")
    .replace(/[ァ-ヶ]/gu, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/御/gu, "お")
    .replace(/に[いぃー]/gu, "兄")
    .replace(/ね[えぇー]/gu, "姉")
    .replace(/さま/gu, "様");
}

export function isGenericSiblingTitle(term: string) {
  const text = normalizeEvidence(term);
  return (
    /^お?[兄姉]$/u.test(titleKey(text)) ||
    TITLES.some((title) => text.match(title.source)?.[0] === text)
  );
}

const SHOP =
  /いらっしゃいませ|お客(?:様|さん)|ご(?:注文|来店|購入)|お買い上げ|お釣り|お会計/u;
const OTHER_CONTEXT =
  /손님|고객|점원|행인|타인|낯선|모르는\s*사람|가족이\s*아|남매가\s*아/u;
const USER_ADDRESS =
  /호칭.{0,20}(?:유지|생략|고정)|오라버니|오빠|언니|누나|형님|누님|(?:^|\s)형(?:\s|을|으로|$)/u;

function extractTerm(source: string, pattern: RegExp) {
  const matches = [...source.matchAll(pattern)];
  if (matches.length !== 1 || SHOP.test(source)) return;
  const { 0: term, index } = matches[0];
  const before = source.slice(0, index);
  const after = source.slice(index + term.length).trimStart();
  if (/[「」『』“”"]/u.test(source)) return;
  // A missing comma is common between a connective and an address.
  // Keep third-person possessives, named compounds and quoted titles out.
  const lead = before.replace(/[\s\p{P}\p{S}]+$/gu, "");
  if (/[のノ]$/u.test(lead) && !/(?:うち|僕|ぼく|俺|私|わたし)の$/u.test(lead))
    return;
  if (
    /(?:僕|ぼく|俺|私|わたし|あたし)(?:が|は|こそ)$/u.test(lead) &&
    /^(?:だ|です|なの|よ|に(?:な|し))/u.test(after)
  )
    return;
  if (
    /^(?:(?:って|と)(?:呼|言|い[うっ])|みたい|の(?:弟|妹)です|女房|[方達分風肌]|たち|ら(?:[はがもにへと]|$))/u.test(
      after,
    )
  )
    return;
  if (
    /[\p{Script=Han}ァ-ヶa-zA-Z0-9]$/u.test(before) &&
    !/(?:今|今日|昨日|明日|今朝|先程)$/u.test(before)
  )
    return;
  return term;
}

function preferred(guide: WorkStyleGuide, term: string) {
  const normalized = titleKey(normalizeEvidence(term));
  const instructions = guide.rules.prompt ?? "";
  if (
    USER_ADDRESS.test(instructions) ||
    titleKey(instructions).includes(normalized)
  )
    return true;
  return guide.glossary.some(
    (entry) =>
      entry.enabled &&
      [entry.source, ...(entry.aliases ?? [])].some((source) => {
        const key = titleKey(normalizeEvidence(source));
        return key && normalized.includes(key);
      }),
  );
}

function speakerRole(person?: CharacterProfile) {
  if (!person || person.origin === "ai") return;
  const role = person.note?.trim() ?? "";
  if (
    /^(?:(?:\p{L}{1,16}의\s*)?남동생|(?:성별\s*[：:]\s*)?남(?:성|자))\.?$/u.test(
      role,
    )
  )
    return "male";
  if (
    /^(?:(?:\p{L}{1,16}의\s*)?여동생|(?:성별\s*[：:]\s*)?여(?:성|자))\.?$/u.test(
      role,
    )
  )
    return "female";
}

function addressForSpeaker(
  title: (typeof TITLES)[number],
  term: string,
  examples: Turn[],
  speaker?: CharacterProfile,
) {
  const role = speakerRole(speaker);
  const key = titleKey(term);
  const matches = examples.filter((row) => {
    const found = extractTerm(row.source, title.source);
    return found && titleKey(found) === key;
  });
  const reviewed = matches.filter((row) => row.reviewed);
  // A reviewed line by this speaker may intentionally use a different
  // form (for example 형님 instead of 형). Do not override that correction.
  if (role && reviewed.length === 0 && /(?:さん|ちゃん)$/u.test(key))
    return title[role];
  const rows = speaker && reviewed.length ? reviewed : matches;
  const values = new Set<string>();
  for (const { target } of rows) {
    const choices = target.match(title.target);
    if (choices?.length !== 1 || /[()（）/]/u.test(target)) return;
    values.add(choices[0]);
  }
  if (values.size === 1) return [...values][0];
}

export function addressHints(
  guide: WorkStyleGuide,
  source: string,
  examples: Turn[],
  person?: CharacterProfile,
) {
  const hints: string[] = [];
  if (!examples.length && !person) return hints;
  if (OTHER_CONTEXT.test((guide.rules.prompt ?? "") + (person?.note ?? "")))
    return hints;
  for (const title of TITLES) {
    const term = extractTerm(source, title.source);
    if (!term || preferred(guide, term)) continue;
    const choice = addressForSpeaker(title, term, examples, person);
    if (choice)
      hints.push(
        JSON.stringify(term) + "의 한국어 호칭은 " + JSON.stringify(choice),
      );
  }
  return hints;
}

// A name plus the same form of address can help retrieve an example.
// It never identifies the speaker and is never promoted to the glossary.
const TITLED_NAME =
  /(?<![ァ-ヶー])([ァ-ヶ][ァ-ヶー]{1,14})(?:さん|ちゃん|くん|様|さま|君|先輩|先生|殿下|閣下|殿|伯爵|公爵|嬢)(?!\p{Script=Han})/gu;

function quotedNames(source: string) {
  return source.normalize("NFKC").matchAll(TITLED_NAME);
}

function activeNames(sources: string[]) {
  const wanted = new Map<string, string>();
  for (const source of sources) {
    for (const [term, name] of quotedNames(source)) {
      if (
        !isGenericSiblingTitle(term) &&
        !/^(?:オレ|ボク|ワタシ|アタシ|オマエ|アナタ)$/u.test(name)
      )
        wanted.set(term, name);
    }
  }
  return wanted;
}

function protectedNames(guide: WorkStyleGuide) {
  const names = new Set<string>();
  const protect = (name: string) => names.add(name.normalize("NFKC"));
  for (const row of guide.glossary) {
    if (row.origin === "ai" || !row.enabled) continue;
    protect(row.source);
    row.aliases?.forEach(protect);
  }
  for (const person of guide.characters) {
    if (person.origin === "ai" || person.enabled === false) continue;
    person.sourceNames.forEach(protect);
    person.aliases?.forEach(protect);
  }
  return names;
}

export function missingAddressExample(
  guide: WorkStyleGuide,
  sources: string[],
  selected: Turn[],
) {
  const wanted = activeNames(sources);
  if (!wanted.size) return;
  // Only the oldest of the four examples may be replaced. Preserve that
  // one too if it already illustrates one of the requested addresses.
  for (const [term] of quotedNames(selected[0].source))
    if (wanted.has(term)) return;
  for (const turn of selected)
    for (const [term] of quotedNames(turn.source)) wanted.delete(term);
  if (!wanted.size) return;
  const names = protectedNames(guide);
  const manual = guide.rules.prompt?.normalize("NFKC") ?? "";
  wanted.forEach((name, term) => {
    if (names.has(name) || names.has(term) || manual.includes(name))
      wanted.delete(term);
  });
  if (!wanted.size) return;
  return (turn: Turn) => {
    for (const [name] of quotedNames(turn.source))
      if (wanted.has(name)) return true;
    return false;
  };
}
