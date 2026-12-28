import { expect, it } from "vitest";
import {
  createEmptyPatternMaskContext,
  pasteMeasuredPaper,
} from "../src/main/inpainting/patternMaskContext";
import { illustratedTitleOptions } from "../src/main/inpainting/patternEngineRunner";
import { captionParts } from "../src/main/inpainting/ideogramSoundTip";
import { maskComponents } from "../src/main/inpainting/rasterMasks";
import { pixelsToBbox } from "../src/shared/bboxNormalization";
import {
  at,
  box,
  fixture,
  frames,
  height,
  width,
} from "./ideogramTitleRow.fixture";

const region = frames[1],
  edge = region.y + region.h - 1;
const paper = [64, 86, 99, 255],
  light = [188, 202, 219, 255],
  shadow = [5, 8, 14, 255];

it.each([4, 191, 192, 208, 227])(
  "keeps a fixed 12-pixel gap threshold and the normal caption cutoff at height %i",
  (h) => {
    const w = 16,
      squared = new Uint8Array(w * h);
    for (const [part, count] of [11, 12, 13].entries())
      for (let i = 0; i < count; i++)
        squared[part * 6 + (i % 4) + Math.floor(i / 4) * w] =
          (1 + (i % 4)) ** 2;
    const before = squared.slice();
    const gaps = captionParts(squared, w, h, 12);
    expect(gaps.map(({ area }) => area)).toEqual([13, 12]);
    expect(gaps).toEqual(maskComponents(squared, w, h, 12));
    expect(captionParts(squared, w, h)).toEqual(
      maskComponents(squared, w, h, Math.max(8, Math.floor(h / 16))),
    );
    expect(squared).toEqual(before);
  },
);
function sample(halo = light, ground = paper) {
  const s = fixture(1);
  s.parent.bbox = box(56, 53, 552, 204);
  s.title.box = [56, 53, 608, 257];
  s.seal();
  s.fill(0, 0, width, height, ground);
  s.fill(120, edge - 24, 220, 32, halo);
  const result = Buffer.from(s.bitmap);
  const c = createEmptyPatternMaskContext(width, height);
  c.validationBlockIds = [s.b.id];
  c.inpaintWindowGroupIds = [[]];
  c.inpaintSpeechBubbleWindows = [false];
  c.inpaintCompositeFeatherPx = [8];
  const data = new Uint8Array(region.w * region.h).fill(1);
  const owner = { bounds: region, data };
  const rule = { bounds: region, data: data.slice() };
  c.inpaintCompositeMasks = c.validationWindowMasks = [owner];
  c.inpaintWindowMasks = c.inpaintWindowConstraints = [rule];
  for (let y = region.y; y <= edge; y++) {
    const l = at(region.x, y);
    c.pageMask.fill(1, l, l + region.w);
    result.fill(Buffer.from(ground), 4 * l, 4 * (l + region.w));
  }
  const read = (x: number, dy = 0) => result[4 * at(x, edge - dy)];
  const edit = {
    page: s.page,
    options: {
      ...s.options,
      inpaintingEngine: { model: "ideogram-4.6-q4" as const },
    },
    working: { bitmap: s.bitmap, width, height, assetPath: s.page.imagePath },
    runner: { illustratedTitleOptions },
  };
  const paste = () => pasteMeasuredPaper(c, result, width, edit);
  return { c, edit, result, paste, s, owner, rule, read };
}
it.each([light, shadow].map((halo) => [halo]))(
  "feathers a new colour jump toward the adjacent tone %j",
  async (halo) => {
    const { s, read, result, paste, c } = sample(halo);
    const before = Buffer.from(s.bitmap),
      mask = Buffer.from(c.pageMask);
    await paste();
    expect(Math.abs(read(220) - halo[0])).toBeLessThan(12);
    expect(read(220, -1)).toBe(halo[0]);
    expect(read(220, 28)).toBe(paper[0]);
    expect(read(500)).toBe(paper[0]);
    expect(mask.equals(c.pageMask)).toBe(true);
    expect(before.equals(s.bitmap)).toBe(true);
    for (let i = 1; i < 29; i++)
      expect(Math.abs(read(220, i) - read(220, i - 1))).toBeLessThanOrEqual(14);
    const first = Buffer.from(result);
    await paste();
    expect(first.equals(result)).toBe(true);
  },
);
it("keeps the mask, unowned pixels, previous ink and source line crossings intact", async () => {
  const { s, read, result, paste, c, owner, rule } = sample();
  const slot = (x: number) => (region.h - 1) * region.w + x - region.x;
  c.pageMask[at(158, edge)] = 0;
  owner.data[slot(184)] = 0;
  rule.data[slot(213)] = 0;
  s.fill(257, edge - 16, 1, 17, shadow);
  s.fill(299, edge, 1, 1, shadow);
  result.set(shadow, 4 * at(299, edge));
  const before = Buffer.from(result),
    mask = Buffer.from(c.pageMask);
  const hard = Buffer.from(rule.data),
    core = Buffer.from(owner.data);
  await paste();
  expect(read(130)).toBeGreaterThan(paper[0]);
  for (const x of [158, 184, 213, 257, 299])
    expect(read(x)).toBe(before[4 * at(x, edge)]);
  expect(mask.equals(c.pageMask)).toBe(true);
  expect(hard.equals(rule.data)).toBe(true);
  expect(core.equals(owner.data)).toBe(true);
});
it("does not recover the shape of a hidden stroke or blur a generated line", async () => {
  const a = sample(),
    b = sample();
  a.s.fill(202, edge - 10, 22, 4, shadow);
  b.s.fill(204, edge - 12, 5, 8, light);
  for (const q of [a, b]) {
    q.result.set(shadow, 4 * at(210, edge - 5));
    await q.paste();
    expect(q.read(209, 5) - q.read(210, 5)).toBe(paper[0] - shadow[0]);
  }
  expect(a.result.equals(b.result)).toBe(true);
});

