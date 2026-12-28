import * as contours from "../src/main/pipeline/ideogramLetteringFlourish";
import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";
import { letteringEnclosures } from "../src/main/pipeline/ideogramLetteringFlourish";
import { letteringLayout } from "../src/main/pipeline/ideogramLetteringGuide";
import { composeHangul } from "../src/main/pipeline/ideogramLetteringHangul";
import { layoutLettering } from "../src/main/pipeline/ideogramLetteringLayout";
import {
  prepareLetteringPaint,
  finishLetteringLayer,
} from "../src/main/pipeline/ideogramLetteringPaint";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import { setTitleWeight } from "../src/main/pipeline/ideogramLetteringTitlePen";
import { measureWear } from "../src/main/pipeline/ideogramLetteringWear";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

const w = 768,
  h = 304;
const layout = {
  text: "하늘 바람",
  vertical: false,
  title: true,
  brush: { auto: true },
};

function shade(
  x: number,
  y: number,
  k: number,
  u: number,
  angle: number,
  split: boolean,
) {
  const t = y - 151 + (k % 2 ? 1 : -1) * (u - 96) * (split ? 0.74 : angle);
  const crack = split
    ? Math.abs(Math.abs(t) - 90) < 1.12 && u > 31 + k * 4 && u < 170
    : Math.abs(Math.abs(t) - 16) < 1.08 && u > 25 && u < 145;
  return crack ? 40 + (((x * 71 + y * 37) % 128) % 95) : 0;
}
function inkAt(x: number, s: number, d: number, split: boolean) {
  return d > 0
    ? d < 17
      ? [82 + d * 4, 18 + d * 5, 34 + d * 5]
      : [35 + s, 44 + s, 65 + s]
    : split && x > w / 2
      ? [235, 82, 18]
      : [250, 250, 248];
}
// Beveled white frames on mottled paper. The cracks change direction
// in alternate frames. The split variant has two different ink fields.
function scene(split = false, marks = true, angle = 0.85) {
  const source = new PNG({ width: w, height: h });
  const template = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = x + y * w,
        s = (x * 53 + y * 79) % 117,
        k = Math.floor(x / 192),
        u = x % 192;
      const a = Math.abs(u - 95),
        b = Math.abs(y - 151);
      const d = split
        ? Math.max(
            a - 65 - Math.max(0, b - 74) * 0.47,
            b - 117 - Math.max(0, a - 24) * 0.34,
            Math.min(31 - a, 78 - b),
            a + b - 193,
          )
        : Math.max(
            a - 60 - Math.max(0, b - 38) * 0.4,
            b - 116 - Math.max(0, a - 44) * 0.43,
            Math.min(26 - a, 73 - b),
            a + b - 184,
            Math.abs(x - 384) - 328,
          );
      const loss = marks ? shade(x, y, k, u, angle, split) : 0;
      const color = inkAt(x, s, d, split);
      for (let j = 0; j < 3; j++)
        source.data[4 * i + j] = Math.max(0, color[j] - (d <= 0 ? loss : 0));
      source.data[4 * i + 3] = 255;
    }
  for (let y = 93; y < 214; y++)
    for (let x = 78; x < 690; x++) {
      const a = (x - 78) % 153;
      if (a < 9 || (a < 124 && (y < 102 || y > 203)))
        template.data[4 * (y * w + x) + 3] = 255;
    }
  const palette = measureLetteringPalette(source);
  if (!palette) throw Error("missing palette");
  const plan = layoutLettering(source, template, palette, layout);
  const preview = prepareLetteringPaint(source, template, layout);
  if (!plan || !preview) throw Error("missing title");
  return { source, template, palette, plan, preview };
}

it("rebuilds thin automatic titles with intact letter parts and counters", () => {
  const { preview, plan } = scene();
  expect(preview.paint.wear?.scratches.length).toBeGreaterThanOrEqual(6);
  expect(preview.stats.coverage).toBeGreaterThan(plan.coverage * 2);
  expect(preview.stats.invert).toBe(true);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++)
    mask[i] = 255 - preview.guide.data[4 * i];
  const letters = composeHangul(layout.text.replaceAll(" ", ""), 16);
  for (const ink of [true, false]) {
    const expected = letters.reduce(
      (n, c) => n + (ink ? c.components : c.holes),
      0,
    );
    const actual = letteringEnclosures(
      mask,
      new Uint8Array(mask.length),
      w,
      new Uint32Array(mask.length),
      ink,
    );
    expect(actual.count).toBe(expected);
  }
});

