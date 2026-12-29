import { listLibrary, openChapter } from "./library";
import { readMcpConfiguration } from "./mcp/mcpConfiguration";
import { startMcpHttpServer } from "./mcp/mcpHttpServer";
import { McpServerLifecycle } from "./mcp/mcpServerLifecycle";

type RuntimeOptions = {
  env: NodeJS.ProcessEnv;
  reportError: (message: string, detail?: unknown) => void;
  reportInfo: (message: string, detail?: unknown) => void;
};

/** Composition only. The app's existing facade owns all library access and locks. */
export function createMcpRuntime(options: RuntimeOptions): McpServerLifecycle {
  return new McpServerLifecycle(async () => {
    const config = readMcpConfiguration(options.env);
    if (!config) return null;
    const { createMcpToolSet } = await import("./mcp/mcpToolSet.js");
    const preview = config.allowImages
      ? (await import("./mcp/mcpPreviewImage.js")).renderMcpPagePreview
      : undefined;
    const server = await startMcpHttpServer({
      config,
      tools: createMcpToolSet(
        { listLibrary, openChapter },
        preview,
        config.oauthPassword !== undefined,
      ),
      reportError: (error) => options.reportError("MCP read failed", error),
    });
    options.reportInfo("MCP read-only server listening", {
      url: server.url,
      publicOrigin: config.publicOrigin ?? null,
      imageTransfer: config.allowImages === true,
      oauth: config.oauthPassword !== undefined,
    });
    return server;
  });
}
