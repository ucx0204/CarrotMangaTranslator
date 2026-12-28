/* eslint-disable max-lines -- fixed semantic translation contract is intentionally audited as one module */
// @ts-check

/**
 * Final translation contract for the common semantic OCR path.
 *
 * OCR and the group-only crop review already own candidate membership and geometry.
 * This module gives the translator only opaque block ids and accepts only
 * role/translation text back. The model cannot recreate coordinates, candidate
 * ids, or groups.
 */

const {
  buildSemanticCandidates,
  isCommonSemanticOcrMode,
} = require("./candidates.cjs");
const {
  projectSemanticGroupOutputSlots,
} = require("../prompts/ocr-semantic-slots.cjs");
const { readOcrCandidateText } = require("../prompts/ocr-text.cjs");
const {
  omitGlossaryTermsFromPromptText,
} = require("../prompts/glossary-omission.cjs");
const {
  isJapaneseLanguageCode,
  resolvePromptLanguageProfile,
} = require("../simple-page-language-profile.cjs");
const {
  buildWorkContextSection,
  candidateDialogueHint,
} = require("../prompts/work-context.cjs");
const {
  isRecord,
  positiveInteger,
  semanticContractError,
} = require("./values.cjs");
const {
  isRejectedLowConfidenceNoiseGroup,
  resolveFixedBlockConfidence,
} = require("./fixed-block-quality.cjs");
const { isRegionOcrPipeline } = require("../ocr/engine-profile.cjs");
const {
  mergeFixedBlockTranslationResults,
  parseFixedBlockTranslationDraft,
  parseFixedBlockTranslationPartialResponse,
  parseFixedBlockTranslationResponse,
} = require("./fixed-block-response.cjs");

const FIXED_BLOCK_TRANSLATION_VERSION = 6;

/**
 * @typedef {{id:number;bbox:[number,number,number,number];text:string;score:number|null;orientation:"horizontal"|"vertical";soundCandidate:boolean;geometryLocked:boolean}} FixedCandidate
 * @typedef {{blockId:string;representativeId:number;candidateIds:number[];directionVoterCandidateIds:number[];jp:string;direction:"horizontal"|"vertical";bbox:{x1:number;y1:number;x2:number;y2:number};confidence:number;soundCandidate:boolean;ordinaryOnly:boolean;fragments:Array<{candidateId:number;text:string;score:number|null;bbox:[number,number,number,number]}>}} FixedBlock
 * @typedef {{version:6;blocks:FixedBlock[]}} FixedBlockPlan
 * @typedef {{blockId:string;ko:string;textRole?:"ordinary"|"sound";layoutIntent?:"horizontal"|"vertical";fontRole?:string;fontRoleConfidence?:number;visualClusterId?:string}} FixedBlockTranslation
 * @typedef {{items:FixedBlockTranslation[];pageContext?:Record<string,unknown>}} FixedBlockTranslationResult
 * @typedef {{sourceLanguage?:unknown;targetLanguage?:unknown;modelProvider?:unknown;regionCropMode?:unknown;keepBlocksMode?:unknown;promptOverrideText?:unknown;translationAttempt?:unknown;collectPageContext?:unknown;autoFontMatching?:unknown;ocrPipeline?:unknown;ocrBboxHints?:unknown;validatedGroupOnlyReview?:unknown;[key:string]:unknown}} FixedBlockOptions
 * @typedef {{role:string;dataUrl?:string;width?:unknown;height?:unknown;originalWidth?:unknown;originalHeight?:unknown;[key:string]:unknown}} ImageVariant
 */

/** @param {FixedBlockOptions} options */
function shouldUseFixedBlockTranslation(options = {}) {
  return (
    isKeepBlocksSourceMode(options) ||
    isHayaiLockedRegionMode(options) ||
    (isGroupOnlyReviewEligible(options) &&
      options.validatedGroupOnlyReview === true)
  );
}

/** Existing Hayai blocks already own their source text and translation slots.
 * @param {FixedBlockOptions} options
 */
