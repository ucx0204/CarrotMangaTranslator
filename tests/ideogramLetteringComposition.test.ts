import { PNG } from "pngjs";
import { assert, expect, it, vi } from "vitest";
import { prepareIdeogramLetteringPreview } from "../src/main/pipeline/ideogramLettering";
import { createPageJobTargetSnapshot } from "../src/shared/pageRevision";
import type {
  LetteringGuideRenderer,
  LetteringWork,
} from "../src/main/pipeline/ideogramLetteringTemplate";
import {
  alignedTitleWork,
  retryFaintCaption,
  invertLetteringReference,
  prepareSoundComposition,
  soundSpecimenWork,
} from "../src/main/pipeline/ideogramLetteringComposition";
import { composeSoundSheet } from "../src/main/pipeline/ideogramLetteringSoundSheet";
import { titleColumns } from "../src/main/pipeline/ideogramLetteringColumns";
import { letteringBatchCrops } from "../src/main/pipeline/ideogramLetteringRaster";
import {
  applyFormatDefaultsToBlock,
  DEFAULT_BLOCK_FORMAT_DEFAULTS,
} from "../src/shared/blockFormat";
import { toPlainSoundEffectBlock } from "../src/shared/soundEffectBlocks";
import type { CodexPageRegion } from "../src/shared/codexTypesettingTypes";
import { makeBlock, makePage } from "./unifiedInpaintingUiFixtures";

vi.mock("electron", async () => ({
  app: { isPackaged: false },
  nativeImage: (await import("./mcpImageNative.fixture")).imageNativeBoundary,
}));

function reviewed(translatedText = "긴 제목을 그대로 옮긴다!"): LetteringWork {
  const page = makePage(),
    bbox = { x: 100, y: 140, w: 440, h: 580 };
  const preset = applyFormatDefaultsToBlock(
    {
      ...makeBlock(),
      bbox,
      bboxSpace: "normalized_1000",
      fontSizeIntent: "manual",
    },
    {
      ...DEFAULT_BLOCK_FORMAT_DEFAULTS,
      autoFitText: false,
      fontFamily: "nanum-myeongjo",
      outlineWidthPx: 5,
    },
  );
  const block = toPlainSoundEffectBlock({
    ...preset,
    renderBbox: { ...bbox },
    sourceText: "星を追う旅人",
    translatedText,
  });
  page.blocks = [block];
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [],
    regionOverrides: [],
    manualRegions: [
      { id: "box", bbox, detectorConfidence: 1, createdAt: "now" },
    ],
    resolvedRegions: [
      { regionId: "box", blockId: block.id, resolvedAt: "now" },
    ],
  };
  return {
    page,
    block,
    item: { blockId: block.id, sourceText: block.sourceText, translatedText },
    reviewed: true,
    dimensions: {
      width: 256,
      height: 512,
      target: { width: 440, height: 928 },
    },
  };
}

function paper(width = 256, height = 512) {
  const src = new PNG({ width, height });
  src.data.fill(255);
  return src;
}
function rect(src: PNG, x: number, y: number, w: number, h: number, v: number) {
  for (let j = y; j < y + h; j++)
    for (let i = x; i < x + w; i++)
      src.data.set([v, v, v, 255], 4 * (j * src.width + i));
}
function specimen() {
  const render = vi.fn<LetteringGuideRenderer["render"]>(
    async (block, size, cells) => {
      assert(cells);
      const template = new PNG({ ...size });
      cells.forEach(({ glyph, x: left, y: top }) => {
        const x = left + 12,
          y = top + 14;
        if (glyph === "!") rect(template, x, y, 4, 27, 0);
        else if (glyph === "―") rect(template, x, y + 13, 29, 3, 0);
        else if (/[~〜～]/u.test(glyph))
          for (let i = 0; i < 90; i++)
            rect(
              template,
              x + i,
              y + 27 + Math.round(18 * Math.sin((i * Math.PI) / 45)),
              1,
              12,
              0,
            );
        else if (glyph === "…")
          for (let i = 0; i < 3; i++)
            rect(template, x + 74 * i, y + 13, 7, 7, 0);
        else {
          rect(template, x, y, 14, 29, 0);
          rect(template, x + 17, y + 1, 12, 25, 0);
        }
      });
      return {
        text: block.translatedText,
        // Skip adaptive filter selection for the synthetic specimen only.
        template: PNG.sync.read(PNG.sync.write(template, { filterType: 0 })),
      };
    },
  );
  return { render };
}
it("unlocks only the copied preset on an unchanged reviewed SFX, leaving authored styles and the stored block alone", () => {
  const work = reviewed();
  const before = structuredClone(work.block);
  const sampled = soundSpecimenWork(work, "current");
  expect(sampled.block.fontFamily).toBeUndefined();
  expect(sampled.block.renderBbox).toBeUndefined();
  expect(work.block).toEqual(before);
  expect(soundSpecimenWork(work, "myeongjo-bold")).toBe(work);
  for (const update of [
    { rotationDeg: 10 },
    { autoFitText: false },
    { fontFamily: "my-imported-face" },
    { bold: true },
    { textRole: "ordinary" as const },
    { renderBbox: { ...before.bbox, x: 172 } },
    { renderBboxSpace: "pixels" as const },
  ]) {
    const altered = { ...work, block: { ...before, ...update } };
    expect(soundSpecimenWork(altered, "current")).toBe(altered);
  }
  const preview = { ...work, reviewed: false };
  expect(soundSpecimenWork(preview, "current")).toBe(preview);
});

