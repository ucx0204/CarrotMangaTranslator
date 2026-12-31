import { rasterStage, tryBytePlanes } from "../runtimeSupport/nativeRaster";
import { setImmediate } from "node:timers/promises";
import { promisify } from "node:util";
import * as zlib from "node:zlib";

const tileBytes = 32 * 1024;
const yieldBytes = 2 * 1024 * 1024;
const chunkSize = 256 * 1024;
const maxChunk = 4 * 1024 * 1024;

function outputChunk(bytes: Buffer) {
  if (bytes.length < chunkSize) return 16 * 1024;
  return bytes.length >= maxChunk ? maxChunk : chunkSize;
}

function compact(packed: Buffer) {
  // Small pages should not pin a whole output chunk or Buffer slab in the LRU.
  if (packed.buffer.byteLength <= packed.byteLength + tileBytes) return packed;
  const copy = Buffer.alloc(packed.byteLength);
  packed.copy(copy);
  return copy;
}

type Codec = {
  /** Consumes a private V8 serialization. Never pass the caller's tensor. */
  pack(bytes: Buffer, signal?: AbortSignal): Promise<Buffer>;
  unpack(bytes: Buffer, signal?: AbortSignal): Promise<Buffer>;
};
type Runtime = Partial<Pick<typeof zlib, "zstdCompress" | "zstdDecompress">>;

/** Cache and its evictions live only within one process. Older Node/Electron
 * builds use the original raw DEFLATE path for the entire cache lifetime. */
export function createLayoutCacheCodec(runtime: Runtime = zlib): Codec {
  if (
    typeof runtime.zstdCompress !== "function" ||
    typeof runtime.zstdDecompress !== "function" ||
    !Number.isInteger(zlib.constants.ZSTD_c_compressionLevel)
  ) {
    const compress = promisify(zlib.deflateRaw);
    const decompress = promisify(zlib.inflateRaw);
    return {
      pack: async (bytes) => compact(await compress(bytes, { level: 1 })),
      unpack: (bytes) => decompress(bytes),
    };
  }
  const compress = promisify(runtime.zstdCompress);
  const decompress = promisify(runtime.zstdDecompress);
  // A resident buffer can be inflated into a single, exactly sized slab.
  // Weak keys do not keep evicted or spilled detections in memory.
  const sizes = new WeakMap<Buffer, number>();
  return {
    async pack(bytes, signal) {
      await shuffle(bytes, false, signal);
      const packed = await compress(bytes, {
        chunkSize: outputChunk(bytes),
        params: { [zlib.constants.ZSTD_c_compressionLevel]: 1 },
      });
      const data = compact(packed);
      if (bytes.length >= chunkSize && bytes.length <= 64 * 1024 * 1024)
        sizes.set(data, bytes.length);
      return data;
    },
    async unpack(bytes, signal) {
      const expected = sizes.get(bytes);
      const raw = await decompress(bytes, {
        chunkSize: expected === undefined ? outputChunk(bytes) : expected + 1,
      });
      await shuffle(raw, true, signal);
      return raw;
    },
  };
}

/** Adjacent Float32 logits often share exponent bytes. Group equal byte
 * positions in a small tile. This reversible permutation includes metadata
 * without interpreting floats or assuming alignment or host endianness. */
async function shuffle(bytes: Buffer, inverse: boolean, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const temp = Buffer.allocUnsafe(Math.min(tileBytes, bytes.length));
  const batch =
    bytes.length >= tileBytes ? rasterStage("cacheTiles") : undefined;
  const flags = Uint8Array.of(Number(inverse));
  for (let offset = 0; offset + 3 < bytes.length; offset += yieldBytes) {
    if (offset && offset % yieldBytes === 0) {
      await setImmediate();
      signal?.throwIfAborted();
    }
    const part = bytes.subarray(offset, offset + yieldBytes);
    if (batch?.(tileBytes, flags, part, temp) === 1) continue;
    shuffleTiles(part, temp, inverse);
  }
}

function shuffleTiles(bytes: Buffer, temp: Buffer, inverse: boolean) {
  for (let offset = 0; offset + 3 < bytes.length; offset += tileBytes) {
    const n = Math.min(tileBytes, bytes.length - offset) >>> 2;
    const tile = bytes.subarray(offset, offset + 4 * n);
    // Write into the existing scratch tile. A rejected native call cannot
    // change the input the portable loop still needs.
    if (tryBytePlanes(tile, temp, inverse)) {
      temp.copy(tile, 0, 0, tile.length);
      continue;
    }
    temp.set(tile);
    if (inverse) {
      for (let i = 0, j = offset; i < n; i++, j += 4) {
        bytes[j] = temp[i];
        bytes[j + 1] = temp[n + i];
        bytes[j + 2] = temp[2 * n + i];
        bytes[j + 3] = temp[3 * n + i];
      }
    } else {
      for (let i = 0, j = 0; i < n; i++, j += 4) {
        bytes[offset + i] = temp[j];
        bytes[offset + n + i] = temp[j + 1];
        bytes[offset + 2 * n + i] = temp[j + 2];
        bytes[offset + 3 * n + i] = temp[j + 3];
      }
    }
  }
}
