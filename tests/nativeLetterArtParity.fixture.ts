import { assert, expect, it } from "vitest";
import { compare } from "./nativeRasterCompare.fixture";
import { verifyTitlePrint } from "./nativeTitlePrintParity.fixture";
import { verifyTitleEvidence } from "./nativeTitleEvidenceParity.fixture";
import { verifyTitlePressure } from "./nativeTitlePressureParity.fixture";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";
import { raster, box } from "./soundPanels.fixture";
import { speechEdge } from "../src/main/pipeline/ideogramLetteringSpeechEdge";
import { soundNib } from "../src/main/pipeline/ideogramLetteringSoundNib";
import { reviewedSoundInk } from "../src/main/pipeline/ideogramLetteringSoundInk";
import {
  motionFinish,
  rimAroundWord,
} from "../src/main/pipeline/ideogramLetteringSoundFinish";
import { toPlainSoundEffectBlock } from "../src/shared/soundEffectBlocks";
import type { LetteringWork } from "../src/main/pipeline/ideogramLetteringTemplate";
import type { TranslationBlock } from "../src/shared/textTypes";
import {
  tryMotionMarks,
  trySpeechSpace,
  tryWholePen,
  tryWordRim,
} from "../src/main/runtimeSupport/nativeLetterArt";

function margin(vertical: boolean) {
  function orient(x: number, y: number, w: number, h: number) {
    return vertical ? { x: y, y: x, w: h, h: w } : { x, y, w, h };
  }
  const block: TranslationBlock = {
    ...makeBlock(),
    bboxSpace: "pixels",
    bbox: orient(0, 0, 192, 128),
    id: "sound",
    textRole: "sound",
    sourceText: "トン",
    translatedText: "쿵",
  };
  const speech: TranslationBlock = {
    ...block,
    id: "dialogue",
    textRole: "ordinary",
    bbox: orient(10.5, 96.25, 165, 80),
  };
  const { w: width, h: height } = block.bbox;
  const work: LetteringWork = {
    page: {
      ...makePage(),
      width: 400,
      height: 400,
      blocks: [block, speech, { ...speech, id: "overlap" }],
    },
    block,
    item: {
      blockId: block.id,
      sourceText: block.sourceText,
      translatedText: block.translatedText,
    },
    dimensions: { width, height, target: { width, height } },
    reviewed: true,
  };
  const src = raster(width, height),
    clean = raster(width, height);
  const fill = (image: typeof src, b: typeof block.bbox) =>
    box(image, b.x, b.y, b.w, b.h, 19);
  for (const p of [src, clean]) fill(p, orient(0, 92, 192, 4));
  fill(src, orient(62, 21, 58, 44));
  fill(src, orient(73, 101, 39, 18));
  return { work, src, clean, orient };
}

function testInk() {
  const pen = raster();
  for (const x of [38, 105, 143]) box(pen, x, 37, 15, 185);
  const ink = reviewedSoundInk(
    toPlainSoundEffectBlock({
      ...makeBlock(),
      textColor: "#111111",
      sourceText: "トン",
      translatedText: "쿵",
    }),
    pen,
    pen,
  );
  assert(ink);
  return { ...ink, hollow: false };
}

function referenceMark(
  src: ReturnType<typeof raster>,
  loop: boolean,
  x: number,
  y: number,
) {
  if (!loop) {
    box(src, x, y, 6, 5, 245);
    box(src, x + 2, y - 1, 4, 2, 208);
    return;
  }
  for (let j = -8; j <= 8; j++)
    for (let i = -8; i <= 8; i++) {
      const d = Math.hypot(i, j);
      if (d >= 6 && d < 8) box(src, x + i, y + j, 1, 1, 254);
    }
}