it("keeps every approved glyph and rejects empty model ink even on a dense multi-row source sheet", async () => {
  const work = reviewed();
  const renderer = specimen();
  const prepared = await prepareSoundComposition(
    work,
    paper(),
    renderer,
    "current",
  );
  assert(prepared?.print);
  const prompt =
    prepared.prompt.instruction_caption.content_that_stay_the_same[0].desc;
  expect(prompt).toContain("right to left");
  expect(prompt).toContain(work.block.translatedText);
  expect(
    renderer.render.mock.calls[0][0].translatedText.replace(/\s/gu, ""),
  ).toBe(work.block.translatedText.replaceAll(" ", ""));
  expect(prepared.print(paper())).toBeUndefined();
  const result = prepared.print(prepared.guide);
  assert(result);
  expect(result?.width).toBe(440);
  expect(result?.height).toBe(880);
  expect(work.item.guide).toMatch(/^data:image\/png/);
  expect(work.item.generated).toBeUndefined();
  const changed = PNG.sync.read(PNG.sync.write(prepared.guide));
  rect(changed, 5, 5, 6, 6, 0);
  const checked = prepared.print(changed);
  assert(checked);
  expect(checked.data[4 * (12 * checked.width + 12) + 3]).toBe(0);
  expect(checked.data.equals(result.data)).toBe(true);
});
it("never drops a character into an empty or inseparable glyph sheet", async () => {
  const work = reviewed();
  const renderer = {
    render: async () => ({
      text: "",
      template: PNG.sync.read(PNG.sync.write(paper(144, 144))),
    }),
  };
  await expect(
    prepareSoundComposition(work, paper(), renderer, "current"),
  ).rejects.toThrow(/공간/);
  const short = reviewed("달리는 구름들");
  await expect(
    prepareSoundComposition(short, paper(), renderer, "current"),
  ).rejects.toThrow(/공간/);
});
it("finds reverse print strips, with an independent body below them, in reading order", () => {
  const src = paper();
  for (const y of [40, 84, 128]) {
    rect(src, 105, y, 40, 40, 0);
    rect(src, 115, y + 8, 16, 23, 255);
  }
  rect(src, 113, 181, 18, 39, 0);
  const text = "그때부터 아주 긴 여행이 시작되고 다시 돌아올 때까지";
  const plan = titleColumns(src, text, "旅人", src);
  assert(plan);
  expect(plan.cells).toHaveLength(text.replaceAll(" ", "").length);
  const layer = new PNG({ width: src.width, height: src.height });
  const output = plan.display(layer);
  expect(
    output.data.filter((v, i) => i % 4 === 3 && v === 255).length,
  ).toBeGreaterThan(1000);
  expect(plan.cells[0].x).toBeGreaterThan(plan.cells[plan.cells.length - 1].x);
});
it("keeps explicit line breaks, wide short captions, Latin text and single effects on their original paths", () => {
  for (const s of [
    "두 줄을\n그대로",
    "별",
    "문자 ABC",
    "2024년 12월의 이야기".repeat(14),
  ])
    expect(titleColumns(paper(), s, "日本", paper())).toBeUndefined();
  expect(
    titleColumns(paper(), "부드러운 바람", "日本", { width: 700, height: 82 }),
  ).toBeUndefined();
  const rows = titleColumns(
    paper(512, 288),
    "부드러운 바람, 그다음 이야기",
    "日本",
    { width: 720, height: 320 },
  );
  assert(rows);
  expect(rows.arrangement).toContain("left to right");
  expect(rows.cells[0].x).toBeLessThan(rows.cells[1].x);
  expect(rows.cells[rows.cells.length - 1].y).toBeGreaterThan(rows.cells[0].y);
});
it("reads the selected group anchor once, across a batch boundary, protecting hidden or kept regions", async () => {
  const { block, page } = reviewed();
  const member = { ...block, id: "member" },
    hidden = {
      ...block,
      id: "hidden",
      imageGenerationBlocked: "sexual" as const,
    };
  const ref = { ...block, id: "ref" },
    kept = { ...block, id: "kept" };
  page.blocks = [block, member, hidden, ref, kept];
  const regions = page.blocks.map(({ id }): CodexPageRegion => ({
    id,
    action: id === "kept" ? "keep" : "image",
    role: "sound",
    styleGroupId: "ref",
    sourceText: "星",
    translatedText: "별",
    sourceBbox: block.bbox,
    renderBbox: block.bbox,
    direction: "horizontal",
    background: "artwork",
    reason: "",
  }));
  const read = vi.fn(async (_page: typeof page, blocks: typeof page.blocks) =>
    blocks.map(({ id }) => Buffer.from(id)),
  );
  const selected = await letteringBatchCrops(
    page,
    [block, member],
    { regions, summary: "" },
    read,
  );
  expect(read.mock.calls[0][1].map((b) => b.id)).toEqual([
    block.id,
    member.id,
    ref.id,
  ]);
  expect(selected[0].original.toString()).toBe(block.id);
  expect(selected[0].style?.toString()).toBe(ref.id);
  expect(selected[0].style).toBe(selected[1].style);
  const keptReference = regions.map((r) => ({ ...r, styleGroupId: "kept" }));
  const safe = await letteringBatchCrops(
    page,
    [block, member],
    { regions: keptReference, summary: "" },
    read,
  );
  expect(safe[0].style).toBeUndefined();
  expect(safe[1].style?.toString()).toBe(block.id);
});

