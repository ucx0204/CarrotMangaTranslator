import { measuredSoundRun } from "../src/main/pipeline/ideogramLetteringEcho";
import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import { backgroundSoundInk } from "../src/main/inpainting/backgroundSoundInk";
import {
  backdropSample,
  planSample,
} from "../src/main/pipeline/ideogramLetteringSoundPlan";
import { reviewedImageSample } from "../src/main/pipeline/ideogramLetteringFrame";
import type { CodexPageReading } from "../src/shared/codexTypesettingTypes";
import { brushFibres } from "../src/main/pipeline/ideogramLetteringFibres";
import { echoTracks } from "../src/main/pipeline/ideogramLetteringEchoTracks";
import {
  inkField,
  outlined,
  sampledDots,
  sharedPen,
} from "../src/main/pipeline/ideogramLetteringEchoInk";
import {
  pressureSheet,
  printSheet,
} from "../src/main/pipeline/ideogramLetteringPressureSheet";
import type { LetteringWork } from "../src/main/pipeline/ideogramLetteringTemplate";
import { makePage, makeBlock } from "./unifiedInpaintingUiFixtures";
import { backgroundSoundScene } from "./fixtures/backgroundSoundInk";
import { backgroundLineScene } from "./fixtures/backgroundSoundLines";

function canvas(width: number, height: number) {
  const result = new PNG({ width, height });
  result.data.fill(255);
  return result;
}

function fixture(
  width: number,
  height: number,
  sourceText = "ガアアアッ",
): LetteringWork {
  const block = {
    ...makeBlock(),
    textRole: "sound" as const,
    sourceText,
    translatedText: "쿠우우웅",
    bboxSpace: "pixels" as const,
    bbox: { x: 0, y: 0, w: width, h: height },
    renderBbox: undefined,
  };
  return {
    page: { ...makePage(), blocks: [block], width, height },
    block,
    reviewed: true,
    item: {
      blockId: block.id,
      translatedText: block.translatedText,
      sourceText,
    },
    dimensions: { width, height, target: { width, height } },
    detectBackgroundSound: backgroundSoundInk,
  };
}

function print(plan: NonNullable<ReturnType<typeof measuredSoundRun>>) {
  const ref = plan.style.reference;
  assert(ref && plan.style.shape);
  const page = new PNG({ width: ref.width, height: ref.height });
  const boxes = plan.style.cells.map((c) => ({
    x: Math.round(c.x),
    y: Math.round(c.y),
    w: Math.floor(c.w),
    h: Math.floor(c.h),
  }));
  plan.style.shape(page, boxes);
  return plan.place(page);
}
function crop(scene: ReturnType<typeof backgroundSoundScene>) {
  const { frame: f, raw } = scene,
    source = canvas(f.w, f.h);
  const clean = canvas(f.w, f.h);
  for (let y = 0; y < f.h; y++) {
    const from = 4 * ((f.y + y) * raw.width + f.x);
    raw.data.copy(source.data, y * 4 * f.w, from, from + 4 * f.w);
  }
  scene.paper.forEach((value, i) => clean.data.fill(value, 4 * i, 4 * i + 3));
  return { source, clean };
}

it.each(["occlusion", "speed lines", "mirrored"])(
  "stays behind foreground ink across %s and different Korean word lengths",
  (kind) => {
    const scene =
      kind === "speed lines"
        ? backgroundLineScene()
        : backgroundSoundScene({ dialogue: true, mirror: kind === "mirrored" });
    const { source, clean } = crop(scene);
    const bytes = PNG.sync.write(source),
      paper = PNG.sync.write(clean);
    const work = fixture(source.width, source.height);
    if (kind === "occlusion")
      work.page.blocks.push({
        ...work.block,
        id: "dialogue",
        textRole: "ordinary",
        bbox: { x: 118, y: 100, w: 30, h: 50 },
      });
    const m = backgroundSoundInk(source, work.block.bbox);
    assert(m);
    expect(m.glyphs.length).toBeGreaterThanOrEqual(3);
    const shared = backdropSample(bytes, work);
    assert(shared);
    expect(shared.paper.data.every((v) => v === 255)).toBe(true);
    const text =
      kind === "occlusion"
        ? "고오오오오오오오"
        : kind === "speed lines"
          ? "쿠우우웅"
          : "우우";
    const matched = text === "쿠우우웅";
    const planned = planSample(
      work,
      matched ? shared.source : source,
      text,
      false,
      {
        original: bytes,
        cleanPixels: paper,
        styleClean: shared.paper,
        placement: source,
      },
      false,
    );
    const composition = planned.backdrop;
    assert(composition);
    expect(composition.proof).toBe([...new Set(text)].join(""));
    const projected = print(composition);
    let paint = 0,
      covered = 0,
      leaked = 0;
    for (let i = 0; i < m.open.length; i++) {
      const alpha = projected.data[4 * i + 3];
      if (!alpha) continue;
      if (!m.open[i]) leaked++;
      if (scene.art[i] && alpha > 100) covered++;
      paint++;
    }
    expect(leaked).toBe(0);
    expect(paint).toBeGreaterThan(150);
    expect(covered).toBeLessThan(paint * 0.01);
  },
);

