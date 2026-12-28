import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";
import { letteringLayout } from "../src/main/pipeline/ideogramLetteringGuide";
import { movedTitleSource } from "../src/main/pipeline/ideogramLetteringFrame";

vi.mock("electron", () => ({ app: { isPackaged: false }, nativeImage: {} }));

import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";
import {
  prepareLetteringPaint,
  finishLetteringLayer,
} from "../src/main/pipeline/ideogramLetteringPaint";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import {
  measuredTitleCurl,
  titleColumn,
  titleTips,
  clearTitleTips,
} from "../src/main/pipeline/ideogramLetteringTitleColumn";
import {
  measureTitleShadow,
  printTitleShadow,
} from "../src/main/pipeline/ideogramLetteringTitleShadow";
import {
  flourishTitle,
  letteringEnclosures,
} from "../src/main/pipeline/ideogramLetteringFlourish";
import { alpha, bounds } from "../src/main/pipeline/ideogramLetteringPixels";
const w = 384,
  h = 544;
function scene(shadow = true, arc = true, mirror?: boolean) {
  const img = new PNG({ width: w, height: h }),
    template = new PNG({ width: w, height: h });
  img.data.fill(255);
  for (let x = 0; x < w; x++)
    for (let y = 0; y < h; y++)
      if (Math.min(x, y, w - x - 1, h - y - 1) < 16 && (x + 2 * y) % 5 < 2)
        img.data.writeUInt32BE(0x333333ff, (y * w + x) * 4);
  const first = 0xe45514,
    second = 0x158c5d;
  function bar(
    x: number,
    y: number,
    width: number,
    height: number,
    color: number,
    dst = img,
  ) {
    for (let i = y; i < y + height; i++)
      for (let j = x; j < x + width; j++)
        dst.data.writeUInt32BE(color * 256 + 255, (i * w + j) * 4);
  }
  for (let k = 0; k < 2; k++) {
    const y = 34 + 260 * k,
      ink = k ? second : first;
    for (let n = 0; n < (shadow ? 2 : 1); n++) {
      const back = shadow && n === 0;
      for (const x of [112, 198, 284]) {
        if (back) bar(mirror ? x - 21 : x + 38, y, 6, 210, 0x39a2dc);
        else bar(x, y, 23, 210, ink);
      }
      for (const t of [10, 88, 170]) bar(112, y + t, 194, 20, ink);
    }
  }
  if (arc)
    for (let j = -38; j <= 38; j++)
      bar(
        37 + Math.round((j * j) / 80),
        439 + j,
        3 + Math.floor((j + 38) / 10),
        1,
        second,
      );
  for (const x of [40, 205]) {
    for (const y of [202, 258, 318]) bar(x, y, 140, 14, 0, template);
    bar(x + 60, 202, 14, 128, 0, template);
  }
  return { img, template };
}
const style = {
  text: "가나",
  title: true,
  vertical: false,
  brush: { auto: true },
};
const frame = { x: 0, y: 0, w, h };
const boxes = [
  { x: 40, y: 202, w: 140, h: 130 },
  { x: 205, y: 202, w: 140, h: 130 },
];
it("follows separate colored runs only for an automatic pair with open space", () => {
  const { img, template } = scene(),
    p = required(measureLetteringPalette(img, false));
  const old = required(
    prepareLetteringPaint(img, template, { ...style, title: false }),
  );
  const next = required(prepareLetteringPaint(img, template, style));
  expect(old.paint.brush).toBeUndefined();
  expect(next.paint.brush?.vertical).toBe(true);
  expect(next.stats.area.h).toBeGreaterThan(next.stats.area.w * 1.5);
  expect(next.paint.shadow?.dx).toBe(4);
  expect(next.paint.shadow?.color.map(Math.round)).toEqual([57, 162, 220]);
  expect(next.paint.shadow?.curl?.x).toBeCloseTo(37 / w);
  const rect = bounds(alpha(next.layer), w, h, 0);
  expect(rect.y).toBeGreaterThan(h * 0.04);
  expect(rect.y + rect.h).toBeLessThan(h * 0.96);
  const placed = required(titleColumn(p, style, boxes));
  expect(placed[0].y + placed[0].ey).toBeLessThan(placed[1].y - placed[1].ey);
  for (const layout of [
    { title: false },
    { vertical: true },
    { balloon: { left: 120, bottom: 200 } },
  ])
    expect(titleColumn(p, { ...style, ...layout }, boxes)).toBeUndefined();
  expect(titleColumn(p, style, boxes.slice(1))).toBeUndefined();
  for (const changed of [
    { interior: true },
    { narrow: true },
    { inks: p.inks.slice(1) },
    { frame: { ...frame, h: w } },
    { frame: { ...frame, h: w * 3 } },
    { frame: { ...frame, w: 90, h: 145 } },
    { inks: p.inks.map((g) => ({ ...g, hue: -2 })) },
    { inks: p.inks.map((g) => ({ ...g, color: p.inks[0].color })) },
    { samples: p.samples.map((t) => ({ ...t, y: 200 })) },
    { samples: p.samples.map((t) => ({ ...t, y: t.y * 0.4 })) },
    {
      inks: p.inks.map((g, k) => ({
        ...g,
        samples: g.samples.map((t) => ({ ...t, x: t.x + k * 110 })),
      })),
    },
    {
      inks: p.inks.map((g) => ({
        ...g,
        samples: g.samples.map((t) => ({ ...t, y: t.y * 0.1 })),
      })),
    },
    { samples: p.samples.map((t) => ({ ...t, y: 220 + t.y * 0.06 })) },
  ])
    expect(titleColumn({ ...p, ...changed }, style, boxes)).toBeUndefined();
});
it("infers the accent from both inks and rejects isolated colors, noise and only one side of a glyph", () => {
  const { img } = scene(),
    p = required(measureLetteringPalette(img, false));
  const horizontal = p.samples.filter((s) => s.step === 1),
    half = horizontal.filter((s) => s.y < h / 2);
  expect(measureTitleShadow(img, { ...p, samples: half }, 1)).toBeUndefined();
  expect(measureTitleShadow(img, p, 0.1)).toBeUndefined();
  const plain = scene(false, false);
  expect(measureTitleShadow(plain.img, p, 1)).toBeUndefined();
  expect(measuredTitleCurl(plain.img, p)).toBeUndefined();
  const mirrored = scene(true, false, true);
  const m = required(
    measureTitleShadow(
      mirrored.img,
      required(measureLetteringPalette(mirrored.img, false)),
      1,
    ),
  );
  expect(m.dx).toBeLessThan(0);
  expect(m.curl).toBeUndefined();
  const surface = new PNG({ width: w, height: h });
  printTitleShadow(surface, w, frame, { ...m, dy: -4 }, new Uint16Array(w * h));
  expect(surface.data[3]).toBe(0);
  expect(surface.data[4 * (w * 40 + 30) + 3]).toBe(255);
  const silhouette = new PNG({ width: w, height: h });
  for (let y = 80; y < 130; y++)
    for (let x = 120; x < 280; x++)
      silhouette.data.writeUInt32BE(0x96241bff, 4 * (y * w + x));
  const fresh = required(prepareLetteringPaint(img, scene().template, style));
  const finished = finishLetteringLayer(silhouette, fresh.paint);
  expect(bounds(alpha(finished), w, h).y).toBeLessThan(80);
  expect(bounds(alpha(finished), w, h).h).toBeLessThan(100);
});
it("keeps the original topology and refuses to join a changed model stroke", () => {
  const { img } = scene(),
    p = required(measureLetteringPalette(img, false));
  const arc = required(measuredTitleCurl(img, p));
  const buf = new Uint16Array(w * h),
    px = new Uint8Array(4 * w * h);
  function stroke(
    mask: Uint8Array,
    x: number,
    y: number,
    width: number,
    height: number,
  ) {
    for (let j = y; j < y + height; j++)
      mask.fill(255, j * w + x, j * w + x + width);
  }
  const input = new Uint8Array(w * h);
  stroke(input, 103, 393, 200, 14);
  const apply = (m: Uint8Array) => flourishTitle(m, w, frame, arc, buf, px);
  const out = input.slice();
  apply(out);
  expect(bounds(out, w, h).x).toBeLessThan(65);
  const test = (m: Uint8Array, ink: boolean) =>
    letteringEnclosures(
      m,
      new Uint8Array(m.length),
      w,
      new Uint32Array(m.length),
      ink,
    ).count;
  for (const ink of [true, false])
    expect(test(out, ink)).toEqual(test(input, ink));
  expect(input.every((t, i) => t === 0 || out[i] === 255)).toBe(true);
  const blocked = input.slice();
  stroke(blocked, 33, 375, 48, 100);
  for (const x of [new Uint8Array(w * h), out, blocked]) {
    const before = x.slice();
    apply(x);
    expect(x.every((t, i) => t === before[i])).toBe(true);
  }
  const untouched = input.slice();
  flourishTitle(untouched, w, frame, { ...arc, size: 0.02 }, buf, px);
  flourishTitle(untouched, w, frame, arc, buf, px.subarray(4));
  expect(untouched.every((t, i) => t === input[i])).toBe(true);
});

