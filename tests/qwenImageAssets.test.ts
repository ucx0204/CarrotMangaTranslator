import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import {
  ensureQwenControlModels,
  verifiedQwenAdapter,
} from "../src/main/inpainting/qwenImageAssets";
import * as probe from "../src/main/runtimeSupport/fileProbe";
import * as downloads from "../src/main/runtimeSupport/modelDownloads";

it("uses the optional Qwen adapter only after verifying the exact installed weight", async () => {
  const root = await mkdtemp(join(tmpdir(), "qwen-adapter-"));
  const directory = join(root, "adapters");
  const name = "qwen21-printed-focus";
  const file = join(directory, name + ".safetensors");
  try {
    expect(verifiedQwenAdapter(root)).toBeUndefined();
    await mkdir(directory);
    await writeFile(file, "incomplete");
    expect(() => verifiedQwenAdapter(root)).toThrow("SHA-256");
    const hash = vi
      .spyOn(probe, "sha256FileSync")
      .mockReturnValueOnce(
        "233564638432a0c9bcce77827a06d99cd5e38432f258605858ee8e8beb5db601",
      );
    try {
      expect(verifiedQwenAdapter(root)).toEqual({
        directory,
        name,
        strength: 0.65,
      });
      expect(hash).toHaveBeenCalledWith(file);
    } finally {
      hash.mockRestore();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("counts all Qwen downloads once and removes verified cache hits from the remaining size", async () => {
  const changes: downloads.RuntimeAssetProgress[] = [];
  const remote = vi
    .spyOn(downloads, "ensureRemoteFile")
    .mockImplementation(async ({ onProgress, fileName, maximumBytes }) => {
      if (
        fileName.startsWith("qwen_image_2.1-") ||
        fileName.startsWith("mmproj-")
      ) {
        for (const progressBytes of [0, maximumBytes]) {
          onProgress?.({
            progressText: fileName,
            progressBytes,
            progressTotalBytes: maximumBytes,
          });
        }
      } else {
        onProgress?.({ progressText: "cached", progressMode: "log-only" });
      }
      return fileName;
    });
  try {
    await ensureQwenControlModels({
      modelDir: "qwen",
      onProgress: (event) => changes.push(event),
    });
    const allBytes = remote.mock.calls.reduce(
      (sum, [file]) => sum + file.maximumBytes,
      0,
    );
    const downloadsOnly = changes.filter(
      (event) => event.progressMode !== "log-only",
    );
    expect(downloadsOnly[0].progressTotalBytes).toBe(allBytes);
    expect(downloadsOnly[1].progressPercent).toBe(7_687_155_744 / allBytes);
    expect(
      downloadsOnly
        .slice(0, -1)
        .every((event) => Number(event.progressPercent) < 1),
    ).toBe(true);
    const ratios = downloadsOnly.map((event) => Number(event.progressPercent));
    expect(ratios).toEqual([...ratios].sort((a, b) => a - b));
    expect(downloadsOnly.at(-1)).toMatchObject({
      progressText: expect.stringContaining("Qwen Image 2.1"),
      progressBytes: 7_687_155_744 + 1_159_029_824,
      progressTotalBytes: 7_687_155_744 + 1_159_029_824,
      progressPercent: 1,
    });
  } finally {
    remote.mockRestore();
  }
});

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
