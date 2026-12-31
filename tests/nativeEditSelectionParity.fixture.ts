import { assert, expect, it } from "vitest";
import { makePage } from "./koharuTypographyMask.fixture";
import { buildMcpImageEditMasks } from "../src/main/mcp/mcpImageEditMasks";
import {
  tryEditOverlay,
  trySelectEdit,
} from "../src/main/runtimeSupport/nativeMaskComponents";
import { compare } from "./nativeRasterCompare.fixture";

const size = { width: 197, height: 158 };
const start = { x: 21, y: 53 },
  end = { x: 172, y: 103 };
const column = {
  kind: "rectangle" as const,
  start: { x: 84, y: 4 },
  end: { x: 88, y: 154 },
};
export function verifyEditSelectionStages() {
  it("applies protected gaps before filtering an edit and preserves the submitted raster", () => {
    const page = { ...makePage(), ...size };
    const input = Buffer.alloc(size.width * size.height * 4, 255);
    const commands = [
      {
        kind: "paint" as const,
        color: "#cdccbb",
        protectedAreas: [column],
        geometry: { kind: "ellipse" as const, start, end },
      },
      { kind: "restore" as const, geometry: column, protectedAreas: [column] },
      {
        kind: "erase-mask" as const,
        expectedEngine: "lama-manga" as const,
        allowAssetDownloads: false,
        strokes: [
          { points: [start, end], radiusPx: 6 },
          { points: [{ x: 0, y: 0 }], radiusPx: 2 },
        ],
        protectedAreas: [column],
      },
    ];
    const [paint, clear, stroke] = compare(["selectEdit"], () =>
      commands.map((c) => buildMcpImageEditMasks(page, c, input)),
    );
    expect(paint.stats.components).toBe(2);
    expect(paint.stats.protectedPixels).toBeGreaterThan(0);
    expect(clear.stats.selectedPixels).toBe(0);
    expect(stroke.stats.droppedPixels).toBeGreaterThan(0);
    expect(input.every((v) => v === 255)).toBe(true);
    const { width, height } = size;
    const bytes = Buffer.alloc(width * height * 4);
    expect(
      tryEditOverlay(stroke.mask, stroke.protectedMask, width, height, bytes),
    ).toBe(true);
    const expected = Buffer.alloc(bytes.length);
    for (let i = 0; i < stroke.mask.length; i++) {
      const value = stroke.mask[i] ? 255 : 0;
      expected.set(
        [stroke.protectedMask[i] ? 255 : value, value, value, 255],
        4 * i,
      );
    }
    expect(bytes.equals(expected)).toBe(true);
    expect(
      tryEditOverlay(
        stroke.mask,
        stroke.protectedMask,
        width,
        height,
        bytes.subarray(4),
      ),
    ).toBe(false);
  });

  it("rejects short or overlapping planes without mutating the protected mask", () => {
    const { width, height } = size;
    const pixels = new Uint8Array(width * height).fill(99);
    expect(trySelectEdit(pixels, pixels, width, height, 1)).toBeUndefined();
    const other = pixels.slice();
    expect(
      trySelectEdit(pixels, other.subarray(1), width, height, 12),
    ).toBeUndefined();
    expect(trySelectEdit(pixels, other, width - 1, height, 12)).toBeUndefined();
    expect(pixels.every((b) => b === 99)).toBe(true);
    expect(trySelectEdit(pixels, other, width, height, 1)).toMatchObject({
      selectedPixels: 0,
      protectedPixels: pixels.length,
      components: 0,
    });
    expect(other.every((b) => b === 99)).toBe(true);
    assert(pixels.every((b) => !b));
  });
}