function required<T>(value: T | undefined): T {
  if (!value) throw new Error("Missing synthetic title evidence");
  return value;
}

it("requires the exact approved source if the renderer has not materialized a second frame", () => {
  const page = makePage();
  const block = makeBlock();
  const bbox = { x: 47.6, y: 50.8, w: 240.5, h: 380.95 };
  Object.assign(block, {
    textRole: "sound",
    textColor: "#111111",
    bboxSpace: "normalized_1000",
    bbox: { ...bbox },
    autoFitText: true,
    fontSizeIntent: "manual",
    translatedText: style.text,
  });
  page.blocks = [block];
  const allowed = () => letteringLayout(page, block, block, style.text)?.title;
  expect(movedTitleSource(page, block)).toBe(false);
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [{ id: "tip", bbox, detectorConfidence: 0.97 }],
    regionOverrides: [],
    manualRegions: [],
    resolvedRegions: [
      { regionId: "tip", blockId: block.id, resolvedAt: "now" },
    ],
  };
  expect(allowed()).toBe(true);
  for (const key of ["x", "y", "w", "h"] as const) {
    block.bbox = { ...bbox, [key]: bbox[key] + 0.001 };
    expect(allowed()).toBe(false);
    const bold = { ...block, bold: true, fontWeight: 700 };
    expect(letteringLayout(page, block, bold, style.text)?.title).toBe(false);
  }
  block.bbox = { ...bbox };
  block.bboxSpace = "pixels";
  expect(allowed()).toBe(false);
  block.bboxSpace = "normalized_1000";
  page.soundEffectReview.resolvedRegions = [];
  expect(allowed()).toBe(false);
});

