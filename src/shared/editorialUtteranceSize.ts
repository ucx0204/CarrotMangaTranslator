import { clamp } from "./bboxNormalization";
import type { TranslationBlock } from "./textTypes";

/** Short Japanese vocal turns, including drawn cries, laughter and reactions. */
export function isEditorialVocalTurn(
  block: Pick<TranslationBlock, "sourceText" | "textRole" | "fontRole">,
): boolean {
  if (
    (block.textRole && block.textRole !== "ordinary") ||
    block.fontRole?.startsWith("sfx_")
  )
    return false;
  const text = block.sourceText;
  const kana = text
    .normalize("NFKC")
    .replace(/[ァ-ヶ]/gu, (char) =>
      String.fromCharCode(char.charCodeAt(0) - 96),
    )
    .replace(/[\p{P}\p{S}\p{Z}\p{C}\u3099-\u309aー]/gu, "");
  if (
    !/^[あぁいぃうぅえぇおぉかがきぎくぐけげこごはばぱひびぴふぶぷへべぺほぼぽまむやゃゆゅよょわゎんっつ]{1,16}$/u.test(
      kana,
    )
  )
    return false;
  // One kana and a trailing flourish alone give little evidence of the intended size.
  if (kana.length === 1 && !/[!?！？]/u.test(text)) return false;
  return (
    /^[あぁいぃうぅえぇおぉんっ]+$/u.test(kana) ||
    /^(?:[きぎ][ゃゅょ]|[うぅ][わお]|[えへくふはほわひ][へふはほひ]|[あぁうぅおぉわ][はふひ]|[はふひへほくぐげごむ][っぁぅえぇあいぃうお]|[ひへふ][ゃぃえぇ])/u.test(
      kana,
    ) ||
    /^(?:は|ふ|ほ|へ|ひ|ぐ|きゃ|くっ|ぎゃ|きゃっ)$/u.test(kana)
  );
}

/** Predict visible source-face pixels only when ordinary page print underestimates a large vocal turn. */
export function editorialUtteranceFacePx(
  block: TranslationBlock,
  page: Readonly<{ width: number; height: number }>,
  peer: number,
): number {
  if (
    !block.editorialUtteranceSizing ||
    block.fontSizeIntent !== "source-match" ||
    !/[가-힣]/u.test(block.translatedText) ||
    !isEditorialVocalTurn(block)
  )
    return peer;
  const { x, y, w, h } = block.bbox;
  const sx = block.bboxSpace === "pixels" ? 1 : page.width / 1000;
  const sy = block.bboxSpace === "pixels" ? 1 : page.height / 1000;
  const width =
    Math.min(page.width, Math.ceil((x + w) * sx)) -
    Math.max(0, Math.floor(x * sx));
  const height =
    Math.min(page.height, Math.ceil((y + h) * sy)) -
    Math.max(0, Math.floor(y * sy));
  const letters = Array.from(block.sourceText.replace(/\s/gu, "")).length;
  if (letters < 2 || Math.min(width, height) < 4) return peer;
  const pitch = Math.min(width, height, Math.max(width, height) / letters);
  if (pitch <= 2 * peer) return peer;
  // Huber fit on 58 measured vocal turns in 18 works, using source pixels only.
  const logRatio =
    -0.16094973 +
    0.50545721 * Math.log(pitch / peer) +
    0.38088385 * Math.log1p(letters) -
    0.26247548 * Math.abs(Math.log(width / height)) +
    0.1080722 * Math.log(Math.max(1, peer) / 24);
  return Math.max(
    peer,
    Math.min(180, 0.92 * pitch, peer * Math.exp(clamp(logRatio, -1, 2.7))),
  );
}
