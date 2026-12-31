import { serialize, deserialize } from "node:v8";
import { inflateRawSync, zstdCompress, zstdDecompressSync } from "node:zlib";
import { expect, it } from "vitest";
import { createLayoutCacheCodec } from "../src/main/bubbleLayout/layoutCacheCodec";

it("preserves the exact serialization across byte planes, tile edges and a partial final word", async () => {
  const codec = createLayoutCacheCodec();
  for (const size of [0, 1, 2, 3, 4, 5, 32767, 32768, 32769, 65539]) {
    const source = Buffer.alloc(size);
    for (let i = 0; i < size; i++) source[i] = i % 251;
    const copy = Buffer.alloc(size + 2, 0x7d);
    source.copy(copy, 1);
    const packed = await codec.pack(copy.subarray(1, 1 + size));
    const result = await codec.unpack(packed);
    expect(result.equals(source)).toBe(true);
    expect(copy[0]).toBe(0x7d);
    expect(copy[size + 1]).toBe(0x7d);
  }
});

it("round trips all Float32 bits and avoids retaining a large empty logit chunk", async () => {
  const codec = createLayoutCacheCodec();
  const values = new Uint32Array(100_000);
  values.set([0x80000000, 0x7fc01234, 0xff800000, 0x00000001, 0x3f800000]);
  const tensor = new Float32Array(values.buffer);
  const source = serialize({ logits: tensor, score: Math.PI, label: "말풍선" });
  const packed = await codec.pack(Buffer.from(source));
  expect(packed.buffer.byteLength).toBeLessThanOrEqual(32 * 1024);
  const bytes = await codec.unpack(packed);
  expect(bytes.equals(source)).toBe(true);
  const result = deserialize(bytes) as { logits: Float32Array };
  expect(result.logits).toBeInstanceOf(Float32Array);
  expect(Number.isNaN(result.logits[1])).toBe(true);
  expect(Object.is(result.logits[0], -0)).toBe(true);
  await expect(codec.unpack(Buffer.alloc(6, 0xff))).rejects.toThrow();
});

it("can cancel between tiles and decompress a large, poorly compressible result", async () => {
  const codec = createLayoutCacheCodec();
  const source = Buffer.alloc(4 * 1024 * 1024 + 141);
  let state = 7;
  for (let i = 0; i < source.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    source[i] = state >>> 24;
  }
  const packed = await codec.pack(Buffer.from(source));
  expect((await codec.unpack(packed)).equals(source)).toBe(true);
  // Spilled data is reopened through a new buffer, without a size hint.
  expect((await codec.unpack(Buffer.from(packed))).equals(source)).toBe(true);
  if (typeof zstdCompress === "function") {
    const controller = new AbortController();
    const error = new Error("job ended");
    const pending = codec.pack(Buffer.from(source), controller.signal);
    controller.abort(error);
    await expect(pending).rejects.toBe(error);
    await expect(codec.unpack(packed, controller.signal)).rejects.toBe(error);
  }
});

it("retains DEFLATE compatibility if either native zstd operation is unavailable", async () => {
  const raw = serialize({ logits: Float32Array.of(0, -1, Math.PI) });
  for (const runtime of [{}, { zstdCompress }]) {
    const codec = createLayoutCacheCodec(runtime);
    const packed = await codec.pack(Buffer.from(raw));
    expect(inflateRawSync(packed).equals(raw)).toBe(true);
    expect((await codec.unpack(packed)).equals(raw)).toBe(true);
  }
});

it("matches the existing plane order for independent tiles, including the last incomplete word", async () => {
  const tile = 32 * 1024;
  const input = Buffer.alloc(2 * tile + 4119);
  for (let i = 0; i < input.length; i++)
    input[i] = (i * 101 + Math.floor(i / 257)) % 251;
  const expected = Buffer.from(input);
  for (let start = 0; start < input.length; start += tile) {
    const records = Math.floor(Math.min(tile, input.length - start) / 4);
    for (let i = 0; i < records * 4; i++)
      expected[start + (i % 4) * records + Math.floor(i / 4)] =
        input[start + i];
  }
  const codec = createLayoutCacheCodec();
  const packed = await codec.pack(Buffer.from(input));
  if (typeof zstdCompress === "function")
    expect(zstdDecompressSync(packed).equals(expected)).toBe(true);
  else expect(inflateRawSync(packed).equals(input)).toBe(true);
  expect((await codec.unpack(packed)).equals(input)).toBe(true);
});
