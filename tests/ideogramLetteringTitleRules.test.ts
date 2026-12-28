import { PNG } from "pngjs";
import { assert, expect, it } from "vitest";
import {
  printTitleRules,
  ruledTitleCells,
} from "../src/main/pipeline/ideogramLetteringTitleRules";
import { titleGroups } from "../src/main/pipeline/ideogramLetteringTitleReading";
import { columnSamples } from "../src/main/pipeline/ideogramLetteringTitlePanels";
import { titleTracks } from "../src/main/pipeline/ideogramLetteringTitleTrack";
import { titleColumns } from "../src/main/pipeline/ideogramLetteringColumns";

const size = { width: 320, height: 240 };
const paper = [35, 52, 70, 255];
const white = [236, 249, 227, 255];
const centers = [44, 120, 196];
const gaps = [82, 158];
const index = (img: PNG, x: number, y: number) => 4 * (y * img.width + x);
const alpha = (img: PNG, x: number, y: number) =>
  img.data[index(img, x, y) + 3];

function bar(
  img: PNG,
  x: number,
  y: number,
  w: number,
  h: number,
  rgba: number[],
) {
  const pixel = Buffer.from(rgba);
  for (let j = y; j < y + h; j++)
    img.data.fill(pixel, index(img, x, j), index(img, x + w, j));
}
function cross(img: PNG, x: number, y: number) {
  bar(img, x - 14, y - 3, 28, 6, white);
  bar(img, x - 3, y - 15, 6, 30, white);
}
function title(slope = 0) {
  const src = new PNG(size),
    clean = new PNG(size),
    layer = new PNG(size);
  src.data.fill(Buffer.from(paper));
  clean.data.set(src.data);
  const lanes = centers.map((y) => ({
    x: 16,
    y: y - 24,
    w: 288,
    h: 48,
    reverse: true,
    slope,
  }));
  for (const base of centers)
    for (let x = 40; x <= 280; x += 48) {
      const y = base + Math.round(slope * (x - 160));
      cross(src, x, y);
      cross(layer, x, y);
    }
  return { src, clean, layer, lanes };
}
type Fixture = ReturnType<typeof title>;

function line(
  img: PNG,
  y: number,
  slope = 0,
  color = white,
  start = 32,
  end = 288,
) {
  for (let x = start; x < end; x++) {
    const j = y + Math.round(slope * (x - 160));
    img.data.set(color, index(img, x, j));
  }
}
function pair(slope = 0) {
  const f = title(slope);
  for (const y of gaps) line(f.src, y, slope);
  return f;
}
function print(f: Fixture) {
  return printTitleRules(f.layer, f.src, f.clean, size, f.lanes);
}
function unchanged(f: Fixture) {
  const before = Buffer.from(f.layer.data);
  expect(print(f)).toBe(f.layer);
  expect(f.layer.data.equals(before)).toBe(true);
}
function reject(change: (q: Fixture) => unknown) {
  const f = pair();
  change(f);
  unchanged(f);
}

it.each([0, -0.13, 0.08])(
  "restores two erased hairlines at slope %s without redrawing the type",
  (slope) => {
    const f = pair(slope);
    const { src, clean, layer } = f;
    const before = Buffer.from(layer.data);
    const source = Buffer.from(src.data),
      background = Buffer.from(clean.data);
    expect(print(f)).toBe(layer);
    expect(src.data.equals(source)).toBe(true);
    expect(clean.data.equals(background)).toBe(true);
    for (const y of gaps)
      for (const x of [34, 160, 285]) {
        const at = Math.round(y + slope * (x - 160));
        expect(alpha(layer, x, at)).toBeGreaterThan(105);
        expect(alpha(layer, x, at + 2)).toBe(0);
        expect(alpha(layer, x, at - 2)).toBe(0);
      }
    expect(before.some((v, i) => !!v && v !== layer.data[i])).toBe(false);
    unchanged(f);
  },
);

