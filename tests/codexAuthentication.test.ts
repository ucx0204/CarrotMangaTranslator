import { describe, expect, it } from "vitest";
import {
  codexAccessError,
  isCodexAuthenticationError,
  normalizeCodexAuthenticationError,
} from "../src/main/codexAuthentication";
import { extractCompletedTurn } from "../src/main/codexAppServerProtocol";
import { extractCodexImageTurn } from "../src/main/codexAppServerImageResult";

const revoked =
  "Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.";
describe("Codex revoked authentication", () => {
  it("keeps rejected model selections separate from expired credentials in the account bridge", () => {
    expect(isCodexAuthenticationError(codexAccessError("login"))).toBe(true);
    expect(isCodexAuthenticationError(codexAccessError("model"))).toBe(false);
    expect(isCodexAuthenticationError(new Error("transport"))).toBe(false);
    expect(
      isCodexAuthenticationError(
        Object.assign(new Error(), { upstreamError: null }),
      ),
    ).toBe(false);
    expect(isCodexAuthenticationError(null)).toBe(false);
  });
  it.each([extractCompletedTurn, extractCodexImageTurn])(
    "retains the actual authentication error for text and image turns",
    (extract) => {
      expect(() =>
        extract(
          {
            params: {
              turn: {
                status: "failed",
                error: { message: revoked },
                items: [],
              },
            },
          },
          "thread",
          "turn",
        ),
      ).toThrow("다시 로그인");
    },
  );
  it("maps revoked credentials to non-retriable 401 instead of 502", () => {
    expect(normalizeCodexAuthenticationError(new Error(revoked))).toMatchObject(
      {
        httpStatus: 401,
        nonRetriable: true,
        upstreamError: { type: "codex_authentication_required" },
      },
    );
  });
  it("does not treat network or quota failures as signed out", () => {
    const error = new Error("Unable to refresh model catalog: network timeout");
    expect(normalizeCodexAuthenticationError(error)).toBe(error);
  });
  it("shows the sign-in action and disables retry through the runtime HTTP boundary", () => {
    const {
      createHttpFailureError,
    } = require("../src/main/runtime/transport/model-http-errors.cjs");
    const error = createHttpFailureError(
      { modelProvider: "openai-codex" },
      {},
      new Response("", { status: 401 }),
      JSON.stringify({ error: { type: "codex_authentication_required" } }),
    );
    expect(error).toMatchObject({ nonRetriable: true, status: 401 });
    expect(error.message).toContain("다시 로그인");
  });
});

describe("Codex model rejected by ChatGPT", () => {
  const message =
    "The 'gpt-5.6-sol' model is not supported when using Codex with a ChatGPT account.";
  const {
    createHttpFailureError,
  } = require("../src/main/runtime/transport/model-http-errors.cjs");
  function failure(
    status: number,
    body: string,
    modelProvider = "openai-codex",
  ) {
    return createHttpFailureError(
      { modelProvider },
      {},
      new Response("", { status }),
      body,
    );
  }
  it("marks a rejected turn as an account selection problem, including when the catalog was stale", () => {
    expect(() =>
      extractCompletedTurn(
        {
          params: { turn: { status: "failed", error: { message }, items: [] } },
        },
        "thread",
        "turn",
      ),
    ).toThrow(
      expect.objectContaining({
        httpStatus: 400,
        nonRetriable: true,
        upstreamError: expect.objectContaining({
          type: "codex_model_unavailable",
        }),
      }),
    );
  });
  it.each([
    [400, "codex_model_unavailable"],
    [502, "codex_app_server_error"],
  ] as const)(
    "prevents per-page retries across the HTTP boundary (%i, %s)",
    (status, type) => {
      const error = failure(
        status,
        JSON.stringify({ error: { message, type } }),
      );
      expect(error).toMatchObject({
        status,
        nonRetriable: true,
        failureCategory: "model-request",
      });
      expect(error.message).toContain("다른 모델");
    },
  );
  it("preserves transient failures and API providers", () => {
    for (const body of [
      "bad gateway",
      "{}",
      JSON.stringify({
        error: { message: "network reset", type: "codex_app_server_error" },
      }),
    ]) {
      expect(failure(502, body).nonRetriable).not.toBe(true);
    }
    expect(
      failure(
        502,
        JSON.stringify({ error: { message, type: "codex_app_server_error" } }),
        "openai-api",
      ).nonRetriable,
    ).not.toBe(true);
  });
});

describe("Codex image results", () => {
  it("extracts completed images from a completed turn even alongside other items", () => {
    const result = extractCodexImageTurn(
      {
        params: {
          turn: {
            status: "completed",
            items: [
              { type: "agentMessage", text: "done" },
              {
                type: "imageGeneration",
                status: "completed",
                result: "cG5n",
                savedPath: "output.png",
              },
            ],
          },
        },
      },
      "thread",
      "turn",
    );
    expect(result.itemId).toBeNull();
    expect(JSON.parse(result.text)).toEqual({
      result: "cG5n",
      savedPath: "output.png",
    });
  });
  it("reports a missing image separately from a failed image operation", () => {
    expect(() => extractCodexImageTurn({}, "t", "r")).toThrow(
      "결과를 받지 못했습니다",
    );
    expect(() =>
      extractCodexImageTurn(
        {
          params: {
            item: {
              type: "imageGeneration",
              status: "failed",
              failure: "render denied",
            },
          },
        },
        "t",
        "r",
      ),
    ).toThrow("render denied");
    expect(() =>
      extractCodexImageTurn(
        { params: { item: { type: "imageGeneration", status: "cancelled" } } },
        "t",
        "r",
      ),
    ).toThrow("cancelled");
  });
});
