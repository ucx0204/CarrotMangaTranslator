import { expect, it } from "vitest";
import {
  restoreStripMask,
  type ComicPageDetection,
} from "../src/main/bubbleLayout/contracts";
import { gridInfo } from "../src/main/runtimeSupport/nativeWindows";
import {
  nativeKoharuTextInstance,
  hasNativeKoharuInk,
} from "../src/main/inpainting/koharuTypographyMask";
import { compare } from "./nativeRasterCompare.fixture";

export function verifyDetectorTileStages() {
  it.each([0, 182, 453])(
    "keeps source fractions when worker crops both axes at page column %i",
    (left) => {
      const image = { width: 583, height: 461 };
      const total = 174,
        rows = 142;
      const logits = Float32Array.from(
        { length: total * rows },
        (_, i) => ((i * 13) % 29) - 14,
      );
      const box: ComicPageDetection["box"] = [
        left + 0.25,
        112.9,
        left + 130,
        325,
      ];
      const full: ComicPageDetection = {
        labelId: 1,
        label: "text",
        score: 0.92,
        box,
        mask: { width: total, height: rows, logits },
      };
      const first = Math.max(0, Math.floor((left * total) / image.width) - 2);
      const width = Math.min(45, total - first);
      const height = 75,
        row = 30;
      const tile = {
        width,
        height,
        strip: {
          rows,
          first: row,
          y: 0,
          height: image.height,
          columns: { first, total },
        },
        logits: Float32Array.from(
          { length: width * height },
          (_, i) =>
            logits[(row + Math.floor(i / width)) * total + first + (i % width)],
        ),
      };
      const instance = { ...full, mask: tile };
      const expected = nativeKoharuTextInstance(full, image);
      expect(
        compare(["instanceMask"], () =>
          nativeKoharuTextInstance(instance, image),
        ),
      ).toEqual(expected);
      const restored = restoreStripMask(tile);
      expect(
        nativeKoharuTextInstance({ ...full, mask: restored }, image),
      ).toEqual(expected);
      expect(gridInfo(tile, image)).toBeUndefined();
      for (const x of [
        Math.max(0, left - 2),
        left + 6,
        Math.min(left + 131, image.width - 1),
      ]) {
        const rect = { x, y: 111, w: 1, h: 1 };
        expect(hasNativeKoharuInk(instance, image, rect)).toBe(
          hasNativeKoharuInk(full, image, rect),
        );
      }
    },
  );
}
