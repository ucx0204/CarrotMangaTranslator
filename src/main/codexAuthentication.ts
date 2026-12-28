const SIGN_IN_MESSAGE =
  "Codex 로그인이 만료되었거나 취소되었습니다. 설정 > AI에서 ChatGPT로 다시 로그인해 주세요.";

/** The next page cannot fix the account or model selected for this run. */
export function codexAccessError(
  reason: "login" | "model" | "expired",
  cause?: Error,
): Error {
  const model = reason === "model";
  const message = model
    ? "현재 계정에서 사용할 수 없는 Codex 모델입니다. 설정 > AI에서 다른 모델을 선택해 주세요."
    : reason === "login"
      ? "설정 > AI에서 ChatGPT로 로그인한 뒤 번역해 주세요."
      : SIGN_IN_MESSAGE;
  const status = model ? 400 : 401;
  return Object.assign(new Error(message, { cause }), {
    httpStatus: status,
    status,
    nonRetriable: true,
    failureCategory: "model-request",
    upstreamError: {
      type: model ? "codex_model_unavailable" : "codex_authentication_required",
      message,
    },
  });
}

/** App Server can report revoked credentials without an HTTP status. */
export function normalizeCodexAuthenticationError(error: Error): Error {
  const message = error.message;
  if (
    !/refresh token (?:was revoked|has already been used|has expired)|access token could not be refreshed|refresh_token_(?:revoked|reused|expired)|authentication token (?:is|has) expired/i.test(
      message,
    )
  )
    return error;
  return codexAccessError("expired", error);
}

export function isCodexAuthenticationError(error: unknown): error is Error {
  return (
    error instanceof Error &&
    "upstreamError" in error &&
    (error.upstreamError as { type?: string })?.type ===
      "codex_authentication_required"
  );
}
