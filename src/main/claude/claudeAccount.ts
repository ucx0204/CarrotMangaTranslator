import { execFile, spawn } from "node:child_process";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk" with {
  "resolution-mode": "import",
};
import type { AppPaths } from "../appPaths";
import type { ClaudeAccount } from "../../shared/claudeTypes";
import { CLAUDE_EFFORTS } from "../../shared/claudeTypes";
import {
  CLAUDE_VERSION,
  claudeBinary,
  ensureClaudeBinary,
  startClaudeRuntime,
} from "./claudeRuntime";
import {
  CliNotInstalledError,
  type CliInstallOptions,
} from "../runtimeSupport/managedCliRuntime";

export async function readClaudeAccount(
  paths: AppPaths,
): Promise<ClaudeAccount> {
  const authenticated = await readAuthentication(paths);
  if (!authenticated)
    return {
      authenticated: false,
      runtimeInstalled: hasClaudeBinary(paths),
      email: null,
      plan: null,
      version: CLAUDE_VERSION,
      models: [],
    };
  const runtime = await startClaudeRuntime(paths);
  try {
    const [account, models] = await Promise.all([
      runtime.stream.accountInfo(),
      runtime.stream.supportedModels(),
    ]);
    return {
      authenticated,
      runtimeInstalled: true,
      email: account.email ?? null,
      plan: account.subscriptionType ?? null,
      version: CLAUDE_VERSION,
      models: models.map((model, index) => ({
        id: model.value,
        displayName: claudeModelLabel(model),
        supportedReasoningEfforts: (
          model.supportedEffortLevels ??
          (model.supportsEffort ? ["low", "medium", "high"] : [])
        ).filter((effort): effort is (typeof CLAUDE_EFFORTS)[number] =>
          CLAUDE_EFFORTS.includes(effort),
        ),
        defaultReasoningEffort: "high",
        isDefault: index === 0,
      })),
    };
  } finally {
    runtime.close();
  }
}

// Keep the CLI's selectable value and account-specific list intact. A bare
// family name in displayName can point at different releases across accounts.
function claudeModelLabel({ value, resolvedModel, displayName }: ModelInfo) {
  const match =
    /^claude-([a-z]+)-(\d{1,2})-(\d{1,2})(?:-\d{8})?(?:\[1m\])?$/.exec(
      resolvedModel ?? value,
    );
  if (!match || /\d+\.\d+/.test(displayName)) return displayName;
  const [, family, major, minor] = match;
  const name = family[0].toUpperCase() + family.slice(1);
  const label = `${name} ${major}.${minor}`;
  if (value === "default") return `${displayName} · ${label}`;
  if (displayName === name || displayName.startsWith(name + " ("))
    return label + displayName.slice(name.length);
  return displayName;
}

export async function authenticateClaude(
  paths: AppPaths,
  action: "logout" | "subscription" | "console",
  signal?: AbortSignal,
  onProgress?: CliInstallOptions["onProgress"],
  onAuthenticate?: () => void,
): Promise<ClaudeAccount> {
  signal?.throwIfAborted();
  if (action === "logout" && !hasClaudeBinary(paths))
    return readClaudeAccount(paths);
  const executable = await ensureClaudeBinary(paths, { signal, onProgress });
  signal?.throwIfAborted();
  onAuthenticate?.();
  const args =
    action === "logout"
      ? ["auth", "logout"]
      : ["auth", "login", ...(action === "console" ? ["--console"] : [])];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {
      windowsHide: true,
      signal,
      stdio: "ignore",
    });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0
        ? resolve()
        : reject(
            new Error(
              `Claude 인증에 실패했습니다 (${code}). 로그인 창을 확인해 주세요.`,
            ),
          ),
    );
  });
  return readClaudeAccount(paths);
}

function readAuthentication(paths: AppPaths): Promise<boolean> {
  if (!hasClaudeBinary(paths)) return Promise.resolve(false);
  return new Promise((resolve, reject) => {
    execFile(
      claudeBinary(paths),
      ["auth", "status", "--json"],
      { windowsHide: true, timeout: 15000, maxBuffer: 65536 },
      (error, stdout) => {
        if (error && error.code !== 1) {
          reject(error);
          return;
        }
        try {
          const status: unknown = JSON.parse(stdout);
          if (
            !status ||
            typeof status !== "object" ||
            !("loggedIn" in status) ||
            typeof status.loggedIn !== "boolean"
          )
            throw new Error("Claude 인증 상태를 확인하지 못했습니다.");
          resolve(status.loggedIn);
        } catch (cause) {
          reject(cause);
        }
      },
    );
  });
}

function hasClaudeBinary(paths: AppPaths): boolean {
  try {
    claudeBinary(paths);
    return true;
  } catch (error) {
    if (error instanceof CliNotInstalledError) return false;
    throw error;
  }
}
