import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { tMain } from "./localization";
import { sha256File } from "../runtimeSupport/fileProbe";
import manifest from "./sevenZip.json";

const run = promisify(execFile);
const root = "ComfyUI_windows_portable";

// This inventory is specific to the SHA-256 pinned ComfyUI v0.46.0 archive.
// 7zr -ba omits the archive header. Only the three DOS attributes below
// occur in that release. Reject extra fields (e.g. links) and ambiguous names.
function validEntryFields(lines: string[]) {
  return (
    lines.length === 9 &&
    lines[0].startsWith("Path = ") &&
    /^Size = \d+$/.test(lines[1]) &&
    lines[2].startsWith("Packed Size = ") &&
    lines[3].startsWith("Modified = ") &&
    /^Attributes = (?:D|RA|A)$/.test(lines[4]) &&
    lines[5].startsWith("CRC = ") &&
    lines[6] === "Encrypted = -" &&
    lines[7].startsWith("Method = ") &&
    lines[8].startsWith("Block = ")
  );
}

export function validatePortableListing(listing: string) {
  const names = new Set<string>();
  for (const entry of listing.replace(/[\r\n]+$/, "").split(/\r?\n\r?\n/)) {
    const lines = entry.split(/\r?\n/);
    const name = lines[0].slice(7).replaceAll("\\", "/");
    const key = name.toLowerCase();
    if (
      !validEntryFields(lines) ||
      (name === root
        ? lines[4] !== "Attributes = D"
        : !name.startsWith(root + "/")) ||
      /[:*?"<>|\p{Cc}]/u.test(name) ||
      name
        .split("/")
        .some(
          (part) =>
            !part ||
            /[. ]$/.test(part) ||
            /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
        ) ||
      names.has(key)
    )
      throw new Error("Unexpected Qwen archive entry");
    names.add(key);
  }
  if (names.size !== 70_172 || !names.has(root.toLowerCase()))
    throw new Error("Invalid Qwen archive inventory");
}

export async function extractQwenPortable(
  toolsDir: string,
  archive: string,
  dest: string,
  signal?: AbortSignal,
) {
  const executable = join(toolsDir, "7zip", "7zr.exe");
  const options = { windowsHide: true, signal, maxBuffer: 48 * 1024 * 1024 };
  let stage = "qwen.tool";
  try {
    signal?.throwIfAborted();
    const stat = await lstat(executable);
    if (
      !stat.isFile() ||
      stat.size !== manifest.bytes ||
      (await sha256File(executable)) !== manifest.sha256
    )
      throw new Error("7zr integrity check failed");
    stage = "qwen.list";
    const { stdout } = await run(
      executable,
      ["l", "-slt", "-ba", "-sccUTF-8", archive],
      options,
    );
    validatePortableListing(stdout);
    stage = "qwen.extract";
    await run(
      executable,
      [
        "x",
        "-y",
        "-bd",
        "-sccUTF-8",
        "-o" + dest,
        "-xr!.git",
        archive,
        root + "\\python_embeded",
        root + "\\ComfyUI",
      ],
      options,
    );
  } catch (cause) {
    signal?.throwIfAborted();
    throw new Error(tMain(stage), { cause });
  }
}
