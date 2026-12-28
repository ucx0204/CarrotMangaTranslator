import { placeSoundGuide } from "./ideogramLetteringSoundPlacement";
import { paperGuide, paperSpecimen } from "./ideogramLetteringPaperGuide";
import type { PaperSound } from "./ideogramLetteringPaperRun";
import { measureLetteringPalette } from "./ideogramLetteringPalette";
import { movedTitleSource } from "./ideogramLetteringFrame";
import { automaticSoundStyle } from "./ideogramLetteringPunctuation";
import type { MangaPage } from "../../shared/libraryTypes";
import type { TranslationBlock } from "../../shared/textTypes";
import { fixedPosition, soundGuards } from "./ideogramLetteringNeighbors";
import {
  allowsLetteringPaint,
  brushIntent,
  requestedColumn,
  sampledTitleInk,
} from "./ideogramLetteringStroke";
import { measureLetteringFoil } from "./ideogramLetteringFoil";
import { PNG } from "pngjs";
import {
  drawSoundInk,
  reviewedSoundInk,
  solidBrushInk,
  type SoundInk,
} from "./ideogramLetteringSoundInk";
import { alpha, bounds, grow } from "./ideogramLetteringPixels";
import { estimateLetteringStyle } from "./ideogramLetteringStyle";
import {
  prepareLetteringPaint,
  type LetteringPaint,
  finishLetteringLayer,
} from "./ideogramLetteringPaint";
import type { LetteringLayout } from "./ideogramLetteringPlacement";

export function brushComponents(
  paint: LetteringPaint | undefined,
  punctuation: boolean,
) {
  const outline = paint?.brush?.outline;
  return outline?.area && !punctuation ? outline.components : undefined;
}

type GuideFace = {
  serif?: { fineContrast?: number };
  paper?: PaperSound;
  sound?: SoundInk;
  placement?: PNG;
  plain: boolean;
};

type ReferenceStyle = ReturnType<typeof estimateLetteringStyle>["stats"];
/** A guide follows the source angle only for effects. Dialogue keeps the requested reading direction. */
function guidePlacement(
  w: number,
  h: number,
  from: ReturnType<typeof bounds>,
  s: ReferenceStyle,
  axes: boolean,
  narrow: boolean,
) {
  const follow = axes && s.clear;
  const area = follow
    ? s.area
    : { x: w * 0.095, y: h * 0.12, w: w * 0.81, h: h * 0.76 };
  const degrees = follow && Math.abs(s.theta) > 2 ? s.theta : 0;
  const c = Math.cos((degrees * Math.PI) / 180),
    q = Math.sin((degrees * Math.PI) / 180);
  const x0 = area.x + area.w / 2,
    y0 = area.y + area.h / 2;
  const xFit = (follow ? s.bw : area.w) / from.w,
    yFit = (follow ? s.bh : area.h) / from.h;
  const ratio = follow
    ? Math.max(narrow ? 0.55 : 0.75, Math.min(1.33, xFit / yFit))
    : 1;
  const horizontal = from.w * ratio,
    vertical = from.h;
  const target = follow
    ? Math.pow((yFit * xFit) / ratio, 0.5)
    : Math.min(xFit, yFit);
  const factor = Math.min(
    target,
    (2 * (Math.min(x0, w - x0) - w * 0.035)) /
      (c * horizontal + Math.abs(q) * vertical),
    (2 * (Math.min(y0, h - y0) - h * 0.035)) /
      (Math.abs(q) * horizontal + c * vertical),
  );
  const cx = from.x + from.w / 2,
    cy = from.y + from.h / 2;
  if (!(factor > 0)) throw new Error("글자 배치 영역이 너무 작습니다.");
  return { c, q, x0, y0, cx, cy, factor, ratio };
}