function isKeepBlocksSourceMode(options) {
  const hints = Array.isArray(options.ocrBboxHints) ? options.ocrBboxHints : [];
  return (
    isRegionOcrPipeline(options) &&
    options.keepBlocksMode === true &&
    !options.regionCropMode &&
    hints.length > 0 &&
    hints.every((hint) => isRecord(hint) && readOcrCandidateText(hint))
  );
}

/** @param {FixedBlockOptions} options */
function isHayaiLockedRegionMode(options = {}) {
  const hints = Array.isArray(options.ocrBboxHints) ? options.ocrBboxHints : [];
  return (
    isRegionOcrPipeline(options) &&
    !options.regionCropMode &&
    hints.length > 0 &&
    hints.every((hint) => isRecord(hint) && hint.geometryLocked === true)
  );
}

/**
 * Shared activation predicate for the deterministic heuristic + group-only
 * review path and its immutable translation contract. Keeping this in one
 * place prevents the two stages from silently drifting apart.
 *
 * @param {FixedBlockOptions} options
 */
function isGroupOnlyReviewEligible(options = {}) {
  const hints = Array.isArray(options.ocrBboxHints) ? options.ocrBboxHints : [];
  return [
    String(options.modelProvider ?? "gemma")
      .trim()
      .toLowerCase() === "gemma",
    isCommonSemanticOcrMode(options),
    !options.regionCropMode,
    !options.keepBlocksMode,
    !String(options.promptOverrideText ?? "").trim(),
    isJapaneseLanguageCode(options.sourceLanguage),
    hints.length > 0,
    !isHayaiLockedRegionMode(options),
  ].every(Boolean);
}

/** @param {FixedBlockOptions} options */
function hasHeuristicReviewFragments(options = {}) {
  const hints = Array.isArray(options.ocrBboxHints) ? options.ocrBboxHints : [];
  return (
    hints.length > 0 &&
    hints.every(
      (hint) =>
        isRecord(hint) &&
        /^B\d{3,4}$|^D\d{3,4}$/u.test(
          String(hint.reviewFragmentId ?? "").trim(),
        ) &&
        (hint.reviewStatus === "confirmed" || hint.reviewStatus === "deferred"),
    )
  );
}

/**
 * Build one immutable output block for every projected semantic group or
 * surviving singleton. `projectSemanticGroupOutputSlots` is the existing
 * completeness validator: malformed/incomplete groups remain singletons.
 *
 * @param {FixedBlockOptions} options
 * @param {ImageVariant[]} imageVariants
 * @returns {FixedBlockPlan}
 */
