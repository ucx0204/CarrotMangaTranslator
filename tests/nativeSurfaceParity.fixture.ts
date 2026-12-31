import {
  calibrateIdeogramCrop,
  restoreSolidPaper,
} from "../src/main/inpainting/ideogramPaper";
import { title, darkTitle, clippedLight, at } from "./haloTitle.fixture";
import { gradientPatch } from "./gradientPatch.fixture";
import { matchInpaintEdgeTone } from "../src/main/inpainting/inpaintEdgeTone";
import {
  ownedPatch,
  patchPaper,
} from "../src/main/inpainting/ideogramPatchPaper";
import { assert, it, expect } from "vitest";
import { compare, width, n, size } from "./nativeRasterCompare.fixture";
import { restorePaperTone } from "../src/main/inpainting/ideogramSurface";
import { knownPaper } from "../src/main/inpainting/ideogramInk";
export function verifySurfaceStages() {
  it("matches paper fallback, flat colors and local gradients without editing retained pixels", () => {
    for (const theme of ["flat", "ramp", "dust", "print", "rough"]) {
      const original = Buffer.alloc(n * 4),
        owner = new Uint8Array(n),
        stencil = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const x = i % width,
          y = Math.floor(i / width);
        const tint =
          theme === "flat"
            ? 0
            : theme === "rough"
              ? (i * 37) % 97
              : Math.round(x / 4 + 0.001 * y * y);
        const k =
          theme === "dust" && x % 31 < 5
            ? 16
            : theme === "print"
              ? 19 * Math.round(x / 71)
              : 0;
        original.set([162 + tint, 185 + tint - k, 143 + tint + k, 255], i * 4);
        if (x >= 32 && x <= 84 && y >= 28 && y <= 92) owner[i] = 1;
        if (x >= 37 && x <= 79 && y >= 36 && y <= 87) stencil[i] = 1;
      }
      const crop = { ...size, original, stencil };
      const result = compare(
        theme === "rough" ? ["knownPaper"] : ["knownPaper", "restorePaperTone"],
        () => {
          const pixels = Buffer.from(original);
          for (let i = 0; i < n; i++) if (owner[i]) pixels[i * 4] += 6;
          restorePaperTone(crop, pixels, owner);
          return { pixels, known: knownPaper(crop) };
        },
      );
      if (theme === "rough") {
        expect(result.known).toBeUndefined();
        continue;
      }
      assert(result.known);
      expect(result.pixels[0]).toBe(original[0]);
      if (theme === "flat" || theme === "ramp")
        expect(result.pixels[4 * (47 * width + 52)]).toBeLessThan(182);
    }
  });
  it("matches bidirectional paper donors at intersections and fragmented masks", () => {
    for (const mode of ["flat", "dots", "scratches"]) {
      const original = Buffer.alloc(n * 4, 255),
        stencil = new Uint8Array(n),
        owner = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const x = i % width,
          y = Math.floor(i / width);
        const tone =
          mode === "flat"
            ? 186
            : mode === "dots"
              ? (x + 2 * y) % 5
                ? 240
                : 75
              : (x * 57 + y * 5 + ((x * y) % 119)) % 256;
        original.fill(tone, 4 * i, 4 * i + 3);
        if (x > 22 && x < 96 && y > 14 && y < 110) owner[i] = 1;
        if (
          (x % 31 === 0 && y > 46 && y < 76) ||
          (y === 62 && x > 32 && x < 89)
        )
          stencil[i] = 1;
      }
      const crop = { ...size, original, stencil };
      const got = compare(["ownedPaper", "patchPaper"], () => {
        const mask = ownedPatch(crop, stencil, owner);
        assert(mask);
        return { mask, result: patchPaper(crop, mask) };
      });
      expect(
        got.result.every(
          (v, i) => got.mask[Math.floor(i / 4)] || v === original[i],
        ),
      ).toBe(true);
      original[(62 * width + 44) * 4 + 3] = 218;
      expect(
        compare(["ownedPaper"], () => ownedPatch(crop, stencil, owner)),
      ).toBeUndefined();
    }
  });
  it("matches the Poisson correction, decision and channel seed on full and shallow seams", () => {
    for (const softComposite of [true, false]) {
      const { crop, decoded, pixels } = gradientPatch();
      const before = Buffer.from(pixels);
      for (const offsets of [
        [0, 0, 0],
        [1.125, -1.38, 0.36],
      ]) {
        const got = compare(
          ["edgeRim", "edgeQuality", "edgeChannels", "edgeMix"],
          () =>
            matchInpaintEdgeTone(crop, decoded, pixels, {
              softComposite,
              offsets,
            }),
        );
        expect(got).toBeDefined();
        expect(pixels.equals(before)).toBe(true);
      }
      crop.stencil.fill(0);
      expect(
        compare(["edgeRim"], () => matchInpaintEdgeTone(crop, decoded, pixels)),
      ).toBeUndefined();
    }
  });
  it("matches the four correlated halo channels including a colored clipped highlight", () => {
    for (const setup of [title, darkTitle, clippedLight]) {
      const sample = setup();
      const before = Buffer.from(sample.pixels);
      if (setup === title)
        sample.crop.original.set([68, 118, 206], at(125, 47));
      const got = compare(
        [
          "edgeRim",
          "haloChannels",
          "haloSeam",
          "haloBlend",
          ...(setup === title ? [] : ["softenTint" as const]),
        ],
        sample.apply,
      );
      expect(got).not.toBe(sample.pixels);
      expect(sample.pixels.equals(before)).toBe(true);
    }
    const unsupported = darkTitle();
    unsupported.edge(92, 240, [31, 83, 90, 0]);
    expect(compare(["haloChannels"], unsupported.apply)).toBe(
      unsupported.pixels,
    );
  });
  it("reuses one output for stable two-colour repeats and discards unsupported proposals", () => {
    for (const horizontal of [true, false]) {
      const original = Buffer.alloc(4 * n),
        stencil = new Uint8Array(n),
        clean = Buffer.from(original),
        wrong = Buffer.from(original);
      for (let i = 0; i < n; i++) {
        const x = i % width,
          y = Math.floor(i / width);
        const inside = x > 26 && x < 104 && y > 36 && y < 107;
        const tone =
          (horizontal ? x + 7 * y : y + 5 * x) % 11 < 4
            ? 0xff468a37
            : 0xffd121a1;
        stencil[i] = Number(inside);
        original.writeUInt32LE(inside ? 0xff243146 : tone, 4 * i);
        clean.writeUInt32LE(tone, 4 * i);
        wrong.writeUInt32LE(inside ? 0xff263f20 : tone, 4 * i);
      }
      const crop = { ...size, original, stencil };
      const result = compare(["paperCalibration", "paperPaint"], () => [
        calibrateIdeogramCrop(crop, clean),
        calibrateIdeogramCrop(crop, wrong),
      ]);
      expect(result[0].equals(clean)).toBe(true);
      expect(result[1].equals(wrong)).toBe(true);
    }
  });
  it("detects dark and light opaque paper, retaining ineligible lettering", () => {
    for (const paper of [30, 255]) {
      const w = 321,
        h = 312,
        stencil = new Uint8Array(w * h);
      const blank = Buffer.alloc(
        w * h * 4,
        Buffer.from([paper, paper, paper, 255]),
      );
      const original = Buffer.from(blank);
      for (let y = 12; y < 290; y++) {
        stencil.fill(1, y * w + 15, y * w + 287);
        if (y >= 93 && y < 212)
          original.fill(255 - paper, 4 * (y * w + 85), 4 * (y * w + 139));
      }
      for (let i = 3; i < original.length; i += 4) original[i] = 255;
      const crop = { width: w, height: h, original, stencil };
      const result = compare(["solidStock"], () => restoreSolidPaper(crop));
      expect(result?.equals(blank)).toBe(true);
      original[7] = 177;
      expect(
        compare(["solidStock"], () => restoreSolidPaper(crop)),
      ).toBeUndefined();
    }
  });
}