it("keeps the measured endpoints, tint and line thickness on a larger output grid", () => {
  const f = title();
  for (const y of gaps) bar(f.src, 32, y, 256, 2, white);
  const layer = new PNG({ width: 640, height: 480 });
  for (const y of centers)
    for (let x = 40; x <= 280; x += 48) cross(layer, 2 * x, 2 * y);
  for (const l of f.lanes) Reflect.deleteProperty(l, "slope");
  printTitleRules(layer, f.src, f.clean, size, f.lanes);
  const i = index(layer, 320, 164);
  expect([...layer.data.subarray(i, i + 4)]).toEqual(white);
  expect(alpha(layer, 320, 165)).toBe(255);
  expect(alpha(layer, 63, 164)).toBe(0);
  expect(alpha(layer, 64, 164)).toBe(255);
  expect(alpha(layer, 574, 164)).toBe(255);
  expect(alpha(layer, 575, 164)).toBe(0);
});

it("moves a straight separator off a glyph fringe and draws under a faint coloured halo", () => {
  const q = pair();
  bar(q.layer, 155, 80, 6, 3, [215, 248, 235, 8]);
  bar(q.layer, 88, 151, 9, 15, [68, 128, 77, 8]);
  const before = Buffer.from(q.layer.data);
  print(q);
  expect(alpha(q.layer, 155, 82)).toBe(8);
  expect(alpha(q.layer, 155, 85)).toBeGreaterThan(200);
  expect(alpha(q.layer, 92, 158)).toBe(255);
  expect(q.layer.data[index(q.layer, 92, 158)]).toBeLessThan(white[0]);
  expect(q.layer.data[index(q.layer, 92, 158)]).toBeGreaterThan(
    before[index(q.layer, 92, 158)],
  );
});

it("leaves every row alone if one gap is occupied or the translated title is missing", () => {
  reject(({ layer }) => layer.data.fill(0));
  reject(({ layer }) => bar(layer, 160, 144, 3, 30, white));
  reject(({ layer }) => bar(layer, 160, 144, 3, 30, [0, 0, 0, 45]));
  reject(({ layer }) => line(layer, 158));
  reject(({ lanes }) => lanes.pop());
  reject(({ lanes }) => lanes.push(...lanes));
  reject(({ lanes }) => (lanes[2].reverse = false));
  reject(({ lanes }) => (lanes[2].h = 12));
  reject(({ lanes }) => (lanes[0].slope = 0.6));
});

it("requires matching source and cleaned rasters and a large horizontal crop", () => {
  const { layer, src, clean, lanes } = pair();
  const old = Buffer.from(layer.data);
  for (const missing of [
    undefined,
    new PNG({ width: 318, height: 240 }),
    new PNG({ width: 320, height: 50 }),
  ])
    printTitleRules(layer, src, missing, size, lanes);
  for (const target of [
    { width: 160, height: 240 },
    { width: 600, height: 64 },
  ])
    printTitleRules(layer, src, clean, target, lanes);
  const small = new PNG({ width: 196, height: 176 });
  printTitleRules(layer, small, small, small, lanes);
  expect(layer.data.equals(old)).toBe(true);
});

it("does not infer a missing second line or copy surviving and shifted background rules", () => {
  const f = title();
  unchanged(f);
  line(f.src, gaps[0]);
  unchanged(f);
  reject(({ clean }) => line(clean, 158));
  reject(({ clean }) => line(clean, 157, 0, [155, 155, 155, 255]));
  reject(({ clean }) => line(clean, 82, 0, [0, 0, 0, 0]));
  reject(({ src }) => line(src, 82, 0, [245, 245, 245, 85]));
  reject(({ src }) => line(src, 82, 0, [255, 255, 124, 255]));
  reject(({ src }) => line(src, 82, 0, [192, 242, 226, 255]));
  reject(({ src }) => line(src, 82, 0, [202, 252, 222, 255]));
  reject(({ src }) => line(src, 82, 0, [209, 227, 215, 255]));
});

it("rejects panel edges, neighbouring rows of strokes, double rules and broken decorations", () => {
  reject(({ src }) => bar(src, 32, 80, 256, 7, white));
  reject(({ src }) => line(src, 86));
  reject(({ src }) => line(src, 82, 0, white, 0, 320));
  reject(({ src }) => bar(src, 138, 82, 9, 1, paper));
  reject(({ src }) => bar(src, 138, 82, 20, 1, paper));
  reject(({ src }) => {
    for (const y of [81, 83]) line(src, y, 0, [193, 193, 193, 255]);
  });
  reject(({ src }) => {
    line(src, 82, 0, paper);
    for (let x = 32; x < 288; x++)
      src.data.set(white, index(src, x, x % 2 ? 81 : 83));
  });
  reject(({ src }) => {
    line(src, 82, 0, paper);
    for (let x = 32; x < 288; x++)
      src.data.set(white, index(src, x, x % 2 ? 79 : 85));
  });
});

