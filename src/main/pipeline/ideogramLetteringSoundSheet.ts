import {
  glyphBoxes,
  layGlyph,
  type GlyphMask,
} from "./ideogramLetteringGlyphProjection";
import { soundMarks } from "./ideogramLetteringSoundMarks";
import { directionError, spectrumError } from "./ideogramLetteringSoundNib";
import { PNG } from "pngjs";
import { soundClearance } from "./ideogramLetteringSoundClearance";
import {
  retouchSound,
  letteringOnPaper,
} from "./ideogramLetteringSoundRetouch";
import { printedDetail } from "./ideogramLetteringSoundCoverage";
import {
  measureStrokeTrials,
  strokeDrawing,
  type StrokeTrial,
} from "./ideogramLetteringSoundContour";
import type { SoundComposition } from "./ideogramLetteringSoundLayout";
import type {
  LetteringGuideRenderer,
  LetteringWork,
} from "./ideogramLetteringTemplate";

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
    boxes: glyphBoxes(template, cells),
  };
}

function metrics(
  sample: StrokeTrial | undefined,
  draw: () => PNG,
  hand: Hand,
  text: string,
  scale: number,
) {
  if (sample)
    return {
      base: sample.base,
      area: sample.guide.length,
      loss: sample.loss,
      distance: () => {
        if (!hand.profile) return 0;
        const hist = sample.histogram();
        return hist
          ? spectrumError(hist, hand.profile)
          : directionError(draw(), hand.profile, sample.base.broad);
      },
    };
  const layer = draw();
  const { base, loss } = strokeDrawing(layer);
  return {
    base,
    area: layer.width * layer.height,
    loss: () => loss(text, scale),
    distance: () => directionError(layer, hand.profile, base.broad),
  };
}

// Compare the *laid out* Hangul to the observed pen. A complex syllable
// can be much lighter than the same nominal brush on a simple kana.
function deviation(
  { base, area, distance, loss }: ReturnType<typeof metrics>,
  hand: Hand,
  face: Face,
  best: number,
) {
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
  const penalty = !face ? 0 : upright ? 0.43 : 0.17;
  // The remaining errors are nonnegative. A tie cannot replace the first
  // winner. Keep the original addition order for every competitive score.
  const baseScore = pressure * 0.71 + weight * 0.63 + tilt * 1.17 + penalty;
  if (baseScore >= best) return baseScore;
  const gaps = loss();
  if (baseScore + gaps >= best) return baseScore + gaps;
  return baseScore + distance() * 1.25 + gaps;
}

function matchWeight(
  canvas: PNG,
  hand: Hand,
  scale: number,
  trial?: StrokeTrial,
) {
  const { base, press } = strokeDrawing(canvas, trial);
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

type Cells = SoundComposition["cells"];

// Keep the best opacity plane and reuse the other one for the next face.
// The renderer resolves equal scores in the original pose and font order.
function chooseFace(
  poses: Cells[],
  fonts: Face[],
  evaluate: (
    row: number,
    cells: Cells,
    best: number,
    spare?: Uint8Array,
  ) => { score: number; trial?: StrokeTrial },
) {
  let best = Infinity,
    index = 0,
    chosen = poses[0];
  let winner: StrokeTrial | undefined, spare: Uint8Array | undefined;
  for (const cells of poses)
    for (let j = 0; j < fonts.length; j++) {
      const { score, trial } = evaluate(j, cells, best, spare);
      if (score < best) {
        spare = winner?.guide;
        winner = trial;
        best = score;
        index = j;
        chosen = cells;
      } else spare = trial?.guide;
    }
  return { index, chosen, winner };
}

function sheetPainter(
  { width, height }: LetteringWork["dimensions"],
  { template, boxes, glyphs }: Awaited<ReturnType<typeof renderSheet>>,
  style: SoundComposition,
  marks: ReturnType<typeof soundMarks>,
) {
  style.shape?.(template, boxes.slice(0, glyphs.length));
  const paint = (
    canvas: PNG | GlyphMask,
    scale: number,
    row: number,
    cells = style.cells,
    sy = scale,
  ) => {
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
  };
  const draw = (scale: number, row: number, cells: Cells, sy = scale) => {
    const canvas = new PNG({
      width: Math.round(width * scale),
      height: Math.round(height * sy),
    });
    paint(canvas, scale, row, cells, sy);
    return canvas;
  };
  return { paint, draw };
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
  const { fonts } = sheet;
  const { paint, draw } = sheetPainter(work.dimensions, sheet, style, marks);
  const { hand } = style;
  if (!hand)
    return (scale: number, sy = scale) => draw(scale, 0, style.cells, sy);
  const scale = Math.min(
    work.dimensions.target.width / width,
    work.dimensions.target.height / height,
  );
  const poses =
    !marks && style.alternate ? [style.cells, style.alternate] : [style.cells];
  const read = measureStrokeTrials(width, height, text, scale);
  const selection = chooseFace(poses, fonts, (row, cells, best, spare) => {
    let trial: StrokeTrial | undefined;
    if (read) {
      const mask = spare?.fill(0) ?? new Uint8Array(width * height);
      paint({ width, height, mask }, 1, row, cells);
      trial = read(mask);
    }
    const values = metrics(trial, () => draw(1, row, cells), hand, text, scale);
    return {
      trial,
      score: deviation(values, hand, row ? fonts[row] : undefined, best),
    };
  });
  return (k: number) => {
    const { index, chosen, winner } = selection;
    if (k === 1 && winner) {
      selection.winner = undefined;
      return matchWeight(new PNG({ width, height }), hand, scale, winner);
    }
    return matchWeight(draw(k, index, chosen), hand, scale / k);
  };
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