function paired(staggered: boolean, hollow = false) {
  const original = canvas(375, 308),
    clean = canvas(375, 308);
  for (const cx of [47, 316]) {
    const offset = staggered && cx > 200 ? 149 : 8;
    for (let y = 0; y < 138; y++)
      for (let x = -35; x < 36; x++) {
        const u = x + Math.round((y % 68) * 0.12);
        const v = (y % 69) - 34;
        const frame = Math.max(Math.abs(u) * 1.25, Math.abs(v));
        if (hollow ? frame < 23 && Math.abs(u) > 10 : frame > 23) continue;
        if (frame >= 27) continue;
        const shade = Math.abs(u) % 11 <= 1 ? 79 : 11;
        const k = 4 * ((offset + y) * original.width + cx + x);
        original.data.fill(shade, k, k + 3);
      }
  }
  return { original, clean };
}

it.each([true, false])(
  "keeps separated sounds on their own sides of the art, staggered %s",
  (staggered) => {
    const { original, clean } = paired(staggered);
    const field = inkField(original, clean);
    assert(field);
    const points = sampledDots(field, original.width);
    const tracks = echoTracks(
      points,
      4,
      { dx: 0, dy: 0, hollow: false, sharp: 0.34 },
      original,
    );
    assert(tracks);
    expect(tracks.split).toBe(true);
    expect(tracks.poses.map((p) => p.cx > 180)).toEqual(
      staggered ? [false, false, true, true] : [true, true, false, false],
    );
    expect(tracks.vertical).toBe(true);
    expect(outlined(original, field)).toBe(false);
    const fibre = brushFibres(original, field.mask);
    expect(fibre).toBeDefined();
    const plan = measuredSoundRun(
      fixture(375, 308),
      original,
      "퍼 버버벅",
      PNG.sync.write(original),
      PNG.sync.write(clean),
    );
    expect(plan?.proof).toBe("퍼버벅");
    assert(plan);
    const result = print(plan);
    const shades = new Set<number>();
    let center = 0;
    for (let i = 0; i < result.width * result.height; i++) {
      if (result.data[i * 4 + 3] < 150) continue;
      const x = (i % result.width) / result.width;
      if (x > 0.28 && x < 0.72) center++;
      shades.add(result.data[4 * i]);
    }
    expect(center).toBe(0);
    expect(shades.size).toBeGreaterThan(8);
    const protectedWork = fixture(375, 308);
    protectedWork.page.blocks.push({
      ...protectedWork.block,
      id: "other",
      textRole: "ordinary",
      bbox: { x: 27, y: 32, w: 39, h: 36 },
    });
    expect(
      measuredSoundRun(
        protectedWork,
        original,
        "퍼버버벅",
        PNG.sync.write(original),
        PNG.sync.write(clean),
      ),
    ).toBeUndefined();
  },
);

it("lets long hollow echoes share one measured pen and projects repeated syllables in order", () => {
  const { original, clean } = paired(true, true);
  const field = inkField(original, clean);
  assert(field);
  expect(outlined(original, field)).toBe(true);
  const ink = sharedPen(original, clean);
  assert(ink);
  expect(ink.brush.hollow).toBe(true);
  const marks = pressureSheet("아우아앙!", original, ink.brush);
  expect(marks.proof).toBe("아우앙!");
  expect(marks.cells[0]).toBe(marks.cells[2]);
  const poses = marks.cells.map((_, i) => ({
    cx: i * 64 + 30,
    cy: 44,
    w: 51,
    h: 57,
    dx: 0.16,
    dy: -0.23,
  }));
  const mask = new Uint8Array(320 * 88).fill(1);
  mask.fill(0, 320 * 60);
  const sheet = printSheet(
    { width: 320, height: 88 },
    poses,
    marks.cells,
    original,
    mask,
  );
  expect(sheet.data.subarray(320 * 60 * 4).some((v) => v > 0)).toBe(false);
  for (const p of poses)
    expect(sheet.data[4 * (44 * 320 + p.cx) + 3]).toBe(255);
  const work = fixture(375, 308);
  const c = measuredSoundRun(
    work,
    original,
    "우와와아!",
    PNG.sync.write(original),
    PNG.sync.write(clean),
    { paper: clean },
  );
  assert(c);
  expect(c.proof).toBe("우와아!");
  expect(print(c).data.some((v) => v > 0)).toBe(true);
});

