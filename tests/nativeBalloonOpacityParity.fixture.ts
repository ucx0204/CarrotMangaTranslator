import { expect, it } from "vitest";
import { restoreCaptionOpacity } from "../src/main/inpainting/ideogramCaptionOpacity";
import { shiftedScreen } from "./captionScreen.fixture";
import { compare } from "./nativeRasterCompare.fixture";

function washScene() {
  const width = 177,
    height = 211;
  const inkBounds = { x: 16, y: 8, w: 144, h: 192 };
  const stencil = new Uint8Array(width * height),
    core = stencil.slice();
  const original = Buffer.alloc(stencil.length * 4, 255);
  const decoded = Buffer.from(original);
  const index = (x: number, y: number) => y * width + x;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = index(x, y),
        j = i * 4;
      const density = y < 75 ? 74 : y < 145 ? 38 : 13;
      const halo = Math.max(Math.abs((x % 32) - 16), Math.abs((y % 32) - 16));
      const mark = halo <= 4;
      const inside = x > 16 && x < 159 && y > 10 && y < 199;
      const shade = 255 - density;
      stencil[i] = inside ? 255 : 0;
      core[i] = inside && mark ? 1 : 0;
      original.fill(
        inside && halo <= 7 ? (mark ? 12 : 255) : 255 - Math.floor(density / 2),
        j,
        j + 3,
      );
      decoded.fill(shade, j, j + 3);
    }
  const crop = { width, height, inkBounds, original, stencil };
  const pixels = Buffer.from(decoded);
  const run = (verified = true) =>
    restoreCaptionOpacity(crop, decoded, pixels, verified ? core : undefined);
  return { crop, decoded, pixels, core, run, index };
}

export function verifyBalloonOpacity() {
  it.each([
    "shift",
    "darker",
    "uniform",
    "sparse",
    "unchanged",
    "partial",
    "flat",
    "corrected",
    "colour",
    "faint",
    "frame",
  ] as const)("keeps dot screen transmission byte-exact (%s)", (kind) => {
    compare(["balloonOpacity"], () => {
      const { pixels, run } = shiftedScreen(kind);
      run();
      return pixels;
    });
  });
  it.each([true, false])(
    "matches the two-bank ink fit on a clipped caption (consistent=%s)",
    (same) => {
      const width = 192,
        height = 180,
        inkBounds = { x: 4, y: 11, w: 158, h: 150 };
      const stencil = new Uint8Array(width * height);
      const original = Buffer.alloc(4 * stencil.length, 255),
        decoded = Buffer.from(original);
      for (let i = 0; i < stencil.length; i++) {
        const x = i % width,
          y = Math.floor(i / width),
          v = [0, 110, 250][(x + y) % 3];
        const level = same || x < 85 ? 155 : 40;
        stencil[i] = Number(x < 162 && x >= 4 && y >= 11 && y < 161);
        decoded.fill(v, i * 4, i * 4 + 3);
        original.fill(
          stencil[i] && x % 6 === 0
            ? 0
            : Math.round(v + ((255 - v) * level) / 255),
          i * 4,
          i * 4 + 3,
        );
      }
      const colour = compare(["balloonOpacity"], () => {
        const pixels = Buffer.from(decoded);
        restoreCaptionOpacity(
          { original, stencil, width, height, inkBounds },
          decoded,
          pixels,
        );
        return pixels;
      });
      expect(colour[4 * (60 * width + 60)]).toBe(same ? 155 : 0);
    },
  );
  it("restores a pale gradient under the letters, leaving the original scan and the write boundary intact", () => {
    const { crop, decoded, pixels, core, run, index } = washScene();
    const before = Buffer.from(crop.original);
    pixels[index(48, 48) * 4 + 3] = 130;
    const input = Buffer.from(pixels);
    run();
    expect(pixels[index(48, 48) * 4]).toBe(218);
    expect(pixels[index(48, 112) * 4]).toBe(236);
    expect(pixels[index(80, 176) * 4]).toBeGreaterThan(246);
    expect(pixels[index(48, 48) * 4 + 3]).toBe(130);
    let escaped = 0;
    for (let i = 0; i < core.length; i++)
      if (
        !crop.stencil[i] &&
        pixels.readUInt32LE(4 * i) !== input.readUInt32LE(4 * i)
      )
        escaped++;
    expect(escaped).toBe(0);
    expect(before.equals(crop.original)).toBe(true);
    expect(decoded[index(48, 48) * 4]).toBe(181);
    const once = Buffer.from(pixels);
    run();
    expect(once.equals(pixels)).toBe(true);
  });
  it.each([
    "manual",
    "unregistered",
    "coloured",
    "no halo",
    "flat",
    "dark",
    "no text",
    "unrelated",
    "short",
  ] as const)("rejects an unsafe or insufficient wash match (%s)", (kind) => {
    const { crop, decoded, pixels, core, run, index } = washScene();
    const j = index(33, 34) * 4;
    switch (kind) {
      case "unregistered":
        crop.original.fill(24, j, j + 3);
        break;
      case "coloured":
        decoded[j] = 0;
        break;
      case "dark":
        decoded.fill(12, j, j + 3);
        break;
      case "flat":
        decoded.fill(183);
        break;
      case "no text":
        core.fill(0);
        break;
      case "no halo":
        for (let i = 0; i < core.length; i++)
          if (crop.stencil[i] && !core[i] && crop.original[4 * i] === 255)
            crop.original.fill(206, 4 * i, 4 * i + 3);
        break;
      case "unrelated":
        for (let i = 0; i < core.length; i++)
          if (crop.original[i * 4] < 252 && !core[i])
            crop.original.fill(182, i * 4, i * 4 + 3);
        break;
      case "short":
        crop.inkBounds.w = 45;
        break;
    }
    const before = Buffer.from(pixels);
    run(kind !== "manual");
    expect(pixels.equals(before)).toBe(true);
  });
}
