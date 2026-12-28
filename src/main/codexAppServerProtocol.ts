import {
  codexAccessError,
  normalizeCodexAuthenticationError,
} from "./codexAuthentication";

export type JsonRecord = Record<string, unknown>;

type CodexAppServerAccount =
  | { type: "apiKey" }
  | { type: "chatgpt"; email: string | null; planType: string }
  | { type: "amazonBedrock"; usesCodexManagedCredentials: boolean };

export type CodexAppServerAccountResult = {
  account: CodexAppServerAccount | null;
  requiresOpenaiAuth: boolean;
};

export type CodexAppServerModel = {
  id: string;
  displayName: string;
  hidden: boolean;
  supportedReasoningEfforts: string[];
  defaultReasoningEffort: string;
  isDefault: boolean;
};

export type CodexAppServerTurnInput =
  | { type: "text"; text: string }
  | { type: "image"; url: string; detail?: "low" | "high" | "original" };

export type CodexAppServerTurnRequest = {
  model: string;
  effort: string;
  instructions: string;
  input: CodexAppServerTurnInput[];
  cwd: string;
  imageGenerationSize?: string;
  outputSchema?: JsonRecord;
  contextWindowTokens?: number;
  signal?: AbortSignal;
  previewTool?: CodexAppServerPreviewTool;
};

export type CodexAppServerPreviewTool = {
  inputSchema: JsonRecord;
  execute: (input: unknown) => Promise<{
    contentItems: Array<
      | { type: "inputText"; text: string }
      | { type: "inputImage"; imageUrl: string }
    >;
    success: boolean;
  }>;
};

export type CodexAppServerTurnResult = {
  appliedReasoningEffort?: CodexAppServerTurnRequest["effort"] | null;
  requestedImageGenerationModel?: string;
  /** Client-owned image asset root; never supplied by the model. */
  imageDirectory?: string;
  text: string;
  threadId: string;
  turnId: string;
  itemId: string | null;
  webSearchCount?: number;
  tokenUsage?: JsonRecord | null;
  tokenUsageScope?: "ephemeral-thread-total";
  lastTokenUsage?: JsonRecord | null;
  routedModel?: string | null;
};

export type CodexChatGptLogin = {
  loginId: string;
  authUrl: string;
};

export function parseAccountResult(
  value: unknown,
): CodexAppServerAccountResult {
  const record = asRecord(value);
  if (!record || typeof record.requiresOpenaiAuth !== "boolean") {
    throw new Error("Codex App Server 계정 응답 형식이 올바르지 않습니다.");
  }
  return {
    account: parseAccount(record.account),
    requiresOpenaiAuth: record.requiresOpenaiAuth,
  };
}

export function parseModel(value: unknown): CodexAppServerModel | null {
  const record = asRecord(value);
  if (!record || typeof record.id !== "string") return null;
  const effortEntries = Array.isArray(record.supportedReasoningEfforts)
    ? record.supportedReasoningEfforts
    : [];
  return {
    id: record.id,
    displayName:
      typeof record.displayName === "string" ? record.displayName : record.id,
    hidden: record.hidden === true,
    supportedReasoningEfforts: effortEntries.flatMap((entry) => {
      const parsed = asRecord(entry);
      return typeof parsed?.reasoningEffort === "string"
        ? [parsed.reasoningEffort]
        : [];
    }),
    defaultReasoningEffort:
      typeof record.defaultReasoningEffort === "string"
        ? record.defaultReasoningEffort
        : "medium",
    isDefault: record.isDefault === true,
  };
}

export function extractCompletedTurn(
  notification: JsonRecord,
  threadId: string,
  turnId: string,
): CodexAppServerTurnResult {
  const params = asRecord(notification.params);
  const turn = asRecord(params?.turn);
  assertCompletedTurn(turn);
  const selected = selectFinalMessage(readAgentMessages(turn));
  const text = readFinalText(selected);
  return {
    text,
    threadId,
    turnId,
    itemId: typeof selected?.id === "string" ? selected.id : null,
    webSearchCount: readWebSearchCount(turn),
  };
}

function readWebSearchCount(turn: JsonRecord): number {
  const items = Array.isArray(turn.items) ? turn.items : [];
  return new Set(
    items.flatMap((item) => {
      const record = asRecord(item);
      return record?.type === "webSearch" && typeof record.id === "string"
        ? [record.id]
        : [];
    }),
  ).size;
}

export function readNestedString(
  value: JsonRecord | null,
  objectKey: string,
  stringKey: string,
): string | null {
  const nested = asRecord(value?.[objectKey]);
  return typeof nested?.[stringKey] === "string"
    ? String(nested[stringKey])
    : null;
}

export function readLoginFailure(params: JsonRecord | null): string {
  return typeof params?.error === "string" && params.error.trim()
    ? params.error
    : "Codex에 다시 로그인해 주세요.";
}

export function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function parseAccount(value: unknown): CodexAppServerAccount | null {
  if (value === null || value === undefined) return null;
  const record = asRecord(value);
  if (!record) throw unsupportedAccountError();
  if (record.type === "apiKey") return { type: "apiKey" };
  if (record.type === "chatgpt") return parseChatGptAccount(record);
  if (record.type === "amazonBedrock") return parseBedrockAccount(record);
  throw unsupportedAccountError();
}

function parseChatGptAccount(record: JsonRecord): CodexAppServerAccount {
  const validEmail = typeof record.email === "string" || record.email === null;
  if (!validEmail || typeof record.planType !== "string") {
    throw unsupportedAccountError();
  }
  return {
    type: "chatgpt",
    email: record.email as string | null,
    planType: record.planType,
  };
}

