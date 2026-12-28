import {
  attachedStars,
  prepareStarCaps,
  type CapColors,
} from "../src/main/pipeline/ideogramLetteringStarCaps";
import { measureLetteringPalette } from "../src/main/pipeline/ideogramLetteringPalette";
import type { RGB } from "../src/main/pipeline/ideogramLetteringPixels";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { measuredTitleBreaks } from "../src/main/pipeline/ideogramLetteringTitleReading";
import { titleEmblems } from "../src/main/pipeline/ideogramLetteringTitleEmblems";
import { titleDecoration } from "../src/main/pipeline/ideogramLetteringTitleOrnaments";
const w = 620,
  h = 324,
  f = { x: 0, y: 0, w, h };
const text = "한밤의\n작은\n이야기";
const ink = [91, 48, 34, 255];
function page() {
  const src = new PNG({ width: w, height: h });
  src.data.fill(255);
  return src;
}
function rectangle(
  src: PNG,
  x: number,
  y: number,
  width: number,
  height: number,
  color = ink,
) {
  for (let j = y; j < y + height; j++)
    src.data.fill(Buffer.from(color), (j * w + x) * 4, (j * w + x + width) * 4);
}
function light(src: PNG, x: number, y: number, eight: boolean, tint = ink) {
  const r = eight ? 14 : 9;
  for (let u = -r; u <= r; u++)
    for (let v = -r; v <= r; v++) {
      const a = Math.abs(u) / r,
        b = Math.abs(v) / r;
      const narrow = Math.max(a, b) + 6.7 * Math.min(a, b) < 1.03;
      const corner = Math.max(a, b) - 0.28 * Math.min(a, b) < 0.25;
      const inShape = eight
        ? narrow || corner
        : Math.cbrt(a * a) + Math.cbrt(b * b) <= 1;
      if (inShape) src.data.set(tint, 4 * ((y + v) * w + x + u));
    }
}
function moon(src: PNG, x: number, y: number, sign: number) {
  for (let u = -27; u <= 27; u++)
    for (let v = -27; v <= 27; v++) {
      if (Math.hypot(u, v) <= 26 && Math.hypot(u - sign * 6, v) >= 26)
        src.data.set(ink, 4 * ((y + v) * w + x + u));
    }
}
function scene(eight = false) {
  const s = page();
  light(s, 163, 38, eight);
  light(s, 303, 45, eight);
  light(s, 477, 135, eight);
  if (!eight) {
    moon(s, 75, 45, 1);
    moon(s, 95, 112, -1);
    rectangle(s, 138, 110, 427, 1, [157, 143, 132, 255]);
    rectangle(s, 132, 217, 345, 1, [153, 142, 130, 255]);
  }
  return s;
}
function plate() {
  const src = new PNG({ width: w, height: h });
  for (const y of [26, 134, 241]) {
    for (const x of [201, 357, 442]) rectangle(src, x, y, 12, 48);
    rectangle(src, 201, y, 126, 5);
  }
  return src;
}
function changed(a: PNG, b: PNG) {
  let n = 0;
  for (let i = 0; i < w * h; i++)
    if (a.data.readUInt32LE(i * 4) !== b.data.readUInt32LE(i * 4)) n++;
  return n;
}
it("fits repeated four- and eight-point motifs and two matching crescents", () => {
  const s = scene(),
    t = scene(true);
  const one = titleEmblems(s, f, text),
    two = titleEmblems(t, f, text);
  expect(one?.stars).toHaveLength(3);
  expect(one?.eight).toBe(false);
  expect(one?.moons).toHaveLength(2);
  expect(one?.lines).toHaveLength(2);
  expect(two?.stars).toHaveLength(3);
  expect(two?.eight).toBe(true);
  expect(two?.lines).toHaveLength(0);
});
it("only adds marks to free space and retains no source pixels", () => {
  for (const kind of [false, true]) {
    const source = scene(kind),
      before = Buffer.from(source.data);
    const draw = titleDecoration(source, f, text);
    if (!draw) throw new Error("missing motifs");
    expect(source.data.equals(before)).toBe(true);
    const result = plate(),
      original = plate();
    draw(result);
    expect(changed(original, result)).toBeGreaterThan(300);
    const copy = plate();
    source.data.fill(0);
    draw(copy);
    expect(copy.data.equals(result.data)).toBe(true);
    let altered = 0,
      lost = 0,
      margin = Infinity;
    for (let i = 0; i < w * h; i++) {
      const k = i * 4;
      if (original.data[k + 3] > result.data[k + 3]) lost++;
      if (original.data.readUInt32LE(k) === result.data.readUInt32LE(k))
        continue;
      if (original.data[k + 3]) altered++;
      margin = Math.min(
        margin,
        i % w,
        w - 1 - (i % w),
        Math.floor(i / w),
        h - 1 - Math.floor(i / w),
      );
    }
    expect([altered, lost]).toEqual([0, 0]);
    expect(margin).toBeGreaterThanOrEqual(3);
  }
});
it("requires recurring evidence and complete separator rules", () => {
  const s = scene();
  expect(titleEmblems(s, f, "한 줄")).toBeUndefined();
  expect(titleEmblems(s, f, "위\n아래")).toBeUndefined();
  expect(titleEmblems(s, { ...f, h: 124 }, text)).toBeUndefined();
  expect(titleEmblems(page(), f, text)).toBeUndefined();
  rectangle(s, 172, 215, 285, 6, [255, 255, 255, 255]);
  expect(titleEmblems(s, f, text)).toBeUndefined();
  const t = scene(true);
  light(t, 163, 38, true, [10, 82, 130, 255]);
  expect(titleEmblems(t, f, text)).toBeUndefined();
  rectangle(t, 130, 12, 68, 49, [255, 255, 255, 255]);
  expect(titleEmblems(t, f, text)).toBeUndefined();
});
it("omits clipped arcs, interrupted rules and wrongly colored illustrations", () => {
  const s = scene();
  rectangle(s, 45, 21, 58, 8, [255, 255, 255, 255]);
  expect(titleEmblems(s, f, text)?.moons).toHaveLength(0);
  const blocked = scene();
  rectangle(blocked, 0, 110, 160, 1, [155, 145, 140, 255]);
  expect(titleEmblems(blocked, f, text)).toBeUndefined();
  const t = scene(true);
  for (let i = 0; i < 3; i++) rectangle(t, 56 + i * 120, 180, 27, 29);
  expect(titleEmblems(t, f, text)?.stars).toHaveLength(3);
});
it("leaves blank, fully occupied, and obstructed layers unchanged", () => {
  const draw = titleDecoration(scene(), f, text);
  if (!draw) throw new Error("missing border plan");
  const blank = new PNG({ width: w, height: h }),
    solid = plate(),
    conflict = plate();
  rectangle(solid, 0, 0, w, h);
  rectangle(conflict, 320, 0, 12, h);
  for (const layer of [blank, solid, conflict]) {
    const before = Buffer.from(layer.data);
    draw(layer);
    expect(layer.data.equals(before)).toBe(true);
  }
});
it("requires the same measured line family in the requested row gaps", () => {
  const moved = scene();
  rectangle(moved, 130, 217, 350, 1, [255, 255, 255, 255]);
  rectangle(moved, 130, 185, 350, 1, [153, 142, 130, 255]);
  expect(titleEmblems(moved, f, text)).toBeUndefined();
  const mismatch = scene();
  rectangle(mismatch, 132, 217, 345, 1, [111, 106, 102, 255]);
  expect(titleEmblems(mismatch, f, text)).toBeUndefined();
  const edge = page();
  for (let x = 13; x < w - 16; x += 22)
    for (let y = 13; y < h - 16; y += 22) light(edge, x, y, false);
  expect(titleEmblems(edge, f, text)).toBeUndefined();
  const cropped = scene(true);
  rectangle(cropped, 0, 0, 310, 92, [255, 255, 255, 255]);
  light(cropped, 142, 15, true);
  expect(titleEmblems(cropped, f, text)).toBeUndefined();
});
it("will not turn a counter or a damaged plate into an ornament", () => {
  const draw = titleDecoration(scene(true), f, text);
  if (!draw) throw new Error("missing stars");
  const solid = page();
  rectangle(solid, 0, 0, w, h);
  for (const [x, y] of [
    [163, 38],
    [303, 45],
    [477, 135],
  ])
    rectangle(solid, x - 24, y - 24, 48, 48, [255, 255, 255, 255]);
  const before = Buffer.from(solid.data);
  draw(solid);
  expect(solid.data.equals(before)).toBe(true);
  const partial = scene(true);
  for (const [x, y] of [
    [163, 38],
    [303, 45],
    [477, 135],
  ])
    rectangle(partial, x - 15, y - 15, 31, 31, [0, 0, 0, 0]);
  expect(titleDecoration(partial, f, text)).toBeUndefined();
});
it("protects ink near ornaments on either side of the divider", () => {
  const src = scene();
  const draw = titleDecoration(src, f, text);
  if (!draw) throw new Error("missing moons");
  const layer = plate();
  rectangle(layer, 50, 33, 50, 32);
  rectangle(layer, 435, 105, 24, 2);
  const before = Buffer.from(layer.data);
  draw(layer);
  let changed = 0;
  for (let k = 0; k < before.length; k += 4)
    if (before[k + 3] && before.readUInt32LE(k) !== layer.data.readUInt32LE(k))
      changed++;
  expect(changed).toBe(0);
});

