// @ts-check

// llama.cpp applies JSON Schema patterns to the serialized string contents,
// so `^[^\r\n]+$` would still admit a raw `\n` escape. Overlay text does not
// need JSON escapes: ordinary Unicode punctuation (including curly quotes) is
// available directly. Keeping this grammar to printable, unescaped content
// prevents both decoded line breaks and JSON-like escape workarounds.
const UNSAFE_JSON_TEXT = String.raw`"\\\u0000-\u001F`;
const KANA = String.raw`\u3005\u3006\u3041-\u309F\u30A1-\u30FA\u30FC-\u30FF\u31F0-\u31FF`;
const HAN = String.raw`\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF`;
const HALFWIDTH_KANA = String.raw`\uFF66-\uFF9F`;
const {
  resolvePromptLanguageProfile,
} = require("../simple-page-language-profile.cjs");
const { FONT_MATCHING_SEMANTIC_ROLES } = require("../font-matching-intent.cjs");

/** @typedef {{sourceLanguage?: unknown; targetLanguage?: unknown; modelProvider?: unknown}} TranslationLanguages */

/**
 * The common fixed-block path deliberately exposes no geometry or grouping
 * fields in its output grammar. `blockId` is an opaque code-owned slot id,
 * separate from OCR candidate ids. Source text and every visual property are
 * immutable inputs; the translator may return only a visual text role and the
 * target-language translation.
 *
 * @param {string[]} blockIds
 * @param {TranslationLanguages & {collectPageContext?: unknown;autoFontMatching?:unknown}} [options]
 */
function buildFixedBlockTranslationResponseFormat(blockIds, options = {}) {
  const properties = {
    items: {
      type: "array",
      minItems: blockIds.length,
      maxItems: blockIds.length,
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "blockId",
          "textRole",
          "layoutIntent",
          ...(options.autoFontMatching
            ? ["fontRole", "fontRoleConfidence"]
            : []),
          "ko",
        ],
        properties: {
          blockId: { type: "string", enum: blockIds },
          textRole: { type: "string", enum: ["ordinary", "sound"] },
          layoutIntent: {
            type: "string",
            enum: options.autoFontMatching
              ? ["auto", "horizontal", "vertical"]
              : ["auto", "horizontal"],
            description: options.autoFontMatching
              ? '"vertical" requires fontRole "narration" and finite fontRoleConfidence >= 0.82 in this same item.'
              : 'Only "auto" or "horizontal" is valid because current visual-role evidence is disabled.',
          },
          ...(options.autoFontMatching
            ? {
                fontRole: {
                  type: "string",
                  enum: FONT_MATCHING_SEMANTIC_ROLES,
                },
                fontRoleConfidence: {
                  type: "number",
                  minimum: 0,
                  maximum: 1,
                  description:
                    'Confidence in fontRole; layoutIntent "vertical" requires a finite value >= 0.82 with fontRole "narration".',
                },
                // Keep this optional and runtime-bounded. Some local
                // llama.cpp JSON-schema converters reject large maxLength
                // repetitions before sampling starts.
                visualClusterId: stringSchema(),
              }
            : {}),
          ko: singleLineNonEmptyStringSchema(options),
        },
      },
    },
    ...(options.collectPageContext ? { pageContext: pageContextSchema() } : {}),
  };
  return {
    type: "json_object",
    schema: {
      type: "object",
      additionalProperties: false,
      required: [
        "items",
        ...(options.collectPageContext ? ["pageContext"] : []),
      ],
      properties,
    },
  };
}

function pageContextSchema() {
  return {
    type: "object",
    additionalProperties: false,
    required: ["visualSummary", "glossary", "characters"],
    properties: {
      visualSummary: stringSchema(),
      glossary: {
        type: "array",
        maxItems: 24,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["source", "target", "category", "aliases", "note"],
          properties: {
            source: nonEmptyStringSchema(),
            target: stringSchema(),
            category: {
              type: "string",
              enum: [
                "character",
                "alias",
                "place",
                "term",
                "honorific",
                "other",
              ],
            },
            aliases: stringArraySchema(12),
            note: stringSchema(),
          },
        },
      },
      characters: {
        type: "array",
        maxItems: 16,
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "displayName",
            "sourceNames",
            "targetName",
            "aliases",
            "speechStyle",
            "customSpeechStyle",
            "note",
          ],
          properties: {
            displayName: nonEmptyStringSchema(),
            sourceNames: stringArraySchema(12),
            targetName: stringSchema(),
            aliases: stringArraySchema(12),
            speechStyle: {
              type: "string",
              enum: [
                "neutral",
                "polite",
                "casual",
                "rough",
                "childish",
                "elderly",
                "formal",
                "custom",
              ],
            },
            customSpeechStyle: stringSchema(),
            note: stringSchema(),
          },
        },
      },
    },
  };
}

/**
 * Do not add maxLength to schemas sent to local llama.cpp-compatible
 * runtimes. Their JSON-schema-to-GBNF conversion expands it to char{0,N},
 * and some Gemma 4 runtimes reject large repetition ranges before sampling.
 * Output tokens and the runtime parsers provide the actual size bounds.
 */
function stringSchema() {
  return { type: "string" };
}

function nonEmptyStringSchema() {
  return { type: "string", minLength: 1 };
}

// Keep the local decoder from copying source glyphs that fixed-block-quality
// would reject on every retry. Only constrain the visible translation, since
// the glossary and character aliases must still carry original spellings.
// llama.cpp expects explicit ranges here, not Unicode property escapes.
/** @param {TranslationLanguages} options */
function singleLineNonEmptyStringSchema(options) {
  let excluded = UNSAFE_JSON_TEXT;
  if (options.modelProvider === "gemma") {
    const { sourceBaseCode, targetBaseCode } =
      resolvePromptLanguageProfile(options);
    if (targetBaseCode === "ko") {
      if (sourceBaseCode === "ja" || sourceBaseCode === "auto") {
        excluded += KANA + HAN + HALFWIDTH_KANA;
      } else if (sourceBaseCode === "zh") {
        excluded += HAN;
      }
    }
  }
  return { type: "string", pattern: `^[^${excluded}]+$` };
}

/** @param {number} maxItems */
function stringArraySchema(maxItems) {
  return {
    type: "array",
    maxItems,
    items: stringSchema(),
  };
}

module.exports = {
  buildFixedBlockTranslationResponseFormat,
};