it("keeps approved ink, face, geometry and direction authoritative", () => {
  const page = makePage();
  const block = {
    ...makeBlock(),
    textRole: "sound" as const,
    translatedText: layout.text,
    outlineWidthPx: 0,
    textColor: "#FAFAF8",
    bold: true,
  };
  const manual = letteringLayout(page, block, block, layout.text);
  if (!manual) throw Error("missing manual layout");
  expect(manual).toMatchObject({ title: false, sampledInk: 0xfafaf8 });
  expect(manual.brush).toBeUndefined();
  for (const override of [
    { italic: true },
    { fontFamily: "custom" },
    { textAlign: "left" as const },
    { textBackgroundEnabled: true },
    { bubbleLayoutPaddingRatio: 0.15 },
    { layoutIntentSuppressed: true as const },
    { outlineWidthPx: 2 },
    { textRole: undefined },
  ]) {
    const b = { ...block, ...override };
    expect(
      letteringLayout(page, b, b, layout.text)?.sampledInk,
    ).toBeUndefined();
  }
  const {
    source,
    template,
    palette,
    preview: { paint },
  } = scene();
  const fixed = prepareLetteringPaint(source, template, manual);
  if (!fixed) throw Error("missing manual paint");
  expect(fixed.paint.wear).toBeDefined();
  expect(fixed.stats.coverage).toBeLessThan(0.2);
  const other = prepareLetteringPaint(source, template, {
    ...manual,
    sampledInk: 0xff00,
  });
  if (!other) throw Error("missing color variant");
  expect(other.paint.wear).toBeUndefined();
  expect(other.guide.data.equals(fixed.guide.data)).toBe(true);
  expect(other.layer.data.equals(fixed.layer.data)).toBe(false);
  for (const variant of [
    { title: false },
    { vertical: true },
    { text: "쿵!" },
    { text: "고요" },
    { text: "널  봐도" },
    { balloon: { left: 1, bottom: 2 } },
  ]) {
    expect(
      measureWear(source, palette, { ...layout, ...variant }, paint),
    ).toBeUndefined();
  }
});

it("limits deterministic wear on each ink to the model's fully opaque interior", () => {
  const {
    preview: { paint },
  } = scene(true);
  expect(paint.wear?.shades).toHaveLength(2);
  expect(paint.wear?.scratches).toHaveLength(0);
  const model = new PNG({ width: w, height: h });
  for (let y = 60; y < 230; y++)
    for (let x = 105; x < 630; x++) {
      const k = 4 * (y * w + x);
      if (Math.abs(x - 390) < 30) continue;
      const a = x % 77 === 0 ? 150 : 255;
      model.data.set(x > w / 2 ? [235, 82, 18, a] : [250, 250, 248, a], k);
    }
  const plain = finishLetteringLayer(model, { ...paint, wear: undefined });
  const worn = finishLetteringLayer(model, paint);
  expect(worn.data.equals(finishLetteringLayer(model, paint).data)).toBe(true);
  const changes = [0, 0];
  for (let i = 0; i < worn.width * worn.height; i++) {
    const at = i * 4;
    const x = (i % worn.width) + paint.frame.x,
      y = Math.floor(i / worn.width) + paint.frame.y;
    const j = 4 * (y * w + x) + 3;
    if (plain.data.readUInt32LE(at) === worn.data.readUInt32LE(at)) continue;
    changes[Number(x > w / 2)]++;
    expect(worn.data[at + 3]).toBe(plain.data[at + 3]);
    expect(model.data[j]).toBe(255);
    expect(
      Math.min(
        model.data[j - 4],
        model.data[j + 4],
        model.data[j - 4 * w],
        model.data[j + 4 * w],
      ),
    ).toBeGreaterThanOrEqual(224);
  }
  expect(Math.min(...changes)).toBeGreaterThan(30);
});