const tones: RGB[] = [
  [96, 128, 188],
  [242, 119, 27],
];
const xs = [220, 401],
  ys = [66, 168, 270];
function terminalInk(k: number) {
  const s = page();
  for (const y of ys) {
    light(s, xs[k], y, false);
    rectangle(s, xs[k], y, 32, 1);
  }
  return s;
}
function scanCaps(s: PNG, k: number, ratio = 4) {
  const field = Uint8Array.from({ length: w * h }, (_, i) =>
    Number(s.data[4 * i] < 128),
  );
  return attachedStars(field, w, f, tones[k], ratio);
}
function capArtwork() {
  const src = page();
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const d =
        Math.abs(
          Math.max(Math.abs((x % 128) - 64), Math.abs((y % 108) - 54)) - 29,
        ) - 4;
      const t =
        d <= 5
          ? 248
          : Math.max(
              88 + ((x * 53 + y * 29) % 41),
              Math.round(248 - (d - 5) * 10),
            );
      const rgb = d <= 0 ? tones[Number(x > w / 2)] : [t, t, t];
      src.data.set([...rgb, 255], 4 * (x + y * w));
    }
  const p = measureLetteringPalette(src);
  if (!p) throw Error("no palette");
  const caps = tones.map((_, i) => scanCaps(terminalInk(i), i));
  return { src, p, caps };
}
function capSheet() {
  const layer = page();
  layer.data.fill(Buffer.from([250, 250, 249, 186]));
  for (const [k, x] of xs.entries())
    for (const y of ys)
      rectangle(layer, x - 1, y - 1, 50, 3, [...tones[k], 255]);
  return layer;
}
function capColors(): CapColors {
  return {
    values: new Uint8Array(24),
    nx: 1,
    ny: 1,
    rows: undefined,
    split: {
      axis: "x",
      source: 0.5,
      split: 0.5,
      first: tones[0],
      second: tones[1],
    },
  };
}
it("needs a blank start, a thin continuation and repeated matching tips", () => {
  const s = terminalInk(0);
  expect(scanCaps(s, 0)).toHaveLength(3);
  expect(scanCaps(s, 0, 3)).toHaveLength(0);
  rectangle(s, 193, 66, 24, 1);
  rectangle(s, 220, 168, 32, 1, [255, 255, 255, 255]);
  expect(scanCaps(s, 0)).toHaveLength(1);
  rectangle(s, 71, 112, 7, 15);
  rectangle(s, 74, 120, 39, 1);
  rectangle(s, 120, h - 24, 5, 23);
  expect(scanCaps(s, 0)).toHaveLength(1);
  const crowded = page();
  for (let x = 30; x < 600; x += 58)
    for (let y = 30; y < 300; y += 32) {
      light(crowded, x, y, false);
      rectangle(crowded, x, y, 26, 1);
    }
  expect(scanCaps(crowded, 0)).toEqual([]);
});
it("requires both clear soft rims and the matching motifs before adding colored serifs", () => {
  const { src, p, caps } = capArtwork();
  const emblems = titleEmblems(scene(), f, text);
  if (!emblems) throw Error("missing stars");
  const m = prepareStarCaps(src, emblems, { p, caps });
  expect(m?.amount[0]).toBeGreaterThan(0.5);
  expect(m?.amount[1]).toBeGreaterThan(0.5);
  for (const plan of [
    { ...emblems, eight: true },
    { ...emblems, moons: [] },
    { ...emblems, lines: [] },
  ]) {
    expect(prepareStarCaps(src, plan, { p, caps })).toBeUndefined();
  }
  for (const partial of [
    undefined,
    [],
    [caps[0]],
    [caps[0], caps[1].slice(0, 2)],
  ]) {
    expect(prepareStarCaps(src, emblems, { p, caps: partial })).toBeUndefined();
  }
  const inks = p.inks.map((i) => ({ ...i, surround: 0x2255aa }));
  expect(
    prepareStarCaps(src, emblems, { p: { ...p, inks }, caps }),
  ).toBeUndefined();
  expect(prepareStarCaps(page(), emblems, { p, caps })).toBeUndefined();
});
it("keeps small gaps, existing ink, blocked tips and transparent pixels", () => {
  const { src, p, caps } = capArtwork();
  // Preserve the measured bright shafts and place the free decorations on paper.
  for (const [x, y, width, height] of [
    [0, 0, 126, 152],
    [143, 19, 46, 42],
    [282, 23, 48, 43],
    [453, 113, 48, 46],
    [0, 99, w, 22],
    [0, 206, w, 22],
  ])
    rectangle(src, x, y, width, height, [255, 255, 255, 255]);
  const decorations = scene();
  for (let k = 0; k < w * h; k++)
    if (decorations.data[4 * k] < 255)
      src.data.writeUInt32LE(decorations.data.readUInt32LE(4 * k), 4 * k);
  const draw = titleDecoration(src, f, text, { p, caps });
  const plain = titleDecoration(src, f, text);
  if (!draw || !plain) throw Error("missing decoration");
  const colors = capColors(),
    layer = capSheet();
  rectangle(layer, 219, 119, 52, 3, [...tones[0], 255]);
  rectangle(layer, 239, 74, 2, 1, [231, 231, 231, 180]);
  rectangle(layer, 216, 263, 2, 2);
  rectangle(layer, 401, 160, 2, 2, [255, 255, 255, 0]);
  const before = PNG.sync.read(PNG.sync.write(layer));
  plain(before);
  draw(layer, { colors });
  expect(changed(before, layer)).toBeGreaterThan(100);
  const at = (x: number, y: number) => 4 * (x + y * w);
  for (const [x, y] of [
    [220, 66],
    [401, 168],
    [220, 265],
    [401, 163],
    [401, 160],
    [250, 14],
    [239, 74],
  ])
    expect(layer.data.readUInt32LE(at(x, y)), [x, y].join(",")).toBe(
      before.data.readUInt32LE(at(x, y)),
    );
  expect(layer.data[at(220, 63)]).toBeLessThan(155);
  expect(layer.data[at(240, 59) + 3]).toBeGreaterThan(186);
  const block = capSheet();
  rectangle(block, 300, 0, 320, h, [255, 255, 255, 255]);
  const copy = PNG.sync.read(PNG.sync.write(block));
  plain(block);
  draw(copy, { colors });
  expect(changed(block, copy)).toBe(0);
  const blocked = page(),
    other = page();
  plain(blocked);
  draw(other, { colors });
  expect(changed(blocked, other)).toBe(0);
});

it("uses a repeated ornament family as independent evidence for an unbroken three-row title", () => {
  const src = scene(true),
    plain = page(),
    background = page();
  for (const y of [54, 153, 254])
    for (let x = 102; x < 549; x += 52) {
      for (const layer of [src, plain]) {
        rectangle(layer, x + 2, y + 7, 10, 40);
        rectangle(layer, x - 9, y + 19, 35, 9);
      }
    }
  const phrase = "그날의 한밤에 일어난";
  const inferred = (image: PNG, caption = phrase) =>
    measuredTitleBreaks(image, background, src, caption, "夜の秘密");
  expect(inferred(plain)).toBeUndefined();
  expect(inferred(src)).toBe("그날의\n한밤에\n일어난");
  expect(inferred(src, "그날의 한밤에일어난")).toBeUndefined();
  expect(inferred(src, "그날의 밤")).toBeUndefined();
});