it("uses one protected clean crop pass for long titles, preserving aborts and allowing unavailable old backgrounds", async () => {
  const { block, page } = reviewed();
  const short = { ...block, id: "short", translatedText: "쿵" };
  page.blocks.push(short);
  page.inpaintedImagePath = "clean.png";
  const read = vi.fn(async (source: typeof page, blocks: typeof page.blocks) =>
    blocks.map(() => Buffer.from(source.imagePath)),
  );
  const result = await letteringBatchCrops(page, page.blocks, undefined, read);
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls[1][1]).toEqual([block]);
  expect(result[0].background?.toString()).toBe("clean.png");
  expect(result[1].background).toBeUndefined();
  expect(page.imagePath).toBe("page-1.png");
  expect(
    await letteringBatchCrops(page, [short], undefined, read),
  ).toHaveLength(1);
  expect(read.mock.calls).toHaveLength(3);
  const missing = vi.fn(async (source: typeof page) => {
    if (source.imagePath === "clean.png") throw new Error("moved");
    return [Buffer.from(source.imagePath)];
  });
  const unavailable = await letteringBatchCrops(
    page,
    [block],
    undefined,
    missing,
  );
  expect(unavailable[0].background).toBeUndefined();
  missing
    .mockResolvedValueOnce([Buffer.from("ok")])
    .mockRejectedValueOnce(
      Object.assign(new Error("cancelled"), { name: "AbortError" }),
    );
  await expect(
    letteringBatchCrops(page, [block], undefined, missing),
  ).rejects.toThrow("cancelled");
});
it("rotates horizontal leaders in a vertical title while preserving the original dash count", async () => {
  const work = reviewed("이제 시작되는 이야기――");
  const plan = titleColumns(
    paper(),
    work.block.translatedText,
    work.block.sourceText,
    work.dimensions.target,
  );
  expect(plan?.cells.filter((c) => c.angle === Math.PI / 2)).toHaveLength(2);
  const guide = await prepareSoundComposition(
    work,
    paper(),
    specimen(),
    "current",
  );
  expect(guide?.print?.(guide.guide)).toBeDefined();
});

it("isolates syllables and a widely spaced ellipsis, retaining the exact requested characters", async () => {
  const renderer = specimen(),
    work = reviewed("눈을 뜨고 봐…");
  const result = await prepareSoundComposition(
    work,
    paper(),
    renderer,
    "current",
  );
  assert(result?.print);
  expect(renderer.render).toHaveBeenCalledOnce();
  const cells = renderer.render.mock.calls[0][2];
  assert(cells);
  expect(cells.map((cell) => cell.glyph)).toEqual([
    "눈",
    "을",
    "뜨",
    "고",
    "봐",
    "…",
  ]);
  expect(result.print(result.guide)).toBeDefined();
});

it.each([false, true])(
  "rejects a missing glyph or one clipped by its own cell (clipped=%s)",
  async (clipped) => {
    const renderer: LetteringGuideRenderer = {
      render: async (b, size) => {
        const source = new PNG({ ...size });
        if (clipped) rect(source, 0, 0, 45, 33, 0);
        return {
          template: PNG.sync.read(PNG.sync.write(source)),
          text: b.translatedText,
        };
      },
    };
    await expect(
      prepareSoundComposition(reviewed(), paper(), renderer, "current"),
    ).rejects.toThrow(clipped ? /겹쳐서/ : /글자 모양/);
  },
);

