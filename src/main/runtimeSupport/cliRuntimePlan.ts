export type ManagedCli = "claude" | "codex" | "grok";

// Official npm tarballs, verified against registry SHA-512 integrity before
// pinning these SHA-256 digests. Never resolve a moving latest tag at runtime.
const assets = {
  "grok/win32-x64": {
    url: "https://registry.npmjs.org/@xai-official/grok-win32-x64/-/grok-win32-x64-1.0.77.tgz",
    bytes: 52329694,
    sha256: "45c694692eaee9c0a79db5555cb534ebfe51375e953c38dc9f9d5a1b2340dad2",
    version: "1.0.77",
    executable: "bin/grok.exe",
    compressedExecutable: "bin/grok.exe.br",
  },
  "grok/darwin-arm64": {
    url: "https://registry.npmjs.org/@xai-official/grok-darwin-arm64/-/grok-darwin-arm64-1.0.77.tgz",
    bytes: 51528196,
    sha256: "d8e9077c2772fcbc1c7530f028e4b797776f951679acc275ef0eed30a8c23d65",
    version: "1.0.77",
    executable: "bin/grok",
    compressedExecutable: "bin/grok.br",
  },
  "claude/win32-x64": {
    url: "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-x64/-/claude-agent-sdk-win32-x64-0.3.333.tgz",
    bytes: 192184608,
    sha256: "73136924f14049eb3626714e2848fd206fe12da27a3dbbe625c5e9eefb739e8c",
    version: "0.3.333",
    executable: "claude.exe",
  },
  "claude/darwin-arm64": {
    url: "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-arm64/-/claude-agent-sdk-darwin-arm64-0.3.333.tgz",
    bytes: 180498043,
    sha256: "41d2f589d2d3d229860d1ab2f587da6ffe8b9a3314ae6c4c9d10db685c0f0a24",
    version: "0.3.333",
    executable: "claude",
  },
  "codex/win32-x64": {
    url: "https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-win32-x64.tgz",
    bytes: 196154811,
    sha256: "4e45a12e8711a35ba9de65b45c49dc400e67a8bd0e2c18a7793673bddbe67b0d",
    version: "0.172.0-win32-x64",
    executable: "vendor/x86_64-pc-windows-msvc/bin/codex.exe",
  },
  "codex/darwin-arm64": {
    url: "https://registry.npmjs.org/@openai/codex/-/codex-0.172.0-darwin-arm64.tgz",
    bytes: 160466396,
    sha256: "49db4f169ecb69222b4bc20748e3b71eb8d8310dc497560b4ee3262cb076de51",
    version: "0.172.0-darwin-arm64",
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
