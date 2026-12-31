import { expect, it } from "vitest";
import { titleEvidence } from "../src/main/pipeline/ideogramLetteringTitleTrack";
import { titleColumns } from "../src/main/pipeline/ideogramLetteringColumns";
import { titleCredits } from "../src/main/pipeline/ideogramLetteringTitleCredits";
import { box, raster } from "./soundPanels.fixture";
import { compare } from "./nativeRasterCompare.fixture";

function banner(vertical: boolean, paper: number[], ink: number) {
  const src = vertical ? raster(180, 352) : raster(352, 180);
  const clean = raster(src.width, src.height);
  const background = Buffer.from([...paper, 255]);
  src.data.fill(background);
  clean.data.fill(background);
  for (const mid of [46, 132]) {
    for (let along = 46; along < 330; along += 52) {
      const center = mid + Math.round((along - 176) * 0.08);
      const [x, y] = vertical ? [center, along] : [along, center];
      box(src, x - 4, y - 18, 8, 36, ink);
      box(src, x - 18, y - 4, 36, 8, ink);
    }
  }
  return { src, clean };
}

export function verifyTitleSurvey() {
  it.each([
    [240, 12, true],
    [160, 15, false],
  ] as const)(
    "keeps a mixed emphasis run together beside the vertical panels at %i",
    (at, thick, darkTop) => {
      const src = raster(180, 352, 243),
        clean = raster(180, 352, 243);
      for (const y of [22, 58, 94]) {
        box(src, 124, y, 31, 31, 17);
        box(src, 127, y + 3, 25, 25, 243);
      }
      for (const image of [src, clean])
        box(image, 8, darkTop ? 10 : at, 92, darkTop ? at - 10 : 336 - at, 18);
      for (const x of [32, 75])
        for (let y = 32; y < 316; y += 42) {
          const colour = (darkTop ? y < at : y >= at) ? 255 : 14;
          box(src, x, y, thick, 32, colour);
          box(src, x - 9, y + 10, 30, thick, colour);
        }
      const cells = compare(
        ["titleStacks", "titleTones"],
        () =>
          titleColumns(
            src,
            "비오는밤의기차를타고",
            "雨夜の列車",
            src,
            src,
            clean,
          )?.cells,
      );
      expect(cells).toHaveLength(10);
      const body = cells?.filter((c) => !("panel" in c)) ?? [];
      expect(body.length).toBeGreaterThan(1);
      expect(new Set(body.map((c) => Math.round(c.w))).size).toBe(1);
    },
  );

  it("keeps a single dark banner from being read as two reversed rows", () => {
    const { src, clean } = banner(false, [24, 24, 24], 252);
    box(src, 0, 86, 352, 94, 24);
    expect(
      compare(["titleSurvey"], () =>
        titleEvidence(src, clean, false).tracks(12),
      ),
    ).toBeUndefined();
  });

  it("matches the fallback for erased grey type above narrow coloured strokes", () => {
    const src = raster(352, 180, 245),
      clean = raster(352, 180, 245);
    for (let x = 46; x < 330; x += 52) {
      box(src, x - 4, 28, 8, 36, 103);
      box(src, x - 18, 42, 36, 8, 103);
      for (let left = x - 16; left < x + 16; left += 6)
        for (let j = 118; j < 146; j++)
          src.data.fill(
            Buffer.from([73, 37, 141, 255]),
            4 * (j * 352 + left),
            4 * (j * 352 + left + 2),
          );
    }
    const read = compare(["titleSurvey"], () =>
      titleEvidence(src, clean, false).tracks(12),
    );
    expect(read?.lines).toHaveLength(2);
    expect(read?.lines[1].y).toBeGreaterThan(108);
  });

  it("keeps the reversed stripe, hollow letters, and two outlined author rows", () => {
    const src = raster(360, 280),
      clean = raster(360, 280);
    function stripe(
      x: number,
      y: number,
      w: number,
      h: number,
      stroke: number,
      color = [15, 15, 15],
    ) {
      for (let dy = 0; dy < h; dy++)
        for (let dx = 0; dx < w; dx++) {
          if (dx % (2 * stroke) >= stroke && dy > 2 && dy < h - 3) continue;
          src.data.set(color, 4 * ((y + dy) * src.width + x + dx));
        }
    }
    stripe(64, 22, 209, 44, 6, [36, 70, 190]);
    stripe(123, 74, 95, 24, 14);
    stripe(31, 110, 291, 45, 5, [186, 128, 41]);
    stripe(27, 191, 133, 19, 3);
    stripe(27, 235, 296, 15, 3);
    const original = "月明かりの森に映る湖 漫画:石 原作:氷 挿絵:茜";
    const text =
      "달빛 숲에 가득한 마법 이야기 만화: 돌 원작: 얼음 삽화: 주홍빛";
    const read = () => titleCredits(src, clean, original, text, [], false);
    const title = compare(["titleStripes", "imprintInks"], read);
    expect(title.cells.some((c) => c.panel)).toBe(true);
    expect(title.cells[0]).toMatchObject({
      ink: [255, 255, 255],
      halo: [36, 70, 190],
    });
    expect(title.cells.at(-1)?.y).toBeGreaterThan(230);
    // A one-row scan seam within the coloured heading is not a new line.
    box(src, 64, 42, 209, 1, 255);
    const seamed = compare(["titleStripes", "imprintInks"], read);
    expect(seamed.cells).toHaveLength(title.cells.length);
    expect(seamed.cells[0]).toMatchObject({
      halo: [36, 70, 190],
      ink: [255, 255, 255],
    });
    expect(seamed.cells.at(-1)?.y).toBe(title.cells.at(-1)?.y);
    src.data.copy(clean.data);
    expect(compare(["titleStripes"], read).cells).toEqual([]);
  });
  it("measures the neighbouring column and its local colours beside a stack", () => {
    const src = raster(180, 352, 243),
      clean = raster(180, 352, 243);
    for (const y of [22, 58, 94]) {
      box(src, 124, y, 31, 31, 17);
      box(src, 127, y + 3, 25, 25, 243);
    }
    for (const x of [32, 75])
      for (let y = 32; y < 316; y += 42) {
        const tone = y < 160 ? 32 : 146;
        box(src, x, y, 8, 32, tone);
        box(src, x - 9, y + 12, 26, 8, tone);
      }
    const cells = compare(
      ["titlePoints", "titleStacks", "titleBand", "titleTones"],
      () =>
        titleColumns(
          src,
          "비 오는 밤의 기차를 타고",
          "雨夜の列車",
          src,
          src,
          clean,
        )?.cells,
    );
    expect(cells?.some((c) => "panel" in c)).toBe(true);
    expect(cells?.some((c) => !("panel" in c))).toBe(true);
  });
  it("keeps ordinary and reverse strokes in original scan order on each axis", () => {
    for (const vertical of [false, true])
      for (const dark of [false, true]) {
        const { src, clean } = banner(
          vertical,
          dark ? [22, 31, 46] : [233, 242, 236],
          dark ? 246 : 23,
        );
        const plan = compare(["titlePoints", "titleSurvey"], () =>
          titleEvidence(src, clean, vertical).tracks(12),
        );
        expect(plan?.lines).toHaveLength(2);
        expect(!!plan?.lines[0].reverse).toBe(dark);
        expect(plan?.changed.length).toBeGreaterThan(100);
      }
  });
  it("distinguishes white anchors on a multicoloured plate from preserved ink", () => {
    const { src, clean } = banner(false, [95, 177, 200], 249);
    const original = compare(["titlePoints", "titleSurvey"], () =>
      titleEvidence(src, clean, false).tracks(12),
    );
    expect(original?.lines[0]).toMatchObject({
      light: true,
      ink: [255, 255, 255],
    });
    src.data.copy(clean.data);
    const untouched = compare(["titlePoints", "titleSurvey"], () => {
      const evidence = titleEvidence(src, clean, false);
      return { reading: evidence.tracks(12), points: evidence.samples() };
    });
    expect(untouched.reading).toBeUndefined();
    expect(untouched.points.length).toBeGreaterThan(100);
  });
}
