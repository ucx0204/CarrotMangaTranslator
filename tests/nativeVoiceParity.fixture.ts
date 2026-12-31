import { deepStrictEqual } from "node:assert/strict";
import { assert, expect, it, vi } from "vitest";
import { makeAutomaticFontCandidate } from "./helpers/automaticFontCandidate";
import {
  inferCrossScriptProxyPage,
  type CrossScriptProxyRuntimeModel,
} from "../src/main/pipeline/fontMatchingCrossScriptProxyRuntime";
import type {
  FontMatchingPageInferenceBlock,
  VerifiedAutomaticFontPixelInferenceV2,
} from "../src/main/pipeline/fontMatchingPagePixelInferenceTypes";
import * as binding from "../src/main/runtimeSupport/nativeRasterBinding";
import { onnxRuntimeNode as ort } from "../src/main/runtimeSupport/nativeOnnxRuntime";
import {
  tryPageVoices,
  tryVoiceScores,
} from "../src/main/runtimeSupport/nativeFontVoices";

const side = 96;
const volume = 24 * side * side;
const count = 4;
function bankBytes() {
  const bytes = new Uint8Array(count * volume);
  // Empty, full, sparse with edge pixels, then high-entropy ink.
  bytes.fill(255, volume, volume * 2);
  for (let k = 2 * volume; k < bytes.length; k++) {
    if (k >= volume * 3 || k % 97 === 0 || k % 701 < 94)
      bytes[k] = (k * 53 + (k >>> 6) * 27) & 255;
  }
  return bytes;
}

function exampleBlock(index: number): FontMatchingPageInferenceBlock {
  return {
    blockId: "b" + index,
    item: {
      id: index + 1,
      type: "nonsolid",
      textRole: "ordinary",
      fontRole: "dialogue",
      fontRoleConfidence: 1,
      direction: "horizontal",
      candidateIds: [1],
      bbox: { x: 20, y: 20, w: 960, h: 480 },
      jp: "台詞",
      ko: "대사",
      confidence: 1,
    },
    sourceGlyphInput: {
      contractVersion: "font-matching-source-glyph-input-v1",
      source: "semantic_ocr_geometry_and_count_only",
      direction: "horizontal",
      lines: [],
      fallbackGlyphCount: 2,
    },
  };
}

function fixture() {
  const blocks = Array.from({ length: 4 }, (_, i) => exampleBlock(i));
  const bgra = Buffer.alloc(side * side * 4, 255);
  for (let y = 8; y < 42; y++)
    for (let x = 12; x < 84; x++)
      if (x % 40 < 30 && x % 40 >= 10 && (y < 15 || y > 36 || x % 40 < 19)) {
        const k = 4 * (y * side + x);
        bgra.fill(12, k, k + 3);
      }
  const candidates = Array.from({ length: count }, (_, i) =>
    makeAutomaticFontCandidate({ fontId: "font" + i, weight: 400 }),
  );
  const seen: number[][] = [];
  const styles = Float32Array.from(
    { length: 4 * 192 },
    (_, i) => Math.sin(i / 37) * 0.003 + (i % 9) + (((i / 192) | 0) % 2) * 9,
  );
  const session = {
    inputNames: [],
    outputNames: [],
    inputMetadata: [],
    outputMetadata: [],
    startProfiling: vi.fn(),
    endProfiling: vi.fn(),
    release: async () => {},
  };
  const model: CrossScriptProxyRuntimeModel = {
    candidateOrderSha256: "fixture",
    candidates: candidates.map(({ fontId }, i) => ({
      fontId,
      displayId: fontId,
      italic: false,
      fontWeight: 400,
      bankByteLength: volume,
      bankByteOffset: i * volume,
    })),
    scoreCache: { bank: bankBytes() },
    weightCalibration: { intercept: 0, slope: 1 },
    // Only the two external model sessions are substituted. Every input
    // support cell and score is computed by the production path.
    styleSession: {
      ...session,
      run: async () => ({
        style: new ort.Tensor("float32", styles.slice(), [4, 192]),
      }),
    },
    decoderSession: {
      ...session,
      run: async ({ style }) => {
        assert(style.data instanceof Float32Array);
        seen.push([...style.data]);
        const pixels = Float32Array.from(
          { length: volume },
          (_, i) => (Math.cos(i * 0.002) + 1) * 0.4,
        );
        return {
          glyphs: new ort.Tensor("float32", pixels, [1, 24, 1, side, side]),
        };
      },
    },
  };
  const existingRows = new Map<string, VerifiedAutomaticFontPixelInferenceV2>();
  for (const block of blocks)
    existingRows.set(
      block.blockId,
      {} as VerifiedAutomaticFontPixelInferenceV2,
    );
  const run = async (voiceLimit: number) => {
    seen.length = 0;
    const result = await inferCrossScriptProxyPage({
      blocks,
      candidates,
      existingRows,
      model,
      raster: { width: side, height: side, bgra },
      voiceLimit,
    });
    return { rows: [...result], inputs: seen.slice() };
  };
  return { run, styles, model };
}

