// @ts-check
/** @typedef {import("./prompt-types").PromptOptions} PromptOptions */
/** @typedef {import("./prompt-types").PromptSection} PromptSection */

/**
 * @param {PromptOptions} [options]
 * @returns {PromptSection}
 */
function buildPageContextSection(options = {}) {
  if (!options.collectPageContext || options.regionCropMode) {
    return [];
  }
  return [
    "Page context trailer",
    "After all translation records, append exactly one <page-context>...</page-context> section. This trailer is machine-readable data, not commentary.",
    "Inside the tags return one valid JSON object with exactly these top-level keys: visualSummary, glossary, characters.",
    "visualSummary must summarize the visible scene, actions, and dialogue meaning in the target language in one or two short sentences. Do not assert uncertain identities, relationships, motives, or off-panel events.",
    "When clear, include who addresses whom and how in that summary. Do not turn a speaker-dependent title into a global name or glossary rule.",
    "glossary contains only concrete names or recurring terms supported by visible source text, OCR candidates, or the translation records from this page. Never repeat a supplied glossary entry or alias.",
    ...buildGlossaryDetailPolicy(options.cumulativeContextDetail),
    "Each glossary item uses source, target, category, aliases, and note. category is one of character, alias, place, term, honorific, other.",
    "characters contains only people whose name or identity wording is supported on this page. Never guess a name from appearance alone and never repeat a supplied character name or alias.",
    'Each character item uses displayName, sourceNames, targetName, aliases, speechStyle, customSpeechStyle, and note. Set speechStyle to "custom" and describe the evidenced voice in natural language in customSpeechStyle (empty when unknown). Preserve existing user-authored character voices.',
    "Use empty arrays when there are no grounded glossary or character candidates.",
    ...(options.ocrGeometryOnlyMode
      ? [
          "This page has detector geometry but zero recognized OCR text. Do not create glossary or character candidates from supplied context, appearance, or guessed wording; those arrays must stay empty unless exact Japanese name/term glyphs are visibly readable in Image 1 and also appear in a translation record.",
        ]
      : []),
    "When the page has no readable source text, output no translation records and still append the trailer with a visualSummary and empty candidate arrays.",
    "Trailer shape:",
    "<page-context>",
    '{"visualSummary":"one or two short target-language sentences","glossary":[],"characters":[]}',
    "</page-context>",
  ];
}

/** @param {unknown} detail @returns {string[]} */
function buildGlossaryDetailPolicy(detail) {
  if (detail === "essential") {
    return [
      "Keep glossary extremely small: add only character or alias names, named places or organizations, and clearly repeated story-specific terms required for consistent future translation. Exclude ordinary vocabulary, generic honorifics, one-off objects or actions, sound effects, attacks mentioned once, and whole phrases.",
    ];
  }
  if (detail === "balanced") {
    return [
      "Use a selective glossary focused on names, places, relationships or titles, and story terms likely to matter across pages. Exclude ordinary dictionary words, one-off objects or actions, sound effects, whole utterances, and generic descriptions.",
    ];
  }
  return [];
}

module.exports = { buildPageContextSection };
