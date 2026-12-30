import { soundMarks } from "./ideogramLetteringSoundMarks";
import { directionError } from "./ideogramLetteringSoundNib";
import { PNG } from "pngjs";
import { soundClearance } from "./ideogramLetteringSoundClearance";
import {
  retouchSound,
  letteringOnPaper,
} from "./ideogramLetteringSoundRetouch";
import { printedDetail } from "./ideogramLetteringSoundCoverage";
import { strokeDrawing } from "./ideogramLetteringSoundContour";
import type { BBox } from "../../shared/textTypes";
import type {
  SoundCell,
  SoundComposition,
} from "./ideogramLetteringSoundLayout";
import type {
  LetteringGuideRenderer,
  LetteringGlyph,
  LetteringWork,
} from "./ideogramLetteringTemplate";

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
function layGlyph(
  layer: PNG,
  sheet: PNG,
  from: BBox,
  mark: boolean,
  to: SoundCell,
  gesture?: Bend,
) {
  if (mark) to = fitPunctuation(from, to);
  const { width: w, height: h, data } = layer;
  const a = to.angle ?? 0,
    c = Math.cos(a),
    s = Math.sin(a);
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
      const k = 4 * (y * w + x) + 3;
      const value = coverage(
        sheet,
        from.x + u * from.w - 0.5,
        from.y + v * from.h - 0.5,
      );
      data[k] = Math.max(data[k], Math.round(value));
    }
}

type Hand = NonNullable<SoundComposition["hand"]>;
type Face = SoundComposition["fontFamily"];
function faces({ fontFamily, hand }: SoundComposition) {
  if (!hand) return [fontFamily];
  const heavy = hand.weight > 13;
  const options = hand.hollow
    ? ["jua", "kkubulim", "black-han-sans"]
    : heavy
      ? ["kkubulim", "griun-pol-sensibility", "jua"]
      : ["nanum-brush-script", "shilla-culture", "gaegu"];
  return [
    fontFamily,
    ...options.filter((face) => face !== fontFamily),
  ] as Face[];
}

function bending(hand: Hand, i: number, angle: number) {
  const { energy, swing, across, stem } = hand;
  const phase = stem * 0.17 + across * 0.11 + i * 2.419;
  const limit = (x: number) => Math.max(-0.35, Math.min(0.35, x));
  const lean = limit(
    -Math.tan((stem * Math.PI) / 180 - angle) * 0.83 - 0.12 * energy,
  );
  const tilt = limit(
    Math.tan((across * Math.PI) / 180 - angle) * 0.88 - 0.09 * energy,
  );
  const arc = swing * 0.23 * Math.cos(phase + 0.7);
  const curl = swing * 0.31 * Math.sin(phase);
  return {
    lean,
    tilt,
    arc,
    curl,
    sx: Math.abs(lean) + Math.abs(arc) * 0.28,
    sy: Math.abs(tilt) + Math.abs(curl) * 0.28,
  };
}
type Bend = ReturnType<typeof bending>;

async function renderSheet(
  work: LetteringWork,
  renderer: LetteringGuideRenderer,
  style: SoundComposition,
  text: string,
) {
  const glyphs = Array.from(text.replace(/\s/gu, ""));
  const rows = Math.ceil(glyphs.length / 9);
  const cols = Math.ceil(glyphs.length / rows);
  const side = Math.min(224, Math.floor(224 * Math.sqrt(99 / (rows * cols))));
  const fonts = faces(style);
  const cells = fonts.flatMap((fontFamily, j) =>
    glyphs.map((glyph, i) => ({
      ...(/[가-힣]/u.test(glyph) &&
        (j
          ? { fontFamily }
          : style.cells[i]?.fontFamily && {
              fontFamily: style.cells[i].fontFamily,
            })),
      glyph,
      x: (i % cols) * side,
      y: (j * rows + Math.floor(i / cols)) * side,
      w: side,
      h: side,
    })),
  );
  const { template } = await renderer.render(
    {
      ...work.block,
      translatedText: text,
      renderDirection: "horizontal",
      fontFamily: style.fontFamily,
      ...(style.fontFamily === "nanum-myeongjo" && {
        fontWeight: style.fineSerifs ? 400 : 800,
        bold: !style.fineSerifs,
      }),
    },
    { width: side * cols, height: side * rows * fonts.length },
    cells,
  );
  return {
    template,
    glyphs,
    fonts,
    boxes: cells.map((c) => glyphBox(template, c)),
  };
}

// Compare the *laid out* Hangul to the observed pen. A complex syllable
// can be much lighter than the same nominal brush on a simple kana.
function deviation(
  canvas: PNG,
  hand: Hand,
  face: Face,
  text: string,
  scale: number,
) {
  const { base, loss } = strokeDrawing(canvas);
  const area = canvas.width * canvas.height;
  const broad = base.broad / Math.sqrt(area);
  const density = base.area / area;
  const pen = hand.hollow ? 0.1 : hand.pen;
  const fill = hand.hollow
    ? Math.min(0.32, hand.density * 1.95)
    : hand.density * 0.96;
  const variation = hand.hollow ? 0.52 : 0.58 + hand.narrow * 0.21;
  const pressure = Math.abs(Math.log(broad / pen));
  const weight = Math.abs(Math.log(density / fill));
  const tilt = Math.abs(base.variation - variation);
  const upright = face === "jua" || face === "black-han-sans";
  const distance = directionError(canvas, hand.profile, base.broad);
  const penalty = !face ? 0 : upright ? 0.43 : 0.17;
  return (
    pressure * 0.71 +
    weight * 0.63 +
    tilt * 1.17 +
    penalty +
    distance * 1.25 +
    loss(text, scale)
  );
}