// eslint-disable-next-line complexity
function buildFixedBlockPlan(options, imageVariants = []) {
  const hints = Array.isArray(options.ocrBboxHints)
    ? /** @type {Record<string,unknown>[]} */ (options.ocrBboxHints)
    : [];
  const keepSource = isKeepBlocksSourceMode(options);
  const candidates = buildFixedBlockCandidates(options, imageVariants);
  const hintById = new Map(
    hints.flatMap((hint) => {
      const id = positiveInteger(hint?.id);
      return id ? [[id, hint]] : [];
    }),
  );
  const candidateById = new Map(
    candidates.map((candidate) => [candidate.id, candidate]),
  );
  if (keepSource || isHayaiLockedRegionMode(options)) {
    const order = keepSource && options.keptCandidateOrder;
    const ordered = orderKeptCandidates(candidates, candidateById, order);
    return buildHayaiLockedBlockPlan(ordered, hintById);
  }
  const projected = projectSemanticGroupOutputSlots(
    hints,
    /** @type {import("../prompts/prompt-types").PromptOptions} */ (options),
  );
  /** @type {FixedCandidate[][]} */
  const memberGroups = [];
  /** @type {Map<number,string>} */
  const sourceTextById = new Map();
  /** @type {Map<number,"body"|"ruby">} */
  const reviewRoleById = new Map();
  const emittedCandidateIds = new Set();

  for (const slot of projected) {
    const sourceMembers = Array.isArray(slot.fragmentHints)
      ? slot.fragmentHints
      : [slot];
    const members = sourceMembers.flatMap((hint) => {
      const id = positiveInteger(hint?.id);
      const candidate = id ? candidateById.get(id) : undefined;
      if (!candidate || emittedCandidateIds.has(candidate.id)) return [];
      sourceTextById.set(candidate.id, readOcrCandidateText(hint));
      reviewRoleById.set(
        candidate.id,
        hint.reviewRole === "ruby" ? "ruby" : "body",
      );
      return [candidate];
    });
    if (members.length === 0) continue;
    for (const member of members) emittedCandidateIds.add(member.id);
    memberGroups.push(members);
  }

  // Projection is deliberately lossless, but retain any future lexical
  // candidate unknown to that helper as a fixed singleton rather than losing
  // source text.
  for (const candidate of candidates) {
    if (emittedCandidateIds.has(candidate.id)) continue;
    emittedCandidateIds.add(candidate.id);
    const sourceHint = hints.find(
      (hint) => positiveInteger(hint?.id) === candidate.id,
    );
    sourceTextById.set(
      candidate.id,
      sourceHint ? readOcrCandidateText(sourceHint) : candidate.text,
    );
    reviewRoleById.set(
      candidate.id,
      sourceHint?.reviewRole === "ruby" ? "ruby" : "body",
    );
    memberGroups.push([candidate]);
  }

  const acceptedMemberGroups = memberGroups.filter(
    (members) => !isRejectedLowConfidenceNoiseGroup(members, hintById, options),
  );
  return {
    version: FIXED_BLOCK_TRANSLATION_VERSION,
    blocks: acceptedMemberGroups.map((members, index) =>
      buildFixedBlock(members, index, sourceTextById, reviewRoleById),
    ),
  };
}

/**
 * Keep-mode IDs belong to saved blocks. Apply a complete ordering only after
 * OCR ID normalization and before assigning the request's opaque slot IDs.
 * @param {FixedCandidate[]} candidates
 * @param {Map<number, FixedCandidate>} byId
 * @param {unknown} order
 */
function orderKeptCandidates(candidates, byId, order) {
  if (
    !Array.isArray(order) ||
    order.length !== candidates.length ||
    new Set(order).size !== candidates.length
  )
    return candidates;
  const ordered = order.flatMap((id) => byId.get(id) ?? []);
  return ordered.length === candidates.length ? ordered : candidates;
}

/** @param {FixedBlockOptions} options @param {ImageVariant[]} imageVariants */
function buildFixedBlockCandidates(options, imageVariants) {
  const hints = Array.isArray(options.ocrBboxHints) ? options.ocrBboxHints : [];
  return buildSemanticCandidates(
    isKeepBlocksSourceMode(options)
      ? {
          ...options,
          ocrBboxHints: hints.map((hint) => ({
            ...hint,
            geometryLocked: true,
          })),
        }
      : options,
    imageVariants,
  );
}

/**
 * The page text-region detector has already resolved every ordinary-text region.
 * Keep the detector's one-region/one-slot contract without invoking the
 * Paddle grouping projection.
 * @param {FixedCandidate[]} candidates
 * @param {Map<number,Record<string,unknown>>} hintById
 * @returns {FixedBlockPlan}
 */
function buildHayaiLockedBlockPlan(candidates, hintById) {
  return {
    version: FIXED_BLOCK_TRANSLATION_VERSION,
    blocks: candidates.map((candidate, index) =>
      buildFixedBlock(
        [candidate],
        index,
        new Map([
          [
            candidate.id,
            readOcrCandidateText(hintById.get(candidate.id) ?? candidate),
          ],
        ]),
        new Map([[candidate.id, "body"]]),
      ),
    ),
  };
}

/**
 * @param {FixedCandidate[]} members
 * @param {number} index
 * @param {Map<number,string>} sourceTextById
 * @param {Map<number,"body"|"ruby">} reviewRoleById
 * @returns {FixedBlock}
 */
