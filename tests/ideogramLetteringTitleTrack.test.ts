import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import type { ColumnCell } from "../src/main/pipeline/ideogramLetteringColumnInk";
import { matchTitleStyle } from "../src/main/pipeline/ideogramLetteringTitleReference";
import { titleColumns } from "../src/main/pipeline/ideogramLetteringColumns";
import type { RGB } from "../src/main/pipeline/ideogramLetteringPixels";
import { columnSamples } from "../src/main/pipeline/ideogramLetteringTitlePanels";
import {
  preservePaperEdge,
  printReverseLine,
  titleTracks,
} from "../src/main/pipeline/ideogramLetteringTitleTrack";

const cream: RGB = [249, 244, 229];
const navy: RGB = [23, 31, 44];
const violet: RGB = [73, 37, 141];
const gray: RGB = [103, 103, 103];

function paper(tone: RGB, width = 352, height = 180) {
  const img = new PNG({ width, height });
  img.data.fill(Buffer.from([...tone, 255]));
  return img;
}

function stroke(
  img: PNG,
  x: number,
  y: number,
  w: number,
  h: number,
  ink: RGB,
) {
  const pixels = Buffer.from([...ink, 255]);
  for (let row = y; row < y + h; row++) {
    const start = (row * img.width + x) * 4;
    img.data.fill(pixels, start, start + w * 4);
  }
}

function cross(img: PNG, x: number, y: number, ink: RGB) {
  stroke(img, x - 4, y - 18, 8, 36, ink);
  stroke(img, x - 18, y - 4, 36, 8, ink);
}

// Two independent runs. Sample the same paired edges the lettering pipeline receives.
function banner(stock: RGB, ink: RGB, vertical = false, slope = 0) {
  const src = vertical ? paper(stock, 180, 352) : paper(stock);
  const clean = paper(stock, src.width, src.height);
  for (const mid of [46, 132]) {
    for (let u = 46; u < 330; u += 52) {
      const v = mid + Math.round((u - 176) * slope);
      cross(src, vertical ? v : u, vertical ? u : v, ink);
    }
  }
  return { src, clean, samples: columnSamples(src, vertical, true) };
}

it("keeps pale ink on dark, sloping paper and respects an uneven authored break", () => {
  const { src, clean, samples } = banner(navy, cream, false, 0.12);
  const tracks = titleTracks(src, clean, samples, false, 11);
  assert(tracks);
  expect(tracks.lines).toHaveLength(2);
  for (const row of tracks.lines) {
    expect(row.reverse).toBe(true);
    expect(row.slope).toBeCloseTo(0.12, 1);
  }
  const plan = titleColumns(
    src,
    "밤 9시 FM\n문을 여는 찻집",
    "夜九時、ラジオの喫茶店",
    src,
    src,
    clean,
  );
  assert(plan);
  expect(plan.cells).toHaveLength(11);
  expect(plan.cells.slice(0, 5).every((c) => c.y + c.h < 90)).toBe(true);
  expect(plan.cells.slice(5).every((c) => c.y > 90)).toBe(true);
  expect(plan.cells[1]).toMatchObject({ ink: cream, halo: navy });
  expect(plan.cells[1].angle).toBeCloseTo(Math.atan(0.12), 1);
});

it("reads two reversed vertical columns from the right without rotating upright letters", () => {
  const { src, clean, samples } = banner(navy, cream, true);
  const tracks = titleTracks(src, clean, samples, true, 12);
  assert(tracks);
  expect(tracks.lines).toHaveLength(2);
  expect(tracks.lines[0].x).toBeGreaterThan(tracks.lines[1].x);
  const plan = titleColumns(
    src,
    "아직 밤 8시\n두 번째 요리 수업",
    "夜も料理教室へ",
    src,
    src,
    clean,
  );
  assert(plan);
  expect(plan.cells).toHaveLength(12);
  expect(plan.cells[4].x).toBeGreaterThan(plan.cells[5].x);
  expect(plan.cells[0].y).toBeLessThan(plan.cells[4].y);
  expect(plan.cells[0].angle).toBeUndefined();
  expect(plan.cells[0]).toMatchObject({ ink: cream, halo: navy });
});