it.each([0, 2, 4, 8, 13])(
  "counts reverse type just once at %i pixel gaps, extending only the column with ink below",
  (gap) => {
    const src = paper(300, 512);
    for (const [x, offset] of [
      [116, 32],
      [178, 53],
    ]) {
      for (let j = 0; j < 3; j++) {
        const y = offset + j * (36 + gap);
        rect(src, x, y, 36, 36, 5);
        rect(src, x + 12, y + 8, 10, 20, 242);
      }
    }
    rect(src, 192, 190, 10, 230, 11);
    for (let i = 0; i < 6; i++) {
      rect(src, 172, 195 + i * 42, 45, 12, 20);
      rect(src, 246, 68 + i * 57, 18, 46, 10);
    }
    for (let y = 0; y < 512; y++)
      for (let x = 0; x < 90; x++) {
        const v = 110 + ((x + 3 * y) % 8 < 4 ? 50 : -50);
        src.data.set([v, v, v, 255], 4 * (y * src.width + x));
      }
    for (let i = 0; i < 4; i++) rect(src, 38, 50 + i * 82, 44, 33, 255);
    rect(src, 42, 57, 15, 310, 255);
    const text =
      "흐르는 강과 두 번의 여정은 끝없이 산을 지나 낯선 곳에서 끝난다";
    const plan = titleColumns(src, text, "旅人", src);
    assert(plan);
    expect(plan.cells).toHaveLength(text.replaceAll(" ", "").length);
    const center = (c: (typeof plan.cells)[number]) => c.x + c.w / 2;
    // The boxed run on the left ends before the open column; on the right
    // the original continues under the boxes.
    expect(
      plan.cells.some((c) => Math.abs(center(c) - 196) < 10 && c.y > 270),
    ).toBe(true);
    expect(
      plan.cells.some((c) => Math.abs(center(c) - 134) < 10 && c.y > 270),
    ).toBe(false);
    const last = plan.cells.at(-1);
    assert(last);
    expect(center(last)).toBeLessThan(100);
    expect(last.y + last.h).toBeLessThan(395);
  },
);

it("recognizes a copied fallback rim with source-size matching on the reviewed selection only", async () => {
  const work = reviewed("온 세상이 잠든 밤");
  work.block.fontSizeIntent = "source-match";
  const saved = structuredClone(work.block);
  const auto = soundSpecimenWork(work, "current");
  expect(auto.block.outlineWidthPx).toBeUndefined();
  expect(auto.block.fontFamily).toBeUndefined();
  expect(auto.block.renderBbox).toBeUndefined();
  expect(work.block).toEqual(saved);
  const composition = await prepareSoundComposition(
    auto,
    paper(),
    specimen(),
    "current",
  );
  expect(
    composition?.prompt.instruction_caption.content_that_stay_the_same[0].desc,
  ).toContain("right to left");
  const editor = { ...work, reviewed: false };
  expect(soundSpecimenWork(editor, "current")).toBe(editor);
  for (const delta of [
    { autoFitText: false },
    { renderBbox: undefined },
    { fontFamily: "custom-user-face" },
    { rotationDeg: -9 },
    { outlineColor: "#ff2233" },
    { outlineWidthScale: 2 },
    { outerOutlineWidthPx: 2 },
    { renderBbox: { ...saved.bbox, x: 125 } },
  ]) {
    const edited = { ...work, block: { ...saved, ...delta } };
    expect(soundSpecimenWork(edited, "current")).toBe(edited);
  }
});

it("keeps the checked accent and trailing mark on a reviewed vertical burst without a cleared layer", async () => {
  const work = reviewed("앗!");
  work.block.sourceText = "ワッ！";
  const src = paper();
  for (let i = 0; i < 2; i++) {
    rect(src, 35, 52 + i * 215, 177, 29, 13);
    rect(src, 119, 21 + i * 215, 22, 157, 13);
  }
  const renderer = specimen();
  const result = await prepareSoundComposition(work, src, renderer, "current");
  assert(result);
  expect(result.print).toBeUndefined();
  expect(renderer.render.mock.calls[0][2]?.map((g) => g.glyph)).toEqual([
    "앗",
    "!",
  ]);
  expect(work.item.guide).toMatch(/^data:image\/png/);
});