function buildFixedBlock(members, index, sourceTextById, reviewRoleById) {
  const scores = members
    .map((candidate) => candidate.score)
    .filter((score) => score !== null);
  const bodyMembers = members.filter(
    (candidate) => reviewRoleById.get(candidate.id) !== "ruby",
  );
  const lexicalMembers = bodyMembers.length > 0 ? bodyMembers : members;
  return {
    blockId: `B${String(index + 1).padStart(3, "0")}`,
    representativeId: Math.min(...members.map((candidate) => candidate.id)),
    candidateIds: members.map((candidate) => candidate.id),
    directionVoterCandidateIds: lexicalMembers.map((candidate) => candidate.id),
    jp: lexicalMembers
      .map(
        (candidate) =>
          sourceTextById.get(candidate.id) ?? String(candidate.text ?? ""),
      )
      .join(""),
    direction: resolveDirection(lexicalMembers),
    bbox: {
      x1: Math.min(...members.map((candidate) => candidate.bbox[0])),
      y1: Math.min(...members.map((candidate) => candidate.bbox[1])),
      x2: Math.max(...members.map((candidate) => candidate.bbox[2])),
      y2: Math.max(...members.map((candidate) => candidate.bbox[3])),
    },
    confidence:
      scores.length > 0
        ? Math.round(
            (scores.reduce((sum, score) => sum + Number(score), 0) /
              scores.length) *
              1000,
          ) / 1000
        : 0.75,
    // A split SFX may contain several Paddle candidates. Keep it on the sound
    // path only when every member carries an explicit SFX classification;
    // mixed dialogue/SFX groups stay ordinary.
    soundCandidate:
      members.length > 0 &&
      members.every((candidate) => candidate.soundCandidate === true),
    ordinaryOnly:
      members.length > 0 &&
      members.every((candidate) => candidate.geometryLocked === true),
    fragments: members.map((candidate) => ({
      candidateId: candidate.id,
      text: candidate.text,
      score: candidate.score,
      bbox: candidate.bbox,
    })),
  };
}

/** @param {FixedCandidate[]} members @returns {"horizontal"|"vertical"} */
function resolveDirection(members) {
  const verticalCount = members.filter(
    (candidate) => candidate.orientation === "vertical",
  ).length;
  return verticalCount * 2 >= members.length ? "vertical" : "horizontal";
}

