import { measureBrush } from "../src/main/pipeline/ideogramLetteringBrush";
import {
  descendingMarks,
  descendingTemplate,
} from "../src/main/pipeline/ideogramLetteringMarks";
import {
  punctuationPlacement,
  pointSequence,
  pointTemplate,
} from "../src/main/pipeline/ideogramLetteringPunctuation";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import type { InkSample } from "../src/main/pipeline/ideogramLetteringEdges";
import { prepareLetteringPaint } from "../src/main/pipeline/ideogramLetteringPaint";
import { PNG } from "pngjs";
import { expect, it, vi } from "vitest";
import type { IdeogramEdit } from "../src/main/application/ideogramEdit";
import { prepareIdeogramLetteringPreview } from "../src/main/pipeline/ideogramLettering";
import { createIdeogramLetteringGuide } from "../src/main/pipeline/ideogramLetteringGuide";
import { placeLetteringAroundNeighbors } from "../src/main/pipeline/ideogramLetteringNeighbors";
import { visitLetteringCounters } from "../src/main/pipeline/ideogramLetteringStroke";
import { createPageJobTargetSnapshot } from "../src/shared/pageRevision";
import { makePage, makeBlock } from "./unifiedInpaintingUiFixtures";

vi.mock("electron", () => ({
  app: { isPackaged: false },
  nativeImage: {
    createFromBuffer: () => ({
      isEmpty: () => false,
      getSize: () => ({ width: 640, height: 544 }),
    }),
  },
}));

const size = { width: 640, height: 544 };
function material(conflicting = false) {
  const source = new PNG({ ...size }),
    template = new PNG({ ...size });
  source.data.fill(Buffer.from([183, 174, 197, 255]));
  for (let y = 0; y < 544; y++)
    for (let x = 0; x < 640; x++)
      if (Math.min(x, y, 639 - x, 543 - y) < 20 && (x + 2 * y) % 5 < 2)
        source.data.set([115, 48, 101, 255], 4 * (x + y * 640));
  function stroke(x: number, y: number, w: number, h: number, slope: number) {
    for (let j = -8; j < h + 8; j++)
      for (let k = -8; k < w + 8; k++) {
        const dist = Math.min(j, k, h - 1 - j, w - 1 - k);
        const shade = dist < 0 && dist >= -4 ? 12 : 255;
        const t = 4 * (x + k + Math.round((h / 2 - j) * slope) + 640 * (j + y));
        source.data.set([shade, shade, shade, 255], t);
      }
  }
  stroke(88, 44, 25, 317, 0.26);
  stroke(217, 88, 26, 264, 0.04);
  stroke(291, 31, 25, 90, 0.42);
  stroke(350, 32, 25, 85, 0.48);
  stroke(390, 300, 24, 88, conflicting ? 0.31 : 0.36);
  stroke(443, 329, 24, 98, conflicting ? -0.4 : 0.38);
  stroke(526, 355, 24, 147, conflicting ? -0.07 : 0.34);
  stroke(585, 364, 21, 150, conflicting ? 0.14 : 0.34);
  for (let y = 192; y < 352; y++)
    for (let x = 197; x < 438; x++)
      if (x < 334 || (x >= 366 && x < 382) || x >= 422)
        template.data[(x + y * 640) * 4 + 3] = 255;
  return { source, template };
}
function setup(text = "퍽!!") {
  const block = {
    ...makeBlock(),
    textColor: "#111111",
    bboxSpace: "pixels" as const,
    bbox: { x: 0, y: 0, w: 640, h: 544 },
    textRole: "sound" as const,
    translatedText: text,
  };
  const other = {
    ...makeBlock(),
    bboxSpace: "pixels" as const,
    id: "other",
    bbox: { x: 389, y: 154, w: 74, h: 70 },
  };
  const page = { ...makePage(), ...size, blocks: [block, other] };
  return { page, block, other, ...material() };
}
type Scene = ReturnType<typeof setup>;
function draw({ block, source, template }: Scene) {
  return createIdeogramLetteringGuide(source, template, true, {
    text: block.translatedText,
    vertical: false,
    brush: { auto: true },
  }).layer;
}
async function preview(
  { page, block, template, source }: Scene,
  generate = false,
) {
  const edit = vi.fn(async (request: IdeogramEdit) => request.refs[0]);
  const release = vi.fn(async () => {});
  const acquire = vi.fn(async () => ({ engine: { edit }, release }));
  const [item] = await prepareIdeogramLetteringPreview(
    page,
    {
      requestId: "qa",
      variant: generate ? "ideogram-4.6-q8" : "guide",
      seed: 42,
      target: createPageJobTargetSnapshot("example", page),
      blockIds: [block.id],
    },
    new AbortController().signal,
    {
      dataRoot: "",
      acquire,
      readCrops: async () => [Buffer.from(PNG.sync.write(source))],
      openRenderer: async () => ({
        close: () => {},
        render: async () => ({
          text: block.translatedText,
          // The renderer returns decoded pixels. Keep the round trip without
          // testing every PNG filter when preparing this fixed template.
          template: PNG.sync.read(PNG.sync.write(template, { filterType: 0 })),
        }),
      }),
    },
  );
  return { item, acquire, edit, release };
}