function parseBedrockAccount(record: JsonRecord): CodexAppServerAccount {
  if (typeof record.usesCodexManagedCredentials !== "boolean") {
    throw unsupportedAccountError();
  }
  return {
    type: "amazonBedrock",
    usesCodexManagedCredentials: record.usesCodexManagedCredentials,
  };
}

function unsupportedAccountError(): Error {
  return new Error("Codex App Server 계정 유형을 해석하지 못했습니다.");
}

export function assertCompletedTurn(
  turn: JsonRecord | null,
): asserts turn is JsonRecord {
  if (turn?.status === "completed") return;
  const turnError = asRecord(turn?.error);
  const failure = readTurnFailure(turn?.status, turnError);
  const error = new Error(failure.message);
  if (
    /model is not supported when using Codex with a ChatGPT account/i.test(
      failure.message,
    )
  )
    throw codexAccessError("model", error);
  Object.assign(error, {
    failureCategory: "model-request",
    ...(failure.httpStatus === undefined
      ? {}
      : {
          httpStatus: failure.httpStatus,
          status: failure.httpStatus,
          ...(isNonRetriableModelHttpStatus(failure.httpStatus)
            ? { nonRetriable: true }
            : {}),
        }),
    ...(failure.upstreamError ? { upstreamError: failure.upstreamError } : {}),
    ...(failure.upstreamError?.type === "usage_limit_reached"
      ? { usageLimitReached: true, nonRetriable: true }
      : {}),
  });
  throw normalizeCodexAuthenticationError(error);
}

function readTurnFailure(
  status: unknown,
  turnError: JsonRecord | null,
): {
  message: string;
  httpStatus?: number;
  upstreamError?: JsonRecord;
} {
  const encodedMessage =
    typeof turnError?.message === "string" ? turnError.message : "";
  const payload = parseJsonRecord(encodedMessage);
  const upstreamError = asRecord(payload?.error);
  const httpStatus = readHttpErrorStatus(
    turnError?.status,
    payload?.status,
    upstreamError?.status,
  );
  const message = resolveTurnFailureMessage(
    status,
    encodedMessage,
    payload,
    upstreamError,
  );
  // App Server can omit an HTTP status for account quota failures. Normalize
  // these to the existing transport contract instead of the endpoint's 502.
  if (isTurnUsageLimitFailure(turnError, upstreamError, message)) {
    return {
      message,
      httpStatus: 429,
      upstreamError: {
        ...upstreamError,
        message,
        type: "usage_limit_reached",
      },
    };
  }
  return {
    message,
    ...(httpStatus === undefined ? {} : { httpStatus }),
    ...(upstreamError ? { upstreamError } : {}),
  };
}

function isTurnUsageLimitFailure(
  turnError: JsonRecord | null,
  upstreamError: JsonRecord | null,
  message: string,
): boolean {
  // Only use the legacy message fallback when no structured error is present.
  return (
    turnError?.codexErrorInfo === "usageLimitExceeded" ||
    upstreamError?.type === "usage_limit_reached" ||
    (turnError?.codexErrorInfo == null &&
      upstreamError === null &&
      message.startsWith("You've hit your usage limit."))
  );
}

function resolveTurnFailureMessage(
  status: unknown,
  encodedMessage: string,
  payload: JsonRecord | null,
  upstreamError: JsonRecord | null,
): string {
  return (
    readNonEmptyString(upstreamError?.message) ??
    readNonEmptyString(payload?.message) ??
    readNonEmptyString(encodedMessage) ??
    defaultTurnFailureMessage(status)
  );
}

function defaultTurnFailureMessage(status: unknown): string {
  return status === "interrupted"
    ? "Codex 요청이 중단되었습니다."
    : "Codex 요청이 실패했습니다.";
}

function parseJsonRecord(value: string): JsonRecord | null {
  if (!value.trim().startsWith("{")) return null;
  try {
    return asRecord(JSON.parse(value));
  } catch (_error) {
    return null;
  }
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readHttpErrorStatus(...values: unknown[]): number | undefined {
  return values.find(
    (value): value is number =>
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 400 &&
      value <= 599,
  );
}

function isNonRetriableModelHttpStatus(status: number): boolean {
  return (
    status >= 400 &&
    status < 500 &&
    status !== 402 &&
    status !== 408 &&
    status !== 409 &&
    status !== 425 &&
    status !== 429
  );
}

function readAgentMessages(turn: JsonRecord): JsonRecord[] {
  const items = Array.isArray(turn.items) ? turn.items : [];
  return items.flatMap((item) => {
    const record = asRecord(item);
    return record?.type === "agentMessage" && typeof record.text === "string"
      ? [record]
      : [];
  });
}

function selectFinalMessage(messages: JsonRecord[]): JsonRecord | undefined {
  const newestFirst = [...messages].reverse();
  return (
    newestFirst.find((message) => message.phase === "final_answer") ??
    newestFirst.find((message) => message.phase === null) ??
    messages.at(-1)
  );
}

function readFinalText(message: JsonRecord | undefined): string {
  const text = typeof message?.text === "string" ? message.text.trim() : "";
  if (text) return text;
  const error = new Error("Codex App Server가 빈 최종 응답을 반환했습니다.");
  Object.assign(error, {
    failureCategory: "empty-model-response",
    nonRetriable: true,
  });
  throw error;
}