it("preserves an existing punctuation angle and uses a legible fallback outside sampled strokes", () => {
  const cell: ColumnCell = { x: 0, y: 0, w: 24, h: 24, ink: navy, glow: 0 };
  const row = [
    { ...cell, angle: Math.PI / 2 },
    { ...cell, x: 70 },
  ];
  printReverseLine(
    row,
    { slope: -0.1 },
    [
      {
        x: 10,
        y: 10,
        width: 7,
        hue: -1,
        weight: 3,
        rgb: [240, 240, 240],
        flank: navy,
      },
      {
        x: 14,
        y: 12,
        width: 7,
        hue: -1,
        weight: 1,
        rgb: [220, 200, 240],
        flank: navy,
      },
    ],
    false,
  );
  expect(row[0]).toMatchObject({
    angle: Math.PI / 2,
    ink: [235, 230, 240],
    halo: navy,
  });
  expect(row[1]).toMatchObject({ ink: [255, 255, 255], halo: [22, 22, 22] });
  printReverseLine([cell], {}, [], true);
  expect(cell.angle).toBeUndefined();
});

it("does not treat a light margin, unchanged art or a single bright rule as reverse type", () => {
  const { src, clean, samples } = banner(navy, cream);
  const highlights = samples.filter((s) => s.hue === -1);
  expect(highlights.length).toBeGreaterThan(100);
  expect(titleTracks(src, src, samples, false, 12)).toBeUndefined();
  expect(
    titleTracks(src, paper([172, 172, 172]), highlights, false, 12),
  ).toBeUndefined();
  expect(
    titleTracks(
      src,
      clean,
      highlights.filter((s) => s.y < 90),
      false,
      12,
    ),
  ).toBeUndefined();
  expect(titleTracks(src, clean, highlights, false, 2)).toBeUndefined();
  const unpaired = highlights.map(({ x, y, width, weight, hue, rgb }) => ({
    x,
    y,
    width,
    weight,
    hue,
    rgb,
  }));
  expect(titleTracks(src, clean, unpaired, false, 12)).toBeUndefined();
});

it.each([navy, [235, 139, 51] as RGB].map((ink) => ({ ink })))(
  "distinguishes a broad pale outline from the $ink strokes it surrounds",
  ({ ink }) => {
    const stock: RGB = [75, 87, 98];
    const src = paper(stock);
    const clean = paper(stock);
    for (const y of [16, 104]) {
      for (let x = 26; x < 320; x += 21) {
        stroke(src, x, y, 12, 56, cream);
        stroke(src, x + 12, y, 9, 56, ink);
      }
    }
    const tracks = titleTracks(
      src,
      clean,
      columnSamples(src, false, true),
      false,
      12,
    );
    assert(tracks);
    expect(tracks.lines).toHaveLength(2);
    expect(tracks.lines.some((row) => row.reverse)).toBe(false);
    expect(tracks.changed.every((s) => s.rgb[0] === ink[0])).toBe(true);
  },
);

it("rejects compact striped ornaments on dark paper even if they were removed", () => {
  const src = paper(navy);
  for (const y of [16, 104])
    for (let x = 130; x < 196; x += 14) stroke(src, x, y, 7, 65, cream);
  const samples = columnSamples(src, false, true);
  expect(samples.length).toBeGreaterThan(100);
  expect(titleTracks(src, paper(navy), samples, false, 12)).toBeUndefined();
});

it("does not force two lines from a thin border below one tall row", () => {
  const src = paper(cream);
  for (let x = 30; x < 330; x += 26) stroke(src, x, 16, 12, 60, navy);
  for (let x = 46; x < 330; x += 52) cross(src, x, 132, navy);
  const samples = columnSamples(src, false, true);
  expect(titleTracks(src, paper(cream), samples, false, 12)).toBeUndefined();
});

it("finds ordinary dark rows without overriding a manual line break", () => {
  const { src, clean, samples } = banner(cream, navy);
  const tracks = titleTracks(src, clean, samples, false, 12);
  assert(tracks);
  expect(tracks.lines).toHaveLength(2);
  expect(tracks.lines.every((line) => !line.reverse)).toBe(true);
  expect(
    titleColumns(
      src,
      "하루 한 번\n늦은 오후의 방문객",
      "午後の来客",
      src,
      src,
      clean,
    ),
  ).toBeUndefined();
  const portrait = banner(cream, navy, true);
  expect(
    titleTracks(portrait.src, portrait.clean, portrait.samples, true, 12)
      ?.lines,
  ).toHaveLength(2);
});

