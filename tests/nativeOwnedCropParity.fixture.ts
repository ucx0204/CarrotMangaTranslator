import { deepStrictEqual } from "node:assert/strict";
import { it, expect } from "vitest";
import {
  compare,
  useRuntime,
  word,
  frame,
  raster,
  width,
  height,
  n,
  ink,
} from "./nativeRasterCompare.fixture";
import { prepareFluxComposite } from "../src/main/inpainting/fluxCompositeConstraint";
import { prepareFluxWindowCrops } from "../src/main/inpainting/fluxCropTiling";
import { measureMaskedRegionChange } from "../src/main/inpainting/fluxChangeStats";
import { cropBitmapFromPage } from "../src/main/inpainting/imageRaster";
import { expandWindowMaskToPage } from "../src/main/inpainting/inpaintingWindowMask";
import {
  tryBlendOwnedCrop,
  tryCropPlanes,
} from "../src/main/runtimeSupport/nativeComposite";

function plane(bounds: typeof frame, skip: number) {
  return {
    bounds,
    data: Uint8Array.from({ length: bounds.w * bounds.h }, (_, i) =>
      i % skip ? 0 : 255,
    ),
  };
}

const input = plane({ x: 4, y: 5, w: 112, h: 109 }, 7);
const core = plane({ x: 15, y: 20, w: 94, h: 61 }, 5);
const allowed = plane({ x: 20, y: 17, w: 92, h: 91 }, 3);
const opts = {
  width,
  height,
  window: word,
  mask: ink,
  owned: { input, core },
  cropStrategy: "native" as const,
  contextPx: 24,
  maskPaddingPx: 8,
  maxPixels: n,
  featherPx: 7,
  isolatedReference: true,
};

export function verifyOwnedCropStages() {
  it("projects only ink owned by this block, even with a nonzero crop origin", () => {
    const [tile] = compare(["cropPlanes"], () => prepareFluxWindowCrops(opts));
    deepStrictEqual(
      [tile],
      prepareFluxWindowCrops({
        ...opts,
        owned: undefined,
        mask: expandWindowMaskToPage(core, width, height),
        inputMask: expandWindowMaskToPage(input, width, height),
        inputMaskPaddingPx: 0,
      }),
    );
    const empty = plane({ x: 1, y: 2, w: 1, h: 1 }, 1);
    expect(
      compare(["cropPlanes"], () =>
        prepareFluxWindowCrops({ ...opts, owned: { input: empty, core } }),
      ),
    ).toEqual([]);
    expect(
      prepareFluxWindowCrops({ ...opts, owned: { input, core: empty } }),
    ).toEqual([]);
    expect(() =>
      prepareFluxWindowCrops({
        ...opts,
        owned: { input: { ...input, data: ink }, core },
      }),
    ).toThrow("bounds");
  });

  it("matches the expanded page reference on a tiled strip, retaining model padding outside the write area", () => {
    const area = { x: 15, y: 50, w: 635, h: 72 };
    const a = plane(area, 3),
      b = plane({ x: 0, y: 42, w: 666, h: 83 }, 5);
    const full = (v: typeof a) => expandWindowMaskToPage(v, 699, 157);
    const options = {
      ...opts,
      window: area,
      width: 699,
      height: 157,
      mask: full(a),
      cropStrategy: "native-tiled" as const,
      isolatedReference: false,
    };
    const result = compare(["cropPlanes"], () =>
      prepareFluxWindowCrops({ ...options, owned: { core: a, input: b } }),
    );
    expect(result.length).toBeGreaterThan(1);
    deepStrictEqual(
      result,
      prepareFluxWindowCrops({
        ...options,
        owned: undefined,
        inputMask: full(b),
        inputMaskPaddingPx: 0,
      }),
    );
  });

  it.each([0, 1, 3, 7, 19, 48])(
    "keeps exact clipped edge distance, alpha and disjoint masks at radius %i",
    (featherPx) => {
      const [tile] = prepareFluxWindowCrops(opts);
      const generated = Buffer.from(
        Uint8Array.from({ length: word.w * word.h * 4 }, (_, i) => i % 256),
      );
      for (const constraint of [allowed, null]) {
        const apply = () => {
          const page = raster();
          const compose = prepareFluxComposite({
            width,
            height,
            index: 0,
            effectiveMask: ink,
            featherPx,
            useGeneratedAlpha: !!constraint,
            compositeMasks: [core],
            compositeConstraints: [constraint],
          });
          compose(page, generated, tile);
          return page;
        };
        const edited = compare(["blendOwnedCrop"], apply);
        expect(edited.equals(raster())).toBe(false);
        const stats = compare(["maskedChange"], () =>
          measureMaskedRegionChange(
            edited,
            generated,
            tile.validationMask,
            !!constraint,
            { width, crop: word },
          ),
        );
        expect(stats).toEqual(
          measureMaskedRegionChange(
            cropBitmapFromPage(edited, width, word),
            generated,
            tile.validationMask,
            !!constraint,
          ),
        );
      }
    },
  );

  it("never mutates an incomplete, shared or malformed output", () => {
    const spec = { width, height, crop: word, write: word };
    const page = raster(),
      local = new Uint8Array(word.w * word.h).fill(77);
    for (const radius of [-1, 256, 2.3, 4]) {
      expect(tryBlendOwnedCrop(spec, page, page, core, allowed, radius)).toBe(
        false,
      );
    }
    expect(
      tryBlendOwnedCrop(
        { ...spec, height: 0 },
        page,
        Buffer.from(page),
        core,
        allowed,
        3,
      ),
    ).toBe(false);
    expect(tryCropPlanes(spec, { input, core }, local, local)).toBeUndefined();
    expect(local.every((v) => v === 77)).toBe(true);
    expect(page.equals(raster())).toBe(true);
    const stub = useRuntime({
      cropPlanes: () => undefined,
      blendOwnedCrop: () => undefined,
    });
    try {
      expect(
        tryCropPlanes(
          { ...spec, write: { ...word, w: 0 } },
          { input, core },
          local,
          local,
        ),
      ).toBeUndefined();
      expect(prepareFluxWindowCrops(opts)).toHaveLength(1);
    } finally {
      stub.mockRestore();
    }
  });
}
