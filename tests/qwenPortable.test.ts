import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import {
  extractQwenPortable,
  validatePortableListing,
} from "../src/main/inpainting/qwenPortable";
import manifest from "../src/main/inpainting/sevenZip.json";
import { tMain } from "../src/main/i18n";

const root = "ComfyUI_windows_portable";
function entry(path: string, attributes = "A") {
  return [
    "Path = " + path,
    "Size = 0",
    "Packed Size = 0",
    "Modified = 2026-11-19",
    "Attributes = " + attributes,
    "CRC = ",
    "Encrypted = -",
    "Method = ",
    "Block = ",
  ].join("\r\n");
}

describe("Windows Qwen portable installer", () => {
  it("accepts only the complete 70,172 item inventory", () => {
    const listing = [
      entry(root, "D"),
      ...Array.from({ length: 70171 }, (_, i) =>
        entry(root + "\\python_embeded\\" + i, i % 2 ? "A" : "RA"),
      ),
    ].join("\r\n\r\n");
    expect(() => validatePortableListing(listing)).not.toThrow();
    expect(() => validatePortableListing(entry(root, "D"))).toThrow(
      /inventory/,
    );
  });
  it.each([
    "..\\escape",
    "AUX.txt",
    "..",
    "trailing.",
    "extra:stream",
    "a\\\\b",
    "x\ny",
    "bad ",
  ])("rejects unsafe Windows names %s", (part) => {
    expect(() => validatePortableListing(entry(root + "/" + part))).toThrow(
      /entry/,
    );
  });
  it("rejects duplicates, non-file attributes, encrypted files and link fields", () => {
    const file = entry(root + "/abc");
    for (const value of [
      file + "\r\n\r\n" + entry(root + "/aBC"),
      entry(root + "/link", "AL"),
      file.replace("Encrypted = -", "Encrypted = +"),
      file.replace("CRC = ", "Symbolic Link = outside"),
    ])
      expect(() => validatePortableListing(value)).toThrow(/entry/);
  });
  it("rejects a same-length damaged extractor and respects cancellation", async () => {
    const tools = await mkdtemp(join(tmpdir(), "qwen-tool-"));
    try {
      await mkdir(join(tools, "7zip"));
      await writeFile(
        join(tools, "7zip", "7zr.exe"),
        Buffer.alloc(manifest.bytes),
      );
      await expect(
        extractQwenPortable(tools, "missing", tools),
      ).rejects.toThrow(tMain("qwen.tool"));
      const signal = AbortSignal.abort();
      await expect(
        extractQwenPortable(tools, "missing", tools, signal),
      ).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      await rm(tools, { recursive: true, force: true });
    }
  });
});