it("rejects stale geometry, unsuitable style samples and false sound runs before projection", () => {
  const { original, clean } = paired(true);
  const png = PNG.sync.write(original),
    paper = PNG.sync.write(clean);
  const work = fixture(375, 308, "爆発音");
  const tiny = PNG.sync.write(canvas(32, 32));
  const plain = { ...work, detectBackgroundSound: undefined };
  expect(backdropSample(Buffer.alloc(0), work)).toBeUndefined();
  expect(backdropSample(png, plain)).toBeUndefined();
  expect(backdropSample(tiny, work)).toBeUndefined();
  expect(backdropSample(paper, work)).toBeUndefined();
  const project = (text: string, input = work) =>
    measuredSoundRun(input, original, text, png, paper);
  for (const word of [
    "글자",
    "앗",
    "다시\n다시",
    "하하!!",
    "ウウ",
    "이름?",
    "가".repeat(17),
  ])
    expect(project(word)).toBeUndefined();
  for (const w of [17, 378, 12600])
    expect(project("쿵쿵쿵", fixture(w, 308))).toBeUndefined();
  expect(measuredSoundRun(plain, original, "쿵쿵", png)).toBeUndefined();
  expect(measuredSoundRun(plain, original, "쿵쿵", png, paper)).toBeUndefined();
  expect(project("쿵".repeat(11), plain)).toBeUndefined();
  expect(
    measuredSoundRun(work, original, "쿵쿵쿵", png, paper, {}),
  ).toBeUndefined();
  expect(measuredSoundRun(work, original, "쿵쿵쿵", png, tiny)).toBeUndefined();
  const colour = canvas(66, 66);
  for (let i = 0; i < colour.data.length; i += 4) colour.data[i + 1] = 52;
  expect(inkField(colour, canvas(66, 66))).toBeUndefined();
  expect(inkField(clean, clean)).toBeUndefined();
});
it("ties a shifted brush sample to the current reviewed words and both approved rectangles", () => {
  const work = fixture(320, 490);
  const bbox = { x: 130, y: 73, w: 274, h: 390 };
  const b = {
    ...work.block,
    bbox,
    bboxSpace: "normalized_1000" as const,
    autoFitText: true,
    renderBbox: { ...bbox, x: 132 },
    renderBboxSpace: "normalized_1000" as const,
  };
  const reading: CodexPageReading = {
    summary: "",
    regions: [
      {
        id: b.id,
        sourceText: b.sourceText,
        translatedText: b.translatedText,
        sourceBbox: b.bbox,
        renderBbox: b.renderBbox,
        reason: "",
        action: "image",
        direction: "horizontal",
        background: "artwork",
        role: "sound",
        translationLocked: true,
      },
    ],
  };
  expect(reviewedImageSample(b, reading)).toBe(true);
  const region = reading.regions[0];
  // No destination transform was saved. Only the source rectangle can
  // represent the same reviewed placement.
  const original = { ...b, renderBbox: undefined };
  expect(reviewedImageSample(original, reading)).toBe(false);
  expect(
    reviewedImageSample(original, {
      ...reading,
      regions: [{ ...region, renderBbox: bbox }],
    }),
  ).toBe(true);
  for (const replacement of [
    { id: "missing" },
    { translatedText: "쿵" },
    { sourceText: "别" },
    { sourceBbox: { ...bbox, w: bbox.w + 0.0001 } },
    { renderBbox: bbox },
  ]) {
    expect(
      reviewedImageSample(b, {
        ...reading,
        regions: [{ ...region, ...replacement }],
      }),
    ).toBe(false);
  }
  expect(
    reviewedImageSample(b, {
      ...reading,
      regions: [{ ...region, action: "text" }],
    }),
  ).toBe(false);
  expect(
    reviewedImageSample(b, { ...reading, regions: [region, region] }),
  ).toBe(false);
  expect(reviewedImageSample({ ...b, autoFitText: false }, reading)).toBe(
    false,
  );
  expect(reviewedImageSample({ ...b, rotationDeg: 1 }, reading)).toBe(false);
  const scaled = { ...bbox, w: bbox.w * 1.1 };
  expect(
    reviewedImageSample(
      { ...b, renderBbox: scaled },
      { ...reading, regions: [{ ...region, renderBbox: scaled }] },
    ),
  ).toBe(false);
});
