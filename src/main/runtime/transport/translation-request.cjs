// @ts-check
/** @typedef {import("../runtime-jsdoc-types").RuntimeOptions} RuntimeOptions */
/**
 * @typedef {RuntimeOptions & { apiKey?: unknown; maxTokens?: unknown; promptMode?: unknown; promptOverrideText?: string | null; abortSignal?: AbortSignal | null; ocrBboxHints?: unknown; [key: string]: unknown }} TranslationRequestOptions
 * @typedef {{ baseUrl: string; [key: string]: unknown }} ModelServer
 * @typedef {{ role: string; path: string; mime?: string; width?: unknown; height?: unknown; [key: string]: unknown }} ImageVariant
 * @typedef {Record<string, unknown>} RequestSummary
 * @typedef {{ outputText: string; rawResponse: unknown }} OutputResult
 * @typedef {{ hints: unknown[]; noTextDetected: boolean; textEvidenceCount: unknown; diagnostics: unknown[] }} OcrBboxResult
 * @typedef {TranslationRequestOptions & { ocrBboxHints: Record<string, unknown>[] }} PromptRequestOptions
 * @typedef {{ promptOptions: PromptRequestOptions; imageVariants: ImageVariant[]; requestBody: Record<string, unknown>; requestSummary: RequestSummary }} PreparedTranslationRequest
 */

const { withApiConversation } = require("./api-conversation.cjs");
const {
  buildSystemPrompt,
  getOverlayPrompt,
} = require("../simple-page-prompts.cjs");
const {
  isOpenAIApiProvider,
  resolveModelProvider,
  usesResponsesTransport,
  resolveProviderDisplayName,
  resolveConfiguredCodexReasoningEffort,
} = require("../simple-page-model-config.cjs");
const { prepareImageVariants } = require("../simple-page-image-variants.cjs");
const { collectOcrBboxHints } = require("../simple-page-ocr-bbox-pipeline.cjs");
const {
  applyLocalForbiddenTokenBias,
} = require("../simple-page-logit-bias.cjs");
const {
  buildRequestSummary,
  resolveRequestModelName,
} = require("../simple-page-request-summary.cjs");
const { buildMessages } = require("../simple-page-request-builders.cjs");
const { emitRuntimeProgress, nowMs } = require("./model-runtime-services.cjs");
const { createLinkedDeadlineController } = require("./http-deadline.cjs");
const {
  LOCAL_GEMMA_PAGE_DEADLINE_MS,
  MODEL_HTTP_REQUEST_DEADLINE_MS,
} = require("./network-budgets.cjs");
const { resolveOcrEngineLabel } = require("../ocr/engine-profile.cjs");
const { runWithApiKeyRetry } = require("./api-key-retry.cjs");
const { requestResponsesText } = require("./responses-completion.cjs");
const {
  buildChatRequestBody,
  buildResponsesRequestBody,
} = require("./request-bodies.cjs");
const {
  readChatCompletionResult,
  sendChatCompletion,
} = require("./chat-completion.cjs");
const {
  buildSoundEffectRequestBody,
  requestSoundEffectCompletion,
} = require("./sound-effect-request.cjs");
const { requestFixedBlockTranslation } = require("./semantic-ocr-request.cjs");
const {
  hasHeuristicReviewFragments,
  isGroupOnlyReviewEligible,
  shouldUseFixedBlockTranslation,
} = require("../semantic-ocr/fixed-block-translation.cjs");
const {
  requestGroupOnlyPageReview,
} = require("./group-only-review-request.cjs");
const {
  createPromptOptions,
  buildVisualContextPrompts,
  shouldSkipModelRequest,
} = require("./translation-ocr-policy.cjs");
const {
  SOUND_EFFECT_TRANSLATION_CONTRACT_VERSION,
  buildSoundEffectTranslationPrompt,
  buildSoundEffectTranslationSystemPrompt,
} = require("../semantic-ocr/sound-effect-translation.cjs");

/**
 * @param {ModelServer} server
 * @param {TranslationRequestOptions} options
 * @returns {Promise<{ requestBody: RequestSummary; rawResponse: unknown; outputText: string }>}
 */