it.each([
  [6, false],
  [20, true],
  [34, false],
] as const)(
  "retains the full approved word across one sheet and retouch, width=%i, restored panel=%s",
  async (thickness, panel) => {
    const work = soundSpecimenWork(reviewed("찌릿"), "current");
    const ref = paper(),
      clean = paper();
    for (let j = 0; j < 145; j++) {
      rect(ref, 41 + Math.floor(j * 0.35), 49 + j, thickness, 1, 0);
      rect(ref, 148 - Math.floor(j * 0.17), 55 + j, thickness, 1, 0);
      rect(ref, 96 - Math.floor(j * 0.39), 290 + j, thickness, 1, 0);
      rect(ref, 162 + Math.floor(j * 0.21), 300 + j, thickness, 1, 0);
    }
    if (panel) rect(clean, 202, 31, 10, 450, 0);
    const sheet = specimen();
    const result = await prepareSoundComposition(work, ref, sheet, "current", {
      background: clean,
    });
    assert(result?.retouch);
    expect(sheet.render).toHaveBeenCalledOnce();
    const cells = sheet.render.mock.calls[0][2];
    assert(cells);
    expect(cells.length).toBeGreaterThanOrEqual(6);
    expect(cells[0].fontFamily).toBeUndefined();
    expect(cells.some((c) => c.fontFamily)).toBe(true);
    for (let i = 0; i < cells.length; i += 2)
      expect(
        cells
          .slice(i, i + 2)
          .map((c) => c.glyph)
          .join(""),
      ).toBe("찌릿");
    const pick = await result.retouch(
      async () => result.guide,
      49,
      50,
      new AbortController().signal,
    );
    assert(pick);
    expect(pick.layer.width).toBe(work.dimensions.width);
    if (panel)
      expect(
        pick.layer.data.some(
          (v, k) => k % 4 === 3 && v > 16 && (k >> 2) % pick.layer.width >= 217,
        ),
      ).toBe(false);
    expect(pick.layer.data.some((v, i) => i % 4 === 3 && v > 190)).toBe(true);
  },
);

function slantedWord(vertical = false) {
  const ref = vertical ? paper(256, 512) : paper(512, 256);
  const mark = (x: number, y: number, width: number) =>
    vertical ? rect(ref, y, x, 1, width, 0) : rect(ref, x, y, width, 1, 0);
  for (const x of [70, 198, 326])
    for (let j = 0; j < 104; j++) {
      mark(x + Math.floor(j * 0.33), j + 68, 20);
      mark(x + 72 - Math.floor(j * 0.15), j + 76, 18);
    }
  return ref;
}

async function shortPhrase(
  text: string,
  target: { width: number; height: number },
  mode: "review" | "editor" | "group",
) {
  const work = soundSpecimenWork(reviewed(text), "current");
  work.reviewed = mode !== "editor";
  work.block.sourceText = "する～…";
  const ref = slantedWord(target.height > target.width);
  work.dimensions = { width: ref.width, height: ref.height, target };
  const before = structuredClone(work.block);
  const render = specimen();
  const source = mode === "group" ? PNG.sync.read(PNG.sync.write(ref)) : ref;
  const plan = await prepareSoundComposition(work, source, render, "current", {
    placement: ref,
    background: paper(ref.width, ref.height),
    styleClean: mode === "group" ? paper(ref.width, ref.height) : undefined,
  });
  assert(plan?.retouch && work.item.guide);
  expect(render.render).toHaveBeenCalledOnce();
  expect(work.block).toEqual(before);
  const height = (start: number, end: number) => {
    const rows = new Set<number>();
    for (let v = 0; v < 256; v++)
      for (let u = start; u < end; u++) {
        const i = ref.width === 512 ? v * 512 + u : u * 256 + v;
        if (plan.guide.data[4 * i] < 127) rows.add(v);
      }
    return rows.size;
  };
  return {
    body: height(65, 258),
    wave: height(270, 361),
    dots: height(370, 424),
    item: work.item,
    plan,
  };
}

it("preserves the original mark fit for an editor preview, a chosen reference and full-sized handwriting", async () => {
  const target = { width: 72, height: 36 };
  const editor = await shortPhrase("스르~…", target, "editor");
  const group = await shortPhrase("스르~…", target, "group");
  const big = await shortPhrase(
    "스르~…",
    { width: 288, height: 144 },
    "review",
  );
  const long = await shortPhrase(
    "스르~…",
    { width: 100, height: 48 },
    "review",
  );
  for (const sample of [editor, group, big, long]) {
    expect(sample.wave).toBeGreaterThan(sample.body * 0.85);
    expect(sample.dots).toBeLessThan(sample.body * 0.08);
  }
  expect(group.item.guide).toBe(editor.item.guide);
});