function ink(image: PNG) {
  const mask = new Uint8Array(image.width * image.height);
  for (let i = 0; i < mask.length; i++)
    mask[i] = Number(image.data[4 * i + 3] < 120);
  const parts: {
    left: number;
    top: number;
    w: number;
    h: number;
    tilt: number;
  }[] = [];
  visitLetteringCounters(mask, image.width, (queue, n) => {
    let left = 640,
      top = 544,
      right = 0,
      bottom = 0;
    let upper = 0,
      lower = 0;
    for (let i = 0; i < n; i++) {
      const x = queue[i] % image.width,
        y = Math.floor(queue[i] / image.width);
      if (y < top) upper = x;
      if (y > bottom) lower = x;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    if (n > 30)
      parts.push({
        left,
        top,
        w: right - left + 1,
        h: bottom - top + 1,
        tilt: upper - lower,
      });
  });
  return parts;
}
function decode(url?: string) {
  if (!url) throw new Error("Missing layer");
  return PNG.sync.read(Buffer.from(url.split(",")[1], "base64"));
}

it.each(["팍!!", "팟!!", "퍽!", "쿵！！"])(
  "fits %s before the first inference and retains the separated final and dots",
  async (text) => {
    const scene = setup(text),
      { page, block, source } = scene;
    const initial = draw(scene);
    const original = Buffer.from(initial.data);
    expect(() =>
      placeLetteringAroundNeighbors(true, page, block, initial, source),
    ).toThrow("이웃 대사");
    expect(initial.data.equals(original)).toBe(true);
    const before = structuredClone(page);
    const { item, edit, release } = await preview(scene, true);
    expect(item.issue).toBeUndefined();
    expect(edit).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(page).toEqual(before);
    for (const image of [decode(item.guide), decode(item.generated)]) {
      const parts = ink(image),
        head = parts.filter((p) => p.left < 315),
        marks = parts.filter((p) => p.left >= 315);
      expect(head).toHaveLength(3);
      expect(
        head.every((p) => p.left > 5 && p.left + p.w < 315 && p.top > 5),
      ).toBe(true);
      expect(Math.max(...head.map((p) => p.top + p.h))).toBeGreaterThan(350);
      const count = text.length - 1;
      expect(marks.filter((p) => p.h > 100 && p.tilt > 15)).toHaveLength(count);
      expect(marks.filter((p) => p.h < 50 && p.top > 440)).toHaveLength(count);
      expect(
        marks.every(
          (p) =>
            p.left > 340 &&
            p.top > 277 &&
            p.left + p.w < 635 &&
            p.top + p.h < 539,
        ),
      ).toBe(true);
    }
  },
);
it("uses the old guide without inference when the speech is outside the title", async () => {
  const scene = setup();
  scene.other.bbox.x = 650;
  const first = draw(scene);
  const { item, acquire } = await preview(scene);
  expect(acquire).not.toHaveBeenCalled();
  expect(decode(item.guide).data.equals(first.data)).toBe(true);
});
it("refuses a cramped syllable and never starts inference", async () => {
  const scene = setup();
  scene.other.bbox.x = 320;
  const { item, acquire } = await preview(scene, true);
  expect(acquire).not.toHaveBeenCalled();
  expect(item.guide).toBeUndefined();
  expect(item.issue).toBe("guide");
});
it("does not accept a model that draws into the wider clearance of the refitted guide", () => {
  const { page, block, source } = setup(),
    initial = new PNG({ ...size });
  initial.data.fill(255);
  const candidate = new PNG({ ...size });
  candidate.data[4 * (80 + 80 * 640) + 3] = 255;
  const check = placeLetteringAroundNeighbors(
    true,
    page,
    block,
    initial,
    source,
    () => ({ layer: candidate, apply: () => {} }),
  );
  expect(check?.(candidate)).toBe(true);
  expect(check?.(new PNG({ width: 641, height: 544 }))).toBe(false);
  expect(check?.(new PNG({ width: 640, height: 543 }))).toBe(false);
  candidate.data[4 * (608 + 70 * 640) + 3] = 1;
  expect(check?.(candidate)).toBe(false);
  candidate.data[4 * (608 + 70 * 640) + 3] = 0;
  candidate.data[4 * (336 + 128 * 640) + 3] = 1;
  expect(check?.(candidate)).toBe(false);
  expect(() =>
    placeLetteringAroundNeighbors(true, page, block, initial, source, () => ({
      layer: candidate,
      apply: () => {},
    })),
  ).toThrow("이웃 대사");
});
it.each(["small", "left", "bottom", "duplicate"])(
  "skips a %s layout before requesting a new guide",
  (mode) => {
    const { page, block, other, source } = setup(),
      drawn = new PNG({ ...size });
    drawn.data.fill(255);
    if (mode === "small") {
      block.bbox.h = 150;
      other.bbox.y = 25;
    }
    if (mode === "left") block.bbox.x = -1;
    if (mode === "bottom") block.bbox.h++;
    if (mode === "duplicate") page.blocks.push({ ...other, id: "two" });
    const refit = vi.fn(() => undefined);
    expect(() =>
      placeLetteringAroundNeighbors(true, page, block, drawn, source, refit),
    ).toThrow("이웃 대사");
    expect(refit).not.toHaveBeenCalled();
  },
);

function band(scene: Scene, w: number, h: number) {
  const { template } = scene;
  template.data.fill(0);
  const stride = Math.ceil(w / 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i =
        x + Math.floor((640 - w) / 2) + (y + Math.floor((544 - h) / 2)) * 640;
      if (x % stride < 0.85 * stride) template.data[4 * i + 3] = 255;
    }
}
function around(
  { source, template, block }: Scene,
  left = 311,
  bottom = 277,
  ink?: number,
) {
  return prepareLetteringPaint(source, template, {
    text: block.translatedText,
    vertical: false,
    brush: { auto: true, ink },
    balloon: { left, bottom },
  });
}
it("measures automatic white ink on the placed brush or the displaced template only", () => {
  const scene = setup("팍!!");
  const { template, source, block } = scene;
  // Dark paper exposes the white band outside the thin black boundary.
  for (let i = 0; i < source.data.length; i += 4)
    if (source.data[i] === 183) source.data.fill(100, i, i + 3);
  const brush = around(scene);
  if (!brush?.paint.brush?.outline) throw new Error("Missing brush outline");
  expect(brush.paint.trim?.band).toBeGreaterThan(0);
  expect(brush.paint.brush.outline.area).toBe(
    Math.round(brush.stats.coverage * size.width * size.height),
  );
  expect(brush.paint.templateOutline).toBeUndefined();
  block.translatedText = "쿵!?";
  const marks = around(scene);
  if (!marks) throw new Error("Missing detached marks");
  expect(marks.paint.brush).toBeUndefined();
  expect(marks.paint.templateOutline).toMatchObject({
    components: 3,
    holes: 0,
    area: Math.round(marks.stats.coverage * size.width * size.height),
  });
  const regular = prepareLetteringPaint(source, template, {
    text: block.translatedText,
    vertical: false,
    brush: { auto: true },
  });
  expect(regular).toBeDefined();
  expect(regular?.paint.templateOutline).toBeUndefined();
});
it("uses the measured first group alone for a single syllable", async () => {
  const scene = setup("악");
  const { item } = await preview(scene, true);
  expect(item.issue).toBeUndefined();
  const parts = ink(decode(item.guide));
  expect(parts.length).toBeGreaterThanOrEqual(3);
  expect(parts.every((p) => p.left > 5 && p.left + p.w < 311)).toBe(true);
  expect(parts.some((p) => p.h >= 190)).toBe(true);
});
it.each([
  ["우르릉!!", 420, 2],
  ["윽!!!", 270, 3],
] as const)(
  "keeps all dots of %s apart and inside the lower margin",
  (text, width, n) => {
    const scene = setup(text);
    band(scene, width, 100);
    const result = around(scene);
    if (!result?.paint.brush) throw new Error("Expected a brush layout");
    const parts = ink(result.layer);
    const dots = parts.filter((p) => p.left > 311 && p.top > 390 && p.h < 40);
    expect(dots).toHaveLength(n);
    expect(dots.every((p) => p.w >= 13 && p.top + p.h < 500)).toBe(true);
    expect(parts.every((p) => p.left + p.w < 311 || p.top > 277)).toBe(true);
    expect(around(scene, 311, 506)).toBeUndefined();
  },
);
it.each(["!!", "？！", "쿵！？", "탁─!"])(
  "retains each detached symbol in %s without crossing the balloon",
  async (text) => {
    const scene = setup(text);
    if (text.length === 2) {
      scene.template.data.fill(0);
      for (let y = 192; y < 352; y++)
        for (let x = 270; x < 370; x++)
          if ((x < 290 || x >= 350) && (y < 308 || y >= 332))
            scene.template.data[(x + y * 640) * 4 + 3] = 255;
    }
    const { item } = await preview(scene);
    expect(item.issue).toBeUndefined();
    const parts = ink(decode(item.guide));
    expect(parts.every((p) => p.left + p.w < 311 || p.top > 277)).toBe(true);
    if (text.length === 2) {
      expect(parts).toHaveLength(4);
      expect(parts.every((p) => p.left + p.w < 311)).toBe(true);
    } else {
      expect(parts).toHaveLength(3);
      expect(parts.filter((p) => p.top > 277)).toHaveLength(2);
    }
  },
);
it("declines to split ambiguous mixed marks or override the chosen ink", () => {
  const scene = setup("팡!?");
  expect(around(scene, 311, 277, 0x111111)).toBeUndefined();
  expect(around(scene, 311, 500)).toBeUndefined();
  expect(around(scene, 120)).toBeUndefined();
  band(scene, 180, 160);
  expect(around(scene)).toBeUndefined();
  for (let y = 192; y < 352; y++)
    for (let x = 197; x < 438; x++)
      scene.template.data[(x + y * 640) * 4 + 3] = 255;
  expect(around(scene)).toBeUndefined();
  scene.block.translatedText = "?!\n!!";
  expect(around(scene)).toBeUndefined();
});
it("keeps an OCR-safe result if the second layout cannot clear the larger shoulder", () => {
  const { page, block, source } = setup();
  const layer = new PNG({ ...size });
  layer.data[(350 + 220 * 640) * 4 + 3] = 255;
  const original = Buffer.from(layer.data);
  const apply = vi.fn();
  const refit = vi.fn(() => ({ layer, apply }));
  const valid = placeLetteringAroundNeighbors(
    true,
    page,
    block,
    layer,
    source,
    refit,
  );
  expect(refit).toHaveBeenCalledTimes(1);
  expect(apply).not.toHaveBeenCalled();
  expect(layer.data.equals(original)).toBe(true);
  expect(valid?.(layer)).toBe(true);
});

it("slides both lines together when the top line needs the space below the next line", () => {
  const { page, block } = setup("쿵\n쿵");
  const image = new PNG({ ...size });
  for (const top of [75, 196])
    for (let y = top; y < top + 115; y++)
      image.data.fill(255, (y * 640 + 40) * 4, (y * 640 + 600) * 4);
  const position = placeLetteringAroundNeighbors(
    true,
    page,
    block,
    image,
    new PNG({ ...size }),
  );
  expect(position?.(image)).toBe(true);
  const parts = ink(image);
  expect(parts).toHaveLength(2);
  expect(parts[0].top).toBeGreaterThanOrEqual(277);
  expect(parts[1].top - parts[0].top).toBe(121);
  expect(parts.every((p) => p.w === 560 && p.h === 115)).toBe(true);
});
function contours() {
  const { source } = material();
  const palette = measureLetteringPalette(source);
  if (!palette) throw new Error("Missing source contours");
  const rays: InkSample[] = [];
  measureBrush(source, palette, rays);
  return { source, palette, rays };
}
it("rejects a weak or conflicting direction of the small strokes", () => {
  const scene = setup();
  expect(around(scene)?.paint.brush).toBeDefined();
  expect(around({ ...scene, ...material(true) })).toBeUndefined();
});
it("requires two well-separated contours projected into the same image", () => {
  const { source, palette, rays } = contours();
  const run = [{ x: 180, y: 200, w: 300, h: 400 }];
  const corner = { left: 311, bottom: 277 };
  const attempt = (samples: InkSample[], x = 1) =>
    descendingMarks(source, palette, samples, { x, y: 1 }, run, corner, 1);
  expect(attempt(rays)?.boxes).toHaveLength(1);
  expect(attempt(rays, 0.75)).toBeUndefined();
  expect(
    attempt(rays.map((s) => (s.x < 311 ? { ...s, y: s.y + 105 } : s))),
  ).toBeUndefined();
  expect(attempt(rays.filter((s) => s.x < 311))).toBeUndefined();
  expect(
    descendingMarks(source, palette, rays, { x: 1, y: 1 }, [], corner, 1),
  ).toBeUndefined();
});
it("refuses to move dots away from measured ink or compress a multi-syllable run", () => {
  const { source, palette, rays } = contours();
  const corner = { left: 311, bottom: 277 },
    scale = { x: 1, y: 1 };
  const mark = { x: 455, y: 330, w: 45, h: 165 };
  for (const w of [48, 130, 160]) {
    const head = { x: 196, y: 200, w, h: w * 1.2 };
    expect(
      descendingMarks(source, palette, rays, scale, [head, mark], corner, 1),
    ).toBeUndefined();
  }
  const scene = setup("다다닥!!");
  band(scene, 330, 100);
  expect(around(scene)).toBeUndefined();
  const wide = { x: 200, y: 185, w: 165, h: 240 };
  const level = [wide, { ...wide, x: 405 }];
  expect(
    descendingMarks(source, palette, rays, scale, level, corner, 2),
  ).toBeUndefined();
});
it("keeps the old template when a symbol group has no ink or no readable size", () => {
  const { source, palette } = contours();
  const box = { x: 200, y: 192, w: 241, h: 160 };
  const columns = new Uint32Array(box.w);
  const fit = (text: string, bottom = 277) =>
    descendingTemplate(
      source,
      palette,
      { x: 1, y: 1 },
      { vertical: false, text, balloon: { left: 311, bottom } },
      columns,
      box,
    );
  expect(fit("탁!?")).toBeUndefined();
  columns.fill(1, 0, 137).fill(1, 169, 185).fill(1, 225);
  expect(fit("탁!?")).toHaveLength(2);
  expect(fit("탁!?", 380)).toBeUndefined();
  expect(
    descendingTemplate(
      source,
      palette,
      { x: 1, y: 1 },
      { text: "!!", vertical: false },
      columns,
      box,
    ),
  ).toBeUndefined();
  const scene = setup("!!!");
  band(scene, 540, 90);
  expect(around(scene)).toBeUndefined();
});

function pointScene(text: string, count: number, pitch = 36) {
  const scene = setup(text);
  const { template } = scene;
  template.data.fill(0);
  for (let n = 0; n < count; n++) {
    const cx = 320 + (n - (count - 1) / 2) * pitch;
    for (let y = -9; y <= 9; y++)
      for (let x = -9; x <= 9; x++) {
        const alpha = Math.max(0, Math.min(1, 8.5 - Math.hypot(x, y)));
        template.data[(cx + x + (300 + y) * 640) * 4 + 3] = Math.round(
          255 * alpha,
        );
      }
  }
  return scene;
}

it.each([
  ["…", 3],
  ["...", 3],
  ["‥", 2],
  ["⋯", 3],
  ["……", 6],
  ["・·•", 3],
] as const)(
  "keeps each point in %s circular and clear of the original bubble",
  async (text, count) => {
    const scene = pointScene(text, count);
    const before = structuredClone(scene.page),
      original = Buffer.from(scene.template.data);
    const { item, acquire } = await preview(scene);
    expect(item.issue).toBeUndefined();
    expect(acquire).not.toHaveBeenCalled();
    const layer = decode(item.guide);
    const parts = ink(layer).sort((a, b) => a.left - b.left);
    expect(parts).toHaveLength(count);
    for (const [i, p] of parts.entries()) {
      expect(Math.abs(p.w - p.h)).toBeLessThan(6);
      expect(p.w).toBeGreaterThan(26);
      expect(p.w).toBeLessThan(100);
      expect(
        p.left > 6 && p.left + p.w < 634 && p.top > 6 && p.top + p.h < 538,
      ).toBe(true);
      if (i) expect(p.top).toBeGreaterThan(parts[i - 1].top);
    }
    for (let y = 0; y < 277; y++)
      for (let x = 315; x < 640; x++)
        if (layer.data[(y * 640 + x) * 4 + 3])
          throw new Error("Ink in the protected corner");
    expect(scene.page).toEqual(before);
    expect(scene.template.data.equals(original)).toBe(true);
  },
);

it("keeps detached stem dots and the original tracking except for excess blank space", () => {
  const scene = pointScene("..！?", 4);
  const { template } = scene;
  template.data.fill(0);
  const columns = new Uint32Array(150);
  for (const center of [250, 275, 300, 375]) {
    for (let y = 0; y < 88; y++)
      for (let x = -6; x <= 6; x++) {
        const stem = center >= 300 && Math.abs(x) <= 4 && y < 59;
        const point = x * x + (y - 81) ** 2 <= 36;
        if (stem || point) {
          template.data[(center + x + (220 + y) * 640) * 4 + 3] = 255;
          columns[center + x - 244]++;
        }
      }
  }
  const spans = columns.slice(0, 138);
  const box = { x: 244, y: 220, w: spans.length, h: 88 };
  const layout = {
    text: scene.block.translatedText,
    vertical: false,
    brush: { auto: true },
  };
  const plan = pointSequence(layout, box, spans);
  expect(plan?.runs.map((r) => r.gap).slice(0, 2)).toEqual([12, 12]);
  expect(plan?.runs[2].gap).toBeGreaterThan(24);
  expect(plan?.runs[2].gap).toBeLessThan(62);
  const result = around(scene);
  if (!result) throw new Error("No mixed punctuation");
  const parts = ink(result.layer);
  expect(parts).toHaveLength(6);
  const stems = parts.filter((v) => v.h > 65),
    dots = parts.filter((v) => v.h <= 65);
  expect(stems).toHaveLength(2);
  expect(dots).toHaveLength(4);
  for (const line of stems)
    expect(
      dots.some(
        (p) => p.top > line.top + line.h && Math.abs(p.left - line.left) < 19,
      ),
    ).toBe(true);
});

it("requires the rendered columns to confirm automatic horizontal punctuation", () => {
  const pair = new Uint32Array(35).fill(12, 0, 12).fill(12, 23);
  const box = { x: 100, y: 200, w: 35, h: 12 };
  const layout = { text: "‥", vertical: false, brush: { auto: true } };
  const inspect = (text: string, columns = pair) =>
    pointSequence({ ...layout, text }, box, columns);
  expect(inspect("‥")?.width).toBe(35);
  expect(inspect("·!")?.mixed).toBe(true);
  expect(inspect("？·")?.mixed).toBe(true);
  for (const text of ["", "…", ".", "한.", ".+", ".A", ".1", "!?", ".\n."])
    expect(inspect(text)).toBeUndefined();
  for (const edit of [
    { vertical: true },
    { brush: { auto: false } },
    { brush: { auto: true, ink: 0xffffff } },
  ])
    expect(pointSequence({ ...layout, ...edit }, box, pair)).toBeUndefined();
  for (const columns of [
    pair.slice().fill(0, 0, 11),
    pair.slice().fill(10, 12, 22),
    pair.slice().fill(1, 0, 12),
    pair.slice().fill(24, 0, 12),
  ])
    expect(inspect("‥", columns)).toBeUndefined();
  expect(inspect(".!", pair.slice().fill(1, 23))).toBeUndefined();
  const block = setup().block;
  for (const text of ["!", "?", ".", "…", "・!", ".！?", "⋯"])
    expect(punctuationPlacement({ ...block, translatedText: text }, true)).toBe(
      "refit",
    );
  for (const text of ["", "?!", "팍!!", "쾅.", ".A", ".\n.", ".1"])
    expect(
      punctuationPlacement({ ...block, translatedText: text }, true),
    ).toBeUndefined();
});

it("retains the previous guide when punctuation has manual sizing, alignment, background or inset", async () => {
  const scene = pointScene("...", 3);
  const manual = { ...scene.block, autoFitText: false };
  const planned = (text: string) =>
    punctuationPlacement({ ...manual, translatedText: text }, true);
  expect(planned("!")).toBeUndefined();
  expect(planned("..!?")).toBe("keep");
  expect(
    punctuationPlacement({ ...scene.block, fontSizeIntent: "manual" }, true),
  ).toBe("keep");
  expect(
    punctuationPlacement(
      { ...scene.block, fontSizeIntent: "manual", autoFitText: true },
      true,
    ),
  ).toBe("refit");
  expect(
    punctuationPlacement({ ...scene.block, textBackgroundEnabled: true }, true),
  ).toBe("keep");
  expect(
    punctuationPlacement(
      { ...scene.block, bubbleLayoutPaddingRatio: 0.03 },
      true,
    ),
  ).toBe("keep");
  expect(
    punctuationPlacement({ ...scene.block, textAlign: "right" }, true),
  ).toBe("keep");
  expect(
    punctuationPlacement({ ...scene.block, textRole: "ordinary" }, true),
  ).toBe("keep");
  expect(
    punctuationPlacement(
      { ...scene.block, textColor: "#FCFCFC", translatedText: "!" },
      true,
    ),
  ).toBeUndefined();
  expect(
    punctuationPlacement({ ...scene.block, textColor: "#FCFCFC" }, true),
  ).toBe("keep");
  expect(punctuationPlacement(scene.block, false)).toBeUndefined();
  Object.assign(scene.block, manual);
  const layer = draw(scene);
  placeLetteringAroundNeighbors(
    true,
    scene.page,
    scene.block,
    layer,
    scene.source,
  );
  const { item } = await preview(scene);
  expect(decode(item.guide).data.equals(layer.data)).toBe(true);
});

it("rejects ambiguous gaps, black and multicolor sources, and a crop too short to fit", () => {
  const { source, palette } = contours();
  const layout = {
    text: "‥",
    vertical: false,
    brush: { auto: true },
    balloon: { left: 311, bottom: 277 },
  };
  const box = { x: 200, y: 200, w: 30, h: 12 };
  const columns = new Uint32Array(30).fill(12, 0, 12).fill(12, 18);
  const fit = (p: typeof palette) =>
    descendingTemplate(source, p, { x: 1, y: 1 }, layout, columns, box);
  expect(
    fit({ ...palette, inks: [...palette.inks, ...palette.inks] }),
  ).toBeUndefined();
  expect(
    fit({ ...palette, inks: [{ ...palette.inks[0], hue: -2 }] }),
  ).toBeUndefined();
  expect(
    pointSequence(
      layout,
      box,
      columns.slice().fill(12, 12, 14).fill(12, 16, 18),
    ),
  ).toBeUndefined();
  const run = pointSequence(layout, box, columns);
  if (!run) throw new Error("Missing dot sequence");
  const head = { x: 200, y: 200, w: 270, h: 310 },
    marks = { x: 490, y: 420, w: 270, h: 230 };
  expect(
    pointTemplate(
      box,
      palette,
      { x: 1, y: 1 },
      { left: 150, bottom: 541 },
      { head, marks },
      run,
    ),
  ).toBeUndefined();
});
