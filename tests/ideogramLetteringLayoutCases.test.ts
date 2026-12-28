import { measureLetteringEffects } from "../src/main/pipeline/ideogramLetteringEffects";
import { finishLetteringLayer } from "../src/main/pipeline/ideogramLetteringPaint";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import {
  compactStrokes,
  uprightSound,
} from "../src/main/pipeline/ideogramLetteringBrushSpacing";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";
import { columnSpan } from "../src/main/pipeline/ideogramLetteringEdges";
import {
  accentRows,
  confirmedAccent,
} from "../src/main/pipeline/ideogramLetteringAccent";
import { letteringColors } from "../src/main/pipeline/ideogramLetteringColors";
import {
  createIdeogramLetteringGuide,
  columnSpecimen,
} from "../src/main/pipeline/ideogramLetteringGuide";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import { alpha } from "../src/main/pipeline/ideogramLetteringPixels";
import {
  requestedColumn,
  visitLetteringCounters,
} from "../src/main/pipeline/ideogramLetteringStroke";

// A closed stroke lets a test measure the space inside a glyph independently
// of any shadow or halo applied outside its edges.
function ring(
  image: PNG,
  x: number,
  y: number,
  w: number,
  h: number,
  stroke: number,
  rgb: number,
) {
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++)
      if (Math.min(i, w - 1 - i, j, h - 1 - j) < stroke)
        image.data.writeUInt32BE(
          rgb * 256 + 255,
          4 * ((y + j) * image.width + x + i),
        );
}

function counters(layer: PNG) {
  const marked = alpha(layer).map((a) => Number(a >= 128));
  const holes: { x: number; size: number }[] = [];
  visitLetteringCounters(marked, layer.width, (pixels, size) => {
    holes.push({ x: pixels[0] % layer.width, size });
  });
  return holes.sort((a, b) => a.x - b.x).map((hole) => hole.size);
}

it("resizes the smaller opening of a two-ink title only across a clear syllable gap", () => {
  const source = new PNG({ width: 540, height: 136 });
  source.data.fill(Buffer.from([252, 248, 237, 255]));
  for (let i = 0; i < 6; i++) {
    const h = i < 3 ? 64 : 106;
    ring(
      source,
      10 + i * 88,
      (136 - h) / 2,
      74,
      h,
      8,
      i % 2 ? 0x923050 : 0x194897,
    );
  }
  function title(gap: number, follow: boolean) {
    const template = new PNG({ width: 540, height: 136 });
    for (let i = 0; i < 6; i++)
      ring(template, 10 + i * 88, 28, 88 - gap, 80, 9, 0);
    const original = Buffer.from(template.data);
    const guide = createIdeogramLetteringGuide(source, template, follow, {
      text: "내일은맑은날",
      vertical: false,
    });
    expect(template.data.equals(original)).toBe(true);
    expect(!!guide.paint).toBe(follow);
    const areas = counters(guide.layer);
    expect(areas).toHaveLength(6);
    return areas;
  }
  const split = title(14, true);
  expect(Math.max(...split.slice(0, 3))).toBeLessThan(
    0.6 * Math.min(...split.slice(3)),
  );
  // A single transparent column can also occur within a Hangul syllable.
  for (const uniform of [title(1, true), title(14, false)])
    expect(Math.min(...uniform)).toBeGreaterThan(0.9 * Math.max(...uniform));
});

function screenedPaper(width: number, height: number) {
  const source = new PNG({ width, height });
  source.data.fill(Buffer.from([83, 44, 118, 255]));
  const edge = Math.min(width, height) * 0.05;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (Math.min(x, y, width - 1 - x, height - 1 - y) >= edge) continue;
      if ((x + 2 * y) % 5 < 2)
        source.data.writeUInt32BE(0xffffffff, 4 * (y * width + x));
    }
  return source;
}

function column() {
  const source = screenedPaper(144, 840);
  for (let i = 0; i < 8; i++)
    if (i !== 4) ring(source, 47, 27 + i * 105, 50, 50, 4, 0xffffff);
  return source;
}

it("keeps the vertical template intact when the word breaks have no matching gaps", () => {
  const source = column();
  ring(source, 47, 447, 50, 50, 4, 0xf8ba38);
  const template = new PNG({ width: 144, height: 840 });
  for (let i = 0; i < 8; i++) ring(template, 46, 15 + 68 * i, 52, 52, 6, 0);
  const project = (text: string) =>
    createIdeogramLetteringGuide(source, template, true, {
      text,
      vertical: true,
    });
  const result = project("작은 별을 따라 걷다");
  expect(result.stats.ink).toEqual([
    [255, 255, 255],
    [248, 186, 56],
  ]);
  expect(counters(result.layer)).toHaveLength(8);
  expect(result.layer.data.equals(project("작은별을따라걷다").layer.data)).toBe(
    true,
  );
});

