// @ts-check
const MAX_MODEL_HTTP_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_TOKENIZE_RESPONSE_BYTES = 1 * 1024 * 1024;
const MODEL_HTTP_REQUEST_DEADLINE_MS = 30 * 60 * 1000;
// Slow local decoding may take over 30 minutes. The stream separately stops
// after five minutes without new prompt tokens or generated text.
const LOCAL_GEMMA_PAGE_DEADLINE_MS = 2 * 60 * 60 * 1000;

module.exports = {
  MAX_MODEL_HTTP_RESPONSE_BYTES,
  MAX_TOKENIZE_RESPONSE_BYTES,
  MODEL_HTTP_REQUEST_DEADLINE_MS,
  LOCAL_GEMMA_PAGE_DEADLINE_MS,
};