it("demands two parallel rules of the same style in the correct interline gaps", () => {
  for (const [slope, y] of [
    [0.018, 158],
    [0.04, 158],
    [0, 164],
  ]) {
    const f = title();
    line(f.src, 82);
    line(f.src, y, slope);
    unchanged(f);
  }
  reject(({ src }) => line(src, 158, 0, paper, 32, 82));
  reject(({ src }) => line(src, 158, 0, paper, 238, 288));
  reject(({ lanes }) => (lanes[1].slope = 0.04));
});

it("keeps the print untouched if there is no room for the margins on a small grid", () => {
  for (const output of [
    { width: 12, height: 96 },
    { width: 96, height: 4 },
  ]) {
    const f = pair();
    f.layer = new PNG(output);
    bar(f.layer, 0, 0, Math.round(output.width / 4), output.height, white);
    unchanged(f);
  }
});

it("applies the separators to a measured three-row composition", () => {
  const { src, clean, layer } = pair();
  for (const img of [src, layer])
    for (const y of centers)
      for (let x = 40; x <= 280; x += 48)
        for (const dy of [-9, 9]) bar(img, x - 14, y + dy - 3, 28, 7, white);
  const plan = titleColumns(
    src,
    "하늘 아래\n별이 빛나\n달이 뜬다",
    "星空の下",
    size,
    src,
    clean,
  );
  expect(plan).toBeDefined();
  const printLayer = plan?.display(layer);
  expect(printLayer && alpha(printLayer, 160, 82)).toBeGreaterThan(180);
  expect(printLayer && alpha(printLayer, 160, 158)).toBeGreaterThan(180);
});

const reading = "明日の夢は\n魔法少年で\n叶います";
const translation = "내일의 꿈은\n마법 소년으로\n이뤄진다!";

function ruledSource() {
  const src = new PNG(size),
    clean = new PNG(size);
  src.data.fill(Buffer.from(paper));
  clean.data.set(src.data);
  function glyph(x: number, y: number, w: number, h: number) {
    const left = x - w / 2,
      top = y - h / 2;
    for (const u of [left, x - 3, left + w - 6]) bar(src, u, top, 6, h, white);
    for (const v of [top, y - 3, top + h - 6]) bar(src, left, v, w, 6, white);
  }
  for (const y of [42, 198])
    for (let x = 40; x <= 280; x += 48) glyph(x, y, 40, 36);
  for (let x = 46; x <= 226; x += 60) glyph(x, 120, 40, 72);
  glyph(280, 140, 34, 24);
  for (const y of [70, 170]) line(src, y);
  return { src, clean };
}

it("keeps the larger body and lowered particle on a measured three-line title", () => {
  const { src, clean } = ruledSource();
  const run = (original: string) =>
    titleColumns(src, translation, original, size, src, clean);
  const cells = run(reading)?.cells;
  assert(cells);
  expect(cells).toHaveLength(16);
  const body = cells[5];
  expect(body.h).toBeGreaterThan(1.7 * cells[0].h);
  expect(body.h).toBeGreaterThan(1.7 * cells[11].h);
  for (const tail of cells.slice(9, 11)) {
    expect(tail.h).toBeCloseTo(body.h / 2);
    expect(tail.y).toBeGreaterThan(body.y + body.h * 0.4);
    expect(tail.x).toBeGreaterThan(cells[8].x + cells[8].w);
  }
  const unrelated = run("明日の夢")?.cells;
  assert(unrelated);
  expect(unrelated[9].h).toBeCloseTo(unrelated[5].h);
  line(clean, 70);
  expect(run(reading)?.cells).toEqual(unrelated);
});

