import type { MangaPage } from "../../shared/libraryTypes";
import type { SoundEffectReviewRegion } from "../../shared/soundEffectReview";
import {
  bboxToPixelRect,
  expandRect,
  rectsTouchOrOverlap,
  resolveBlockSourceBboxInPixels,
  type PixelRect,
} from "../inpainting/maskGeometry";

type Block = MangaPage["blocks"][number];
type Region = SoundEffectReviewRegion;
export type DialogueSide = {
  block: Block;
  region: Region;
  side: PixelRect;
  padded: PixelRect;
};

// Small, rightmost vertical readings sometimes sit on the rim of a balloon.
// This test nominates two crops. It does not classify a sound as dialogue.
function besideStart(s: PixelRect, body: PixelRect): boolean {
  const gap = s.x - body.x - body.w;
  return (
    body.h > 1.25 * body.w &&
    s.w >= 0.17 * body.w &&
    s.w <= 1.28 * body.w &&
    s.h <= 0.84 * body.h &&
    gap >= -0.4 * s.w &&
    gap <= 0.6 * s.w &&
    s.y <= body.y + 0.12 * s.h &&
    s.y >= body.y - 0.6 * s.h
  );
}

function smallColumn(s: PixelRect, page: MangaPage) {
  return (
    s.w >= 12 &&
    s.h >= 1.33 * s.w &&
    s.h <= 3.2 * s.w &&
    s.w < 0.102 * page.width &&
    s.h < 0.155 * page.height &&
    s.w * s.h <= 32_768 &&
    s.x > 3 &&
    s.y > 3 &&
    s.x + s.w + 3 < page.width &&
    s.y + s.h + 3 < page.height
  );
}

function untouchedEffects(page: MangaPage) {
  const review = page.soundEffectReview;
  if (
    review?.producer !== "hayai-regions-v1" ||
    review.manualRegions.length ||
    review.regionOverrides.length ||
    review.dismissedRegionIds?.length ||
    review.resolvedRegions.length ||
    !review.regions.length
  )
    return [];
  return review.regions;
}

export function dialogueSides(page: MangaPage): DialogueSide[] {
  const regions = untouchedEffects(page);
  if (!regions.length) return [];
  const columns: DialogueSide[] = [];
  const words = page.blocks.map((block) => ({
    block,
    box: resolveBlockSourceBboxInPixels(block, page),
  }));
  const effects = regions.map((region) => ({
    region,
    side: bboxToPixelRect(region.bbox, page),
  }));
  for (const { region, side } of effects) {
    const sources = region.sourceDetectionIds;
    if (
      region.recognizedText !== undefined ||
      sources?.length !== 1 ||
      region.detectorConfidence < 0.4 ||
      !smallColumn(side, page)
    )
      continue;
    const padded = expandRect(side, page.width, page.height, 3);
    const neighbours = words.filter(({ box }) => besideStart(side, box));
    if (neighbours.length !== 1) continue;
    const { block } = neighbours[0];
    if (
      block.confidence < 0.35 ||
      words.some(
        (p) => p.block !== block && rectsTouchOrOverlap(p.box, padded),
      ) ||
      effects.some(
        (p) =>
          p.region !== region &&
          (p.region.id === region.id ||
            p.region.sourceDetectionIds?.includes(sources[0]) ||
            rectsTouchOrOverlap(p.side, padded)),
      )
    )
      continue;
    columns.push({ block, region, side, padded });
  }
  return columns.filter(
    ({ block }) => columns.filter((c) => c.block === block).length === 1,
  );
}

const JOINER =
  /^(?:しかし|だが|ですが|でも|では|それでは|それで|そこで|ところが|だから|ですから|つまり|それでも|なのに|けれども?|それなら|じゃあ|ちなみに)$/u;
const SUBJECT =
  /^(?:何[がをでに]|なに[がを]|誰[がをに]|いつから|どこ[にで]|どうして|なぜ|[私僕俺君][がは])$/u;
const NAME =
  /^[\p{Script=Katakana}\p{Script=Han}ー]{1,10}(?:くん|ちゃん|さん|君|様|殿)/u;

function compact(value: string) {
  return value.normalize("NFKC").replace(/[\s\p{P}]/gu, "");
}

function sameReading(a: string, b: string) {
  const prefix = a.trim();
  const normalized = prefix.normalize("NFKC");
  if (
    !prefix ||
    prefix.length > 16 ||
    normalized !== b.trim().normalize("NFKC") ||
    !/^[\p{Script=Han}\p{Script=Hiragana}]{2,6}(?:\.{2,3}|、)?$/u.test(
      normalized,
    )
  )
    return;
  return prefix;
}

function overlappingSyllables(word: string, body: string) {
  for (let i = 1; i < word.length; i++)
    if (body.startsWith(word.slice(i))) return true;
  return false;
}

function distinctJapaneseBody(word: string, body: string) {
  return (
    body.length >= 3 &&
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u.test(body) &&
    /[\p{Script=Han}\p{Script=Katakana}]/u.test(body) &&
    /\p{Script=Hiragana}/u.test(body) &&
    !body.includes(word) &&
    !overlappingSyllables(word, body) &&
    !/^[っッー]/u.test(body)
  );
}

/** Require agreement of both side crops and a plausible following utterance. */
export function japaneseDialoguePrefix(a: string, b: string, text: string) {
  const prefix = sameReading(a, b);
  if (!prefix || prefix.length + text.length > 20000) return;
  const word = compact(prefix),
    body = compact(text);
  if (!distinctJapaneseBody(word, body)) return;
  if (JOINER.test(word) && body.length >= 5) return prefix;
  if (SUBJECT.test(word) && /[たてるうすくいだかんしよね]$/u.test(body))
    return prefix;
  if (word === "ねえ" && NAME.test(body) && /[？?]\s*$/u.test(text))
    return prefix;
}