function gradientStrip(d: number, dark = false) {
  const rim = dark ? [32, 39, 48, 255] : light;
  const q = sample(rim, dark ? [113, 130, 147, 255] : paper);
  const inner = rim.map((v, c) => (c === 3 ? v : v - d));
  q.s.fill(120, edge - 24, 220, 25, inner);
  return q;
}

it("softens the shoulders of a light rim without crossing a hole or tracing hidden ink", async () => {
  const flat = gradientStrip(6),
    falling = gradientStrip(7),
    ink = gradientStrip(7);
  ink.s.fill(207, edge - 13, 18, 6, shadow);
  for (const q of [flat, falling, ink]) {
    q.owner.data[(region.h - 1) * region.w + 230 - region.x] = 0;
    const owner = q.owner.data.slice();
    await q.paste();
    expect(q.owner.data).toEqual(owner);
    expect(q.read(230)).toBe(paper[0]);
    expect(q.read(230, -1)).toBe(light[0]);
    expect(q.read(230, 28)).toBe(paper[0]);
  }
  expect(falling.result.equals(ink.result)).toBe(true);
  expect(falling.read(222)).toBeLessThan(flat.read(222) - 12);
  expect(falling.read(222)).toBeGreaterThan(paper[0]);
  for (let y = 0; y < 28; y++)
    for (let x = 210; x < 250; x++) {
      const v = falling.read(x, y);
      expect(Math.abs(v - falling.read(x + 1, y))).toBeLessThanOrEqual(14);
      expect(Math.abs(v - falling.read(x, y + 1))).toBeLessThanOrEqual(14);
    }
});

it("attenuates a broad inward darkening, excluding large source contrasts before measuring the slope", async () => {
  const down = gradientStrip(24, true),
    up = gradientStrip(-24, true),
    smooth = gradientStrip(0, true);
  for (const q of [down, up, smooth]) await q.paste();
  expect(up.result.equals(smooth.result)).toBe(true);
  expect(down.read(220, 4)).toBeGreaterThan(smooth.read(220, 4) + 20);
  expect(down.read(220, 4)).toBeLessThan(113);
  expect(down.read(220, -1)).toBe(32);
  for (const contrast of [-128, -25, 25]) {
    const q = gradientStrip(contrast, true);
    const before = Buffer.from(q.result);
    await q.paste();
    expect(q.result.equals(before)).toBe(true);
  }
});

it("handles opposite tones on adjoining edges and ignores a detached dot", async () => {
  const { s, paste, read } = sample();
  const { x, y, w } = region;
  s.fill(120, y - 8, 220, 32, shadow);
  s.fill(x - 8, y + 72, 32, 52, light);
  s.fill(x + w - 24, y + 84, 32, 44, shadow);
  s.fill(460, edge - 3, 2, 6, light);
  await paste();
  expect(read(220, edge - y)).toBeLessThan(18);
  expect(read(x, 90)).toBeGreaterThan(175);
  expect(read(x + w - 1, 90)).toBeLessThan(18);
  expect(read(x + w, 90)).toBe(shadow[0]);
  expect(read(460)).toBe(paper[0]);
  expect(read(460, -1)).toBe(light[0]);
});

