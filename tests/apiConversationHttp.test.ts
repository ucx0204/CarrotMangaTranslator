import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

const {
  requestTranslation,
} = require("../src/main/runtime/transport/translation-request.cjs");
const {
  testModelReply,
} = require("../src/main/runtime/transport/model-probe.cjs");
const {
  buildChatRequestHeaders,
} = require("../src/main/runtime/simple-page-request-builders.cjs");
const {
  withApiConversation,
} = require("../src/main/runtime/transport/api-conversation.cjs");
const {
  createHttpFailureError,
  truncateSensitiveText,
} = require("../src/main/runtime/transport/model-http-errors.cjs");
const {
  runWithApiKeyRetry,
} = require("../src/main/runtime/transport/api-key-retry.cjs");
const roots: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

async function fixture(
  respond: (
    index: number,
    body: Record<string, unknown>,
  ) => { status?: number; body: unknown; retry?: string },
) {
  const seen: Array<{
    session: string | undefined;
    userAgent: string | undefined;
    body: Record<string, unknown>;
  }> = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    seen.push({
      session: req.headers["x-session"] as string,
      userAgent: req.headers["user-agent"],
      body,
    });
    const reply = respond(seen.length, body);
    res.writeHead(reply.status ?? 200, {
      "Content-Type": "application/json",
      ...(reply.retry ? { "Retry-After": reply.retry } : {}),
    });
    res.end(JSON.stringify(reply.body));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const root = await mkdtemp(join(tmpdir(), "carrot-api-session-"));
  roots.push(root);
  const imagePath = join(root, "page.png");
  await writeFile(
    imagePath,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  return {
    seen,
    baseUrl,
    options: {
      modelProvider: "openai-api",
      apiModel: "vision",
      apiKey: "test-key",
      apiBaseUrl: baseUrl,
      apiSessionHeaderName: "x-session",
      apiConversationSeed: randomUUID(),
      apiUserAgent: "CarrotMangaTranslator/3.1.1",
      apiKeyMaxAttempts: 2,
      apiRetryDelaySeconds: 0,
      imagePath,
      outputDir: root,
      imageWidth: 100,
      imageHeight: 100,
      sourceLanguage: "ja",
      targetLanguage: "ko",
      ocrPipeline: "hayai",
      keepBlocksMode: true,
      maxTokens: 1024,
      ocrBboxHints: [
        {
          id: 1,
          label: "ocr_textline",
          ocrText: "こんにちは",
          x1: 10,
          y1: 10,
          x2: 90,
          y2: 30,
          score: 1,
        },
      ],
    },
  };
}

function completion(
  text = '{"items":[{"blockId":"B001","ko":"안녕","textRole":"ordinary","layoutIntent":"horizontal"}]}',
) {
  return { choices: [{ message: { content: text }, finish_reason: "stop" }] };
}

describe("API conversation HTTP boundaries", () => {
  it("never sends the rejected max_tokens field on GPT-5.5 pages or repairs (#229)", async () => {
    const f = await fixture((index, body) =>
      "max_tokens" in body
        ? {
            status: 400,
            body: {
              error: {
                code: "unsupported_parameter",
                param: "max_tokens",
                message: "Use 'max_completion_tokens' instead.",
              },
            },
          }
        : { body: index === 1 ? completion('{"items":[]}') : completion() },
    );
    const result = await requestTranslation(
      { baseUrl: f.baseUrl },
      {
        ...f.options,
        apiBaseUrl: "https://api.openai.com/v1/chat/completions",
        apiModel: "gpt-5.5",
        apiReasoningEffort: null,
        apiTemperature: 0.2,
        apiTopP: 0.95,
        maxTokens: 32768,
        ctx: 65536,
        sourceLanguage: "auto",
      },
    );
    expect(result.outputText).toContain("안녕");
    expect(f.seen).toHaveLength(2);
    for (const { body } of f.seen) {
      expect(body.max_completion_tokens).toBeGreaterThan(0);
      expect(body.max_completion_tokens).toBeLessThanOrEqual(32768);
      expect(body).not.toHaveProperty("max_tokens");
      expect(body).not.toHaveProperty("temperature");
      expect(body).not.toHaveProperty("top_p");
    }
  });

  it("keeps the 30-minute deadline on remote translation requests", async () => {
    const f = await fixture(() => ({ body: completion() }));
    vi.useFakeTimers();
    const fetch = vi.fn(
      (_url: unknown, { signal }: RequestInit) =>
        new Promise<never>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const result = requestTranslation({ baseUrl: f.baseUrl }, f.options);
    const expired = expect(result).rejects.toMatchObject({
      code: "HTTP_REQUEST_DEADLINE_EXCEEDED",
      timeoutMs: 1_800_000,
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(1_800_000);
    await expired;
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("finishes a progressing local Gemma page past the remote HTTP deadline", async () => {
    const f = await fixture(() => ({ body: completion() }));
    vi.useFakeTimers();
    let writer!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        writer = c;
      },
    });
    const fetch = vi.fn(
      async () =>
        new Response(stream, {
          headers: { "content-type": "text/event-stream" },
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const result = requestTranslation(
      { baseUrl: f.baseUrl },
      {
        ...f.options,
        modelProvider: "gemma",
        disableUnused49LogitBias: true,
      },
    );
    const finished = expect(result).resolves.toMatchObject({
      outputText: expect.stringContaining("안녕"),
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    const send = (frame: string) =>
      writer.enqueue(new TextEncoder().encode("data: " + frame + "\n\n"));
    for (let i = 0; i < 8; i++) {
      send('{"choices":[{"delta":{"reasoning_content":"a"}}]}');
      await vi.advanceTimersByTimeAsync(240_000);
    }
    send(
      JSON.stringify({
        choices: [
          { delta: completion().choices[0].message, finish_reason: "stop" },
        ],
      }),
    );
    send("[DONE]");
    writer.close();
    await finished;
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("includes JSON instructions in image connection probes for configured JSON mode", async () => {
    const f = await fixture((_index, body) => ({
      status: JSON.stringify(body.messages).includes("JSON") ? 200 : 400,
      body: completion('{"message":"model test ok"}'),
    }));
    const result = await testModelReply(
      { baseUrl: f.baseUrl },
      {
        ...f.options,
        apiExtraBodyJson: '{"response_format":{"type":"json_object"}}',
      },
    );
    expect(result.outputText).toBe('{"message":"model test ok"}');
    expect(f.seen).toHaveLength(1);
    expect(f.seen[0].body.response_format).toEqual({ type: "json_object" });
    expect(JSON.stringify(f.seen[0].body)).toContain("data:image/png;base64,");
  });
  it("honors explicit JSON mode on opaque schema rejection gateways and still repairs missing blocks", async () => {
    const f = await fixture((index, body) => {
      if ((body.response_format as { type?: string })?.type !== "json_object")
        return { status: 400, body: { model: "vision" } };
      return { body: index === 1 ? completion('{"items":[]}') : completion() };
    });
    const result = await requestTranslation(
      { baseUrl: f.baseUrl },
      {
        ...f.options,
        pageId: "json-mode",
        apiExtraBodyJson: '{"response_format":{"type":"json_object"}}',
      },
    );
    expect(JSON.parse(result.outputText).items).toHaveLength(1);
    expect(f.seen).toHaveLength(2);
    expect(new Set(f.seen.map((request) => request.session)).size).toBe(1);
    for (const request of f.seen) {
      expect(request.body.response_format).toEqual({ type: "json_object" });
      expect(JSON.stringify(request.body)).toContain("data:image/png;base64,");
    }
  });
  it("redacts nested credential arrays from provider error details", () => {
    const redacted = truncateSensitiveText(
      "bad secret-one secret-two",
      {
        modelProvider: "openai-api",
        apiExtraBodyJson: JSON.stringify({
          credentials: [{ token: "secret-one" }, { password: "secret-two" }],
        }),
      },
      4000,
    );
    expect(redacted).not.toContain("secret-one");
    expect(redacted).not.toContain("secret-two");
  });
  it("keeps local probes at their original budget without API session headers", async () => {
    const f = await fixture(() => ({ body: completion("model test ok") }));
    await testModelReply(
      { baseUrl: f.baseUrl },
      { ...f.options, modelProvider: "gemma" },
    );
    expect(
      f.seen.find((request) => request.body.messages)?.body.max_tokens,
    ).toBe(48);
    expect(f.seen.every((request) => request.session === undefined)).toBe(true);
  });
  it("retains a page session through missing-block repair and an outer page retry", async () => {
    const f = await fixture((index) => ({
      body: index === 1 ? completion('{"items":[]}') : completion(),
    }));
    const options = { ...f.options, pageId: "repair-page" };
    await requestTranslation({ baseUrl: f.baseUrl }, options);
    expect(f.seen.length).toBe(2);
    await requestTranslation(
      { baseUrl: f.baseUrl },
      { ...options, translationAttempt: 2 },
    );
    expect(f.seen.length).toBe(3);
    expect(new Set(f.seen.map((request) => request.session)).size).toBe(1);
  });

  it("does not downgrade an image rejection to a text-only request", async () => {
    const f = await fixture(() => ({
      status: 415,
      body: { error: { message: "image input not supported" } },
    }));
    await expect(
      requestTranslation({ baseUrl: f.baseUrl }, f.options),
    ).rejects.toMatchObject({ apiFailureKind: "unsupported-image" });
    expect(f.seen).toHaveLength(1);
    expect(JSON.stringify(f.seen[0].body)).toContain("data:image/png;base64,");
  });

  it("waits for Retry-After and accepts HTTP date syntax", async () => {
    const f = await fixture((index) =>
      index === 1
        ? {
            status: 429,
            retry: "0.04",
            body: { error: { code: "rate_limit_exceeded" } },
          }
        : { body: completion() },
    );
    const start = Date.now();
    await testModelReply({ baseUrl: f.baseUrl }, f.options);
    expect(Date.now() - start).toBeGreaterThanOrEqual(35);
    const date = new Date(Date.now() + 60000).toUTCString();
    const error = createHttpFailureError(
      f.options,
      {},
      new Response(null, { status: 429, headers: { "Retry-After": date } }),
      "{}",
    );
    expect(error.retryAfterMs).toBeGreaterThan(58000);
  });
  it("keeps page IDs through schema fallback and rate retry, isolates parallel pages and probes", async () => {
    const f = await fixture((index) =>
      index === 1
        ? {
            status: 400,
            body: {
              error: {
                message: "response_format json_schema is not supported",
              },
            },
          }
        : index === 2
          ? {
              status: 429,
              retry: "0",
              body: { error: { code: "rate_limit_exceeded" } },
            }
          : { body: completion() },
    );
    const first = await requestTranslation(
      { baseUrl: f.baseUrl },
      { ...f.options, pageId: "one" },
    );
    expect(JSON.parse(first.outputText).items).toHaveLength(1);
    expect(f.seen.length).toBe(3);
    expect(new Set(f.seen.map((r) => r.session)).size).toBe(1);
    expect(f.seen[0].userAgent).toBe("CarrotMangaTranslator/3.1.1");
    expect(JSON.stringify(f.seen[0].body)).toContain("data:image/png;base64,");
    await Promise.all(
      ["two", "three"].map((pageId) =>
        requestTranslation({ baseUrl: f.baseUrl }, { ...f.options, pageId }),
      ),
    );
    expect(new Set(f.seen.map((r) => r.session)).size).toBe(3);
    await testModelReply({ baseUrl: f.baseUrl }, f.options);
    expect(new Set(f.seen.map((r) => r.session)).size).toBe(4);
    expect(f.options).not.toHaveProperty("apiConversationId");
    expect(
      withApiConversation({ ...f.options, pageId: "one" }).apiConversationId,
    ).toBe(f.seen[0].session);
    expect(
      withApiConversation({
        ...f.options,
        apiConversationSeed: randomUUID(),
        pageId: "one",
      }).apiConversationId,
    ).not.toBe(f.seen[0].session);
  });

  it("rejects header collisions and preserves an explicit client identity", () => {
    const options = {
      modelProvider: "openai-api",
      apiSessionHeaderName: "x-session",
      apiConversationId: "session",
      apiUserAgent: "default",
    };
    expect(() =>
      buildChatRequestHeaders({ ...options, apiConversationId: undefined }),
    ).toThrow(/scope is missing/);
    expect(withApiConversation({})).toEqual({});
    const unseeded = withApiConversation({
      ...options,
      apiConversationId: undefined,
    });
    expect(unseeded.apiConversationId).toBeTruthy();
    expect(
      withApiConversation({ ...options, apiConversationId: undefined })
        .apiConversationId,
    ).not.toBe(unseeded.apiConversationId);
    expect(() =>
      buildChatRequestHeaders({
        ...options,
        apiCustomHeadersJson: '{"X-Session":"static"}',
      }),
    ).toThrow(/conflict/);
    expect(
      buildChatRequestHeaders({
        ...options,
        apiCustomHeadersJson: '{"user-agent":"own-client"}',
      })["user-agent"],
    ).toBe("own-client");
  });

  it.each([
    [402, "insufficient_balance", "quota"],
    [403, "permission_denied", "permission"],
    [400, "image input not supported", "unsupported-image"],
  ])(
    "does not rotate keys for terminal %s failures",
    async (status, message, kind) => {
      let calls = 0;
      const options = {
        modelProvider: "openai-api",
        apiKey: "one\ntwo",
        apiKeyMaxAttempts: 3,
        apiRetryDelaySeconds: 0,
      };
      await expect(
        runWithApiKeyRetry(options, async () => {
          calls++;
          throw createHttpFailureError(
            options,
            {},
            new Response(null, { status: Number(status) }),
            JSON.stringify({ error: { message } }),
          );
        }),
      ).rejects.toMatchObject({ apiFailureKind: kind, nonRetriable: true });
      expect(calls).toBe(1);
    },
  );

  it("cancels a Retry-After wait without sending another request", async () => {
    const controller = new AbortController();
    let calls = 0;
    const options = {
      modelProvider: "openai-api",
      apiKey: "one",
      apiKeyMaxAttempts: 3,
      apiRetryDelaySeconds: 0,
      abortSignal: controller.signal,
    };
    const start = Date.now();
    const promise = runWithApiKeyRetry(options, async () => {
      calls++;
      setTimeout(() => controller.abort(), 20);
      throw createHttpFailureError(
        options,
        {},
        new Response(null, { status: 429, headers: { "Retry-After": "60" } }),
        '{"error":{"code":"rate_limit_exceeded"}}',
      );
    });
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(calls).toBe(1);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