it("carries bold and fine runs through measured title rows without recoloring the second line", () => {
  const src = paper(cream);
  const clean = paper(cream);
  const red: RGB = [206, 28, 51];
  for (let i = 0; i < 12; i++) {
    const x = 30 + 26 * i;
    if (i < 6) stroke(src, x, 29, 6, 36, violet);
    else stroke(src, x, 17, 14, 60, red);
    stroke(src, x, 114, 10, 42, navy);
  }
  const plan = titleColumns(
    src,
    "바다 위 달빛과 파도 소리",
    "海の上の月と波の音",
    src,
    src,
    clean,
  );
  assert(plan);
  expect(plan.cells).toHaveLength(10);
  for (const cell of plan.cells.slice(0, 3))
    expect(cell).toMatchObject({ ink: violet });
  for (const cell of plan.cells.slice(3, 6)) {
    expect(cell).toMatchObject({ ink: red });
    expect(cell.h).toBeGreaterThan(plan.cells[0].h);
  }
  for (const cell of plan.cells.slice(6)) {
    expect(cell).toMatchObject({ ink: navy });
    expect(cell.y).toBeGreaterThan(100);
  }
});

it("recovers a second accent row when only part of a continuous color was erased", () => {
  const { src, clean, samples } = banner(cream, violet);
  for (let x = 46; x < 330; x += 52) cross(clean, x, 132, violet);
  const tracks = titleTracks(src, clean, samples, false, 12);
  assert(tracks);
  expect(tracks.lines).toHaveLength(2);
  expect(tracks.lines[1].y).toBeGreaterThan(100);
  expect(tracks.changed.every((s) => s.rgb[2] > s.rgb[0])).toBe(true);
  for (let x = 98; x < 330; x += 52) cross(clean, x, 46, violet);
  expect(titleTracks(src, clean, samples, false, 12)).toBeUndefined();
});

it("recovers fine colored lettering under gray type but ignores a solid stain", () => {
  const src = paper(cream);
  const clean = paper(cream);
  for (let x = 46; x < 330; x += 52) {
    cross(src, x, 46, gray);
    for (let left = x - 16; left < x + 16; left += 6)
      stroke(src, left, 118, 2, 28, violet);
    stroke(src, x - 16, 119, 32, 2, violet);
  }
  stroke(src, 24, 82, 22, 16, violet);
  const samples = columnSamples(src, false, true);
  const tracks = titleTracks(src, clean, samples, false, 12);
  assert(tracks);
  expect(tracks.lines).toHaveLength(2);
  expect(tracks.lines[0].y).toBeLessThan(55);
  expect(tracks.lines[1].y).toBeGreaterThan(108);
  expect(titleTracks(src, clean, samples, true, 12)).toBeUndefined();
});

it("does not invent another baseline from plain gray text or a single partly erased accent", () => {
  const { src, clean, samples } = banner(cream, gray);
  expect(titleTracks(src, clean, samples, false, 12)).toBeUndefined();
  const accent = paper(cream);
  for (let x = 46; x < 330; x += 52) {
    cross(accent, x, 46, violet);
    if (x > 150) cross(clean, x, 46, violet);
  }
  expect(
    titleTracks(accent, clean, columnSamples(accent, false, true), false, 12),
  ).toBeUndefined();
});

it("leaves the original layout alone when the clean image or ink measurements are unusable", () => {
  const { src, clean, samples } = banner(cream, navy);
  for (const missing of [undefined, paper(cream, 351), paper(cream, 352, 179)])
    expect(titleTracks(src, missing, samples, false, 12)).toBeUndefined();
  expect(titleTracks(src, clean, [], false, 12)).toBeUndefined();
});

it("requires repeated white stroke edges over dark artwork before reinforcing a keyline", () => {
  const { samples, clean } = banner(cream, navy);
  const box = { x: 10, y: 14, w: 22, h: 26, glow: 0.085 };
  const cells: ColumnCell[] = [
    { ...box, ink: navy },
    { ...box, ink: cream },
    { ...box, ink: navy, halo: violet },
  ];
  preservePaperEdge(cells, samples, clean);
  expect(cells.some((c) => c.paperEdge)).toBe(false);
  stroke(clean, 0, 0, 176, 180, gray);
  preservePaperEdge(cells, samples.slice(0, 16), clean);
  expect(cells.some((c) => c.paperEdge)).toBe(false);
  preservePaperEdge(cells, samples, clean);
  expect(cells.map((c) => c.paperEdge)).toEqual([true, undefined, undefined]);
});