it.each(["adjacent mark", "short dash", "empty gap"])(
  "keeps a white caption monochrome despite nearby detail (%s)",
  (mark) => {
    const source = column();
    if (mark === "adjacent mark") ring(source, 6, 447, 50, 50, 4, 0xf8ba38);
    if (mark === "short dash") ring(source, 47, 447, 46, 7, 7, 0xf8ba38);
    const palette = measureLetteringPalette(source);
    expect(palette?.narrow).toBe(true);
    expect(palette?.inks.map((ink) => ink.color)).toEqual([0xffffff]);
  },
);

it("requires a distinct stroke group at each proposed vertical sound position", () => {
  function sound(offset: number, thickness: number, count: number) {
    const source = screenedPaper(260, 360);
    for (const y of [140 - offset, 140 + offset])
      ring(source, 38, y, 184, 80, thickness, 0xffb65c);
    const palette = measureLetteringPalette(source);
    if (!palette) throw new Error("Missing sound strokes");
    return uprightSound(palette, count, 0, { x: 1, y: 1 }, 260, 360);
  }
  const pair = sound(105, 7, 2);
  if (!pair) throw new Error("Missing vertical placement");
  expect(pair).toHaveLength(2);
  expect(pair[0].y + pair[0].h / 2).toBeLessThan(pair[1].y - pair[1].h / 2);
  expect(sound(105, 7, 3)).toBeUndefined();
  // Close, broad strokes can belong to the same nearly square character.
  expect(sound(48, 7, 2)).toHaveLength(2);
  expect(sound(48, 16, 2)).toBeUndefined();
});

it.each([
  { x: 209, y: 140, w: 112, risk: "overlap after folding" },
  { x: 206, y: 140, w: 70, risk: "a narrow middle glyph" },
  { x: 194, y: 140, w: 104, risk: "an attached middle glyph" },
  { x: 218, y: 242, w: 112, risk: "the lower page edge" },
])("leaves the tail on its own baseline to avoid $risk", ({ x, y, w }) => {
  const source = screenedPaper(420, 300);
  const run = [
    { x: 80, y: 92, w: 120, h: 144 },
    { x, y, w, h: 96 },
    { x: 338, y: 230, w: 56, h: 68 },
  ];
  for (const b of run)
    ring(source, b.x - b.w / 2, b.y - b.h / 2, b.w, b.h, 12, 0xffb65c);
  const palette = measureLetteringPalette(source);
  if (!palette) throw new Error("Missing sound strokes");
  compactStrokes(run, source, palette, { x: 1, y: 1 });
  expect(run.map((b) => b.y)).toEqual([92, y, 230]);
  expect(run[0].x + run[0].w / 2).toBeLessThan(run[1].x - run[1].w / 2);
  expect(run[1].x + run[1].w / 2).toBeLessThan(run[2].x - run[2].w / 2);
  expect(run[2].x + run[2].w / 2).toBeCloseTo(366);
});

it("recovers repeated vertical ink inside a wider crop but respects an authored color", () => {
  const source = screenedPaper(136, 840);
  for (let i = 0; i < 8; i++)
    ring(source, 57, 27 + i * 105, 22, 22, 4, i === 4 ? 0xf8ba38 : 0xffffff);
  const before = Buffer.from(source.data);
  const read = (ink: number | undefined, w = 102) =>
    measureLetteringPalette(source, undefined, { aspect: w / 840, ink });
  expect(measureLetteringPalette(source)).toBeUndefined();
  expect(read(0x31579b)).toBeUndefined();
  expect(read(0xffffff, 60)).toBeUndefined();
  expect(read(0xffffff, 161)).toBeUndefined();
  for (const ink of [undefined, 0xffffff]) {
    const p = read(ink);
    expect(p?.narrow).toBe(true);
    expect(p?.frame).toEqual({ x: 17, y: 0, w: 102, h: 840 });
    expect(p?.inks.map((i) => i.color)).toEqual([0xffffff, 0xf8ba38]);
  }
  expect(source.data.equals(before)).toBe(true);
});