it.each(["~", "〜", "～"])(
  "keeps %s low between the Hangul and the last three dots at small print size",
  async (wave) => {
    const sample = await shortPhrase(
      `스르${wave}…`,
      { width: 72, height: 36 },
      "review",
    );
    expect(sample.wave).toBeLessThan(sample.body * 0.45);
    expect(sample.wave).toBeGreaterThan(sample.body * 0.22);
    expect(sample.dots).toBeGreaterThan(8);
    expect(sample.dots).toBeLessThan(sample.wave / 2);
  },
);

it("keeps a turned ellipsis inside its reserved vertical cell", async () => {
  const { dots, plan } = await shortPhrase(
    "스르~…",
    { width: 36, height: 72 },
    "review",
  );
  expect(dots).toBeGreaterThan(8);
  expect(dots).toBeLessThan(16);
  const rows = new Set<number>();
  for (let y = 350; y < plan.guide.height; y++)
    for (let x = 0; x < plan.guide.width; x++)
      if (plan.guide.data[4 * (y * plan.guide.width + x)] < 127) rows.add(y);
  const bands = [...rows].filter((y) => !rows.has(y - 1));
  expect(bands).toHaveLength(3);
  const span =
    ((Math.max(...rows) - Math.min(...rows) + 1) * 72) / plan.guide.height;
  expect(span).toBeGreaterThan(6);
  expect(span).toBeLessThan(9);
});

it("prints a reviewed tiny effect at the same scale in the guide and accepted image", async () => {
  const { page, block } = reviewed("스르~…");
  block.sourceText = "する～…";
  page.width = page.height = 1000;
  page.inpaintedImagePath = "clean.png";
  block.bbox.w = 72;
  block.bbox.h = 36;
  block.renderBbox = { ...block.bbox };
  assert(page.soundEffectReview);
  page.soundEffectReview.manualRegions[0].bbox = { ...block.bbox };
  const input = Buffer.from(PNG.sync.write(slantedWord()));
  const clean = Buffer.from(PNG.sync.write(paper(512, 256)));
  const size = { width: 72, height: 36 };
  const render = specimen();
  const [item] = await prepareIdeogramLetteringPreview(
    page,
    {
      requestId: "small",
      blockIds: [block.id],
      target: createPageJobTargetSnapshot("chapter", page),
      variant: "ideogram-4.6-q4",
      seed: 7,
    },
    new AbortController().signal,
    {
      dataRoot: "",
      reviewedReading: { summary: "", regions: [] },
      readCrops: async (p) => [
        p.imagePath === page.inpaintedImagePath ? clean : input,
      ],
      openRenderer: async () => ({ ...render, close: vi.fn() }),
      acquire: async () => ({
        engine: { edit: async ({ refs }) => refs[0] },
        release: async () => {},
      }),
    },
  );
  expect(item.issue).toBeUndefined();
  expect(render.render).toHaveBeenCalledOnce();
  const extents = [item.guide, item.generated].map((url) => {
    assert(url);
    const image = PNG.sync.read(Buffer.from(url.split(",")[1], "base64"));
    expect(image).toMatchObject(size);
    const xs: number[] = [];
    for (let i = 0; i < image.width * image.height; i++)
      if (image.data[4 * i + 3] > 130) xs.push(i % image.width);
    return [Math.min(...xs), Math.max(...xs)];
  });
  expect(extents[0][1] - extents[0][0]).toBeGreaterThan(44);
  expect(extents[1]).toEqual(extents[0]);
});

it("keeps a measured trailing mark on the actual letter sheet", async () => {
  const work = soundSpecimenWork(reviewed("째—"), "current");
  work.block.sourceText = "キー";
  const ref = paper(512, 256),
    clean = paper(512, 256);
  work.dimensions = {
    width: 512,
    height: 256,
    target: { width: 512, height: 256 },
  };
  for (let j = 0; j < 154; j++)
    rect(ref, 61 + Math.floor(j * 0.38), 37 + j, 17, 1, 0);
  rect(ref, 20, 85, 157, 12, 0);
  rect(ref, 29, 147, 160, 14, 0);
  for (let i = 221; i < 487; i++)
    rect(ref, i, 73 + Math.floor((i - 221) * 0.3), 1, 11, 0);
  const render = specimen();
  const plan = await prepareSoundComposition(work, ref, render, "current", {
    background: clean,
  });
  assert(plan?.retouch);
  expect(render.render).toHaveBeenCalledOnce();
  const tone = (x: number, y: number) =>
    plan.guide.data[4 * (plan.guide.width * y + x) + 1];
  expect(tone(278, 95)).toBeLessThan(90);
  expect(tone(448, 147)).toBeLessThan(90);
  expect(tone(448, 95)).toBeGreaterThan(235);
});
it("keeps a single capture for multiple hollow and bent letter choices", async () => {
  const work = soundSpecimenWork(reviewed("쭈욱"), "current");
  const ref = paper(),
    clean = paper();
  for (const top of [35, 271])
    for (let i = 0; i < 173; i++) {
      const x = 40 + Math.floor(i * 0.28);
      rect(ref, x, top + i, 118, 1, 0);
      if (i >= 9 && i < 164) rect(ref, x + 10, top + i, 98, 1, 255);
    }
  const sheet = specimen();
  const plan = await prepareSoundComposition(work, ref, sheet, "current", {
    background: clean,
  });
  assert(plan?.retouch);
  expect(sheet.render).toHaveBeenCalledOnce();
  expect(
    sheet.render.mock.calls[0][2]?.some((c) => c.fontFamily === "jua"),
  ).toBe(true);
});