async function requestTranslation(server, options) {
  return requestTranslationInConversation(server, withApiConversation(options));
}

/** @param {TranslationRequestOptions} options */
function createTranslationDeadline(options) {
  return createLinkedDeadlineController(
    options.abortSignal,
    resolveModelProvider(options) === "gemma"
      ? LOCAL_GEMMA_PAGE_DEADLINE_MS
      : MODEL_HTTP_REQUEST_DEADLINE_MS,
    "Model response",
  );
}

/** @param {ModelServer} server @param {TranslationRequestOptions} options */
async function requestTranslationInConversation(server, options) {
  const requestStartedAt = nowMs();
  const ocrBboxResult = /** @type {OcrBboxResult} */ (
    await collectOcrBboxHints(options)
  );
  const promptOptions = createPromptOptions(options, ocrBboxResult);

  if (
    !isSoundEffectTranslationRequest(promptOptions) &&
    shouldSkipModelRequest(ocrBboxResult, promptOptions)
  ) {
    return createNoTextResult(server, promptOptions, ocrBboxResult);
  }

  const deadline = createTranslationDeadline(promptOptions);
  const boundedPromptOptions = /** @type {PromptRequestOptions} */ ({
    ...promptOptions,
    abortSignal: deadline.signal,
  });
  try {
    const groupReviewSelected =
      !isSoundEffectTranslationRequest(boundedPromptOptions) &&
      isGroupOnlyReviewEligible(boundedPromptOptions) &&
      hasHeuristicReviewFragments(boundedPromptOptions);
    const groupReviewOutcome = groupReviewSelected
      ? await requestGroupOnlyPageReview(
          server,
          boundedPromptOptions,
          ocrBboxResult,
        )
      : null;
    const reviewedPromptOptions = /** @type {PromptRequestOptions} */ (
      groupReviewOutcome && "promptOptions" in groupReviewOutcome
        ? groupReviewOutcome.promptOptions
        : boundedPromptOptions
    );
    const finalPromptOptions = /** @type {PromptRequestOptions} */ ({
      ...reviewedPromptOptions,
      abortSignal: deadline.signal,
    });

    if (
      !isSoundEffectTranslationRequest(finalPromptOptions) &&
      shouldUseFixedBlockTranslation(finalPromptOptions)
    ) {
      const translated = await requestFixedBlockTranslation(
        server,
        finalPromptOptions,
        ocrBboxResult,
        requestStartedAt,
      );
      assignSemanticGroupReviewSummary(
        translated.requestBody,
        groupReviewOutcome,
      );
      return attachSemanticGroupReviewRawResponse(
        translated,
        groupReviewOutcome,
      );
    }

    const prepared = await prepareTranslationRequest(
      server,
      finalPromptOptions,
      ocrBboxResult,
    );
    assignSemanticGroupReviewSummary(
      prepared.requestSummary,
      groupReviewOutcome,
    );
    const translated = await completePreparedTranslation(
      server,
      prepared,
      requestStartedAt,
    );
    return attachSemanticGroupReviewRawResponse(translated, groupReviewOutcome);
  } finally {
    deadline.cleanup();
  }
}

/** @param {ModelServer} server @param {PreparedTranslationRequest} prepared
 * @param {number} requestStartedAt
 */
function completePreparedTranslation(server, prepared, requestStartedAt) {
  if (isSoundEffectTranslationRequest(prepared.promptOptions))
    return requestSoundEffectCompletion(server, prepared, requestStartedAt);
  return usesResponsesTransport(prepared.promptOptions)
    ? requestCodexTranslation(server, prepared)
    : requestChatTranslation(server, prepared, requestStartedAt);
}

/** @param {RequestSummary} summary @param {Record<string,unknown> | null} outcome */
function assignSemanticGroupReviewSummary(summary, outcome) {
  if (!outcome) return;
  const details =
    outcome.summary &&
    typeof outcome.summary === "object" &&
    !Array.isArray(outcome.summary)
      ? outcome.summary
      : {};
  Object.assign(summary, details);
}

