import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";
import { placeLetteringAroundNeighbors } from "../src/main/pipeline/ideogramLetteringNeighbors";
import { prepareLetteringPaint } from "../src/main/pipeline/ideogramLetteringPaint";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import {
  punctuationPanel,
  upperPanelTemplate,
} from "../src/main/pipeline/ideogramLetteringPanel";
import { visitLetteringCounters } from "../src/main/pipeline/ideogramLetteringStroke";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

vi.mock("electron", () => ({ app: { isPackaged: false }, nativeImage: {} }));

const width = 640,
  height = 352;
function scene(crossing = true) {
  const source = new PNG({ width, height });
  source.data.fill(255);
  function stripe(x: number, y: number, w: number, h: number, shade = 0) {
    for (let j = y; j < y + h; j++)
      for (let i = x; i < x + w; i++)
        source.data.set([shade, shade, shade, 255], (j * width + i) * 4);
  }
  for (let x = 0; x < width; x++)
    for (let y = 0; y < height; y++) {
      if (
        Math.min(x, y, width - 1 - x, height - 1 - y) < 20 &&
        (x + 2 * y) % 5 < 2
      )
        stripe(x, y, 1, 1, 120);
    }
  for (let i = 0; i < 5; i++) stripe(46 + 75 * i, 24 + i * 8, 14, 140 - i * 8);
  for (let i = 0; i < 3; i++) stripe(386 + 75 * i, 248, 14, 70);
  stripe(32, 90, 380, 15);
  stripe(382, 277, 192, 14);
  stripe(0, 196, width, 2);
  stripe(0, 198, width, 12, 255);
  stripe(0, 210, width, 2);
  if (crossing) stripe(416, 176, 12, 74);
  const block = {
    ...makeBlock(),
    id: "title",
    textRole: "sound" as const,
    bboxSpace: "pixels" as const,
    bbox: { x: 0, y: 0, w: width, h: height },
    textColor: "#111111",
    autoFitText: true,
    translatedText: "…",
  };
  const peer = {
    ...makeBlock(),
    id: "speech",
    bboxSpace: "pixels" as const,
    bbox: { x: 267, y: 250, w: 28, h: 55 },
    translatedText: "왜?",
  };
  const page = { ...makePage(), width, height, blocks: [block, peer] };
  const palette = measureLetteringPalette(source);
  if (!palette) throw new Error("Missing printed strokes");
  return { page, block, palette, source, stripe };
}

function glyphs(stems: boolean) {
  const png = new PNG({ width, height });
  for (const x of [276, 320, 364]) {
    for (let i = -10; i <= 10; i++)
      for (let j = -10; j <= 10; j++)
        if (i * i + j * j <= 100)
          png.data[((j + 176) * width + x + i) * 4 + 3] = 255;
    if (stems)
      for (let i = -6; i <= 6; i++)
        for (let j = 66; j < 144; j++)
          png.data[(j * width + x + i) * 4 + 3] = 255;
  }
  return png;
}

it.each([false, true])(
  "uses the upper ink's width and slope and checks the returned model independently, stems %s",
  (stems) => {
    const { page, block, source } = scene();
    const template = glyphs(stems);
    block.translatedText = stems ? "!!!" : "…";
    const layout = {
      text: block.translatedText,
      vertical: false,
      brush: { auto: true },
    };
    const before = structuredClone(page),
      pixels = Buffer.from(source.data);
    const initial = prepareLetteringPaint(source, template, layout);
    if (!initial) throw new Error("Missing initial guide");
    let layer: PNG | undefined;
    const accept = placeLetteringAroundNeighbors(
      true,
      page,
      block,
      initial.layer,
      source,
      (balloon) => {
        const fit = prepareLetteringPaint(source, template, {
          ...layout,
          balloon,
        });
        if (!fit) return;
        return {
          layer: fit.layer,
          apply() {
            layer = fit.layer;
          },
        };
      },
    );
    if (!layer || !accept) throw new Error("Missing relocated guide");
    const image: PNG = layer;
    const mask = new Uint8Array(width * height);
    let left = width,
      right = 0,
      bottom = 0;
    for (let i = 0; i < mask.length; i++) {
      if (!image.data[4 * i + 3]) {
        mask[i] = 1;
        continue;
      }
      // Count the printed black shapes separately from the soft white
      // rim. Every nontransparent pixel must stay above the gutter.
      if (image.data[4 * i] > 127) mask[i] = 1;
      left = Math.min(left, i % width);
      right = Math.max(right, i % width);
      bottom = Math.max(bottom, Math.floor(i / width));
    }
    expect(bottom).toBeLessThan(196);
    expect((left + right) / 2).toBeLessThan(300);
    const parts: number[] = [];
    visitLetteringCounters(mask, width, (_q, n) => parts.push(n));
    expect(parts).toHaveLength(stems ? 6 : 3);
    expect(accept(image)).toBe(true);
    const model = new PNG({ width, height });
    model.data.set(image.data);
    model.data[(600 + 270 * width) * 4 + 3] = 1;
    const unsafe = Buffer.from(model.data);
    expect(accept(model)).toBe(false);
    expect(model.data.equals(unsafe)).toBe(true);
    expect(page).toEqual(before);
    expect(source.data.equals(pixels)).toBe(true);
  },
);