it("fits both brush candidates past a balloon without letting a later stroke obscure the dialogue", async () => {
  const work = soundSpecimenWork(reviewed("쭈욱"), "current");
  work.page.blocks.push({
    ...makeBlock(),
    id: "speech",
    bbox: { x: 105, y: 305, w: 110, h: 212 },
    bboxSpace: "normalized_1000",
    translatedText: "지금이다!",
    renderBbox: undefined,
  });
  const ref = paper();
  for (const y of [34, 269])
    for (let i = 0; i < 171; i++) {
      const x = 42 + Math.floor(i * 0.28);
      rect(ref, x, y + i, 118, 1, 0);
      if (i > 8 && i < 162) rect(ref, x + 10, y + i, 98, 1, 255);
    }
  const sheet = specimen();
  const plan = await prepareSoundComposition(work, ref, sheet, "current", {
    background: paper(),
  });
  assert(plan?.retouch && plan.position);
  const { guide } = plan;
  expect(sheet.render).toHaveBeenCalledOnce();
  let dark = 0;
  for (let y = 147; y < 325; y++)
    for (let x = 0; x < guide.width; x++) {
      if (guide.data[(y * guide.width + x) * 4] >= 75) continue;
      dark++;
      if (x < 78) throw Error("stroke crosses the speech frame");
    }
  expect(dark).toBeGreaterThan(90);
});

it("infers printed breaks only in the working title, with both an aligned frame and independent line evidence", () => {
  const src = paper(352, 180),
    clean = paper(352, 180);
  for (const y of [46, 132])
    for (let x = 46; x < 330; x += 52) {
      rect(src, x - 4, y - 18, 8, 36, 30);
      rect(src, x - 18, y - 4, 36, 8, 30);
    }
  const work = soundSpecimenWork(
    reviewed("봄날의 약속 한밤의 편지"),
    "current",
  );
  work.block.sourceText = "春の約束\n夜の手紙";
  work.dimensions = {
    width: 352,
    height: 180,
    target: { width: 352, height: 180 },
  };
  const crop = {
    source: src,
    placement: src,
    background: clean,
    styleClean: undefined,
  };
  const fitted = alignedTitleWork(work, crop, "current");
  expect(fitted.block.translatedText).toBe("봄날의 약속\n한밤의 편지");
  expect(fitted.item).toBe(work.item);
  expect(work.item.translatedText).toBe("봄날의 약속 한밤의 편지");
  expect(work.block.translatedText).toBe(work.item.translatedText);
  expect(alignedTitleWork(fitted, crop, "current")).toBe(fitted);
  expect(alignedTitleWork(work, crop, "myeongjo-bold")).toBe(work);
  expect(alignedTitleWork(work, { ...crop, source: clean }, "current")).toBe(
    work,
  );
  expect(
    alignedTitleWork(work, { ...crop, background: undefined }, "current"),
  ).toBe(work);
  work.block.sourceText = "春の約束 夜の手紙";
  expect(alignedTitleWork(work, crop, "current")).toBe(work);
  work.block.sourceText = "春の約束\n夜の手紙";
  work.block.rotationDeg = 15;
  expect(alignedTitleWork(work, crop, "current")).toBe(work);
});

it.each([
  [219, 880, 440, 880],
  [218, 1950, 512, 1024],
  [461, 404, 461, 922],
  [240, 493, 256, 512],
])(
  "prints the long axis of a %i by %i title at page density without resizing either model input",
  async (w, h, outputWidth, outputHeight) => {
    const work = reviewed("별을 찾아 떠나는 여행자의 조용하고도 긴 하루");
    work.dimensions.target = { width: w, height: h };
    const original = structuredClone(work.block);
    const renderer = specimen();
    const result = await prepareSoundComposition(
      work,
      paper(),
      renderer,
      "current",
    );
    assert(result?.print);
    const before = Buffer.from(result.guide.data);
    const layer = result.print(result.guide);
    assert(layer);
    expect([result.guide.width, result.guide.height]).toEqual([256, 512]);
    expect(result.guide.data.equals(before)).toBe(true);
    expect([layer.width, layer.height]).toEqual([outputWidth, outputHeight]);
    expect(renderer.render).toHaveBeenCalledOnce();
    expect(work.block).toEqual(original);
  },
);