function measuredSource() {
  const { src, clean } = ruledSource();
  const track = titleTracks(
    src,
    clean,
    columnSamples(src, false, true),
    false,
    16,
  );
  assert(track);
  const lanes = track.lines;
  const groups = titleGroups(translation, reading, lanes, true);
  assert(groups);
  return { src, clean, lanes, groups, samples: track.changed };
}
type Measured = ReturnType<typeof measuredSource>;

function composed({ src, clean, lanes, groups, samples }: Measured) {
  return ruledTitleCells(
    src,
    clean,
    size,
    { lanes, samples },
    reading,
    translation,
    groups,
  );
}

it("declines the whole change when one row, the source or either rule is unsuitable", () => {
  const f = measuredSource();
  expect(composed(f)).toHaveLength(16);
  expect(
    ruledTitleCells(f.src, undefined, size, f, reading, translation, f.groups),
  ).toBeUndefined();
  const flat = f.lanes.map((lane) => ({ ...lane, slope: undefined }));
  expect(
    ruledTitleCells(
      f.src,
      f.clean,
      size,
      { lanes: flat, samples: f.samples },
      reading,
      translation,
      f.groups,
    ),
  ).toHaveLength(16);
  expect(
    composed({ ...f, clean: new PNG({ width: 300, height: 240 }) }),
  ).toBeUndefined();
  expect(composed({ ...f, lanes: f.lanes.slice(1) })).toBeUndefined();
  expect(
    composed({ ...f, lanes: f.lanes.map((l) => ({ ...l, h: 42 })) }),
  ).toBeUndefined();
  expect(
    composed({ ...f, lanes: f.lanes.map((l) => ({ ...l, reverse: false })) }),
  ).toBeUndefined();
  f.lanes[2].w = 42;
  expect(composed(f)).toBeUndefined();
  const g = measuredSource();
  line(g.clean, 170);
  expect(composed(g)).toBeUndefined();
  const h = measuredSource();
  line(h.src, 170, 0, [210, 224, 204, 255]);
  expect(composed(h)).toBeUndefined();
});

it("requires full white strokes in the body and a smaller low terminal away from the rim", () => {
  const f = measuredSource();
  const terminal = f.samples.filter((p) => p.x > 245 && p.y > 90 && p.y < 160);
  const main = f.samples.filter((p) => p.x < 245);
  expect(composed({ ...f, samples: terminal })).toBeUndefined();
  expect(composed({ ...f, samples: main })).toBeUndefined();
  const shift = (
    map: (p: Measured["samples"][number]) => Measured["samples"][number],
  ) => composed({ ...f, samples: main.concat(terminal.map(map)) });
  expect(shift((p) => ({ ...p, x: 298 }))).toBeUndefined();
  expect(shift((p) => ({ ...p, y: p.y - 20 }))).toBeUndefined();
  expect(shift((p) => ({ ...p, y: 150 }))).toBeUndefined();
  expect(shift((p) => ({ ...p, rgb: [48, 42, 22] }))).toBeUndefined();
  expect(shift((p) => ({ ...p, y: 125 + (p.y - 130) / 2 }))).toBeUndefined();
  for (const y of [95, 146]) {
    const samples = main.map((p) => ({ ...p, y })).concat(terminal);
    expect(composed({ ...f, samples })).toBeUndefined();
  }
});

it("projects the erasure samples relative to the tilted baseline", () => {
  const f = measuredSource();
  for (const lane of f.lanes)
    Object.assign(lane, { x: 20, w: 280, slope: -0.105 });
  f.samples = f.samples.map((p) => ({ ...p, y: p.y - 0.105 * (p.x - 160) }));
  const before = Buffer.from(f.src.data);
  f.src.data.set(f.clean.data);
  for (let x = 0; x < f.src.width; x++) {
    const dy = Math.round(-0.105 * (x - 160));
    for (let y = 20; y < f.src.height - 20; y++) {
      const at = index(f.src, x, y);
      before.copy(f.src.data, index(f.src, x, y + dy), at, at + 4);
    }
  }
  const cells = composed(f);
  assert(cells);
  expect(cells[7].angle).toBeCloseTo(Math.atan(-0.105));
  expect(cells[7].y).toBeLessThan(cells[5].y);
  expect(cells[9].h).toBeCloseTo(cells[5].h / 2);
});
