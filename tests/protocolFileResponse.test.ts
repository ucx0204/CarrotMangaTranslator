import {
  appendFileSync,
  mkdtempDisposableSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  createProtocolFileResponse,
  isProtocolFileUnavailableError,
} from "../src/main/protocolFileResponse";

const image = { contentType: "image/jpeg" };

function readerOf(response: Response) {
  if (!response.body) throw new Error("Expected an image stream");
  return response.body.getReader();
}

it("serves bounded reads through the checked handle without streaming an appended suffix", async () => {
  const folder = mkdtempDisposableSync(join(tmpdir(), "protocol-stream-"));
  try {
    const path = join(folder.path, "source.jpg");
    const data = Buffer.alloc(1024 * 1024 + 317);
    for (let i = 0; i < data.length; i++) data[i] = i % 251;
    writeFileSync(path, data);
    const stats = statSync(path, { bigint: true });
    const options = {
      ...image,
      expectedVersion: {
        size: String(stats.size),
        mtimeNs: String(stats.mtimeNs),
      },
    };
    const response = await createProtocolFileResponse(path, options);
    expect(response.headers.get("content-length")).toBe(String(data.length));
    const reader = readerOf(response);
    const chunks: Uint8Array[] = [];
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      expect(chunk.value.byteLength).toBeLessThanOrEqual(128 * 1024);
      chunks.push(chunk.value);
      if (chunks.length === 1) appendFileSync(path, Buffer.alloc(300, 0x7f));
    }
    expect(chunks.length).toBeLessThan(32);
    expect(Buffer.concat(chunks).equals(data)).toBe(true);
    await expect(
      createProtocolFileResponse(path, options).catch(
        isProtocolFileUnavailableError,
      ),
    ).resolves.toBe(true);
  } finally {
    folder.remove();
  }
});

it("closes empty streams and lets consumers cancel midway", async () => {
  const folder = mkdtempDisposableSync(join(tmpdir(), "protocol-cancel-"));
  try {
    const path = join(folder.path, "source.jpg");
    writeFileSync(path, "");
    expect(await (await createProtocolFileResponse(path, image)).text()).toBe(
      "",
    );
    writeFileSync(path, Buffer.alloc(500_000, 1));
    const response = await createProtocolFileResponse(path, image);
    const reader = readerOf(response);
    expect((await reader.read()).done).toBe(false);
    await reader.cancel();
    expect((await reader.read()).done).toBe(true);
  } finally {
    folder.remove();
  }
});