export function verifyLetterArtStages() {
  verifyTitlePrint();
  verifyTitleEvidence();
  verifyTitlePressure();
  it("restores only the separate speech component and fits the complete glyph on either axis", () => {
    for (const vertical of [false, true]) {
      const { work, src, clean, orient } = margin(vertical);
      const before = Buffer.from(clean.data);
      const result = compare(["speechSpace"], () => {
        expect(speechEdge(work, src, src, "쿵")).toBeUndefined();
        const reference = speechEdge(work, src, clean, "쿵");
        assert(reference);
        const cells = [orient(43, 40, 78, 75)];
        const alternate = cells.map((c) => ({ ...c }));
        reference.place({
          arrangement: "",
          fontFamily: work.block.fontFamily,
          cells,
          alternate,
          display: (image) => image,
          hand: {
            weight: 8,
            across: 1,
            stem: 2,
            pen: 7,
            swing: 1,
            narrow: 0,
            hollow: false,
            energy: 1,
            density: 0.22,
          },
        });
        return { data: reference.background.data, cells, alternate };
      });
      const cell = result.cells[0];
      expect(vertical ? cell.x + cell.w : cell.y + cell.h).toBeLessThan(92);
      expect(result.data.equals(before)).toBe(false);
      expect(clean.data.equals(before)).toBe(true);
    }
  });

  it("uses whole erased strokes when shading obscures some of their ink", () => {
    const src = raster(),
      clean = raster();
    for (const x of [27, 111]) box(src, x, 39, 29, 195, 29);
    box(clean, 12, 95, 147, 36, 41);
    const field = {
      points: [],
      pen: 0.02,
      uniformity: 0.5,
      density: 0.19,
      outlined: false,
    };
    const [whole, sparse] = compare(["wholePen"], () =>
      [field.density, 0.001].map((density) =>
        soundNib(src, clean, { ...field, density }),
      ),
    );
    expect(whole.pen).toBeGreaterThan(sparse.pen);
    expect(sparse.pen).toBe(field.pen);
  });

  it("transfers distinct loops and ragged chips only from erased ink", () => {
    const ink = testInk();
    for (const loop of [false, true]) {
      const src = raster(),
        clean = raster();
      box(src, 19, 30, 176, 204);
      for (const x of [50, 127])
        for (const y of [71, 158]) referenceMark(src, loop, x, y);
      const [decorated, plain] = compare(["motionMarks"], () =>
        [clean, src].map((paper) => {
          const mask = raster(220, 280, -1);
          box(mask, 28, 30, 154, 204);
          return motionFinish(src, paper, ink, 2.5, 195, 14)(mask).data;
        }),
      );
      expect(decorated.equals(plain)).toBe(false);
    }
  });

  it("fills internal counters before the outer keyline, preserving fractional alpha", () => {
    for (const radius of [0.5, 2.375, 9]) {
      const data = compare(["wordRim"], () => {
        const layer = raster(103, 79, -1);
        box(layer, 12, 15, 70, 47, 77);
        for (let y = 16; y < 60; y++) {
          layer.data.fill(0, 4 * (y * 103 + 27), 4 * (y * 103 + 60));
          layer.data[4 * (y * 103 + 11) + 3] = (y * 17) % 256;
        }
        return rimAroundWord(layer, radius, 33.5).data;
      });
      expect(data[4 * (103 * 30 + 40)]).toBe(255);
    }
  });

  it("declines unsupported art views and invalid geometry before writing", () => {
    const { src, clean, work } = margin(false);
    const small = raster(6, 5);
    const frame = work.block.bbox;
    const old = Buffer.from(src.data);
    expect(tryWholePen(src, small, 1, 2)).toBeUndefined();
    expect(tryWholePen(src, clean, NaN, 0.19)).toBeUndefined();
    expect(tryMotionMarks(src, small)).toBeUndefined();
    expect(trySpeechSpace(small, clean, frame, [frame], true)).toBeUndefined();
    expect(
      trySpeechSpace(src, clean, frame, [{ ...frame, x: -1 }], true),
    ).toBeUndefined();
    expect(tryWordRim(small, 1, 2)).toBe(false);
    expect(tryWordRim(src, Infinity, 9)).toBe(false);
    expect(src.data.equals(old)).toBe(true);
  });
}
