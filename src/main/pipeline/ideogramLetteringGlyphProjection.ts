import type { PNG } from "pngjs";
import type { BBox } from "../../shared/textTypes";
import type { LetteringGlyph } from "./ideogramLetteringTemplate";
import type { SoundCell } from "./ideogramLetteringSoundLayout";
import { rasterStage } from "../runtimeSupport/nativeRaster";

type Bend = {
  lean: number;
  tilt: number;
  arc: number;
  curl: number;
  sx: number;
  sy: number;
};
export function glyphBoxes(sheet: PNG, cells: LetteringGlyph[]) {
  const stage = rasterStage("glyphBounds");
  if (stage) {
    const input = new Uint32Array(cells.length * 4);
    cells.forEach(({ x, y, w, h }, i) => input.set([x, y, w, h], i * 4));
    const boxes = new Uint32Array(input.length);
    if (stage(sheet.width, sheet.data, input, boxes) === cells.length) {
      return cells.map((_, i) => ({
        x: boxes[4 * i],
        y: boxes[4 * i + 1],
        w: boxes[4 * i + 2],
        h: boxes[4 * i + 3],
      }));
    }
  }
  return cells.map((cell) => glyphBox(sheet, cell));
}
function glyphBox(sheet: PNG, cell: LetteringGlyph) {
  const { width, height, data } = sheet;
  const { x, y, w, h } = cell;
  if (x + w > width || y + h > height)
    throw new Error("글자를 그릴 공간이 부족합니다.");
  let left = x + w,
    right = x - 1,
    top = y + h,
    bottom = y - 1;
  for (let j = y; j < y + h; j++)
    for (let i = x; i < x + w; i++) {
      if (data[4 * (j * width + i) + 3] < 20) continue;
      left = Math.min(left, i);
      right = Math.max(right, i);
      top = Math.min(top, j);
      bottom = Math.max(bottom, j);
    }
  if (left > right) throw new Error("글자 모양을 확인하지 못했습니다.");
  if (left === x || top === y || right === x + w - 1 || bottom === y + h - 1)
    throw new Error("글자가 겹쳐서 배치할 수 없습니다.");
  return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}
function coverage(sheet: PNG, x: number, y: number) {
  const { width: w, data } = sheet;
  if (x < 0 || y < 0 || x >= w - 1 || y >= sheet.height - 1) return 0;
  const i = (Math.floor(y) * w + Math.floor(x)) * 4 + 3;
  const u = x - Math.floor(x),
    v = y - Math.floor(y);
  return (
    (1 - v) * (data[i] * (1 - u) + data[i + 4] * u) +
    v * (data[i + 4 * w] * (1 - u) + data[i + 4 * w + 4] * u)
  );
}

function fitPunctuation(from: BBox, to: SoundCell) {
  if (from.w >= from.h * 0.48 && from.h >= from.w * 0.48) return to;
  const scale =
    to.angle === Math.PI / 2
      ? Math.min(to.h / from.w, to.w / from.h)
      : Math.min(to.w / from.w, to.h / from.h);
  const w = from.w * scale,
    h = from.h * scale;
  return { ...to, x: to.x + (to.w - w) / 2, y: to.y + (to.h - h) / 2, w, h };
}
function projection(
  sheet: PNG,
  from: BBox,
  to: BBox,
  c: number,
  s: number,
  gesture?: Bend,
) {
  const plan = [
    sheet.width,
    from.x,
    from.y,
    from.w,
    from.h,
    to.x,
    to.y,
    to.w,
    to.h,
    c,
    s,
  ];
  if (gesture)
    plan.push(
      gesture.lean,
      gesture.tilt,
      gesture.arc,
      gesture.curl,
      gesture.sx,
      gesture.sy,
    );
  return plan;
}

export type GlyphMask = { width: number; height: number; mask: Uint8Array };

function opacityTarget(layer: PNG | GlyphMask) {
  if ("mask" in layer)
    return { data: layer.mask, channels: 1, stage: rasterStage("glyphMask") };
  return { data: layer.data, channels: 4, stage: rasterStage("placeGlyph") };
}

export function layGlyph(
  layer: PNG | GlyphMask,
  sheet: PNG,
  from: BBox,
  mark: boolean,
  to: SoundCell,
  gesture?: Bend,
) {
  if (mark) to = fitPunctuation(from, to);
  const { width: w, height: h } = layer;
  const { data, channels, stage } = opacityTarget(layer);
  const a = to.angle ?? 0,
    c = Math.cos(a),
    s = Math.sin(a);
  if (stage) {
    const plan = projection(sheet, from, to, c, s, gesture);
    if (stage(w, sheet.data, new Float64Array(plan), data) === 1) return;
  }
  const cx = to.x + to.w / 2,
    cy = to.y + to.h / 2;
  const dx = (to.w * Math.abs(c) + to.h * Math.abs(s)) / 2;
  const dy = (to.h * Math.abs(c) + to.w * Math.abs(s)) / 2;
  for (let y = Math.max(0, Math.floor(cy - dy)); y < Math.min(h, cy + dy); y++)
    for (
      let x = Math.max(0, Math.floor(cx - dx));
      x < Math.min(w, cx + dx);
      x++
    ) {
      let u = 0.5 + ((x + 0.5 - cx) * c + (y + 0.5 - cy) * s) / to.w;
      let v = 0.5 + ((y + 0.5 - cy) * c - (x + 0.5 - cx) * s) / to.h;
      if (gesture) {
        const a = u - 0.5,
          b = v - 0.5;
        u -= gesture.lean * b + gesture.arc * (b * b - 0.125);
        v -= gesture.tilt * a + gesture.curl * (a * a - 0.125);
        u += (u - 0.5) * gesture.sx;
        v += (v - 0.5) * gesture.sy;
      }
      if (u < 0 || v < 0 || u >= 1 || v >= 1) continue;
      const k = channels * (y * w + x + 1) - 1;
      const value = coverage(
        sheet,
        from.x + u * from.w - 0.5,
        from.y + v * from.h - 0.5,
      );
      data[k] = Math.max(data[k], Math.round(value));
    }
}