/**
 * @param {{requestBody:RequestSummary;rawResponse:unknown;outputText:string}} result
 * @param {Record<string,unknown> | null} outcome
 */
function attachSemanticGroupReviewRawResponse(result, outcome) {
  if (!outcome) return result;
  return {
    ...result,
    rawResponse: {
      semanticGroupReviewStatus: outcome.status,
      groupingReview: outcome.rawResponse ?? null,
      translation: result.rawResponse,
    },
  };
}

/**
 * @param {ModelServer} server
 * @param {PromptRequestOptions} options
 * @param {OcrBboxResult} ocrBboxResult
 */
function createNoTextResult(server, options, ocrBboxResult) {
  const systemPrompt = buildSystemPrompt(options);
  const requestSummary = buildRequestSummary(
    server,
    options,
    [],
    "",
    systemPrompt,
  );
  requestSummary.noTextDetected = true;
  requestSummary.ocrTextEvidenceCount = ocrBboxResult.textEvidenceCount;
  requestSummary.ocrTranscriptEvidenceCount =
    options.ocrTranscriptEvidenceCount;
  requestSummary.promptText = "";
  requestSummary.systemPromptText = "";
  addDiagnostics(
    requestSummary,
    "ocrBboxDiagnostics",
    ocrBboxResult.diagnostics,
  );
  emitRuntimeProgress(
    options,
    "page_done",
    "페이지 텍스트 없음",
    `${resolveOcrEngineLabel(options)}에서 텍스트 근거를 찾지 못해 모델 호출을 생략했습니다.`,
  );
  return {
    requestBody: requestSummary,
    rawResponse: {
      skipped: true,
      reason: "ocr-no-text",
      noTextDetected: true,
      textEvidenceCount: ocrBboxResult.textEvidenceCount,
    },
    outputText: '{"items":[]}',
  };
}

/** @param {PromptRequestOptions} options @param {ImageVariant[]} imageVariants @param {boolean} noTextDetected */
function buildPageRequestPrompts(options, imageVariants, noTextDetected) {
  if (isSoundEffectTranslationRequest(options)) {
    return {
      promptText: buildSoundEffectTranslationPrompt(options, imageVariants),
      systemPrompt: buildSoundEffectTranslationSystemPrompt(options),
    };
  }
  if (
    noTextDetected &&
    options.collectPageContext &&
    !options.regionCropMode &&
    !options.keepBlocksMode
  ) {
    return buildVisualContextPrompts(options);
  }
  return {
    promptText:
      options.promptOverrideText || getOverlayPrompt(options, imageVariants),
    systemPrompt: buildSystemPrompt(options),
  };
}

/**
 * @param {ModelServer} server
 * @param {PromptRequestOptions} options
 * @param {OcrBboxResult} ocrBboxResult
 * @returns {Promise<PreparedTranslationRequest>}
 */
async function prepareTranslationRequest(server, options, ocrBboxResult) {
  const preparedVariants = await prepareImageVariants(
    /** @type {Parameters<typeof prepareImageVariants>[0]} */ (options),
  );
  const imageVariants = /** @type {ImageVariant[]} */ (
    preparedVariants.imageVariants
  );
  const soundEffectRequest = isSoundEffectTranslationRequest(options);
  const { promptText, systemPrompt } = buildPageRequestPrompts(
    options,
    imageVariants,
    ocrBboxResult.noTextDetected,
  );
  const requestBody = buildProviderRequestBody(
    options,
    imageVariants,
    promptText,
    systemPrompt,
  );
  const requestSummary = buildRequestSummary(
    server,
    options,
    imageVariants,
    promptText,
    systemPrompt,
  );
  requestSummary.promptText = promptText;
  requestSummary.systemPromptText = systemPrompt;
  if (soundEffectRequest) {
    const soundEffectRegions = Array.isArray(
      options.soundEffectTranslationRegions,
    )
      ? options.soundEffectTranslationRegions
      : [];
    requestSummary.soundEffectTranslationContractVersion =
      SOUND_EFFECT_TRANSLATION_CONTRACT_VERSION;
    requestSummary.soundEffectTranslationRegionIds = soundEffectRegions.map(
      (region) => region.regionId,
    );
  }
  requestSummary.noTextDetected = ocrBboxResult.noTextDetected;
  requestSummary.ocrTextEvidenceCount = ocrBboxResult.textEvidenceCount;
  requestSummary.ocrTranscriptEvidenceCount =
    options.ocrTranscriptEvidenceCount;
  addDiagnostics(
    requestSummary,
    "imageVariantDiagnostics",
    preparedVariants.diagnostics,
  );
  addDiagnostics(
    requestSummary,
    "ocrBboxDiagnostics",
    ocrBboxResult.diagnostics,
  );
  return {
    promptOptions: options,
    imageVariants,
    requestBody,
    requestSummary,
  };
}