it("leaves a full-width seam intact when its correction exceeds the strip budget", async () => {
  const { s, edit, c } = sample();
  const w = 1900;
  const wide = { ...region, x: 0, w };
  s.b.bbox = pixelsToBbox(wide, w, height);
  s.review.manualRegions[1].bbox = { ...s.b.bbox };
  s.page.width = s.seg.imageWidth = edit.working.width = w;
  s.side.bbox = box(5, 100, 40, 96);
  s.seg.detections[1].box = [1, 88, 47, 208];
  s.seal();
  const source = Buffer.alloc(4 * w * height, Buffer.from(paper));
  const start = edge * w + 200;
  for (let row = -24; row <= 1; row++) {
    const from = 4 * (start + row * w);
    source.fill(Buffer.from(light), from, from + 4 * 800);
  }
  edit.working.bitmap = source;
  const result = Buffer.from(source);
  result.fill(Buffer.from(paper), 4 * region.y * w, 4 * (edge + 1) * w);
  const before = Buffer.from(result);
  const data = new Uint8Array(wide.w * wide.h).fill(1);
  const owner = { bounds: wide, data };
  c.validationWindowMasks = c.inpaintCompositeMasks = [owner];
  c.inpaintWindowConstraints = c.inpaintWindowMasks = [owner];
  c.pageMask = new Uint8Array(w * height);
  c.pageMask.set(data, wide.y * w);
  await pasteMeasuredPaper(c, result, w, edit);
  expect(before.equals(result)).toBe(true);
});

type Input = ReturnType<typeof sample>;
const rejected: ((q: Input) => void)[] = [
  ({ s }) => {
    s.page.inpaintMaskPath = "previous-mask.png";
  },
  ({ s }) => {
    s.page.inpaintedImagePath = "previous-page.png";
  },
  ({ s }) => {
    s.page.maskProvenance = "actual-mask";
  },
  ({ s }) => {
    s.review.manualRegions.pop();
  },
  ({ s }) => {
    s.a.bbox = s.b.bbox;
  },
  ({ s }) => {
    s.title.box = [156, edge - 20, 250, edge + 20];
  },
  ({ s }) => {
    s.b.sourceDirection = "vertical";
  },
  ({ c }) => {
    c.inpaintWindowGroupIds[0] = ["shared"];
  },
  ({ c }) => {
    c.inpaintWindowConstraints[0] = null;
  },
  ({ rule, result }) => {
    rule.data = result.subarray(0, rule.data.length);
  },
  ({ c }) => {
    c.inpaintSpeechBubbleWindows[0] = true;
  },
  ({ s }) => {
    s.fill(120, edge, 220, 1, shadow);
  },
  ({ s }) => {
    s.fill(120, edge - 24, 220, 32, [240, 12, 19, 255]);
  },
  ({ s }) => {
    s.fill(120, edge - 24, 110, 32, shadow);
  },
  ({ s }) => {
    s.fill(120, edge - 24, 210, 32, paper);
  },
  ({ s }) => {
    s.fill(region.x, edge - 24, region.w, 32, light);
  },
  ({ s }) => {
    s.bitmap[4 * at(203, edge + 1) + 3] = 0;
  },
  ({ result }) => {
    result[4 * at(181, edge - 3) + 3] = 0;
  },
];
it("leaves protected edits, old edges and inconsistent colour evidence untouched", async () => {
  for (const invalidate of rejected) {
    const q = sample();
    invalidate(q);
    const below = 4 * at(0, edge + 1);
    q.s.bitmap.copy(q.result, below, below);
    const before = Buffer.from(q.result);
    await q.paste();
    expect(q.result.equals(before), invalidate.toString()).toBe(true);
  }
  const mono = sample([198, 198, 198, 255], [110, 110, 110, 255]);
  const before = Buffer.from(mono.result);
  await mono.paste();
  expect(mono.result.equals(before)).toBe(true);
});

// A smaller, off-centre title with an unprinted margin on all four sides.
const leaf = [91, 194, 164, 255],
  cool = [119, 154, 105, 255],
  white = [248, 251, 244, 255];
