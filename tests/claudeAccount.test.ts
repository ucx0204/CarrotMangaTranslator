import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppPaths } from "../src/main/appPaths";
import { readClaudeAccount } from "../src/main/claude/claudeAccount";
import { claudeIpcContracts } from "../src/shared/ipcClaudeContracts";

const sdk = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@anthropic-ai/claude-agent-sdk", () => sdk);
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: (
    _file: string,
    args: string[],
    _options: unknown,
    done: (error: null, stdout: string) => void,
  ) => {
    expect(args).toEqual(["auth", "status", "--json"]);
    done(null, JSON.stringify({ loggedIn: true }));
  },
}));

let paths: AppPaths;
beforeEach(async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "carrot-claude-models-"));
  paths = { dataRoot, isPackaged: false } as AppPaths;
});
afterEach(async () => {
  sdk.query.mockReset();
  await rm(paths.dataRoot, { recursive: true, force: true });
});

it("labels the account's actual Claude releases without changing model ids or effort options", async () => {
  const close = vi.fn();
  sdk.query.mockReturnValue({
    accountInfo: async () => ({ subscriptionType: "pro" }),
    supportedModels: async () => [
      {
        value: "default",
        displayName: "Default (recommended)",
        resolvedModel: "claude-opus-5-6",
      },
      {
        value: "opus",
        displayName: "Opus",
        resolvedModel: "claude-opus-5-6",
        supportedEffortLevels: ["high", "max"],
      },
      {
        value: "sonnet",
        displayName: "Sonnet",
        resolvedModel: "claude-sonnet-5-6",
        supportsEffort: true,
      },
    ],
    close,
  });
  const result = await readClaudeAccount(paths);
  expect(claudeIpcContracts.getClaudeAccount.result.parse(result)).toEqual(
    result,
  );
  expect(result.models).toMatchObject([
    {
      id: "default",
      displayName: "Default (recommended) · Opus 5.6",
      isDefault: true,
      supportedReasoningEfforts: [],
    },
    {
      id: "opus",
      displayName: "Opus 5.6",
      isDefault: false,
      supportedReasoningEfforts: ["high", "max"],
    },
    {
      id: "sonnet",
      displayName: "Sonnet 5.6",
      isDefault: false,
      supportedReasoningEfforts: ["low", "medium", "high"],
    },
  ]);
  expect(close).toHaveBeenCalledOnce();
});

it("keeps a restricted catalog, older releases, context labels and custom names", async () => {
  sdk.query.mockReturnValue({
    accountInfo: async () => ({}),
    supportedModels: async () => [
      {
        value: "sonnet",
        displayName: "Sonnet",
        resolvedModel: "claude-sonnet-5-5",
      },
      {
        value: "sonnet[1m]",
        displayName: "Sonnet (1M context)",
        resolvedModel: "claude-sonnet-5-5[1m]",
      },
      { value: "claude-haiku-4-5-20251001", displayName: "Haiku" },
      {
        value: "fable",
        displayName: "Fable 5.2",
        resolvedModel: "claude-fable-5-2",
      },
      {
        value: "custom",
        displayName: "Team",
        resolvedModel: "claude-sonnet-5-5",
      },
      { value: "legacy", displayName: "Legacy" },
    ],
    close: vi.fn(),
  });
  const { models } = await readClaudeAccount(paths);
  expect(models.map((model) => model.displayName)).toEqual([
    "Sonnet 5.5",
    "Sonnet 5.5 (1M context)",
    "Haiku 4.5",
    "Fable 5.2",
    "Team",
    "Legacy",
  ]);
});