it("distinguishes a tapered arc from a straight stem, a uniform arc or two unrelated lines", () => {
  const p = required(measureLetteringPalette(scene().img, false));
  const sample = (mode: string) => {
    const img = scene(false, false).img;
    const ink = 0x158c5dff;
    function bar(y: number, x: number, n: number) {
      for (let i = 0; i < n; i++)
        img.data.writeUInt32BE(ink, (y * w + x + i) * 4);
    }
    bar(351, 45, 20);
    bar(353, 23, 4);
    bar(354, 50, 4);
    for (let j = -38; j <= 38; j++) {
      const ratio = mode === "straight" ? 0 : (j * j) / 80;
      const offset = mode === "wavy" ? Math.sin(j / 8) * 6 : 0;
      const width = mode === "uniform" ? 5 : 3 + Math.floor((j + 38) / 10);
      bar(439 + j, 37 + Math.round(ratio + offset), width);
    }
    bar(483, 32, 3);
    return measuredTitleCurl(img, p);
  };
  expect(sample("matched")).toBeDefined();
  for (const mode of ["straight", "uniform", "wavy"])
    expect(sample(mode)).toBeUndefined();
  expect(
    measuredTitleCurl(scene().img, {
      ...p,
      inks: p.inks.map((i) => ({ ...i, width: 7 })),
    }),
  ).toBeUndefined();
  const few = p.samples.map((s, i) => ({
    ...s,
    x: i % 2 ? 80 : 285,
    y: s.y < h / 2 ? 235 : 300,
  }));
  expect(titleColumn({ ...p, samples: few }, style, boxes)).toBeUndefined();
});

it("rejects a second band when the side, spacing or nearest body is not supported", () => {
  const { img } = scene();
  const p = required(measureLetteringPalette(img, false));
  const right = p.samples.filter((s) => s.step === 1 && s.x > 278 && s.x < 302);
  const left = right.map((s) => ({ ...s, x: s.x + 60 }));
  const edge = left.map((s) => ({ ...s, x: w - 1 }));
  expect(
    measureTitleShadow(img, { ...p, samples: [...right, ...left, ...edge] }, 1),
  ).toBeUndefined();
  const changing = right.map((s) => ({
    ...s,
    x: s.x + (s.y > h / 2 ? -8 : 6),
  }));
  expect(
    measureTitleShadow(img, { ...p, samples: changing }, 1),
  ).toBeUndefined();
  const blank = scene().img;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x);
      if (blank.data.readUInt32BE(i) !== 0x39a2dcff)
        blank.data.writeUInt32BE(0xffffffff, i);
    }
  expect(measureTitleShadow(blank, p, 1)).toBeUndefined();
});
it("keeps a plain two-color title free of unobserved decoration and rejects an empty template", () => {
  const { img, template } = scene(false, false);
  const placed = required(prepareLetteringPaint(img, template, style));
  expect(placed.paint.brush?.vertical).toBe(true);
  expect(placed.paint.shadow).toBeUndefined();
  for (let i = 3; i < template.data.length; i += 4)
    if (template.data[i]) template.data[i] = 100;
  expect(prepareLetteringPaint(img, template, style)).toBeUndefined();
  template.data.fill(0);
  expect(() => prepareLetteringPaint(img, template, style)).toThrow(
    "Empty lettering",
  );
});