function makeGuide(raw: PNG, s: ReferenceStyle, axes: boolean, narrow = false) {
  const a = alpha(raw);
  const { width: w, height: h } = raw;
  const from = bounds(a, w, h);
  const fit = guidePlacement(w, h, from, s, axes, narrow);
  const { c, q, x0, y0, cx, cy, factor, ratio } = fit;
  const guide = new PNG({ width: w, height: h });
  const matte = s.chroma ? [0, 255, 0] : [255, 255, 255];

  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const u = x + 0.5 - x0,
        v = y + 0.5 - y0;
      const px = (u * c - v * q) / (factor * ratio) + cx - 0.5;
      const py = (u * q + v * c) / factor + cy - 0.5;
      const it = (y * w + x) * 4;
      const ax = Math.floor(px),
        ay = Math.floor(py);
      let mix = 0;
      if (ax >= 0 && ay >= 0 && ax + 1 < w && ay + 1 < h) {
        const fx = px - ax,
          fy = py - ay,
          p = ay * w + ax;
        mix =
          ((a[p] * (1 - fx) + a[p + 1] * fx) * (1 - fy) +
            (a[p + w] * (1 - fx) + a[p + w + 1] * fx) * fy) /
          255;
      }
      for (let k = 0; k < 3; k++)
        guide.data[it + k] = Math.round(matte[k] * (1 - mix));
      guide.data[it + 3] = 255;
    }
  return guide;
}
export function createIdeogramLetteringGuide(
  src: PNG,
  template: PNG,
  follow: boolean,
  layout?: LetteringLayout,
  column?: ReturnType<typeof requestedColumn>,
  face: GuideFace = { plain: false },
): {
  guide: PNG;
  layer: PNG;
  stats: ReferenceStyle;
  paint?: LetteringPaint;
  display?: (p: PNG) => PNG;
} {
  if (follow && layout) {
    const painted = paintGuide(src, template, layout, column, face);
    if (painted) return painted;
    // A neutral relief can lack enough hue votes to place colored ink.
    // Keep the guide and stats that drive inference identical in this case.
    const plain = plainGuide(src, template, follow);
    const paint =
      plain.stats.clear && plain.stats.invert && plain.stats.ink.length === 1
        ? measureLetteringFoil(src, plain.stats.ink[0])
        : undefined;
    if (!paint) return plain;
    return {
      ...plain,
      layer: finishLetteringLayer(plain.layer, paint),
      paint: {
        ...paint,
        preserveCaps: face.plain && layout.title && layout.brush?.auto,
      },
    };
  }
  return plainGuide(src, template, follow);
}

function plainGuide(src: PNG, template: PNG, follow: boolean) {
  const { stats, body, rim, stroke } = estimateLetteringStyle(src);
  const mono = makeGuide(template, stats, follow);
  const { width: w, height: h, data: g } = mono;
  const mat = stats.chroma ? [0, 255, 0] : [255, 255, 255];
  const a = new Uint8Array(w * h);
  const channel = stats.chroma ? 1 : 0;
  for (let i = 0; i < w * h; i++) a[i] = 255 - g[4 * i + channel];
  const wide = stroke ? grow(a, w, h, stroke) : a;
  const colored = new PNG({ width: w, height: h });
  const direct = new PNG({ width: w, height: h });
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < 3; j++) {
      const bg = mat[j] * (255 - wide[i]);
      const outline = rim ? rim[j] * (wide[i] - a[i]) : 0;
      const fill = (stats.invert ? 255 - body[j] : body[j]) * a[i];
      colored.data[4 * i + j] = Math.round((bg + outline + fill) / 255);
      direct.data[4 * i + j] = wide[i]
        ? Math.round((outline + body[j] * a[i]) / wide[i])
        : 0;
    }
    colored.data[4 * i + 3] = 255;
    direct.data[4 * i + 3] = wide[i];
  }
  return { guide: colored, layer: direct, stats };
}

export function ideogramLetteringPrompt(
  text: string,
  vertical: boolean,
  s: ReferenceStyle,
  paint?: LetteringPaint,
  arrangement?: string,
) {
  const background = s.chroma ? "flat chroma green #00ff00" : "pure white";
  const layout =
    arrangement ??
    (vertical
      ? "one vertical column, read from top to bottom"
      : text.includes("\n")
        ? "the existing centered lines"
        : "one line, read from left to right");
  const quote = '"' + text + '"';
  const dots = paint?.dots;
  return {
    instruction_caption: {
      high_level_instruction: dots
        ? "Keep the exact punctuation " +
          quote +
          " of image 1. Redraw the dots in the ink style of image 2."
        : "Restyle only the Korean lettering in image 1 with the visual style of the text in image 2.",
      content_change_instructions: [],
      content_that_stay_the_same: [
        {
          type: "text_reference:text_same",
          desc: dots
            ? "Maintain the punctuation " +
              quote +
              " in image 1, depicted by exactly " +
              dots +
              " separate round dots. Preserve their circular shape, size, arrangement and spacing. The canvas contains this punctuation alone."
            : "The exact Korean text " +
              quote +
              " from image 1, in " +
              layout +
              ". Keep all letter components, every punctuation mark, size, spacing, angle and positions unchanged.",
        },
        {
          type: "background_reference",
          desc:
            "The blank " +
            background +
            " background of image 1, including the gaps in each letter.",
        },
      ],
      style_change_instructions: [
        {
          type: "style_transfer",
          desc: dots
            ? "Apply the ink and edge quality of the lettering from image 2 to the punctuation from image 1."
            : "Redraw the Korean strokes of image 1 using the ink color, grain, outline, brush pressure and stroke endings seen on the lettering from image 2. Match their distinctive finish.",
        },
      ],
      style_that_stay_the_same: [],
    },
  };
}

