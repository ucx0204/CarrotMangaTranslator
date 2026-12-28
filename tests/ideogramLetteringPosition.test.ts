import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { createIdeogramLetteringGuide } from "../src/main/pipeline/ideogramLetteringGuide";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import { visitLetteringCounters } from "../src/main/pipeline/ideogramLetteringStroke";

function setPixel(image: PNG, x: number, y: number, rgb: number) {
  const offset = 4 * (y * image.width + x);
  image.data[offset] = rgb >>> 16;
  image.data[offset + 1] = rgb >>> 8;
  image.data[offset + 2] = rgb;
  image.data[offset + 3] = 255;
}

function stamp(
  image: PNG,
  x: number,
  y: number,
  w: number,
  h: number,
  rgb: number,
  stroke = 0,
) {
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++)
      if (!stroke || Math.min(i, j, w - 1 - i, h - 1 - j) < stroke)
        setPixel(image, x + i, y + j, rgb);
}

function stock(width: number, height: number, paper: number, dots = 0) {
  const source = new PNG({ width, height });
  const template = new PNG({ width, height });
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const edge =
        Math.min(x, y, width - 1 - x, height - 1 - y) <
        Math.min(width, height) * 0.05;
      const screened = dots && edge && (x + 2 * y) % 5 < 2;
      setPixel(source, x, y, screened ? dots : paper);
    }
  return { source, template };
}

function ink(image: PNG, x: number, y: number, width: number, height: number) {
  let area = 0;
  for (let j = y; j < y + height; j++)
    for (let i = x; i < x + width; i++)
      if (image.data[(j * image.width + i) * 4 + 3] > 20) area++;
  return area;
}

function headline(small: number, twoInks = true) {
  const { source, template } = stock(600, 152, 0xfff9ea);
  for (let i = 0; i < 6; i++) {
    const h = i < 3 ? 116 : small;
    const x = 12 + 96 * i;
    const color = !twoInks || i % 2 ? 0x195497 : 0xb50f49;
    stamp(source, x, (152 - h) / 2, 78, h, color, 10);
    stamp(template, x, 36, 78, 80, 0, 9);
  }
  return { source, template };
}

it("keeps the two dark headline inks and the sustained size change without a paper-colored halo", () => {
  const { source, template } = headline(72);
  const layout = { text: "가나다라마바", vertical: false };
  const original = Buffer.from(template.data);
  const { paint, layer, stats } = createIdeogramLetteringGuide(
    source,
    template,
    true,
    layout,
  );
  expect(stats.ink).toEqual(
    expect.arrayContaining([
      [181, 15, 73],
      [25, 84, 151],
    ]),
  );
  expect(paint?.effects).toMatchObject({ rim: 0, soft: false });
  expect(ink(layer, 0, 0, 200, 36)).toBeGreaterThan(100);
  expect(ink(layer, 400, 0, 200, 36)).toBe(0);
  expect(template.data.equals(original)).toBe(true);

  const flat = headline(116);
  const uniform = createIdeogramLetteringGuide(
    flat.source,
    flat.template,
    true,
    layout,
  );
  expect(ink(uniform.layer, 400, 0, 200, 36)).toBeGreaterThan(100);
  expect(measureLetteringPalette(headline(72, false).source)).toBeUndefined();
  expect(
    createIdeogramLetteringGuide(source, template, false, layout).paint,
  ).toBeUndefined();
});

it.each([true, false])(
  "leaves an adjacent glyph clear above a long title flourish on either side (%s)",
  (reverse) => {
    const { source, template } = stock(600, 182, 0xfef4de, 0xa99d6a);
    for (let i = 0; i < 4; i++) {
      stamp(source, (reverse ? 16 : 136) + i * 114, 22, 98, 128, 0x8f1432, 10);
      stamp(template, 24 + i * 142, 22, 124, 124, 0, 14);
    }
    stamp(source, reverse ? 438 : 22, 140, 140, 10, 0x8f1432);
    const x = reverse ? 527 : 13;
    stamp(source, x, 55, 60, 60, 0x393939, 4);
    const { layer, paint } = createIdeogramLetteringGuide(
      source,
      template,
      true,
      { text: "가나다라", vertical: false },
    );
    expect(paint).toBeDefined();
    expect(ink(layer, x, 55, 60, 60)).toBe(0);
    expect(ink(layer, 100, 30, 400, 120)).toBeGreaterThan(5000);
  },
);

