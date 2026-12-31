import {
  measureMaskedRegionChange,
  measureWindowMaskedRegionChange,
} from "../src/main/inpainting/fluxChangeStats";
import {
  measurePrintChroma,
  constrainPrintChroma,
} from "../src/main/inpainting/qwenPrintChroma";
import { fluxEdit, draw, white, cropIndex } from "./fluxAdjacent.fixture";
import { protectFluxAdjacentInk } from "../src/main/inpainting/fluxAdjacentInk";
import { closeBrushMask } from "../src/main/inpainting/selectMaskPixels";
import {
  completeMagazineLine,
  illustratedPlateEnvelope,
  measuredIllustratedPlate,
  resolveIllustratedPrintKind,
} from "../src/main/inpainting/qwenIllustratedPlate";
import { tryTitleRows } from "../src/main/runtimeSupport/nativeArtwork";
import { it, expect } from "vitest";
import { compare, width, height, n, ink } from "./nativeRasterCompare.fixture";
import { distanceToMask } from "../src/main/inpainting/pageMaskComposite";
import {
  hasTwoToneDisplayType,
  isLargeIllustratedPrint,
  largeIllustratedWindow,
  washedDisplayTitle,
  qwenTextArtworkWeights,
  compositeQwenArtwork,
} from "../src/main/inpainting/qwenTextArtwork";
export function verifyArtworkStages() {
  it("preserves the selected ink alpha, the fringe suppression and all source alpha bytes", () => {
    const source = Buffer.from(
      Uint8Array.from({ length: n * 4 }, (_, i) => i * 157),
    );
    const generated = Buffer.from(source);
    generated.reverse();
    const weights = Float32Array.from(ink, (_, i) => (i % 33) / 32);
    const output = compare(["artworkBlend", "artworkFeather"], () =>
      [weights, undefined].map((alpha) =>
        compositeQwenArtwork(source, generated, ink, width, height, alpha),
      ),
    );
    for (const image of output)
      expect(image.every((v, i) => i % 4 !== 3 || source[i] === v)).toBe(true);
  });
  it("distinguishes a black and grey display from art on a cropped page", () => {
    const w = 414,
      h = 351,
      original = Buffer.alloc(w * h * 4, 255);
    const stencil = Uint8Array.from({ length: w * h }, (_, i) =>
      Number(i % w > 32 && i % w < 355 && i / w > 36 && i / w < 312),
    );
    for (let i = 0; i < stencil.length; i++) {
      const v = stencil[i]
        ? i % w < 169
          ? 18
          : i % w < 260
            ? 91
            : 245
        : i % 2
          ? 119
          : 185;
      original.fill(v, i * 4, i * 4 + 3);
    }
    const input = { width: w, height: h, original, stencil };
    const result = compare(["artworkKind"], () => [
      hasTwoToneDisplayType(input),
      isLargeIllustratedPrint(input),
      isLargeIllustratedPrint(input, true),
      largeIllustratedWindow(
        original,
        w,
        h,
        { bounds: { x: 0, y: 0, w, h }, data: stencil },
        true,
      ),
    ]);
    expect(result).toEqual([true, false, true, true]);
  });
  it("recovers a white keyline without obliterating adjacent artwork", () => {
    const layer = new Uint8Array(n);
    for (let y = 20; y < 103; y++)
      for (let x = 25; x < 103; x++)
        if (x % 24 < 11 && y % 24 < 12) layer[y * width + x] = 1;
    const distance = distanceToMask(layer, width, height);
    const src = Buffer.alloc(n * 4, 255);
    for (let i = 0; i < n; i++) {
      const v = layer[i] || i % width === 11 ? 7 : distance[i] < 4 ? 255 : 181;
      src.fill(v, i * 4, i * 4 + 3);
    }
    const weights = compare(["artworkWeights"], () =>
      qwenTextArtworkWeights(src, layer, width, height),
    );
    expect(weights?.some((v) => v === 1)).toBe(true);
  });
  it("traces cover lettering through a measured fade", () => {
    const w = 710,
      h = 270,
      bounds = { x: 60, y: 55, w: 575, h: 150 },
      data = new Uint8Array(bounds.w * bounds.h);
    const page = Buffer.alloc(w * h * 4, 255),
      core = new Uint8Array(w * h);
    for (let i = 0; i < data.length; i++) {
      const x = i % bounds.w,
        y = Math.floor(i / bounds.w);
      if (x % 79 < 44 && y >= 4 && y < 144) {
        data[i] = 1;
        core[(y + 55) * w + x + 60] = 1;
      }
    }
    const distance = distanceToMask(core, w, h);
    for (let i = 0; i < core.length; i++) {
      const x = i % w,
        y = Math.floor(i / w),
        stripe = (x + 3 * y) % 11;
      const v = core[i]
        ? (x - 60) % 79 < 28
          ? 43
          : 253
        : distance[i] < 5
          ? 255
          : distance[i] < 14
            ? stripe < 2
              ? 96
              : 253
            : stripe < 6
              ? 42
              : 239;
      page.fill(v, 4 * i, 4 * i + 3);
    }
    const mask = compare(["displayWash"], () =>
      washedDisplayTitle(page, w, h, { bounds, data }),
    );
    expect(mask).toBeDefined();
  });

  it("matches radius and distance bands with one scratch plane", () => {
    const trim = Float32Array.from(ink, (_, i) => i % 11);
    const reach = Float32Array.from(
      { length: height },
      (_, y) => (y % 13) * 0.81,
    );
    const binary = (d: Float32Array, test: (d: number, i: number) => boolean) =>
      Uint8Array.from(d, (x, i) => Number(test(x, i)));
    const plane = (v: Uint8Array) => distanceToMask(v, width, height);
    compare(["brushComposite", "titleRows"], () => {
      const title =
        tryTitleRows(width, ink, reach) ??
        binary(
          plane(ink),
          (v, i) => v <= Math.max(4, reach[Math.floor(i / width)]),
        );
      return { title, brush: closeBrushMask(width, plane, ink, trim) };
    });
  });
  it("registers the plate edge, white stock and inset magazine print", () => {
    const bounds = { x: 0, y: 0, w: width, h: height },
      mask = { bounds, data: ink };
    const distance = distanceToMask(ink, width, height);
    const original = Buffer.alloc(n * 4, 255);
    for (let i = 0; i < n; i++) {
      const tint = distance[i] > 6 ? 137 : ink[i] && i % 3 ? 26 : 255;
      original.fill(tint, i * 4, i * 4 + 3);
    }
    const result = compare(
      ["magazineLine", "plateEnvelope", "coverPlate"],
      () => ({
        measured: measuredIllustratedPlate(original, width, mask, bounds),
        outside: illustratedPlateEnvelope(mask, bounds, 6.8),
        line: completeMagazineLine(original, width, height, mask),
      }),
    );
    expect(result.measured).toBeDefined();
  });
  it("distinguishes a color date from illustration contours landing at the type", () => {
    const bounds = { x: 40, y: 14, w: 48, h: 100 };
    const options = {
      width,
      page: { height },
      bitmap: Buffer.alloc(n * 4, 255),
    };
    const mask = { bounds, data: new Uint8Array(4800).fill(1) };
    for (let y = 35; y <= 77; y += 20)
      for (let x = 3; x < 37; x++)
        options.bitmap.fill(0, 4 * (y * width + x), 4 * (y * width + x) + 3);
    const run = (sourceText: string) =>
      resolveIllustratedPrintKind([], false, mask, options, {
        textRole: "ordinary",
        sourceText,
      });
    expect(compare(["coverContours"], () => run("長い見出しの文字列"))).toBe(
      "caption",
    );
    for (let i = 0; i < n; i++) options.bitmap.set([33, 114, 220], 4 * i);
    expect(compare(["editionInk"], () => run("2026 JAN"))).toMatch(/^edition:/);
  });

  it("protects adjacent captions on both dark and white artwork including constrained edits", () => {
    const [light, dark, transparent] = compare(["fluxProtect"], () =>
      [0, 1, 2, 3].map((mode) => {
        const edit = fluxEdit(mode === 0);
        const constraint =
          mode === 3
            ? new Uint8Array(edit.width * edit.height).fill(255)
            : undefined;
        if (constraint) constraint[255 * edit.width + 207] = 0;
        if (mode === 2) edit.generated[3] = 0;
        if (mode === 3)
          for (let y = 286; y < 382; y += 3)
            draw(edit.bitmap, 418, y, 32, 1, white);
        protectFluxAdjacentInk({ ...edit, constraint });
        return edit.generated;
      }),
    );
    expect(light[cropIndex(207, 279)]).toBeLessThan(255);
    expect(dark[cropIndex(207, 279)]).toBe(255);
    expect(transparent[cropIndex(207, 279)]).toBe(26);
  });

  it("distinguishes grey, warm, sparse and mixed inks and only changes the unsupported hues", () => {
    for (const mode of ["grey", "warm", "sparse", "mixed", "saturated"]) {
      const src = Buffer.alloc(n * 4, 255);
      for (let i = 0; i < n; i++) {
        const v = mode === "sparse" ? (i % 3 ? 31 : 235) : 12 + (i % 224);
        const tint =
          mode === "grey" ? 0 : mode === "mixed" ? (i % 2 ? 8 : -8) : 3;
        src.set([v - 2 * tint, v, v + tint], i * 4);
      }
      if (mode === "saturated") src[2] = 182;
      const result = compare(
        mode === "saturated" || mode === "mixed"
          ? ["inkBands"]
          : ["inkBands", "inkCast"],
        () => {
          const bands = measurePrintChroma(src);
          if (!bands) return;
          const pixels = Buffer.from(
            Uint8Array.from({ length: src.length }, (_, i) => (i * 91) % 253),
          );
          return {
            bands,
            changed: constrainPrintChroma(src, pixels, bands),
            pixels,
          };
        },
      );
      if (mode === "saturated" || mode === "mixed")
        expect(result).toBeUndefined();
      else expect(result?.changed).toBe(true);
    }
  });

  it("counts changes in cropped rows and does not turn alpha-only changes into RGB edits", () => {
    const before = Buffer.alloc(4 * n),
      after = Buffer.from(before);
    const box = { x: 13, y: 7, w: 79, h: 87 };
    const region = {
      bounds: box,
      data: new Uint8Array(box.w * box.h).fill(255),
    };
    for (let i = 3; i < after.length; i += 4) after[i] = 20;
    after[(8 * width + 17) * 4] = 8;
    const stats = compare(["maskedChange"], () =>
      [false, true].map((alpha) => [
        measureMaskedRegionChange(before, after, ink, alpha),
        measureWindowMaskedRegionChange(before, after, width, region, alpha),
      ]),
    );
    expect(stats[0][1].changedPixels).toBe(1);
    expect(stats[1][1].changedPixels).toBe(region.data.length);
  });
}