it("rejects clean and uncorroborated surfaces before changing the guide", () => {
  const clean = scene(false, false);
  expect(clean.preview.paint.wear).toBeUndefined();
  const {
    source,
    palette,
    preview: { paint },
  } = scene();
  for (const update of [
    { noise: 0 },
    { narrow: true },
    { inks: palette.inks.map((g) => ({ ...g, hue: 1 })) },
    { inks: palette.inks.map((g) => ({ ...g, purity: 0.2 })) },
    { inks: [...palette.inks, ...palette.inks] },
    { frame: { ...palette.frame, w: 90 } },
  ]) {
    expect(
      measureWear(source, { ...palette, ...update }, layout, paint),
    ).toBeUndefined();
  }
  for (const effects of [{ soft: false }, { white: true }]) {
    expect(
      measureWear(source, palette, layout, {
        ...paint,
        effects: { ...paint.effects, ...effects },
      }),
    ).toBeUndefined();
  }
  expect(
    measureWear(scene(false, true, 0).source, palette, layout, paint),
  ).toBeUndefined();
});

it("retains the original mask for cramped or under-supported pen shapes", () => {
  const {
    source,
    palette,
    plan,
    preview: { paint },
  } = scene();
  const old = plan.placed.slice();
  if (!paint.wear) throw Error("missing wear");
  const fill = paint.wear.shades[0].fill;
  for (const change of [
    { title: false },
    { brush: undefined },
    { brush: { auto: false } },
    { text: "한글한글한글한글" },
  ]) {
    expect(
      setTitleWeight(source, palette, { ...layout, ...change }, plan, fill),
    ).toBeUndefined();
  }
  for (const change of [{ x: 0 }, { y: 0 }, { w: w }, { h: h }, { h: 60 }]) {
    expect(
      setTitleWeight(
        source,
        palette,
        layout,
        { ...plan, area: { ...plan.area, ...change } },
        fill,
      ),
    ).toBeUndefined();
  }
  expect(setTitleWeight(source, palette, layout, plan, 0.28)).toBeUndefined();
  expect(
    setTitleWeight(source, palette, layout, { ...plan, coverage: 0.8 }, fill),
  ).toBeUndefined();
  expect(
    setTitleWeight(source, { ...palette, samples: [] }, layout, plan, fill),
  ).toBeUndefined();
  expect(
    setTitleWeight(
      source,
      palette,
      { ...layout, text: "고요 여운" },
      plan,
      0.91,
    ),
  ).toBeUndefined();
  expect(plan.placed.every((v, i) => v === old[i])).toBe(true);
});

function markedPaper(mode: "dense" | "local" | "single" | "crossed") {
  const img = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = x + y * w,
        dx = (x % 64) - 32,
        dy = (y % 64) - 32;
      const t = 1.49 * dx + (mode === "single" || x % 128 < 64 ? dy : -dy);
      const cut =
        mode === "dense"
          ? Math.abs(dx + dy) % 12 < 2
          : mode === "local"
            ? x < 90 && y < 208 && y % 17 < 2
            : Math.abs(t) <= 1.2 && Math.abs(dy) < 23 && (x < 256 || y < 128);
      const v = (x * 31 + y * 71) % 79;
      img.data.set(
        cut ? [51 + v, 95 + v, 104, 255] : [250, 250, 248, 255],
        4 * i,
      );
    }
  return img;
}

it("bounds steep scratch tracks and rejects dense, local and one-way patterns", () => {
  const {
    palette,
    preview: { paint },
    template,
  } = scene();
  for (const mode of ["dense", "local", "single"] as const) {
    expect(
      measureWear(markedPaper(mode), palette, layout, paint),
    ).toBeUndefined();
  }
  const wear = measureWear(markedPaper("crossed"), palette, layout, paint);
  expect(wear?.scratches).toHaveLength(20);
  const worn = finishLetteringLayer(template, { ...paint, wear });
  const plain = finishLetteringLayer(template, { ...paint, wear: undefined });
  expect(worn.data.equals(plain.data)).toBe(false);
});

it("rejects a fused cluster or a failed whole-title contour check without committing partial strokes", () => {
  const {
    source,
    palette,
    plan,
    preview: { paint },
  } = scene();
  if (!paint.wear) throw Error("missing wear");
  const fill = paint.wear.shades[0].fill;
  const original = plan.placed;
  expect(
    setTitleWeight(
      source,
      palette,
      { ...layout, text: "읽기 쓰기" },
      plan,
      fill,
    ),
  ).toBeUndefined();
  const count = vi
    .spyOn(contours, "letteringEnclosures")
    .mockReturnValueOnce({ count: 0, min: 0 });
  try {
    expect(setTitleWeight(source, palette, layout, plan, fill)).toBeUndefined();
    expect(count).toHaveBeenCalledOnce();
  } finally {
    count.mockRestore();
  }
  expect(plan.placed).toBe(original);
});