function ornament(
  img: PNG,
  base: number,
  sign: number,
  radius: number,
  x = w / 2,
  color = 0x8627f8ff,
) {
  for (let i = 0; i < radius && base + i * sign < h; i++)
    for (let j = -radius + i; j < radius - i; j++)
      img.data.writeUInt32BE(color, 4 * ((base + i * sign) * w + x + j));
}

it("measures only aligned opposite tips in a separate color and keeps the template unchanged", () => {
  const { img, template } = scene(),
    p = required(measureLetteringPalette(img, false));
  const shape = (screen = img) => titleTips(screen, p, style);
  ornament(img, 0, 1, 20);
  expect(shape()).toBeUndefined();
  ornament(img, h - 1, -1, 23);
  const measured = required(shape());
  expect(measured.top).toEqual({ center: 0.5, depth: 20 / h });
  expect(measured.bottom).toEqual({ center: 0.5, depth: 23 / h });
  const unchanged = Buffer.from(template.data);
  const result = required(prepareLetteringPaint(img, template, style));
  expect(template.data.equals(unchanged)).toBe(true);
  expect(result.paint.tips).toEqual(measured);
  expect(titleTips(img, p, { ...style, title: false })).toBeUndefined();
  expect(titleTips(img, p, { ...style, vertical: true })).toBeUndefined();
  for (const [r, x, color] of [
    [20, w / 2 + 8, 0x8627f8ff],
    [20, w / 2, 0x111111ff],
    [20, w / 2, 0xe45514ff],
    [6, w / 2, 0x8627f8ff],
    [42, w / 2, 0x8627f8ff],
  ]) {
    const blank = new PNG({ width: w, height: h });
    ornament(blank, 0, 1, r);
    ornament(blank, h - 1, -1, r, x, color);
    expect(shape(blank)).toBeUndefined();
  }
  const mixed = new PNG({ width: w, height: h });
  for (const x of [125, 215]) {
    const tone = x < 180 ? 0xff14dcff : 0x41def5ff;
    ornament(mixed, 0, 1, 16, x, tone);
    ornament(mixed, h - 1, -1, 16, x, tone);
  }
  expect(shape(mixed)).toBeUndefined();
  const flat = new PNG({ width: w, height: h });
  ornament(flat, h - 1, -1, 20);
  for (let i = 0; i < 20; i++)
    for (let j = -20; j < 20; j++)
      flat.data.writeUInt32BE(0x8627f8ff, 4 * (i * w + w / 2 + j));
  expect(shape(flat)).toBeUndefined();

  const extended = new PNG({ width: w, height: h });
  ornament(extended, 0, 1, 20);
  ornament(extended, h - 8, -1, 35);
  ornament(extended, h - 8, 1, 35);
  expect(shape(extended)).toBeUndefined();
  extended.data.fill(0, (h - 50) * w * 4);
  ornament(extended, h - 7, -1, 36);
  ornament(extended, h - 7, 1, 36);
  expect(required(shape(extended)).bottom.depth).toBe(42 / h);
  ornament(extended, h - 1, -1, 4, w / 2, 0xe45514ff);
  ornament(extended, 0, 1, 4, w / 2, 0xe45514ff);
  expect(required(shape(extended)).bottom.depth).toBe(42 / h);
  const lost = new PNG({ width: w, height: h });
  ornament(lost, 0, 1, 20);

  ornament(lost, h - 1, -1, 20);
  for (let y = h - 8; y < h - 1; y++)
    lost.data.fill(0, y * w * 4, (y + 1) * w * 4);
  expect(shape(lost)).toBeUndefined();
});

it("moves only entire rows of painted lettering and refuses unsafe moves", () => {
  const tips = {
    top: { center: 0.5, depth: 20 / h },
    bottom: { center: 0.5, depth: 23 / h },
    aspect: w / h,
  };
  function layer(ys: number[]) {
    const img = new PNG({ width: w, height: h });
    for (const y of ys) img.data.writeUInt32BE(0x17204470, 4 * (y * w + w / 2));
    return img;
  }
  for (const [input, expected] of [
    [
      [18, 110],
      [25, 117],
    ],
    [
      [100, h - 23],
      [94, h - 29],
    ],
    [
      [100, 200],
      [100, 200],
    ],
    [
      [0, 200],
      [0, 200],
    ],
    [
      [200, h - 1],
      [200, h - 1],
    ],
    [
      [15, h - 15],
      [15, h - 15],
    ],
  ]) {
    const img = layer(input);
    clearTitleTips(img, tips);
    expect(img.data.equals(layer(expected).data)).toBe(true);
  }
});
