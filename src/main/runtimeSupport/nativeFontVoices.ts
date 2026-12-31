import { acquireRaster } from "./nativeRasterBinding";

type Compact = {
  spans: Uint32Array;
  edges: Float32Array;
  projections: Float32Array;
  inkMasses: Float32Array;
};

// Tied to the verified, immutable byte bank. A revised catalog has its
// own bank. No derived data is retained just because a session is loaded.
const measured = new WeakMap<Uint8Array, Compact>();

function measureBank(bank: Uint8Array, side: number, count: number) {
  const lib = acquireRaster();
  if (!lib?.glyphSpans || !lib.glyphEdges) return;
  const spans = new Uint32Array((2 * bank.length) / side);
  const size = lib.glyphSpans(side, bank, spans);
  if (!size || size > bank.length) return;
  const edges = new Float32Array(size);
  const projections = new Float32Array(spans.length);
  const inkMasses = new Float32Array(count);
  if (
    lib.glyphEdges(side, bank, spans, edges, projections, inkMasses) !== count
  )
    return;
  const result = { spans, edges, projections, inkMasses };
  measured.set(bank, result);
  return result;
}

export function tryVoiceScores(
  bank: Uint8Array,
  generated: Float32Array,
  side: number,
  count: number,
) {
  const compare = acquireRaster()?.voiceScores;
  if (
    !compare ||
    side !== 96 ||
    count < 1 ||
    count * generated.length !== bank.length
  )
    return;
  const cache = measured.get(bank) ?? measureBank(bank, side, count);
  if (!cache) return;
  const scores = new Float64Array(count);
  if (
    compare(
      side,
      generated,
      bank,
      cache.spans,
      cache.edges,
      cache.projections,
      scores,
    ) === count
  ) {
    return { scores, inkMasses: cache.inkMasses };
  }
}

export function tryPageVoices(
  styles: Float32Array,
  support: Float32Array,
  dim: number,
  voiceCount: number,
) {
  const cluster = acquireRaster()?.voiceCluster;
  if (!cluster) return;
  const assignments = new Int32Array(styles.length / dim);
  const voiceStyles = new Float32Array(voiceCount * dim);
  const voiceInkMasses = new Float64Array(voiceCount);
  if (
    cluster(dim, styles, support, assignments, voiceStyles, voiceInkMasses) ===
    voiceCount
  ) {
    return { assignments, voiceCount, voiceStyles, voiceInkMasses };
  }
}
