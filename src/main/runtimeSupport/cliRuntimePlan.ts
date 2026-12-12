export type ManagedCli = "claude" | "codex" | "grok";

// Official npm tarballs, verified against registry SHA-512 integrity before
// pinning these SHA-256 digests. Never resolve a moving latest tag at runtime.
const assets = {
  "grok/win32-x64": {
    url: "https://registry.npmjs.org/@xai-official/grok-win32-x64/-/grok-win32-x64-1.0.106.tgz",
    bytes: 53813648,
    sha256: "d4b9997403f71fdf4f59dc24096ba938a8758f38606e221d51efb90e7f665d83",
    version: "1.0.106",
    executable: "bin/grok.exe",
    compressedExecutable: "bin/grok.exe.br",
  },
  "grok/darwin-arm64": {
    url: "https://registry.npmjs.org/@xai-official/grok-darwin-arm64/-/grok-darwin-arm64-1.0.106.tgz",
    bytes: 54131794,
    sha256: "34fc9831d6de468b35936462d5fa9629134e66b2c0254ccbbad54d76ae2a9f9e",
    version: "1.0.106",
    executable: "bin/grok",
    compressedExecutable: "bin/grok.br",
  },
  "claude/win32-x64": {
    url: "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-x64/-/claude-agent-sdk-win32-x64-0.3.341.tgz",
    bytes: 155718608,
    sha256: "d9f041e9c7c0f0897462b62f8ad93bb6544eb044fd283bc2b0c167c0df04dbbe",
    version: "0.3.341",
    executable: "claude.exe",
  },
  "claude/darwin-arm64": {
    url: "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-arm64/-/claude-agent-sdk-darwin-arm64-0.3.341.tgz",
    bytes: 147104526,
    sha256: "4e7900ab349f6d7b43b1b5ef09b9c4b3370d2aa54c647e034d3ba588fc2b3bbb",
    version: "0.3.341",
    executable: "claude",
  },
  "codex/win32-x64": {
    url: "https://registry.npmjs.org/@openai/codex/-/codex-0.177.3-win32-x64.tgz",
    bytes: 165841936,
    sha256: "f519573db75b9a5174d8e28339e7a5d523c663ab5d66b1fdaee822092324dcc3",
    version: "0.177.3-win32-x64",
    executable: "vendor/x86_64-pc-windows-msvc/bin/codex.exe",
  },
  "codex/darwin-arm64": {
    url: "https://registry.npmjs.org/@openai/codex/-/codex-0.177.3-darwin-arm64.tgz",
    bytes: 141270815,
    sha256: "36c1be20358cb69de2152265ebede052e9fc5cc0160f26a739d429e87cebe357",
    version: "0.177.3-darwin-arm64",
    executable: "vendor/aarch64-apple-darwin/bin/codex",
  },
} as const;

export function cliRuntimePlan(
  provider: ManagedCli,
  platform: string = process.platform,
  arch: string = process.arch,
) {
  const key = `${provider}/${platform}-${arch}`;
  const asset = assets[key as keyof typeof assets];
  if (!asset)
    throw new Error(`CLI 자동 설치를 지원하지 않는 플랫폼입니다: ${key}`);
  return {
    ...asset,
    provider,
    target: `${platform}-${arch}`,
    compressedExecutable:
      "compressedExecutable" in asset ? asset.compressedExecutable : undefined,
  };
}