it("restores white after an accent and tightens only clear vertical word breaks", () => {
  const { source, template } = stock(144, 1080, 0x733468, 0xffffff);
  for (let i = 0; i < 10; i++) {
    stamp(source, 47, 20 + i * 104, 50, 50, i === 5 ? 0xf3ca40 : 0xffffff, 4);
    stamp(template, 42, 4 + 49 * i + 26 * Math.floor(i / 2), 36, 38, 0, 5);
  }
  const text = "기차 소리 풍경 바람 소리";
  const { paint, layer, stats } = createIdeogramLetteringGuide(
    source,
    template,
    true,
    { text, vertical: true },
  );
  expect(stats.ink).toEqual([
    [255, 255, 255],
    [243, 202, 64],
  ]);
  expect(paint?.brush).toBeUndefined();
  const blue = (y: number) => layer.data[4 * (layer.width * y + 48) + 2];
  expect(blue(170)).toBeGreaterThan(235);
  expect(blue(560)).toBeLessThan(85);
  expect(blue(940)).toBeGreaterThan(235);
  expect(stats.bw).toBeGreaterThan(50);
  const solid = createIdeogramLetteringGuide(source, template, true, {
    text: text.replaceAll(" ", ""),
    vertical: true,
  });
  expect(solid.stats.bw).toBeLessThan(stats.bw);
});

function slanted(
  image: PNG,
  x: number,
  y: number,
  w: number,
  h: number,
  solid = false,
) {
  for (let j = -8; j < h + 8; j++)
    for (let i = -8; i < w + 8; i++) {
      const edge = Math.min(i, j, w - 1 - i, h - 1 - j);
      const d = solid ? -edge : Math.max(-edge, edge - 11);
      if (d > 8) continue;
      const color = d <= 0 || d > 4 ? 0xffffff : 0x0c0c0c;
      setPixel(image, x + i + Math.round((h / 2 - j) * 0.16), y + j, color);
    }
}

it("locates diagonal double outlines around an unrelated central shape and retains both punctuation marks", () => {
  const { source, template } = stock(600, 440, 0xb7aec5, 0x733065);
  slanted(source, 42, 35, 150, 160);
  slanted(source, 238, 183, 150, 150);
  stamp(source, 221, 72, 119, 93, 0x7f4747, 13);
  for (let i = 0; i < 2; i++) {
    slanted(source, 450 + 53 * i, 245, 25, 130, true);
    stamp(template, 100 + 150 * i, 140, 125, 160, 0, 15);
    stamp(template, 402 + 42 * i, 152, 19, 130, 0);
  }
  const layout = { text: "접착!!", vertical: false };
  const { paint, layer } = createIdeogramLetteringGuide(
    source,
    template,
    true,
    { ...layout, brush: { auto: false, ink: 0xffffff } },
  );
  expect(paint?.brush?.vertical).toBe(false);
  expect(ink(layer, 221, 72, 119, 93)).toBe(0);
  expect(ink(layer, 38, 35, 154, 155)).toBeGreaterThan(5000);
  expect(ink(layer, 240, 183, 143, 148)).toBeGreaterThan(5000);
  for (const x of [440, 495])
    expect(ink(layer, x, 240, 44, 140)).toBeGreaterThan(1000);

  const holes: number[] = [];
  const mask = new Uint8Array(layer.width * layer.height);
  for (let i = 0; i < mask.length; i++)
    mask[i] = Number(layer.data[4 * i + 3] >= 128);
  visitLetteringCounters(mask, layer.width, (indices, n) => {
    const first = indices[0];
    if (first % layer.width < 190 && first / layer.width > 130 && n > 5)
      holes.push(n);
  });
  expect(holes).toHaveLength(1);
  expect(holes[0]).toBeGreaterThan(100);

  const authored = createIdeogramLetteringGuide(source, template, true, layout);
  expect(authored.paint?.brush).toBeUndefined();
  const otherInk = createIdeogramLetteringGuide(source, template, true, {
    ...layout,
    brush: { auto: false, ink: 0x663355 },
  });
  expect(otherInk.layer.data.equals(authored.layer.data)).toBe(true);
});