it.each([true, false])(
  "keeps the title geometry and spelling when the selected style has another color and aspect (vertical=%s)",
  (vertical) => {
    const { src, clean } = banner(cream, violet, vertical);
    const red: RGB = [202, 21, 45];
    const sample = banner(cream, red, !vertical);
    const ink = (cells: ColumnCell[]) => cells.map((c) => c.ink);
    const geometry = (cells: ColumnCell[]) =>
      cells.map(({ x, y, w, h, angle }) => ({ x, y, w, h, angle }));
    for (const text of [
      "별빛 FM 107 밤을 걷는 우체부",
      "마지막 여름의 기차에서",
      "그날 우리가 만난 푸른 여름의 기차역 ".repeat(7).trim(),
    ]) {
      const own = titleColumns(src, text, "夏の駅", src, src, clean);
      assert(own);
      const grouped = titleColumns(
        src,
        text,
        "夏の駅",
        src,
        sample.src,
        clean,
        true,
        sample.clean,
      );
      assert(grouped);
      expect(grouped.cells).toHaveLength(text.replace(/\s/gu, "").length);
      expect(grouped.arrangement).toBe(own.arrangement);
      expect(geometry(grouped.cells as ColumnCell[])).toEqual(
        geometry(own.cells as ColumnCell[]),
      );
      expect(
        ink(grouped.cells as ColumnCell[]).every(
          (a) => a[0] > 180 && a[1] < 40 && a[2] < 65,
        ),
      ).toBe(true);
      expect(
        ink(own.cells as ColumnCell[]).every((a) => a[2] > 118 && a[0] < 100),
      ).toBe(true);
    }
  },
);

it("uses the chosen print across different slopes without moving the recipient's reversed text", () => {
  const local = banner(navy, cream, false, 0.13);
  const sample = banner(cream, violet, true);
  const text = "서쪽 바다의\n저녁을 기다리며";
  const own = titleColumns(
    local.src,
    text,
    "西の海",
    local.src,
    local.src,
    local.clean,
  );
  const matched = titleColumns(
    local.src,
    text,
    "西の海",
    local.src,
    sample.src,
    local.clean,
    true,
    sample.clean,
  );
  assert(own && matched);
  expect(matched.cells.map((c) => c.angle)).toEqual(
    own.cells.map((c) => c.angle),
  );
  expect(matched.cells[0]).toMatchObject({ ink: violet, halo: cream });
  expect(matched.cells.at(-1)).toMatchObject({ ink: violet, halo: cream });
  const missing = titleColumns(
    local.src,
    text,
    "西の海",
    local.src,
    paper(cream),
    local.clean,
  );
  expect(missing?.cells).toEqual(own.cells);
});

it("distinguishes white borders from pale ink on a grouped title and keeps the local reversed panels", () => {
  const src = paper(cream);
  const black: RGB = [14, 14, 14];
  for (const y of [18, 98])
    for (let x = 20; x <= 294; x += 24) stroke(src, x, y, 12, 60, black);
  const box = { x: 10, y: 10, w: 40, h: 40 };
  const tile = { ...box, panel: { ...box }, ink: cream, glow: 0 };
  for (const [stock, expected] of [
    [[151, 151, 151], black],
    [[82, 82, 82], cream],
  ] as const) {
    const body = { ...box, x: 82, ink: violet, glow: 0.1 };
    matchTitleStyle([tile, body], { image: src, clean: paper([...stock]) });
    expect(body.ink).toEqual(expected);
    expect(tile).toEqual({ ...box, panel: { ...box }, ink: cream, glow: 0 });
  }
});
it("uses the anchor's clear strokes if the background is unavailable and leaves ambiguous layouts alone", () => {
  const { src, clean } = banner(cream, violet);
  const sample = banner(cream, navy);
  const run = (text: string, background?: PNG) =>
    titleColumns(src, text, "春の星", src, sample.src, clean, true, background);
  for (const bg of [
    undefined,
    sample.src,
    paper(cream, 350),
    paper(cream, 352, 162),
  ]) {
    const plan = run("봄하늘 아래서", bg);
    assert(plan);
    expect(plan.cells[1]).toMatchObject({ ink: navy, halo: cream });
  }
  expect(run("바람과\n물결과\n봄날의 전설")).toBeUndefined();
});