it("rejects sparse, off-center and single-axis evidence for a narrower column", () => {
  const palette = measureLetteringPalette(column());
  if (!palette) throw new Error("Missing vertical ink");
  const { samples, frame } = palette;
  const width = palette.inks[0].width;
  expect(columnSpan(frame, samples, width)).toBeGreaterThan(0);
  expect(columnSpan(frame, samples.slice(0, 10), width)).toBeUndefined();
  const offset = { ...frame, x: 54, w: 36 };
  expect(columnSpan(offset, samples, width)).toBeUndefined();
  const horizontal = samples.map((ray) => ({ ...ray, step: 1 }));
  expect(columnSpan(frame, horizontal, width)).toBeUndefined();
});

it("limits the column fit to a centered vertical effect with a display box", () => {
  const block = {
    ...makeBlock(),
    textRole: "sound" as const,
    renderDirection: "vertical" as const,
    textAlign: "center" as const,
    fontFamily: "nanum-myeongjo",
    textColor: "#ffffff",
    renderBbox: { x: 100, y: 100, w: 90, h: 600 },
  };
  const target = { width: 90, height: 600 };
  expect(requestedColumn(block, target)).toEqual({
    aspect: 0.15,
    ink: 0xffffff,
  });
  expect(
    requestedColumn({ ...block, textColor: "#111111" }, target)?.ink,
  ).toBeUndefined();
  for (const change of [
    { renderBbox: undefined },
    { renderDirection: "horizontal" as const },
    { textRole: "ordinary" as const },
    { textAlign: "right" as const },
    { layoutIntentSuppressed: true as const },
    { fontFamily: "user:custom" },
  ])
    expect(requestedColumn({ ...block, ...change }, target)).toBeUndefined();
});

it("renders a reviewed single column vertically only for automatic Hangul and repeated narrow strokes", () => {
  const page = makePage();
  const block = makeBlock();
  const bbox = { x: 100, y: 50, w: 102, h: 525 };
  Object.assign(block, {
    bbox,
    bboxSpace: "normalized_1000",
    renderBbox: { ...bbox },
    renderBboxSpace: "normalized_1000",
    textColor: "#111111",
    textRole: "sound",
    autoFitText: true,
    translatedText: "작은 별을 따라 걷다",
  });
  page.blocks = [block];
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [{ id: "approved", bbox, detectorConfidence: 0.91 }],
    regionOverrides: [],
    manualRegions: [],
    resolvedRegions: [
      { regionId: "approved", blockId: block.id, resolvedAt: "now" },
    ],
  };
  const src = screenedPaper(136, 840);
  for (let i = 0; i < 8; i++)
    ring(src, 57, 27 + i * 105, 22, 22, 4, i === 4 ? 0xf8ba38 : 0xffffff);
  const before = Buffer.from(src.data);
  const target = { width: 102, height: 840 };
  expect(columnSpecimen(page, block, src, target)).toEqual({
    ...block,
    renderDirection: "vertical",
  });
  expect(block.renderDirection).toBe("horizontal");
  const changes: Partial<typeof block>[] = [
    { translatedText: "이제" },
    { translatedText: "하나둘셋넷다섯여섯일곱여덟아홉열하나둘셋" },
    { translatedText: "작은 별을\n따라 걷다" },
    { translatedText: "하나둘셋?!" },
    { rotationDeg: 1 },
    { renderBbox: undefined },
    { renderBbox: { ...bbox, y: 50.001 } },
    { bold: true },
    { textColor: "#ebcb21" },
    { layoutIntentSuppressed: true },
    { renderDirection: "vertical" },
    { textRole: "ordinary" },
  ];
  for (const change of changes) {
    const edited = { ...block, ...change };
    expect(columnSpecimen(page, edited, src, target)).toBe(edited);
  }
  expect(columnSpecimen(page, block, src, { width: 102, height: 405 })).toBe(
    block,
  );
  expect(columnSpecimen(page, block, screenedPaper(136, 840), target)).toBe(
    block,
  );
  expect(
    columnSpecimen(
      { ...page, soundEffectReview: undefined },
      block,
      src,
      target,
    ),
  ).toBe(block);
  expect(src.data.equals(before)).toBe(true);
});

