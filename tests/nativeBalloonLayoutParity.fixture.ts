import { deepStrictEqual } from "node:assert/strict";
import { deserialize, serialize } from "node:v8";
import { crc32 } from "node:zlib";
import { assert, expect, it, vi } from "vitest";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import type { ComicPageDetectionResult } from "../src/main/bubbleLayout/contracts";
import {
  packLayoutResult,
  unpackLayoutResult,
} from "../src/main/bubbleLayout/layoutResultCodec";
import { cacheNativeLayoutResults } from "../src/main/bubbleLayout/nativeResultCache";
import { WorkflowLayoutDetections } from "../src/main/bubbleLayout/workflowLayoutDetections";
import { useRuntime } from "./nativeRasterCompare.fixture";

function page(count = 3, width = 139, height = 131): ComicPageDetectionResult {
  return {
    imageWidth: 751,
    imageHeight: 891,
    executionProvider: "cpu",
    letteringHints: [[20, 30, 40, 80]],
    detections: Array.from({ length: count }, (_, i) => {
      const words = new Uint32Array(width * height + 2).subarray(1, -1);
      for (let j = 0; j < words.length; j++) {
        words[j] = (0xc0800000 + i * 3 + j * 37 + (j % 211) * 79) >>> 0;
      }
      words.set([0x80000000, 0, 0xff800000, 1, 0x7fc12345, 0x7f800000]);
      const logits = new Float32Array(
        words.buffer,
        words.byteOffset,
        words.length,
      );
      return {
        labelId: 0,
        label: "text",
        box: [1, 2, width, height],
        score: 0.7,
        mask: { width, height, logits },
      };
    }),
  };
}

async function packed(source = page()) {
  const bytes = await packLayoutResult(source);
  expect(bytes[0]).toBe(7);
  return bytes;
}

function sameResult(result: ComicPageDetectionResult | undefined, raw: Buffer) {
  // V8 can change the internal array representation on its first round trip.
  // Compare with the same deserialization used for the generic cache hit.
  const expected = deserialize(raw) as ComicPageDetectionResult;
  deepStrictEqual(result, expected);
  deepStrictEqual(serialize(result), serialize(expected));
}

