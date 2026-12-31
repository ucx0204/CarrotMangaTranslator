import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import { badgeTitle } from "../src/main/pipeline/ideogramLetteringTitleBadges";
import {
  measureBrush,
  measurePrintedBrush,
} from "../src/main/pipeline/ideogramLetteringBrush";
import type { InkSample } from "../src/main/pipeline/ideogramLetteringEdges";
import { box, raster } from "./soundPanels.fixture";
import { compare } from "./nativeRasterCompare.fixture";

function medallions(image: PNG, linked: boolean, letters: boolean) {
  if (linked) box(image, 376, 71, 112, 4, 63);
  for (const cx of [376, 432, 488]) {
    for (let y = 49; y < 97; y++)
      for (let x = cx - 24; x < cx + 24; x++) {
        if (Math.hypot(x + 0.5 - cx, y + 0.5 - 73) >= 24) continue;
        image.data.set([63, 63, 63, 255], 4 * (y * image.width + x));
      }
    if (letters) {
      box(image, cx - 3, 57, 6, 32, 255);
      box(image, cx - 16, 69, 32, 8, 255);
    }
  }
}

function printedTitle(linked: boolean) {
  const src = raster(600, 264);
  for (const y of [36, 155]) {
    for (let x = 30; x < (y < 100 ? 300 : 515); x += 83) {
      box(src, x, y, 58, 17, 98);
      box(src, x + 55, y, 3, 17, 65);
      box(src, x, y + 14, 58, 3, 65);
      box(src, x + 20, y, 17, 71, 98);
      box(src, x + 34, y, 3, 71, 65);
      box(src, x + 20, y + 68, 17, 3, 65);
    }
  }
  medallions(src, linked, true);
  return src;
}

const text = "바람 속에서 걷는 우리들";
function render(src: PNG, clean: PNG) {
  const plan = badgeTitle(src, clean, text, src);
  assert(plan);
  const mask = new PNG({ width: 720, height: 301 });
  for (const cell of plan.cells) {
    const x = Math.floor(((cell.x + cell.w / 2) * mask.width) / src.width);
    const y = Math.floor(((cell.y + cell.h / 2) * mask.height) / src.height);
    box(mask, x - 6, y - 6, 12, 12, 0);
    mask.data[4 * (y * mask.width + x - 6) + 3] = 81;
  }
  return {
    face: plan.fontFamily,
    cells: plan.cells,
    data: plan.display(mask).data,
  };
}

export function verifyBadgeStages() {
  it.each([true, false])(
    "matches component selection, brush shading and reverse ink with linked badges=%s",
    (linked) => {
      const src = printedTitle(linked);
      const clean = raster(src.width, src.height);
      const title = compare(
        ["badgeRows", "badgeBrush", "badgeShade", "badgeDiscs"],
        () => render(src, clean),
      );
      expect(title.face).toBe("chosun-gungseo");
      medallions(clean, linked, false);
      const retained = compare(["badgeRows", "badgeBrush", "badgeShade"], () =>
        render(src, clean),
      );
      expect(retained.data.equals(title.data)).toBe(false);
      box(clean, 429, 60, 6, 25, 255);
      expect(
        compare(["badgeRows"], () => badgeTitle(src, clean, text, src)),
      ).toBeUndefined();
    },
  );
  it("rejects retained artwork and multiple candidate badge runs", () => {
    const src = printedTitle(true);
    const clean = raster(src.width, src.height);
    expect(
      compare(["badgeRows"], () => badgeTitle(src, src, text, src)),
    ).toBeUndefined();
    PNG.bitblt(src, src, 325, 38, 200, 70, 325, 175);
    expect(
      compare(["badgeRows"], () => badgeTitle(src, clean, text, src)),
    ).toBeUndefined();
  });
  it("preserves paired ray identity through the bounded brush sampler", () => {
    const src = raster(96, 80);
    for (const [x, w] of [
      [28, 4],
      [36, 17],
      [58, 4],
    ]) {
      box(src, x, 0, w, src.height, 22);
    }
    const samples = Array.from({ length: 3727 }, (_, i) => ({
      x: 44,
      y: 16 + (i % 44),
      width: 17,
      step: 1,
      color: 0x161616,
      flank: 0xeeeeee,
      opposite: 0xffffff,
      hue: -2,
      weight: 0.5,
    }));
    const { stats, outlined } = compare(["brushStats"], () => {
      const outlined: InkSample[] = [];
      return { stats: measureBrush(src, { samples }, outlined), outlined };
    });
    expect(stats).toMatchObject({
      width: 17,
      paired: 1,
      rough: 0,
      vy: { angle: 0, concentration: 1 },
    });
    const stride = Math.ceil(samples.length / 1800);
    expect(outlined.length).toBe(Math.ceil(samples.length / stride));
    expect(outlined.every((ray, i) => ray === samples[i * stride])).toBe(true);
    const erased = new Uint8Array(src.width * src.height);
    expect(
      compare(["badgeBrush"], () => measurePrintedBrush(src, erased)),
    ).toBeUndefined();
  });
}