/** @param {Record<string, unknown>} options */
function isSoundEffectTranslationRequest(options) {
  return options.soundEffectTranslationMode === true;
}

/**
 * @param {TranslationRequestOptions} options
 * @param {ImageVariant[]} imageVariants
 * @param {string} promptText
 * @param {string} systemPrompt
 */
function buildProviderRequestBody(
  options,
  imageVariants,
  promptText,
  systemPrompt,
) {
  if (isSoundEffectTranslationRequest(options)) {
    return buildSoundEffectRequestBody(
      options,
      buildMessages(options, imageVariants, promptText, systemPrompt),
    );
  }
  if (usesResponsesTransport(options)) {
    return buildResponsesRequestBody(
      options,
      imageVariants,
      promptText,
      systemPrompt,
    );
  }
  return buildChatRequestBody(
    options,
    buildMessages(options, imageVariants, promptText, systemPrompt),
  );
}

/**
 * @param {RequestSummary} summary
 * @param {string} key
 * @param {unknown[]} diagnostics
 */
function addDiagnostics(summary, key, diagnostics) {
  if (diagnostics.length > 0) {
    summary[key] = diagnostics;
  }
}

/** @param {ModelServer} server @param {PreparedTranslationRequest} prepared */
async function requestCodexTranslation(server, prepared) {
  const { promptOptions, requestBody, requestSummary } = prepared;
  emitRuntimeProgress(
    promptOptions,
    "model_requesting",
    `${resolveProviderDisplayName(promptOptions)} 번역 요청 중`,
    `${resolveRequestModelName(promptOptions)}, thinking ${promptOptions.modelProvider === "claude-code" ? promptOptions.claudeEffort : resolveConfiguredCodexReasoningEffort(promptOptions)}`,
  );
  const finalResult = await requestCodexResponsesText(
    server,
    promptOptions,
    requestBody,
    requestSummary,
  );
  return {
    requestBody: requestSummary,
    rawResponse: finalResult.rawResponse,
    outputText: finalResult.outputText,
  };
}

/**
 * @param {ModelServer} server
 * @param {PreparedTranslationRequest} prepared
 * @param {number} requestStartedAt
 */
async function requestChatTranslation(server, prepared, requestStartedAt) {
  const { promptOptions, requestBody, requestSummary } = prepared;
  if (!isOpenAIApiProvider(promptOptions)) {
    requestSummary.localForbiddenTokenBias = await applyLocalForbiddenTokenBias(
      server,
      promptOptions,
      requestBody,
    );
  }
  return runWithApiKeyRetry(promptOptions, async (apiKey) => {
    const response = await sendChatCompletion(
      server,
      promptOptions,
      requestBody,
      requestSummary,
      apiKey,
    );
    return readChatCompletionResult(
      response,
      promptOptions,
      requestSummary,
      requestStartedAt,
    );
  });
}

/**
 * @param {ModelServer} server
 * @param {TranslationRequestOptions} options
 * @param {Record<string, unknown>} requestBody
 * @param {RequestSummary} requestSummary
 * @returns {Promise<OutputResult>}
 */
async function requestCodexResponsesText(
  server,
  options,
  requestBody,
  requestSummary,
) {
  return requestResponsesText(server, options, requestBody, requestSummary);
}

module.exports = {
  requestTranslation,
  shouldSkipModelRequest,
};