function verifyCodec() {
  it("keeps every logit bit, subview, detection and order in separate resident and spill reads", async () => {
    const input = page();
    const raw = serialize(input);
    const bytes = await packed(input);
    expect(bytes.buffer.byteLength).toBe(bytes.byteLength);
    expect(bytes.byteLength).toBeLessThan(raw.byteLength);
    deepStrictEqual(serialize(input), raw);
    const a = await unpackLayoutResult(bytes);
    assert(a?.detections[0].mask);
    sameResult(a, raw);
    a.detections[0].mask.logits.fill(0);
    a.detections[0].box[0] = -1;
    sameResult(await unpackLayoutResult(Buffer.from(bytes)), raw);
    deepStrictEqual(serialize(input), raw);
  });

  it("rejects bad lengths, damaged metadata, invalid groups and altered logit bits", async () => {
    const bytes = await packed();
    const firstBody = 16 + bytes.readUInt32LE(4);
    for (const end of [
      0,
      1,
      15,
      16,
      firstBody,
      firstBody + 1,
      bytes.length - 1,
    ]) {
      expect(await unpackLayoutResult(bytes.subarray(0, end))).toBeUndefined();
    }
    for (const index of [1, 4, 8, 12, 16, firstBody, bytes.length - 1]) {
      const bad = Buffer.from(bytes);
      bad[index] ^= 0x80;
      expect(await unpackLayoutResult(bad)).toBeUndefined();
    }
    const invalid = Buffer.from(bytes);
    invalid.fill(0, 16, firstBody);
    invalid.writeUInt32LE(crc32(invalid.subarray(16, firstBody)), 8);
    expect(await unpackLayoutResult(invalid)).toBeUndefined();
    const extra = Buffer.concat([bytes, Buffer.of(0)]);
    expect(await unpackLayoutResult(extra)).toBeUndefined();
  });

  it("checks each declared grid and payload before trusting a valid checksum", async () => {
    const bytes = await packed();
    const start = 16 + bytes.readUInt32LE(4);
    for (const size of [-1, 0, 1.5, Number.MAX_SAFE_INTEGER, undefined]) {
      const meta = deserialize(bytes.subarray(16, start)) as {
        page: ComicPageDetectionResult;
        sizes: number[];
      };
      if (size === undefined) {
        const mask = meta.page.detections[1].mask;
        assert(mask);
        mask.width = Number.MAX_SAFE_INTEGER;
      } else meta.sizes[1] = size;
      const record = serialize(meta);
      const invalid = Buffer.concat([
        bytes.subarray(0, 16),
        record,
        bytes.subarray(start),
      ]);
      invalid.writeUInt32LE(record.length, 4);
      invalid.writeUInt32LE(crc32(record), 8);
      expect(await unpackLayoutResult(invalid)).toBeUndefined();
    }
  });

  it("falls back without retaining a full allocation for a uniform plane", async () => {
    const source = page(1);
    const mask = source.detections[0].mask;
    assert(mask);
    mask.logits.fill(-1);
    const bytes = await packLayoutResult(source);
    expect(bytes[0]).not.toBe(7);
    expect(bytes.buffer.byteLength).toBeLessThan(mask.logits.byteLength);
    sameResult(await unpackLayoutResult(bytes), serialize(source));
  });

  it("uses the generic codec for old runtimes, shared arrays and a failed native write", async () => {
    const lib = acquireRaster();
    assert(lib);
    const input = page();
    const raw = serialize(input);
    const refused = vi.fn(() => undefined);
    const stub = useRuntime({ ...lib, packLayoutMask: refused });
    try {
      const fallback = await packLayoutResult(input);
      expect(refused).toHaveBeenCalledOnce();
      expect(fallback[0]).not.toBe(7);
      sameResult(await unpackLayoutResult(fallback), raw);
      stub.mockReturnValue({ ...lib, layoutMaskBytes: undefined });
      deepStrictEqual(await packLayoutResult(input), fallback);
    } finally {
      stub.mockRestore();
    }
    input.detections[1].mask = input.detections[0].mask;
    const saved = await packLayoutResult(input);
    expect(saved[0]).not.toBe(7);
    const copy = await unpackLayoutResult(saved);
    assert(copy);
    expect(copy.detections[1].mask).toBe(copy.detections[0].mask);
  });

  it("honours cancellation between groups of complete tensors", async () => {
    const input = page(5, 408, 480);
    const saved = await packed(input);
    const reason = new Error("cancelled layout transfer");
    for (const read of [false, true]) {
      const controller = new AbortController();
      const task = read
        ? unpackLayoutResult(saved, controller.signal)
        : packLayoutResult(input, controller.signal);
      controller.abort(reason);
      await expect(task).rejects.toBe(reason);
    }
  });
}

const request = {
  modelPath: "package.json",
  width: 1,
  height: 1,
  providerPreference: ["cpu"] as const,
  bitmap: Uint8Array.of(17, 23, 81, 255),
};

export function verifyBalloonLayoutStages() {
  verifyCodec();

  it("discards a rejected cache hit and keeps the replacement for the next pass", async () => {
    const lib = acquireRaster();
    assert(lib);
    const infer = vi.fn(async () => page());
    const run = cacheNativeLayoutResults(infer);
    const first = await run(request);
    const stub = useRuntime({ ...lib, unpackLayoutMask: () => undefined });
    try {
      deepStrictEqual(await run(request), first);
      expect(infer).toHaveBeenCalledTimes(2);
    } finally {
      stub.mockRestore();
    }
    deepStrictEqual(await run(request), first);
    expect(infer).toHaveBeenCalledTimes(2);
  });

  it("reopens the exact large grid through a workflow eviction", async () => {
    const owner = new WorkflowLayoutDetections(
      new AbortController().signal,
      async () => Number.MAX_SAFE_INTEGER,
    );
    const spill = vi.spyOn(owner, "spill");
    const infer = vi.fn(async () => page());
    const run = cacheNativeLayoutResults(infer, 3 * 139 * 131 * 4);
    try {
      const first = await run(request, undefined, undefined, {
        capture: owner,
      });
      await run({ ...request, bitmap: Uint8Array.of(8, 9, 11, 255) });
      expect(spill).toHaveBeenCalledOnce();
      expect(spill.mock.calls[0][1][0]).toBe(7);
      const next = await run(request, undefined, undefined, { consume: owner });
      sameResult(next, serialize(first));
      expect(infer).toHaveBeenCalledTimes(2);
    } finally {
      spill.mockRestore();
      await owner.dispose();
    }
  });
}