it("restores an unformatted manual column only within its original approved frame", () => {
  const page = makePage();
  const block = makeBlock();
  const bbox = { x: 100, y: 50, w: 102, h: 525 };
  Object.assign(block, {
    bbox,
    bboxSpace: "normalized_1000",
    renderBbox: undefined,
    sourceDirection: "vertical",
    textColor: "#111111",
    textRole: "sound",
    autoFitText: true,
    translatedText: "작은 별을 따라 걷다",
  });
  page.blocks = [block];
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [],
    regionOverrides: [],
    manualRegions: [
      { id: "manual", bbox, detectorConfidence: 1, createdAt: "now" },
    ],
    resolvedRegions: [
      { regionId: "manual", blockId: block.id, resolvedAt: "now" },
    ],
  };
  const src = screenedPaper(136, 840);
  for (let i = 0; i < 8; i++)
    ring(src, 57, 27 + i * 105, 22, 22, 4, i === 4 ? 0xf8ba38 : 0xffffff);
  const target = { width: 102, height: 840 };
  const original = { ...block };
  for (const width of [100, 102, 104]) {
    const size = { ...target, width };
    const specimen = columnSpecimen(page, block, src, size);
    expect(specimen).toEqual({ ...original, renderDirection: "vertical" });
    expect(requestedColumn(specimen, size)).toBeUndefined();
    expect(requestedColumn(specimen, size, { page, block })).toEqual({
      reviewed: true,
      aspect: width / size.height,
      ink: undefined,
    });
  }
  expect(block).toEqual(original);
  const changes: Partial<typeof block>[] = [
    { sourceDirection: "horizontal" },
    { renderDirection: "vertical" },
    { autoFitText: false },
    { fontSizeIntent: "manual" },
    { fontFamily: "nanum-myeongjo" },
    { fontFamily: "user:custom" },
    { bbox: { ...bbox, x: 100.001 } },
    { renderBbox: { ...bbox, x: 100.001 } },
    { bold: true },
    { textColor: "#ebcb21" },
    { layoutIntentSuppressed: true },
    { translatedText: "작은 별을\n따라 걷다" },
    { translatedText: "하나둘셋!" },
  ];
  for (const change of changes) {
    const edited = { ...block, ...change };
    expect(
      columnSpecimen(page, edited, src, target),
      JSON.stringify(change),
    ).toBe(edited);
  }
  expect(columnSpecimen(page, block, screenedPaper(136, 840), target)).toBe(
    block,
  );
  page.soundEffectReview.dismissedRegionIds = ["manual"];
  expect(columnSpecimen(page, block, src, target)).toBe(block);
});

it("requires a centered two-axis stroke group before accepting a faint interior accent", () => {
  const palette = measureLetteringPalette(column());
  if (!palette) throw Error("Missing vertical ink");
  const first = palette.inks[0];
  const samples = Array.from({ length: 22 }, (_, i) => ({
    ...first.samples[0],
    x: 52 + (i % 6) * 5,
    y: 450 + i,
    step: i % 2 ? 1 : 144,
  }));
  const mark = {
    ...first,
    samples,
    purity: 0.5,
    rim: 0.98,
    spread: 0.1,
    total: 2.5,
  };
  const valid = (patch: Partial<typeof mark>) =>
    confirmedAccent({ ...mark, ...patch }, first, palette.frame, true, true);
  expect(confirmedAccent(mark, first, palette.frame, true, false)).toBe(false);
  expect(valid({})).toBe(true);
  expect(valid({ spread: 0.28 })).toBe(false);
  expect(valid({ rim: 0.7 })).toBe(false);
  expect(valid({ purity: 0.25 })).toBe(false);
  expect(valid({ width: first.width * 2 })).toBe(false);
  expect(valid({ samples: samples.map((s) => ({ ...s, step: 1 })) })).toBe(
    false,
  );
  expect(valid({ samples: samples.map((s) => ({ ...s, x: 72 })) })).toBe(false);
  expect(valid({ samples: samples.map((s) => ({ ...s, y: s.y - 105 })) })).toBe(
    false,
  );
  expect(valid({ samples: samples.map((s) => ({ ...s, x: s.x - 45 })) })).toBe(
    false,
  );
  expect(valid({ samples: samples.map((s) => ({ ...s, y: s.y - 450 })) })).toBe(
    false,
  );
});

it("keeps the original support requirement for a clear but low-weight accent", () => {
  const source = column();
  const palette = measureLetteringPalette(source, undefined, {
    aspect: 144 / 840,
    reviewed: true,
  });
  if (!palette) throw Error("Missing white column");
  expect(palette.accent).toBeUndefined();
  ring(source, 47, 447, 50, 50, 4, 0xf8ba38);
  const pair = measureLetteringPalette(source);
  if (!pair || pair.inks.length !== 2) throw Error("Missing accent");
  const [base, mark] = pair.inks;
  const faint = { ...mark, total: base.total * 0.04 };
  expect(confirmedAccent(faint, base, pair.frame, false, false)).toBe(false);
  expect(confirmedAccent(faint, base, pair.frame, true, false)).toBe(true);
  const swap = (ink: typeof base) => ({
    ...ink,
    samples: ink.samples.map((s) => ({ ...s, x: s.y, y: s.x })),
  });
  const frame = { x: 0, y: 0, w: 840, h: 144 };
  expect(confirmedAccent(swap(mark), swap(base), frame, false, false)).toBe(
    true,
  );
});