it("rescues only faint multiline guides on measured rows and never rewrites the approved caption", async () => {
  const src = paper(352, 180),
    background = paper(352, 180);
  for (const y of [46, 132])
    for (let x = 46; x < 330; x += 52) {
      rect(src, x - 4, y - 18, 8, 36, 30);
      rect(src, x - 18, y - 4, 36, 8, 30);
    }
  const work = soundSpecimenWork(
    reviewed("첫 번째 그림\n다음 장의 약속"),
    "current",
  );
  work.block.sourceText = "旅の約束\n夜の手紙";
  work.dimensions = {
    width: 352,
    height: 180,
    target: { width: 352, height: 180 },
  };
  const sheet = specimen();
  const fit = {
    work,
    source: src,
    placement: src,
    original: PNG.sync.write(src),
    cleanPixels: PNG.sync.write(background),
    background,
    styleClean: undefined,
  };
  const layer = paper(352, 180);
  layer.data.fill(0);
  expect(await retryFaintCaption(fit, layer, sheet, "current")).toBeUndefined();
  rect(layer, 30, 40, 280, 45, 60);
  expect(await retryFaintCaption(fit, layer, sheet, "current")).toBeUndefined();
  rect(layer, 30, 40, 280, 45, 239);
  expect(
    await retryFaintCaption(fit, layer, sheet, "myeongjo-bold"),
  ).toBeUndefined();
  expect(
    await retryFaintCaption(
      { ...fit, source: background },
      layer,
      sheet,
      "current",
    ),
  ).toBeUndefined();
  expect(sheet.render).not.toHaveBeenCalled();
  expect(
    await prepareSoundComposition(work, src, sheet, "current", fit),
  ).toBeUndefined();
  const result = await retryFaintCaption(fit, layer, sheet, "current");
  assert(result?.print);
  expect(sheet.render).toHaveBeenCalledTimes(1);
  expect(work.item.translatedText).toBe("첫 번째 그림\n다음 장의 약속");
  expect(work.block.translatedText).toBe(work.item.translatedText);
  const saved = work.item.guide;
  expect(
    await prepareSoundComposition(
      work,
      src,
      sheet,
      "current",
      fit,
      () => false,
    ),
  ).toBeUndefined();
  expect(work.item.guide).toBe(saved);
  work.block.translatedText = "첫 번째 그림\n다음 장의\n약속";
  expect(await retryFaintCaption(fit, layer, sheet, "current")).toBeUndefined();
});
it("inverts only RGB of the reference when a pale specimen is requested", () => {
  const src = paper(2, 1);
  src.data.set([8, 33, 178, 40, 201, 110, 24, 255]);
  invertLetteringReference(src);
  expect([...src.data]).toEqual([247, 222, 77, 40, 54, 145, 231, 255]);
});

it.each([
  [256, 512, 440, 928, 440, 928],
  [256, 512, 256, 512, 256, 512],
  [256, 512, 216, 832, 256, 512],
  [256, 512, 536, 896, 448, 896],
  [512, 640, 1024, 1152, 916, 1145],
])(
  "keeps badge lettering sharp at %i×%i with a %i×%i page target without inflating the model grid",
  async (width, height, tw, th, ow, oh) => {
    const work = reviewed("첫봄!");
    work.dimensions = { width, height, target: { width: tw, height: th } };
    const renderer = specimen();
    const plan = await composeSoundSheet(
      work,
      renderer,
      {
        arrangement: "row with a reversed badge",
        keepText: true,
        pageGrid: true,
        cells: [
          { x: 14, y: 110, w: 72, h: 122 },
          { x: 108, y: 149, w: 80, h: 80, fontFamily: "seoul-namsan" },
          { x: 210, y: 115, w: 26, h: 115 },
        ],
        fontFamily: "chosun-gungseo",
        display: (mask) => mask,
      },
      "첫봄!",
      paper(width, height),
    );
    const { guide } = plan;
    assert(plan.print);
    const layer = plan.print(guide);
    assert(layer);
    expect([guide.width, guide.height]).toEqual([width, height]);
    expect([layer.width, layer.height]).toEqual([ow, oh]);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    const [block, , cells] = renderer.render.mock.calls[0];
    expect(block.fontFamily).toBe("chosun-gungseo");
    expect(cells?.map((g) => [g.glyph, g.fontFamily])).toEqual([
      ["첫", undefined],
      ["봄", "seoul-namsan"],
      ["!", undefined],
    ]);
  },
);
