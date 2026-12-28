const commonMarks = "·「」『』…‥—–♡♥★☆※○●↑↓→←♪！？、。〜•₩";

// Keep the original outlines whenever present. Dohyeon only paints
// 2,437 modern syllables, so headline faces need one further fallback.
export const completeHangulSans = {
  fontId: "nanum-barun-gothic",
  cssFamily: '"MGT Nanum Barun Gothic"',
  characters: commonMarks,
  hangul: true,
};
const handwriting = {
  fontId: "cafe24-gowoonbam",
  cssFamily: '"MGT Cafe24 Gowoonbam"',
  characters: commonMarks,
  hangul: true,
};
const handwritingMarks = { ...handwriting, hangul: false };
const display = {
  fontId: "dohyeon",
  cssFamily: '"MGT Dohyeon"',
  characters: commonMarks,
  hangul: true,
  secondary: completeHangulSans,
};
const calligraphy = {
  fontId: "nanum-myeongjo",
  cssFamily: '"MGT Nanum Myeongjo"',
  characters: "「」『』‥—–、",
  hangul: true,
  checkRange: true,
};

export function isVisibleFontCharacter(char: string) {
  return (
    char.length === 1 &&
    /^[\p{L}\p{N}\p{P}\p{S}]$/u.test(char) &&
    !/\p{Default_Ignorable_Code_Point}/u.test(char)
  );
}

type Fallback = typeof handwriting & {
  secondary?: typeof completeHangulSans;
  checkRange?: boolean;
};
const companions = new Map<string, Fallback>([
  ["dohyeon", { ...completeHangulSans, checkRange: true }],
  ["chosun-gungseo", { ...calligraphy, characters: commonMarks }],
  ["jua", { ...handwriting, checkRange: true }],
  ["gaegu", handwriting],
  ["geummyeon-seongsil", handwriting],
  ["griun-pol-sensibility", handwriting],
  ["kkubulim", handwriting],
  ["mongtori", handwritingMarks],
  ["nanum-brush-script", handwritingMarks],
  ["start-over", handwritingMarks],
  ["black-han-sans", display],
  ["gasoek-one", display],
  ["shilla-culture", calligraphy],
]);

/** Explicit renderer composition, not a claim about the primary font's cmap. */
export function resolveBlockFontPunctuationFallback(
  fontId: string | undefined,
) {
  return companions.get(fontId ?? "") ?? null;
}

export function supportsBlockFontFallback(
  fallback: Fallback,
  character: string,
) {
  return (
    fallback.characters.includes(character) ||
    (fallback.hangul && /^[가-힣]$/u.test(character))
  );
}