/** @param {FixedBlockPlan} plan @param {FixedBlockOptions} options */
// eslint-disable-next-line complexity
function buildFixedBlockTranslationPrompt(plan, options = {}) {
  const profile = resolvePromptLanguageProfile(
    /** @type {import("../prompts/prompt-types").PromptOptions} */ (options),
  );
  const context = buildWorkContextSection(
    /** @type {import("../prompts/prompt-types").PromptOptions} */ (options),
  );
  const contextText = context.length > 1 ? context.slice(1).join("\n") : "";
  const attempt = Number(options.translationAttempt);
  const hayaiLocked =
    isKeepBlocksSourceMode(options) || isHayaiLockedRegionMode(options);
  return [
    `Translate every supplied fixed ${profile.sourceName} manga block into natural ${profile.targetName}.`,
    ...(profile.sourceCode === "auto"
      ? [
          "Identify the source language from each block's visible lettering or supplied source text; mixed-language blocks are allowed. Do not assume Japanese or discard text because it uses another script.",
        ]
      : []),
    ...buildFixedBlockSourceLines(options),
    options.autoFontMatching
      ? "Each item requires blockId, textRole, layoutIntent, fontRole, fontRoleConfidence, and ko, and may additionally include visualClusterId. Never output jp, candidateIds, coordinates, bbox, type, confidence, action, or commentary."
      : 'Each item has exactly four keys: blockId, textRole, layoutIntent, and ko. textRole must be exactly "ordinary" or "sound". Never output jp, candidateIds, coordinates, bbox, type, confidence, action, or commentary.',
    hayaiLocked
      ? 'Return textRole "ordinary" for every item. Sound effects are excluded.'
      : 'Use textRole "ordinary" for speech balloons, narration, captions, interface labels, titles, signs, notes, and readable dialogue even when the string is very short.',
    ...(hayaiLocked
      ? []
      : [
          'Use textRole "sound" only for standalone printed sound effects, action noises, and stylized reaction lettering that belongs to the depicted scene rather than a speaker or label.',
          'Judge textRole from the original page image, bbox, lettering, and scene context. Do not classify by string length alone; when genuinely ambiguous, use "ordinary".',
        ]),
    options.autoFontMatching
      ? 'layoutIntent must be exactly "auto", "horizontal", or "vertical" and is only a render advisory; it never changes source direction, bbox, grouping, or inpainting geometry.'
      : 'layoutIntent must be exactly "auto" or "horizontal". Never return "vertical" because this response has no current visual-role confidence evidence. It never changes source direction, bbox, grouping, or inpainting geometry.',
    'Use layoutIntent "horizontal" by default for dialogue, thought, signs, titles and normal captions even for vertical source text.',
    ...(options.autoFontMatching
      ? [
          'Use layoutIntent "vertical" extremely sparingly: only for a genuinely long ordinary explanatory caption or narration column that is visibly very tall, very narrow, outside speech balloons, placed along the outer edge of the manga page, and classified in this same response as fontRole "narration" with finite fontRoleConfidence >= 0.82. Never use it for sound effects or text inside a balloon.',
        ]
      : []),
    'Use layoutIntent "auto" only without visual evidence to preserve the existing choice.',
    ...buildFixedBlockFontRoleLines(options),
    hayaiLocked
      ? ""
      : 'For textRole "sound", use compact effect lettering, never an explanation.',
    "ko must faithfully translate the complete text belonging to its block without losing the opening phrase, modifiers, negation, names, numbers, honorifics, register, modality, or final predicate.",
    `Write ko as one plain, naturally spaced line in ${profile.targetName}. The renderer wraps it.`,
    ...(profile.isDefaultJapaneseToKorean
      ? [
          "Use normal Korean notation, including Latin letters and Arabic numerals where conventional (Aランク → A랭크, 1856年 → 1856년).",
          "Render colloquialisms and mimetics by meaning, not by transliterating kana into Hangul (ひそひそ → 소곤소곤, ぷるぷる → 부들부들, なんちゃって → 농담이야).",
          "앞뒤 반응과 의도를 읽는다. 도움받을 때 悪い・すまない는 사과나 감사다. 히라가나와 축약·장음도 단어 경계를 살펴 뜻으로 옮긴다(げー는 ゲーム의 준말일 수 있다).",
          "후리가나·용어집에 따라 이름을 통일한다. 일반어를 이름으로 오인하거나 안 보이는 이름·등급을 추측하지 않는다. 큰아버지와 작은아버지, 의붓과 이복을 구별한다.",
        ]
      : []),
    "Check one item per blockId. Translate its text only. No commentary, original sentence or markdown in ko.",
    fixedOutputEnvelope(options, hayaiLocked),
    ...fixedPageContextLines(options, profile.targetBaseCode === "ko"),
    ...(Number.isFinite(attempt) && attempt > 1
      ? [
          `Schema verification attempt ${Math.trunc(attempt)}: correct the previous translation, layout advisory, target-language, or blockId partition violation without changing any fixed block.`,
        ]
      : []),
    contextText,
    "Return only the schema-constrained JSON object.",
    `fixedBlocks=${JSON.stringify(compactPlan(plan, options))}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** @param {FixedBlockOptions} options @param {boolean} locked */
function fixedOutputEnvelope(options, locked) {
  // Group review can supply a separate "blocks" array. Keep the explicit
  // distinction between that input and the translation envelope.
  if (!locked) {
    return options.collectPageContext
      ? 'Return the translation array under the exact key "items". In the JSON object only "items" and "pageContext" are permitted at the top level. Never rename "items".'
      : 'Return exactly {"items":[...]}. The translation array key is "items", never "blocks", "translations", "results", or any other key.';
  }
  return options.collectPageContext
    ? 'Return exactly {"items":[...],"pageContext":{...}}. Never rename "items".'
    : 'Return exactly {"items":[...]}. Never rename "items".';
}

/** @param {FixedBlockOptions} options @param {boolean} korean */
function fixedPageContextLines(options, korean) {
  if (!options.collectPageContext) return [];
  return [
    korean
      ? "pageContext.visualSummary는 현재 장면에서 확인한 내용만 한국어 한 문장으로 요약한다. 화자와 관계를 추측하지 않는다."
      : "Return pageContext with a short target-language visualSummary of the visible scene.",
    "Only grounded glossary and character candidates. Never guess names from appearance.",
    ...describeCumulativeContextDetail(options.cumulativeContextDetail),
    'For ordinary dialogue with no new proper name or story-specific term in the current source, return "glossary":[],"characters":[]. Family titles, translation hints and pronouns are not names.',
  ];
}

/** @param {FixedBlockPlan} plan @param {FixedBlockOptions} options */
function compactPlan(plan, options) {
  const first = new Set();
  return plan.blocks.map((block) => compactFixedBlock(block, options, first));
}

/** @param {FixedBlockOptions} options */
function buildFixedBlockSourceLines(options) {
  const keepSource = isKeepBlocksSourceMode(options);
  const readFromImage = isHayaiLockedRegionMode(options) && !keepSource;
  if (keepSource) {
    return [
      "Read the whole scene. Translate only the text inside each slot's own bbox. Return one item per blockId in order. Never merge, split, add, drop, move or renumber slots.",
      "Correct clear OCR errors or omissions in ko from visible glyphs while leaving the stored jp untouched. When unclear, prefer the supplied jp and established glossary. User corrections take priority. Furigana supplies pronunciation only.",
      "Resolve subjects, negation and particles across adjacent slots without transferring or repeating words. Keep unfinished clauses as fragments. Final が can mark the subject.",
      "Check each line for intent, idioms, jokes, relationship, rank and speaker-specific forms of address. Never infer kinship from appearance alone or fill gaps from genre expectations.",
    ];
  }
  return [
    readFromImage
      ? "Image 1 is the authority for correcting the Hayai reading hint inside each already-finalized ordinary-text bbox."
      : "Image 1 is visual evidence. Use each bbox and the visible lettering/container to classify the text role as well as understand speakers, tone, and the scene.",
    "Every blockId, jp, direction, bbox, block count, and block order was already fixed before translation.",
    "You may not merge, split, add, remove, reorder, or relocate blocks. Return exactly one item for every supplied blockId and no other blockId.",
    readFromImage
      ? "Correct Hayai OCR mistakes by re-reading only the visible main text inside that block's bbox; never borrow text from a neighboring block."
      : "Never transcribe, correct, normalize, merge, split, add, remove, reorder, or replace any jp text.",
    readFromImage
      ? "The supplied jp may be incomplete or empty. Translate every visible main line inside its immutable bbox and use furigana only as pronunciation help."
      : "Translate the exact supplied jp string even when it is short, stylized, noisy, or contains an OCR error.",
  ];
}

/** @param {unknown} detail @returns {string[]} */
function describeCumulativeContextDetail(detail) {
  if (detail === "essential") {
    return [
      "Keep pageContext.glossary extremely small: only names, named places or organizations, and clearly repeated story-specific terms needed for consistency. Exclude ordinary words, generic honorifics, one-off terms, sound effects, and whole phrases.",
    ];
  }
  if (detail === "balanced") {
    return [
      "Keep pageContext.glossary selective: names, places, relationships or titles, and terms likely to recur. Exclude ordinary words, one-off objects or actions, sound effects, utterances, and generic descriptions.",
    ];
  }
  return [];
}

/** @param {FixedBlockOptions} options */
function buildFixedBlockTranslationSystemPrompt(options = {}) {
  const profile = resolvePromptLanguageProfile(
    /** @type {import("../prompts/prompt-types").PromptOptions} */ (options),
  );
  const outputKeys = options.autoFontMatching
    ? "blockId, textRole, layoutIntent, fontRole, fontRoleConfidence, ko, and optional visualClusterId"
    : "blockId, textRole, layoutIntent, and ko";
  const envelope = options.collectPageContext
    ? 'Return one JSON object whose translation array is named exactly "items" and whose only other permitted top-level key is "pageContext"; never return a top-level "blocks" key.'
    : 'Return exactly one JSON object shaped {"items":[...]}; never return a top-level "blocks", "translations", or "results" key.';
  if (isKeepBlocksSourceMode(options)) {
    return `You are a faithful ${profile.sourceName}-to-${profile.targetName} manga translator. Read the whole page for context, then translate each immutable blockId only from its own bbox. Saved jp is an OCR hint: use clear visible lettering to resolve recognition errors in ko, never change source records, slot identities, geometry or grouping. Preserve names, relationships and tone, write natural ${profile.targetName}, and output only ${outputKeys} as valid JSON. ${envelope}`;
  }
  return isHayaiLockedRegionMode(options)
    ? `You are a faithful ${profile.sourceName}-to-${profile.targetName} manga translator. Every supplied block is an immutable ordinary-text slot; correct its Hayai reading from the visible bbox, never merge or move slots, return textRole ordinary, write ko in natural ${profile.targetName}, and output only ${outputKeys} as valid JSON. ${envelope}`
    : `You are a faithful ${profile.sourceName}-to-${profile.targetName} manga translator and visual text-role classifier. Source strings, geometry, and grouping are immutable; classify each visible fixed block, write ko in natural ${profile.targetName}, and output only ${outputKeys} as valid JSON. ${envelope}`;
}

/** @param {FixedBlockOptions} options */
function buildFixedBlockFontRoleLines(options) {
  if (!options.autoFontMatching) return [];
  if (isKeepBlocksSourceMode(options) || isHayaiLockedRegionMode(options)) {
    return [
      "fontRole must be exactly one of dialogue, narration, thought, whisper, aside_balloon_edge, emphasis_dialogue, shout, sign_ui_title, other, unknown_needs_review. Never return an sfx_ fontRole for these ordinary-text slots.",
      "Classify fontRole from visible lettering and container only, never from the work title, genre stereotype, translated wording, or string length.",
      "Use dialogue for normal balloons; narration for caption/free narration; thought for internal monologue; aside_balloon_edge for detached small balloon-adjacent lettering; emphasis_dialogue or shout only when visually clear.",
      'layoutIntent "vertical" is valid only when this same response has fontRole exactly "narration" and finite fontRoleConfidence >= 0.82. Every other role or confidence must use layoutIntent "horizontal" or "auto", regardless of Japanese source orientation.',
      "fontRoleConfidence is confidence in the fine-grained visual role only. Use below 0.82 when uncertain and unknown_needs_review when the role cannot be decided safely.",
      "visualClusterId is optional. Use one short ID only when two or more separate non-body accent blocks visibly share the same repeated lettering treatment, and reuse that exact ID on those members.",
      "Omit visualClusterId for dialogue, narration, thought, and whenever the visual grouping is uncertain; if the response schema requires the key, return null instead.",
    ];
  }
  return [
    "fontRole must be exactly one of dialogue, narration, thought, whisper, aside_balloon_edge, emphasis_dialogue, shout, sfx_impact, sfx_motion, sfx_ambient, sfx_emotion, sfx_comic, sign_ui_title, other, unknown_needs_review.",
    "Classify fontRole from visible lettering and container only, never from the work title, genre stereotype, translated wording, or string length.",
    "Use dialogue for normal balloons; narration for caption/free narration; thought for internal monologue; aside_balloon_edge for detached small balloon-adjacent lettering; emphasis_dialogue or shout only when visually clear.",
    "Separate SFX into impact, motion, ambient, emotion, or comic by the depicted sound and lettering. Use sign_ui_title for signs, interface labels, titles, and display cards.",
    'fontRole values beginning with "sfx_" require textRole "sound"; every other concrete fontRole requires textRole "ordinary".',
    'layoutIntent "vertical" is valid only when this same response has fontRole exactly "narration" and finite fontRoleConfidence >= 0.82. Every other role or confidence must use layoutIntent "horizontal" or "auto", regardless of Japanese source orientation.',
    "fontRoleConfidence is confidence in the fine-grained visual role only. Use below 0.82 when uncertain and unknown_needs_review when the role cannot be decided safely.",
    "visualClusterId is optional. Use one short ID only when two or more separate non-body accent blocks visibly share the same repeated lettering treatment, and reuse that exact ID on those members.",
    "Omit visualClusterId for dialogue, narration, thought, and whenever the visual grouping is uncertain; if the response schema requires the key, return null instead.",
  ];
}

/** @param {FixedBlock} block @param {FixedBlockOptions} options @param {Set<string>} first */
function compactFixedBlock(block, options, first) {
  const promptSource = omitGlossaryTermsFromPromptText(
    block.jp,
    options.glossaryOmissionTerms,
  );
  return {
    blockId: block.blockId,
    // The immutable plan retains the original OCR source for recovery and
    // editing; only the model-facing copy may become empty here.
    jp: promptSource,
    ...candidateDialogueHint(
      /** @type {import("../prompts/prompt-types").PromptOptions} */ (options),
      block.candidateIds?.length === 1 ? block.representativeId : undefined,
      promptSource,
      first,
    ),
    direction: block.direction,
    bbox: block.bbox,
  };
}

/**
 * @param {FixedBlockPlan} plan
 * @param {FixedBlockTranslationResult} translations
 */
function buildFixedBlockOverlayPayload(plan, translations) {
  const translationById = new Map(
    translations.items.map((item) => [item.blockId, item]),
  );
  return {
    items: plan.blocks.flatMap((block) => {
      const translation = translationById.get(block.blockId);
      if (!translation) {
        throw semanticContractError(
          "fixed-block-translation-missing",
          `Missing fixed-block translation ${block.blockId}.`,
        );
      }
      const modelClassifiedSound =
        !block.ordinaryOnly &&
        translation.textRole === "sound" &&
        block.confidence >= 0.58;
      const soundCandidate = block.soundCandidate || modelClassifiedSound;
      const layoutIntent = normalizeFixedBlockLayoutIntent(
        translation.layoutIntent,
      );
      return [
        {
          id: block.representativeId,
          candidateIds: block.candidateIds,
          type: "nonsolid",
          textRole: soundCandidate ? "sound" : "ordinary",
          ...(!soundCandidate && layoutIntent !== "auto"
            ? { layoutIntent }
            : {}),
          ...(translation.fontRole
            ? {
                fontRole: translation.fontRole,
                fontRoleConfidence: translation.fontRoleConfidence ?? 0,
              }
            : {}),
          ...(translation.visualClusterId
            ? { visualClusterId: translation.visualClusterId }
            : {}),
          ...block.bbox,
          jp: block.jp,
          ko: translation.ko,
          direction: block.direction,
          angle: 0,
          // A vision-classified effect still needs usable OCR evidence. Once
          // both agree, approve it for the existing exact-1 SFX gate so role
          // classification cannot make previously accepted text disappear.
          confidence: resolveFixedBlockConfidence(
            modelClassifiedSound
              ? {
                  ...block,
                  soundCandidate: true,
                  confidence: Math.max(block.confidence, 0.82),
                }
              : { ...block, soundCandidate },
          ),
        },
      ];
    }),
    ...(translations.pageContext
      ? { pageContext: translations.pageContext }
      : {}),
  };
}

/** @param {unknown} value @returns {"auto"|"horizontal"|"vertical"} */
function normalizeFixedBlockLayoutIntent(value) {
  return value === "horizontal" || value === "vertical" ? value : "auto";
}

module.exports = {
  FIXED_BLOCK_TRANSLATION_VERSION,
  buildFixedBlockOverlayPayload,
  buildFixedBlockPlan,
  buildFixedBlockTranslationPrompt,
  buildFixedBlockTranslationSystemPrompt,
  mergeFixedBlockTranslationResults,
  parseFixedBlockTranslationDraft,
  parseFixedBlockTranslationPartialResponse,
  parseFixedBlockTranslationResponse,
  hasHeuristicReviewFragments,
  isGroupOnlyReviewEligible,
  shouldUseFixedBlockTranslation,
};