function panelObstacles(page: MangaPage, block: TranslationBlock) {
  const { boxes, frame } = soundGuards(page, block);
  return boxes.map(({ left, top, right, bottom }) => ({
    x: left / frame.w,
    y: top / frame.h,
    w: (right - left) / frame.w,
    h: (bottom - top) / frame.h,
  }));
}

function numbered(page: MangaPage, b: TranslationBlock, auto: boolean) {
  const { sourceText: src, translatedText: text } = b;
  return (
    auto &&
    b.confidence === 1 &&
    b.sourceDirection === "horizontal" &&
    /^[0-9０-９]\p{Script=Han}{2}[!！]$/u.test(src) &&
    !/[〇一二三四五六七八九十百千万萬壱弐参]/u.test(src) &&
    /^[0-9０-９][가-힣]{2}[!！]$/u.test(text) &&
    src[0].normalize("NFKC") === text[0].normalize("NFKC") &&
    !soundGuards(page, b).boxes.length
  );
}
export function letteringLayout(
  page: MangaPage,
  block: TranslationBlock,
  specimen: TranslationBlock,
  text: string,
) {
  if (!allowsLetteringPaint(specimen)) return;
  const brush = brushIntent(specimen, text);
  const intent = block === specimen ? brush : brushIntent(block, text);
  const title =
    !!intent?.auto &&
    intent.ink === undefined &&
    automaticSoundStyle(block) &&
    !fixedPosition(page, block) &&
    !movedTitleSource(page, block);
  return {
    text,
    numbered: numbered(page, block, title),
    sampledInk: sampledTitleInk(block, text),
    vertical: specimen.renderDirection === "vertical",
    brush:
      title && brush?.auto && /^(?:[가-힣]{2,5}|[가-힣]{3}[!！])$/u.test(text)
        ? { ...brush, panelGuards: panelObstacles(page, block) }
        : brush,
    title,
  };
}

// Render a tall caption in its final direction at full template resolution.
// User direction edits, short effects and multi-line text keep their layout.
export function columnSpecimen(
  page: MangaPage,
  block: TranslationBlock,
  source: PNG,
  target: { width: number; height: number },
) {
  const text = block.translatedText;
  if (
    target.height < target.width * 4 ||
    block.rotationDeg ||
    !/^[가-힣]+(?: [가-힣]+)*$/u.test(text)
  )
    return block;
  const n = text.replaceAll(" ", "").length;
  if (n < 4 || n > 16 || !letteringLayout(page, block, block, text)?.title)
    return block;
  const specimen = { ...block, renderDirection: "vertical" as const };
  const style = requestedColumn(specimen, target, { page, block });
  if (!style || !measureLetteringPalette(source, undefined, style)?.narrow)
    return block;
  return specimen;
}

export function soundSpecimen(
  page: MangaPage,
  block: TranslationBlock,
  src: PNG,
  target: { width: number; height: number },
  explicit: boolean,
  reviewed = false,
): { base: TranslationBlock; paper?: PaperSound; sound?: SoundInk } {
  if (reviewed && !explicit) {
    const sound = reviewedSoundInk(block, src, target);
    if (sound) return { base: sound.specimen, sound };
  }
  const original = columnSpecimen(page, block, src, target);
  if (
    explicit ||
    original !== block ||
    block.fontFamily ||
    !page.soundEffectReview ||
    !letteringLayout(page, block, block, block.translatedText)?.title
  )
    return { base: original };
  return paperSpecimen(page, block, src, target);
}

function sourceBrush(
  src: PNG,
  template: PNG,
  layout: LetteringLayout,
  sound: SoundInk,
) {
  if (!layout.title || sound.hollow || !/[가-힣]{2,}/u.test(layout.text))
    return;
  const fit = prepareLetteringPaint(src, template, {
    ...layout,
    brush: layout.brush ?? { auto: true },
  });
  if (fit?.paint.brush && !fit.stats.invert && solidBrushInk(fit.layer))
    return fit;
}
function paintGuide(
  src: PNG,
  template: PNG,
  layout: LetteringLayout,
  column: ReturnType<typeof requestedColumn>,
  face: GuideFace,
) {
  const { sound } = face;
  if (sound) {
    const local = face.placement ?? src;
    const brush = local === src && sourceBrush(src, template, layout, sound);
    if (brush) return brush;
    if (local !== src) {
      const { area, bw, bh, theta, clear } =
        estimateLetteringStyle(local).stats;
      if (clear) Object.assign(sound.stats, { area, bw, bh, theta });
    }
    const single = /^[가-힣]$/u.test(layout.text.normalize("NFC"));
    return drawSoundInk(template, sound, (raw, stats, axes) =>
      placeSoundGuide(
        local,
        makeGuide(raw, stats, axes, single),
        sound.specimen,
      ),
    );
  }
  if (face.paper?.text === layout.text) {
    const result = paperGuide(template, face.paper, alpha);
    if (result) return result;
  }
  return prepareLetteringPaint(src, template, layout, column, face.serif);
}
