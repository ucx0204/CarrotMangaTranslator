import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { lstat, readdir, open, type FileHandle } from "node:fs/promises";

function sameFile(a: Stats, b: Stats) {
  return (
    b.isFile() &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs
  );
}

async function digestContents(
  file: FileHandle,
  size: number,
  buffer: Buffer,
  signal?: AbortSignal,
) {
  const hash = createHash("sha256");
  let remaining = size;
  for (;;) {
    signal?.throwIfAborted();
    // Read one byte past the expected length to catch growth. A short read
    // is not EOF and no bytes from a previous chunk may enter the digest.
    const length = Math.min(buffer.length, remaining + 1);
    const { bytesRead } = await file.read(buffer, 0, length, null);
    signal?.throwIfAborted();
    if (!bytesRead || bytesRead > remaining) {
      if (bytesRead !== 0 || remaining !== 0)
        throw new Error("네이티브 런타임 파일 크기가 변경되었습니다.");
      return hash.digest("hex");
    }
    hash.update(buffer.subarray(0, bytesRead));
    remaining -= bytesRead;
  }
}

/** Each install owns its scratch space. Reusing a single read buffer keeps
 * the peak independent of when V8 collects chunks from multi-GB libraries. */
export function createNativeRuntimeDigest(signal?: AbortSignal) {
  let spare: Buffer | undefined;
  return async (path: string, expected: Stats) => {
    signal?.throwIfAborted();
    if (
      !expected.isFile() ||
      !Number.isSafeInteger(expected.size) ||
      expected.size < 0
    )
      throw new Error("네이티브 런타임 파일 형식이 올바르지 않습니다.");
    const handle = await open(path, "r");
    try {
      if (!sameFile(expected, await handle.stat()))
        throw new Error("검사할 네이티브 런타임 파일이 변경되었습니다.");
      const buffer = spare ?? Buffer.allocUnsafe(1024 * 1024);
      spare = undefined;
      const digest = await digestContents(
        handle,
        expected.size,
        buffer,
        signal,
      );
      spare = buffer;
      if (!sameFile(expected, await lstat(path)))
        throw new Error("검사 중인 네이티브 런타임 파일이 변경되었습니다.");
      signal?.throwIfAborted();
      return digest;
    } finally {
      await handle.close();
    }
  };
}

export type NativeRuntimeFile = { path: string; bytes: number; sha256: string };
type Digest = ReturnType<typeof createNativeRuntimeDigest>;
export async function nativeRuntimeInventory(
  root: string,
  digest: Digest,
  folder = root,
): Promise<NativeRuntimeFile[]> {
  const files: NativeRuntimeFile[] = [];
  const entries = await readdir(folder, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const file = join(folder, entry.name);
    if (entry.isSymbolicLink())
      throw new Error("런타임 링크는 허용하지 않습니다: " + entry.name);
    if (entry.isDirectory())
      files.push(...(await nativeRuntimeInventory(root, digest, file)));
    else {
      const metadata = await lstat(file);
      files.push({
        path: relative(root, file).split(sep).join("/"),
        bytes: metadata.size,
        sha256: await digest(file, metadata),
      });
    }
  }
  return files;
}

export async function validNativeRuntimeFile(
  directory: string,
  file: NativeRuntimeFile,
  digest: Digest,
): Promise<boolean> {
  const resolved = resolve(directory, file.path);
  if (
    !resolved.startsWith(resolve(directory) + sep) ||
    basename(file.path) === ".native-runtime.json"
  )
    return false;
  const metadata = await lstat(resolved);
  return (
    metadata.isFile() &&
    !metadata.isSymbolicLink() &&
    metadata.size === file.bytes &&
    (await digest(resolved, metadata)) === file.sha256
  );
}