it("uses one solid ink per syllable only across clear gaps and a single enclosed accent run", () => {
  const source = column();
  for (const i of [3, 4]) ring(source, 47, 27 + i * 105, 50, 50, 4, 0xf8ba38);
  const palette = measureLetteringPalette(source, undefined, {
    aspect: 144 / 840,
    ink: undefined,
    reviewed: true,
  });
  if (!palette?.accent) throw Error("Missing accent evidence");
  const template = new PNG({ width: 144, height: 840 });
  const bands = Array.from({ length: 8 }, (_, i) => {
    const start = 27 + i * 105;
    ring(template, 47, start, 50, 50, 4, 0);
    return { start, end: start + 50, boundary: (i + 1) / 8 };
  });
  const colors = letteringColors(palette, alpha(template), 144, palette.frame, {
    text: "작은 별을 따라 걷다",
    vertical: true,
  });
  const white = [255, 255, 255],
    gold = [248, 186, 56];
  expect(colors.rows?.map((r) => r.cells[0].rgb)).toEqual([
    white,
    white,
    white,
    gold,
    gold,
    white,
    white,
    white,
  ]);
  const profile = palette.accent;
  const read = (rows = bands) => accentRows(profile, rows, 840);
  expect(
    read([bands[0], { ...bands[1], start: 78 }, ...bands.slice(2)]),
  ).toBeUndefined();
  const tint = (i: number) => {
    const { start, end } = bands[i];
    profile.mark.fill(12, start, end);
    profile.main.fill(0, start, end);
  };
  tint(6);
  expect(read()).toBeUndefined();
  profile.main.fill(12, bands[6].start, bands[6].end);
  expect(read()).toBeUndefined();
  profile.mark.fill(0, bands[6].start, bands[6].end);
  expect(read()).toHaveLength(8);
  tint(0);
  expect(read()).toBeUndefined();
});

it("samples a distinct outer glow in four directions and preserves the model silhouette", () => {
  const source = screenedPaper(136, 840),
    template = new PNG({ width: 136, height: 840 });
  for (let y = 6; y < 834; y++)
    for (let x = 6; x < 130; x++)
      source.data.writeUInt32BE(0xd22055ff, 4 * (y * 136 + x));
  for (let i = 0; i < 7; i++) {
    const y = 41 + i * 120;
    ring(source, 45, y - 4, 46, 46, 14, 0xb43820);
    ring(source, 49, y, 38, 38, 6, 0xfce23f);
    ring(template, 42, y, 52, 54, 4, 0);
  }
  const p = measureLetteringPalette(source);
  if (!p) throw Error("Missing source ink");
  const column = { ...p, narrow: true };
  const read = (palette = column) =>
    measureLetteringEffects(source, palette, 1, true);
  const glow = read();
  expect(glow.glow).toEqual({ width: 6, rgb: [210, 32, 85] });
  expect(measureLetteringEffects(source, column, 1).glow).toBeUndefined();
  const ink = p.inks[0];
  for (const update of [
    { inks: [{ ...ink, width: 2 }] },
    { inks: [{ ...ink, width: 28 }] },
    { inks: [{ ...ink, surround: 0xd22055 }] },
    { inks: [{ ...ink, hue: -1 }] },
    { inks: [{ ...ink, surround: 0x12161f }] },
    { samples: p.samples.map((s) => ({ ...s, weight: 0.05 })) },
    { samples: p.samples.map((s) => ({ ...s, x: 1, y: 1 })) },
    { inks: [ink, ink] },
    { samples: p.samples.filter((s) => s.step === 1) },
  ])
    expect(read({ ...column, ...update }).glow).toBeUndefined();
  const { paint } = createIdeogramLetteringGuide(source, template, true, {
    text: "작은 별 따라 걷다",
    vertical: true,
  });
  if (!paint) throw Error("Missing colored lettering");
  const raw = Buffer.from(template.data);
  const apply = (width: number) =>
    finishLetteringLayer(template, {
      ...paint,
      effects: { ...glow, glow: { rgb: [210, 32, 85], width } },
    });
  const fine = apply(1),
    bold = apply(6);
  expect(alpha(bold).every((v, i) => v === fine.data[4 * i + 3])).toBe(true);
  expect(bold.data.equals(fine.data)).toBe(false);
  expect(template.data.equals(raw)).toBe(true);
});
