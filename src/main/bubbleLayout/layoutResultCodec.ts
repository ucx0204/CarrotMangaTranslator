import { setImmediate } from "node:timers/promises";
import { deserialize, serialize } from "node:v8";
import { crc32 } from "node:zlib";
import { layoutMaskCodec } from "../runtimeSupport/nativeLayoutMask";
import {
  KOHARU_LAYOUT_MASK_SIZE,
  KOHARU_LAYOUT_QUERY_COUNT,
} from "./constants";
import type { ComicPageDetectionResult, KoharuInstanceMask } from "./contracts";
import { createLayoutCacheCodec } from "./layoutCacheCodec";

const legacy = createLayoutCacheCodec();
// The initial 0x07 is an invalid raw DEFLATE block and distinct from Zstd.
// This format only exists inside the current process and its scratch files.
const magic = 0x31434c07;
const header = 16;
const maxMetadata = 1024 * 1024;
const batch = 2 * 1024 * 1024;
type Page = ComicPageDetectionResult;
type Metadata = { page: Page; sizes: number[] };
type MaskCodec = NonNullable<ReturnType<typeof layoutMaskCodec>>;

function validGrid(mask?: KoharuInstanceMask): mask is KoharuInstanceMask {
  return (
    !!mask &&
    !mask.strip &&
    mask.logits instanceof Float32Array &&
    Number.isInteger(mask.width) &&
    Number.isInteger(mask.height) &&
    mask.width >= 16 &&
    mask.height >= 2 &&
    mask.width <= KOHARU_LAYOUT_MASK_SIZE &&
    mask.height <= KOHARU_LAYOUT_MASK_SIZE
  );
}

async function visitMasks(
  page: Page,
  signal: AbortSignal | undefined,
  visit: (mask: KoharuInstanceMask, i: number) => boolean,
) {
  let bytes = 0;
  for (const [i, detection] of page.detections.entries()) {
    const mask = detection?.mask;
    if (!validGrid(mask) || !visit(mask, i)) return false;
    bytes += mask.width * mask.height * 4;
    if (bytes >= batch) {
      await setImmediate();
      signal?.throwIfAborted();
      bytes = 0;
    }
  }
  return true;
}

async function measureMasks(
  page: Page,
  codec: MaskCodec,
  signal?: AbortSignal,
) {
  let raw = 0;
  let packed = 0;
  const sizes: number[] = [];
  const seen = new Set<Float32Array>();
  const valid = await visitMasks(page, signal, (mask) => {
    const { width, height, logits } = mask;
    if (logits.length !== width * height || seen.has(logits)) return false;
    seen.add(logits);
    const n = codec.measure(mask);
    if (
      !n ||
      !Number.isSafeInteger(n) ||
      n < width * 4 ||
      n > logits.byteLength + Math.floor(logits.length / 16)
    )
      return false;
    raw += logits.byteLength;
    packed += n;
    sizes.push(n);
    return true;
  });
  // Keep the generic compressor for tiny, near-constant or noisy pages.
  if (!valid || raw < 32 * 1024 || packed < raw / 4 || packed > raw * 0.75)
    return;
  return { sizes, packed };
}

async function packMasks(page: Page, signal?: AbortSignal) {
  const codec = layoutMaskCodec();
  if (
    !codec ||
    typeof crc32 !== "function" ||
    !page.detections.length ||
    page.detections.length > KOHARU_LAYOUT_QUERY_COUNT ||
    page.preparedText
  )
    return;
  const measured = await measureMasks(page, codec, signal);
  if (!measured) return;
  const { sizes, packed } = measured;
  // Serialize only the small detection records. A private empty placeholder
  // preserves property ordering until the exact logit bits are restored.
  const empty = new Float32Array();
  const detections = page.detections.map((d) => ({
    ...d,
    mask: d.mask && { ...d.mask, logits: empty },
  }));
  const metadata = serialize({ page: { ...page, detections }, sizes });
  if (metadata.length > maxMetadata) return;
  let offset = header + metadata.length;
  const data = Buffer.allocUnsafeSlow(offset + packed);
  data.writeUInt32LE(magic, 0);
  data.writeUInt32LE(metadata.length, 4);
  data.writeUInt32LE(crc32(metadata), 8);
  metadata.copy(data, header);
  let checksum = 0;
  const complete = await visitMasks(page, signal, (mask, i) => {
    const part = data.subarray(offset, offset + sizes[i]);
    if (codec.pack(mask, part) !== sizes[i]) return false;
    checksum = crc32(part, checksum);
    offset += sizes[i];
    return true;
  });
  if (!complete || offset !== data.length) return;
  data.writeUInt32LE(checksum, 12);
  return data;
}

function validMetadata({ page, sizes }: Metadata) {
  return (
    Array.isArray(page?.detections) &&
    Array.isArray(sizes) &&
    sizes.length > 0 &&
    sizes.length <= KOHARU_LAYOUT_QUERY_COUNT &&
    page.detections.length === sizes.length
  );
}

function readMetadata(data: Buffer) {
  if (data.length < header || data.readUInt32LE(0) !== magic) return;
  const length = data.readUInt32LE(4);
  if (length > maxMetadata || header + length >= data.length) return;
  const record = data.subarray(header, header + length);
  if (crc32(record) !== data.readUInt32LE(8)) return;
  try {
    // V8 can return a view into its source. Keep even a metadata view
    // isolated from the resident page's compressed backing buffer.
    const meta = deserialize(Buffer.from(record)) as Metadata;
    if (validMetadata(meta)) return { ...meta, offset: header + length };
  } catch (error) {
    // Invalid metadata is a cache miss. No partially restored page escapes.
    if (!(error instanceof Error)) throw error;
  }
}

async function unpackMasks(data: Buffer, signal?: AbortSignal) {
  const codec = layoutMaskCodec();
  if (!codec) return;
  const meta = readMetadata(data);
  if (!meta) return;
  const { page, sizes } = meta;
  let offset = meta.offset;
  let checksum = 0;
  const complete = await visitMasks(page, signal, (mask, i) => {
    const n = mask.width * mask.height;
    const size = sizes[i];
    if (
      mask.logits.length ||
      !Number.isSafeInteger(size) ||
      size < 4 * mask.width ||
      size > 4 * n + Math.floor(n / 16) ||
      offset + size > data.length
    )
      return false;
    const part = data.subarray(offset, offset + size);
    const logits = new Float32Array(n);
    if (codec.unpack(mask.width, part, logits) !== n) return false;
    mask.logits = logits;
    checksum = crc32(part, checksum);
    offset += size;
    return true;
  });
  if (complete && offset === data.length && checksum === data.readUInt32LE(12))
    return page;
}

export async function packLayoutResult(page: Page, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const data = await packMasks(page, signal);
  signal?.throwIfAborted();
  return data ?? legacy.pack(serialize(page), signal);
}

export async function unpackLayoutResult(data: Buffer, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!data.length) return;
  if (data[0] === (magic & 0xff)) return unpackMasks(data, signal);
  const bytes = await legacy.unpack(data, signal);
  signal?.throwIfAborted();
  return deserialize(bytes) as Page;
}