function tinted() {
  const q = sample(leaf, leaf);
  const { s, owner, rule, c, result } = q;
  const area = { ...region, h: 160 };
  s.b.bbox = pixelsToBbox(area, width, height);
  s.review.manualRegions[1].bbox = { ...s.b.bbox };
  s.seal();
  s.fill(190, 364, 280, 68, white);
  owner.bounds = rule.bounds = area;
  owner.data = new Uint8Array(area.w * area.h);
  rule.data = owner.data.slice();
  c.pageMask.fill(0);
  for (let y = 332; y < 472; y++) {
    const offset = (y - area.y) * area.w - area.x;
    rule.data.fill(1, offset + 172, offset + 508);
    c.pageMask.fill(1, at(172, y), at(508, y));
    if (y >= 340 && y < 464) owner.data.fill(1, offset + 180, offset + 500);
    for (let x = 172; x < 508; x++) {
      const fade = Math.min(
        1,
        (x - 172) / 8,
        (508 - x) / 8,
        (y - 332) / 8,
        (472 - y) / 8,
      );
      result.set(
        cool.map((v, k) => Math.round(fade * v + (1 - fade) * leaf[k])),
        4 * at(x, y),
      );
    }
  }
  return q;
}
it("matches a flat colour cast across a soft title edge without colouring nearby pencil or leaf veins", async () => {
  const { s, owner, rule, c, result, paste } = tinted();
  const lines = [
    [20, 20, 20, 255],
    [68, 72, 70, 255],
    [44, 93, 55, 255],
    [98, 137, 110, 255],
    [216, 216, 216, 255],
  ];
  for (const [k, ink] of lines.entries())
    for (let x = 173; x <= 210; x++) result.set(ink, 4 * at(x, 352 + 16 * k));
  result.set(leaf, 4 * at(182, 440));
  c.pageMask[at(178, 442)] = 0;
  const before = Buffer.from(result);
  const views = [s.bitmap, c.pageMask, owner.data, rule.data];
  const copies = views.map((a) => Buffer.from(a));
  await paste();
  expect(result[4 * at(181, 376) + 2]).toBeGreaterThan(140);
  expect(result[4 * at(178, 376) + 2]).toBeGreaterThan(
    before[4 * at(178, 376) + 2],
  );
  for (const [i, a] of copies.entries()) expect(a.equals(views[i])).toBe(true);
  for (const [k, ink] of lines.entries())
    for (let x = 173; x <= 210; x++) {
      const p = 4 * at(x, 352 + 16 * k);
      expect([...result.subarray(p, p + 4)]).toEqual(ink);
    }
  for (let i = 0; i < c.pageMask.length; i++) {
    const p = i * 4;
    if (before.readUInt32LE(p) === result.readUInt32LE(p)) continue;
    if (
      !c.pageMask[i] ||
      before[p + 3] !== result[p + 3] ||
      s.bitmap.readUInt32LE(p) === result.readUInt32LE(p) ||
      s.bitmap.readUInt32LE(p) === before.readUInt32LE(p)
    )
      throw new Error(
        "Changed a protected pixel or invalidated mask ownership",
      );
  }
});
it("requires fresh reviewed lettering, a shared feather and strong local colour evidence", async () => {
  const reject: ((q: Input) => void)[] = [
    ({ c }) => {
      c.inpaintCompositeFeatherPx = [0];
    },
    ({ owner, rule }) => {
      owner.data = rule.data.slice();
    },
    ({ rule }) => {
      rule.data.fill(1);
    },
    ({ s }) => {
      s.page.inpaintMaskPath = "previous.png";
    },
    ({ s }) => {
      s.bitmap[4 * at(187, 372) + 3] = 0;
    },
    ({ result }) => {
      result[4 * at(187, 372) + 3] = 0;
    },
    ({ c }) => {
      c.pageMask[at(187, 372)] = 0;
    },
    ({ rule }) => {
      rule.data[(372 - region.y) * region.w + 187 - region.x] = 0;
    },
    ({ s }) => {
      s.fill(190, 364, 280, 68, leaf);
    },
    ({ s, result }) => {
      s.bitmap.copy(result, 4 * at(0, 400), 4 * at(0, 400), 4 * at(0, 432));
    },
    ({ s }) => {
      s.fill(170, 330, 340, 146, [127, 166, 112, 255]);
      s.fill(190, 364, 280, 68, white);
    },
    ({ s }) => {
      s.fill(170, 330, 340, 146, [62, 208, 202, 255]);
      s.fill(190, 364, 280, 68, white);
    },
  ];
  for (const invalidate of reject) {
    const q = tinted();
    invalidate(q);
    const before = Buffer.from(q.result);
    await q.paste();
    expect(before.equals(q.result), invalidate.toString()).toBe(true);
  }
});