export function verifyVoiceStages() {
  it("compares every decoder input and candidate score for one and two voices, including a mixed catalog", async () => {
    const lib = binding.acquireRaster();
    assert(lib?.voiceScores && lib.voiceCluster);
    const { run, styles } = fixture();
    const acquire = vi.spyOn(binding, "acquireRaster");
    try {
      acquire.mockReturnValue(null);
      const one = await run(1),
        two = await run(2);
      expect(two.rows).toHaveLength(4);
      expect(two.rows[0][1].candidates).toHaveLength(count);
      expect(two.inputs).toHaveLength(2);
      const score = vi.fn(lib.voiceScores),
        cluster = vi.fn(lib.voiceCluster);
      acquire.mockReturnValue({
        ...lib,
        voiceScores: score,
        voiceCluster: cluster,
      });
      deepStrictEqual(await run(1), one);
      deepStrictEqual(await run(2), two);
      expect(cluster.mock.results.map((r) => r.value)).toEqual([1, 2]);
      expect(score.mock.results.map((r) => r.value)).toEqual([4, 4, 4]);
      styles.fill(0);
      expect((await run(2)).inputs).toHaveLength(1);
      acquire.mockReturnValue({ ...lib, voiceScores: () => undefined });
      expect((await run(2)).inputs).toHaveLength(1);
    } finally {
      acquire.mockRestore();
    }
  });

  it("rejects a truncated bank, missing edge storage and inconsistent voice counts", () => {
    const bank = bankBytes(),
      cell = new Float32Array(volume);
    expect(tryVoiceScores(bank, cell, 95, count)).toBeUndefined();
    expect(tryVoiceScores(bank.subarray(1), cell, 96, count)).toBeUndefined();
    expect(tryVoiceScores(new Uint8Array(volume), cell, 96, 1)).toBeUndefined();
    expect(
      tryPageVoices(
        new Float32Array(192),
        new Float32Array(8 * 96 * 96),
        192,
        2,
      ),
    ).toBeUndefined();
    const lib = binding.acquireRaster();
    assert(lib?.glyphSpans && lib.glyphEdges && lib.voiceScores);
    const spans = new Uint32Array(24 * side * 2 * count);
    const length = lib.glyphSpans(side, bank, spans);
    assert(length);
    const edges = new Float32Array(length),
      projections = new Float32Array(spans.length),
      mass = new Float32Array(count);
    expect(
      lib.glyphEdges(side, bank, spans, edges.subarray(1), projections, mass),
    ).toBeUndefined();
    spans[1] = 97 << 8;
    expect(
      lib.voiceScores(
        side,
        cell,
        bank,
        spans,
        edges,
        projections,
        new Float64Array(count),
      ),
    ).toBeUndefined();
  });
}