function matchWeight(canvas: PNG, hand: Hand, scale: number) {
  const { base, press } = strokeDrawing(canvas);
  const { width: w, height: h } = canvas;
  const a = w * h;
  const fill = hand.hollow ? Math.min(0.31, hand.density * 1.74) : hand.density;
  const target = hand.hollow ? 0.093 : hand.pen;
  const ratio = Math.sqrt(
    ((target * Math.sqrt(a)) / base.broad) * ((fill * a) / base.area),
  );
  const r = base.broad * Math.min(0.343, (ratio - 1.055) * 0.39);
  press(r, scale, hand.hollow);
  return canvas;
}

async function soundSheet(
  work: LetteringWork,
  renderer: LetteringGuideRenderer,
  style: SoundComposition,
  text: string,
  marks: ReturnType<typeof soundMarks>,
) {
  const { width, height } = work.dimensions;
  const sheet = await renderSheet(work, renderer, style, text);
  const { template, boxes, glyphs, fonts } = sheet;
  style.shape?.(template, boxes.slice(0, glyphs.length));
  const draw = (
    scale: number,
    row: number,
    cells = style.cells,
    sy = scale,
  ) => {
    const canvas = new PNG({
      width: Math.round(width * scale),
      height: Math.round(height * sy),
    });
    (marks?.layout ?? cells).forEach(({ x, y, w, h, angle, stretch }, i) => {
      if (i === marks?.index) return;
      layGlyph(
        canvas,
        template,
        boxes[i + row * glyphs.length],
        !stretch && !/[가-힣]/u.test(glyphs[i]),
        {
          x: x * scale,
          y: y * sy,
          w: w * scale,
          h: h * sy,
          angle,
        },
        row && style.hand && /[가-힣]/u.test(glyphs[i])
          ? bending(style.hand, i, angle ?? 0)
          : undefined,
      );
    });
    if (marks) {
      const { x, y, w, h } = marks.to;
      layGlyph(canvas, marks.sheet, marks.from, false, {
        x: x * scale,
        y: y * sy,
        w: w * scale,
        h: h * sy,
      });
    }
    return canvas;
  };
  const { hand } = style;
  if (!hand)
    return (scale: number, sy = scale) => draw(scale, 0, style.cells, sy);
  const scale = Math.min(
    work.dimensions.target.width / width,
    work.dimensions.target.height / height,
  );
  let best = Infinity,
    index = 0,
    chosen = style.cells;
  const poses =
    !marks && style.alternate ? [style.cells, style.alternate] : [style.cells];
  for (const cells of poses)
    for (let j = 0; j < fonts.length; j++) {
      const value = deviation(
        draw(1, j, cells),
        hand,
        j ? fonts[j] : undefined,
        text,
        scale,
      );
      if (value < best) {
        best = value;
        index = j;
        chosen = cells;
      }
    }
  return (k: number) => matchWeight(draw(k, index, chosen), hand, scale / k);
}

function retouchStyle(
  style: SoundComposition,
  clear: ReturnType<typeof soundClearance>,
): SoundComposition {
  if (!clear || !style.hand) return style;
  return {
    ...style,
    display: (mask, model) => style.display(clear(mask, "retouch"), model),
  };
}
export async function composeSoundSheet(
  work: LetteringWork,
  renderer: LetteringGuideRenderer,
  style: SoundComposition,
  text: string,
  placement: PNG,
  background?: PNG,
) {
  const { width, height } = work.dimensions;
  const clear =
    style.keepText && background && /^[가-힣]{1,4}[!?]?$/u.test(text)
      ? soundClearance(placement, background, work.dimensions.target)
      : undefined;
  const marks =
    style.keepText && background
      ? soundMarks(
          placement,
          background,
          work.block.sourceText,
          text,
          work.dimensions.target,
          style.cells,
          style.hand?.hollow,
        )
      : undefined;
  const rawSheet = await soundSheet(work, renderer, style, text, marks);
  const draw = clear ? (scale: number) => clear(rawSheet(scale)) : rawSheet;
  const ink = draw(1);
  if (!style.keepText) {
    const guide = letteringOnPaper(ink);
    return {
      guide,
      layer: style.display(ink),
      display: style.display,
      print: undefined,
    };
  }
  const layer = style.display(ink);
  const guide = letteringOnPaper(
    style.hand ? ink : layer,
    style.title && !style.hand ? ink : undefined,
  );
  const print = (raw: PNG) => {
    if (!printedDetail(guide, raw)) return;
    const { target } = work.dimensions;
    // A long title can be narrower but much taller than the inference
    // grid. Sample the original glyphs at the final page height on CPU,
    // preserving both the GPU input and the existing raster budget.
    const x = target.width / width,
      y = target.height / height;
    if (
      style.pageGrid &&
      Math.max(x, y) > 1.05 &&
      Math.min(x, y) >= 1 &&
      Math.max(x, y) <= 2 &&
      target.width * target.height <= 1048576
    )
      return style.display(rawSheet(x, y), raw);
    const scale =
      style.title && Math.max(x, y) > Math.min(x, y) * 1.15
        ? Math.max(x, y)
        : Math.min(x, y);
    const factor = Math.min(2, Math.sqrt(1048576 / (width * height)), scale);
    return style.display(factor > 1.05 ? draw(factor) : ink, raw);
  };
  return {
    guide,
    layer,
    display: undefined,
    print,
    retouch: retouchSound(retouchStyle(style, clear), ink, text),
  };
}