function inset(size = 5, change = leaf, rows = size) {
  const q = tinted();
  const { owner, result, s } = q;
  const slot = (x: number, y: number) =>
    x + 300 - region.x + (385 + y - region.y) * region.w;
  s.fill(298, 383, size + 4, rows + 4, change);
  const points: number[] = [];
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < size; x++) {
      owner.data[slot(x, y)] = 0;
      const p = 4 * at(300 + x, 385 + y);
      const remaining = Math.min(8, x + 1, y + 1, size - x, rows - y) / 8;
      result.set(
        cool.map((v, k) => Math.round(v + remaining * (change[k] - v))),
        p,
      );
      points.push(p);
    }
  return { ...q, slot, points };
}

it("recovers the generated colour in a closed feather gap within byte rounding", async () => {
  const { s, result, paste, points, c, owner, rule } = inset();
  const views = [s.bitmap, c.pageMask, owner.data, rule.data];
  const copies = views.map((a) => Buffer.from(a));
  await paste();
  for (const p of points) {
    for (let k = 0; k < 3; k++)
      expect(Math.abs(result[p + k] - cool[k])).toBeLessThanOrEqual(1);
    expect(result[p + 3]).toBe(255);
  }
  for (const [i, a] of copies.entries()) expect(a.equals(views[i])).toBe(true);
});

it("leaves an otherwise closed gap within one feather of the selection boundary unchanged", async () => {
  const { owner, rule, result, paste, s, c, slot } = inset();
  s.fill(80, 360, 32, 60, white);
  s.fill(81, 383, 9, 9, leaf);
  const points: number[] = [];
  for (let y = 360; y < 420; y++)
    for (let x = 80; x < 112; x++) {
      const i = at(x, y),
        m = slot(x - 300, y - 385);
      c.pageMask[i] = rule.data[m] = owner.data[m] = 1;
      result.set(cool, 4 * i);
      if (x < 83 || x > 87 || y < 385 || y > 389) continue;
      owner.data[m] = 0;
      result.writeUInt32LE(result.readUInt32LE(4 * at(x + 217, y)), 4 * i);
      points.push(4 * i);
    }
  const before = Buffer.from(result);
  await paste();
  for (const p of points)
    expect(result.readUInt32LE(p)).toBe(before.readUInt32LE(p));
});

it("rejects an entire gap for an open path, missing ownership, weak colour, a line or unsafe inversion", async () => {
  const cases = [
    inset(13),
    inset(35, leaf, 3),
    inset(5, [120, 131, 108, 255]),
    inset(5, [113, 182, 137, 255]),
    inset(7, [59, 194, 155, 255]),
  ];
  for (const invalidate of [
    (q: ReturnType<typeof inset>) => {
      for (let y = -46; y <= 0; y++) q.owner.data[q.slot(2, y)] = 0;
    },
    (q: ReturnType<typeof inset>) => {
      q.rule.data[q.slot(2, 2)] = 0;
    },
    (q: ReturnType<typeof inset>) => {
      q.c.pageMask[at(302, 387)] = 0;
    },
    (q: ReturnType<typeof inset>) => {
      q.s.bitmap[4 * at(302, 387) + 3] = 0;
    },
    (q: ReturnType<typeof inset>) => {
      q.result[4 * at(302, 387) + 3] = 0;
    },
    (q: ReturnType<typeof inset>) => {
      q.s.bitmap.set(shadow, 4 * at(302, 387));
    },
    (q: ReturnType<typeof inset>) => {
      q.s.fill(264, 360, 78, 78, leaf);
    },
  ]) {
    const q = inset();
    invalidate(q);
    cases.push(q);
  }
  for (const [i, q] of cases.entries()) {
    const before = Buffer.from(q.result);
    await q.paste();
    for (const p of q.points)
      expect(q.result.readUInt32LE(p), String(i)).toBe(before.readUInt32LE(p));
  }
});
