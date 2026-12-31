import {
  tryPaperFringe,
  tryWhiteEdges,
} from "../src/main/runtimeSupport/nativeContour";
import { assert, expect, it } from "vitest";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import { levelWhitePaper } from "../src/main/inpainting/dialogueWhitePaper";
import { tryCoveredInk } from "../src/main/runtimeSupport/nativeWorkflowPrint";
import { acquireRaster } from "../src/main/runtimeSupport/nativeRasterBinding";
import { paperScene, plane } from "./fixtures/dialoguePaper";
import { compare } from "./nativeRasterCompare.fixture";
import { terminalSample } from "./workflowPrint.fixture";
import { shadedRibbon } from "./columnPaperScene.fixture";

function whiteScene(
  targets: number,
  stock: "white" | "tinted" | "transparent",
) {
  const word = { x: 78, y: 80, w: 97, h: 100 };
  const { page, b, bitmap, paint, width, height, segmentation } =
    paperScene(word);
  const owner = plane(word, 255);
  const changed = new Uint8Array(width * height);
  const first = 92 * width + 131;
  paint(131, 92, 22, 24, 30);
  // A peer crosses the middle of the target run, which also spans two
  // packed words. Count targets before restricting writes to this reading.
  page.blocks.push({
    ...b,
    id: "peer",
    bbox: pixelsToBbox({ x: 137, y: 90, w: 3, h: 12 }, width, height),
  });
  if (stock === "tinted") bitmap[4 * (width * 87 + 86)] = 245;
  if (stock === "transparent") bitmap[4 * (width * 87 + 86) + 3] = 254;
  const result = Buffer.from(bitmap);
  for (let y = 92; y < 116; y++) {
    const start = y * width + 131;
    changed.fill(3, start, start + 22);
    result.fill(255, 4 * start, 4 * (start + 22));
  }
  for (let j = 0; j < targets; j++)
    result.fill(248, 4 * (first + j), 4 * (first + j) + 3);
  const read = {
    page,
    block: b,
    owner,
    original: bitmap,
    changed,
    segmentation,
    active: [b.id],
  };
  return { read, word, result, first };
}

export function verifyPaperEdgesStages() {
  it("rejects oversized white fringes and invalid neighbours without touching the page", () => {
    const { read, result, word } = whiteScene(5, "white");
    const before = Buffer.from(result);
    const reading = { ...read, result };
    const wide = { ...word, w: 2000 };
    expect(tryWhiteEdges(reading, wide, () => [])).toBe(false);
    expect(tryPaperFringe(reading, wide)).toBeUndefined();
    expect(tryWhiteEdges(reading, word, () => [{ ...word, x: -1 }])).toBe(
      false,
    );
    expect(tryWhiteEdges(reading, word, () => Array(1025).fill(word))).toBe(
      false,
    );
    expect(result.equals(before)).toBe(true);
  });
  it.each([
    "ribbon",
    "thin",
    "registered",
    "unowned",
    "tinted",
    "clipped",
  ] as const)(
    "keeps whole gradient strokes until detector and ownership checks (%s)",
    (kind) => {
      const { read, patch, paint, print, at, owner, b } = shadedRibbon();
      b.sourceFontFacePx = 19.5;
      if (kind === "thin") paint(134, 111, 14, 38, 255);
      if (kind === "registered") print.fill(10, at(134, 111), at(136, 111));
      if (kind === "unowned") owner.data.fill(0);
      if (kind === "tinted") patch.pixels[3] = 240;
      if (kind === "clipped") {
        const { x, y, w } = patch.bounds;
        patch.data[(111 - y) * w + 134 - x] = 0;
      }
      const initial = patch.data.slice();
      const accepted = compare(["paperDrawing"], () => read() === patch);
      expect(accepted).toBe(kind !== "ribbon");
      expect(patch.data).toEqual(initial);
    },
  );

  it("verifies the ink after the production selection and handles non-binary coverage at the final pixel", () => {
    const s = terminalSample();
    assert(compare(["coveredInk"], s.measure));
    const ink = new Uint8Array(37 * 49);
    const keep = ink.slice();
    ink[0] = 1;
    keep[0] = 4;
    ink[ink.length - 1] = 255;
    expect(tryCoveredInk(37, ink, keep)).toBe(false);
    keep[keep.length - 1] = 2;
    expect(tryCoveredInk(37, ink, keep)).toBe(true);
    expect(tryCoveredInk(37, ink, keep.subarray(1))).toBeUndefined();
    expect(tryCoveredInk(38, ink, keep)).toBeUndefined();
  });

  it.each([
    [17, "white", false],
    [18, "white", true],
    [22, "tinted", false],
    [22, "transparent", false],
  ] as const)(
    "checks all %i candidate pixels against %s paper before writing",
    (n, stock, apply) => {
      const { read, result, first } = whiteScene(n, stock);
      const original = Buffer.from(read.original);
      const leveled = compare(["whiteEdges"], () => {
        const output = Buffer.from(result);
        levelWhitePaper({ ...read, result: output });
        return output;
      });
      expect(leveled[4 * first]).toBe(apply ? 255 : 248);
      expect(leveled[4 * (first + 7)]).toBe(248);
      expect(leveled[4 * (first + 14)]).toBe(apply ? 255 : 248);
      expect(read.original.equals(original)).toBe(true);
    },
  );

  it("abstains before committing a malformed or aliased destination", () => {
    const { read, word, result } = whiteScene(18, "white");
    const { owner, original, changed, page } = read;
    const run = acquireRaster()?.whiteEdges;
    assert(run);
    const fields = [word.x, word.y, word.w, word.h];
    const call = (out: Buffer, extra: number[]) =>
      run(
        page.width,
        original,
        changed,
        changed,
        owner.data,
        owner.data,
        Uint32Array.of(...fields, ...fields, ...fields, 0, 0, ...extra),
        out,
      );
    const before = Buffer.from(result);
    expect(call(result, [1, 2, 3])).toBeUndefined();
    expect(call(result, [0, 0, page.width + 1, 10])).toBeUndefined();
    expect(call(original, [])).toBeUndefined();
    expect(result.equals(before)).toBe(true);
  });
}