it("retains two printed white lines when colourful artwork is too light for a dark panel", () => {
  const white: RGB = [253, 252, 250],
    stock: RGB = [202, 145, 68];
  const { src, clean, samples } = banner(stock, white);
  const tracks = titleTracks(src, clean, samples, false, 11);
  assert(tracks);
  expect(tracks.lines).toHaveLength(2);
  for (const row of tracks.lines)
    expect(row).toMatchObject({ light: true, ink: [255, 255, 255] });
  const plan = titleColumns(
    src,
    "사라진 꽃의 꿈\n그대와 함께",
    "なくした花の夢、あなたと",
    src,
    src,
    clean,
  );
  assert(plan);
  expect(plan.cells).toHaveLength(11);
  expect(plan.cells.slice(0, 6).every((c) => c.y + c.h < 90)).toBe(true);
  expect(plan.cells.slice(6).every((c) => c.y > 90)).toBe(true);
  expect(
    titleColumns(
      src,
      "사라진 꽃의 꿈\n그대와\n함께",
      "なくした花の夢、あなたと",
      src,
      src,
      clean,
    ),
  ).toBeUndefined();
  for (const cell of plan.cells) {
    expect(cell).toMatchObject({ ink: [255, 255, 255], glow: 0 });
  }
});

it("requires independent paired lines and rejects neutral reflections and weak contrast", () => {
  const { src, samples } = banner([194, 144, 75], [253, 253, 253]);
  for (const ground of [
    [201, 201, 201],
    [250, 226, 162],
  ] as RGB[])
    expect(
      titleTracks(src, paper(ground), samples, false, 12)?.lines.some(
        (l) => l.light,
      ),
    ).toBeFalsy();
  const single = samples.filter((p) => p.y < 90);
  expect(
    titleTracks(src, paper([194, 144, 75]), single, false, 12)?.lines.some(
      (l) => l.light,
    ),
  ).toBeFalsy();
});
it("leaves warm letters and vertical artwork off the horizontal white print path", () => {
  const stock: RGB = [202, 145, 68];
  const warm = banner(stock, [254, 245, 190]);
  const rows = titleTracks(
    warm.src,
    warm.clean,
    warm.samples,
    false,
    12,
  )?.lines;
  assert(rows);
  expect(rows).toHaveLength(2);
  for (const line of rows) {
    expect(line.ink).toEqual([254, 245, 190]);
    expect(line.light).toBeFalsy();
  }
  const vertical = banner(stock, [254, 253, 250], true);
  expect(
    titleTracks(
      vertical.src,
      vertical.clean,
      vertical.samples,
      true,
      12,
    )?.lines.some((l) => l.light),
  ).toBeFalsy();
});

it("anchors light lines to the same original strokes when a previous edit also redrew the scene", () => {
  const stock: RGB = [202, 145, 68];
  const { src, clean, samples } = banner(stock, [252, 252, 252]);
  const baseline = titleTracks(src, clean, samples, false, 12);
  assert(baseline);
  const repainted = paper([83, 121, 160]);
  stroke(repainted, 0, 0, 52, 180, [145, 145, 145]);
  const read = titleTracks(src, repainted, samples, false, 12);
  expect(read?.lines).toEqual(baseline.lines);
  expect(read?.changed).toEqual(baseline.changed);
});

it("rejects a false white row when old ink remained over the changed artwork", () => {
  const stock: RGB = [202, 145, 68];
  const { src, clean, samples } = banner(stock, [252, 252, 252]);
  PNG.bitblt(src, clean, 0, 0, 352, 85, 0, 0);
  const read = titleTracks(src, clean, samples, false, 12);
  expect(read?.lines.some((l) => l.light)).toBeFalsy();
});

it("retains local contrast evidence when the source only exposes a grey edge", () => {
  const { src, clean, samples } = banner([157, 157, 157], [248, 248, 248]);
  for (let i = 0; i < src.data.length; i += 4)
    if (src.data[i] > 210) clean.data.set([201, 149, 94], i);
  const read = titleTracks(src, clean, samples, false, 12);
  assert(read);
  expect(read.lines).toHaveLength(2);
  expect(read.lines.every((l) => l.light)).toBe(true);
});
