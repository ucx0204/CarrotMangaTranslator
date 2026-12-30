import { mcpTestEncryption } from "./mcpEncryption.fixture";
import { typographyAnalysisAppFixture } from "./mcpTypographyAnalysisApp.fixture";

// Keep the real app paths, activity gate, native transaction store and
// profile-bound codec. These repository tests do not invoke the page tools.
export async function repositoryStorageFixture() {
  const app = await typographyAnalysisAppFixture();
  try {
    const { McpSecureStore } = await import("../src/main/mcp/mcpSecureStore");
    const { McpRetentionStorage } =
      await import("../src/main/mcp/mcpRetentionStorage");
    const codec = new McpSecureStore(
      app.env.root,
      mcpTestEncryption(),
    ).retentionCodec();
    return { codec, storage: new McpRetentionStorage(codec), close: app.close };
  } catch (error) {
    await app.close();
    throw error;
  }
}
