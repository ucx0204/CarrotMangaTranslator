import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ensureQwenControlModels } from "../src/main/inpainting/qwenImageAssets";
import * as downloads from "../src/main/runtimeSupport/modelDownloads";

it("requires the pinned vision projector beside the ControlNet text encoder", async () => {
  const modelDir = "existing-qwen-install";
  const name = "mmproj-Qwen3VL-8B-Instruct-F16.gguf";
  const remote = vi
    .spyOn(downloads, "ensureRemoteFile")
    .mockImplementation(async ({ modelDir, fileName }) =>
      join(modelDir, fileName),
    );
  try {
    const models = await ensureQwenControlModels({ modelDir });
    expect(models.text).toBe(join(modelDir, "Qwen3VL-8B-Instruct-Q4_K_M.gguf"));
    expect(models.vision).toBe(join(modelDir, name));
    expect(remote).toHaveBeenCalledWith(
      expect.objectContaining({
        modelDir,
        fileName: name,
        url: downloads.hfResolveUrl(
          "Qwen/Qwen3-VL-8B-Instruct-GGUF",
          name,
          "f982a07559d4a2f6c8744d840bf6fccab30eea96",
        ),
        expectedTotalBytes: 1_159_029_824,
        expectedSha256:
          "ca524100ebf825c9a870db1c580d03879e0da0ab2541697e2458e64891cf9d38",
      }),
    );
  } finally {
    remote.mockRestore();
  }
});