it("requires a two-sided gutter with a crossing stroke and a lower speech region", () => {
  const observed = scene();
  const { source, palette, block, stripe } = observed;
  expect(punctuationPanel(observed, 220)).toBe(196);
  expect(punctuationPanel(observed, 176)).toBeUndefined();
  expect(punctuationPanel(observed, 80)).toBeUndefined();
  expect(
    punctuationPanel(
      { ...observed, source: new PNG({ width: 350, height }) },
      220,
    ),
  ).toBeUndefined();
  expect(punctuationPanel(scene(false), 220)).toBeUndefined();
  for (const style of [
    { translatedText: "팍!!" },
    { translatedText: "A." },
    { translatedText: "" },
    { autoFitText: false },
    { renderDirection: "vertical" as const },
  ]) {
    expect(
      punctuationPanel({ ...observed, block: { ...block, ...style } }, 220),
    ).toBeUndefined();
  }
  for (const p of [
    null,
    { ...palette, interior: true },
    { ...palette, inks: [...palette.inks, ...palette.inks] },
    { ...palette, inks: [{ ...palette.inks[0], hue: -1 }] },
  ])
    expect(
      punctuationPanel({ source, palette: p, block }, 220),
    ).toBeUndefined();
  stripe(0, 210, width, 2, 255);
  expect(punctuationPanel(observed, 220)).toBeUndefined();
});

it("leaves weak, reversed, compressed and mismatched lettering alone", () => {
  const { source, palette } = scene();
  const box = { x: 266, y: 166, w: 109, h: 21 };
  const layout = { text: "…", vertical: false, brush: { auto: true } };
  const columns = new Uint32Array(109)
    .fill(21, 0, 21)
    .fill(21, 44, 65)
    .fill(21, 88);
  const draw = (
    samples = palette.samples,
    scale = { x: 1, y: 1 },
    text = "…",
    h = 21,
  ) =>
    upperPanelTemplate(
      source,
      { ...palette, samples },
      scale,
      { ...layout, text },
      columns,
      { ...box, h },
      196,
    );
  const [run] = draw() ?? [];
  expect(run.angle).toBeGreaterThan(0);
  expect(run.width / run.height).toBeCloseTo(box.w / box.h);
  expect(draw([])).toBeUndefined();
  expect(draw(palette.samples.filter((s) => s.y < 196))).toBeUndefined();
  expect(
    draw(palette.samples.map((s) => ({ ...s, x: width - s.x }))),
  ).toBeUndefined();
  expect(
    draw(palette.samples.map((s) => ({ ...s, x: s.y < 196 ? 180 : s.x }))),
  ).toBeUndefined();
  expect(
    draw(palette.samples.map((s) => ({ ...s, weight: s.y < 196 ? 0.01 : 1 }))),
  ).toBeUndefined();
  expect(
    draw(palette.samples.map((s) => ({ ...s, y: s.y < 196 ? 92 : s.y }))),
  ).toBeUndefined();
  expect(draw(undefined, { x: 1, y: 0.9 })).toBeUndefined();
  expect(draw(undefined, { x: 0.8, y: 1 })).toBeUndefined();
  expect(draw(undefined, undefined, "...!")).toBeUndefined();
  expect(draw(undefined, undefined, "…", 180)).toBeUndefined();
});
