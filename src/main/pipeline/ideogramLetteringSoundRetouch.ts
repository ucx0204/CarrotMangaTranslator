import {
  opaqueRgb,
  tryTensorSwatch,
  readLetterPixels,
} from "../runtimeSupport/nativeModelPng";
import { trySoundProof } from "../runtimeSupport/nativeSoundPaper";
import { readRgbaPng, writeRgbaPng } from "../runtimeSupport/rasterPng";
import { directionError } from "./ideogramLetteringSoundNib";
import { PNG } from "pngjs";
import type { IdeogramEdit } from "../application/ideogramEdit";
import { alignSoundPrint } from "./ideogramLetteringSoundCoverage";
import { strokeDrawing } from "./ideogramLetteringSoundContour";
import type { SoundComposition } from "./ideogramLetteringSoundLayout";

function visibleTitleGuide(image: PNG, template: PNG) {
  // On white paper a bright title without a keyline can lose its entire
  // silhouette. Keep the displayed ink and registration unchanged. Only the
  // model sees the corresponding dark guide.
  const p = image.data,
    a = template.data;
  if (image.width !== template.width || image.height !== template.height)
    return;
  let visible = 0,
    solid = 0;
  for (let i = 0; i < p.length; i += 4) {
    if (a[i + 3] >= 128) solid++;
    if (Math.min(p[i], p[i + 1], p[i + 2]) < 178) visible++;
  }
  if (visible >= solid * 0.2) return;
  for (let i = 0; i < p.length; i += 4) p.fill(255 - a[i + 3], i, i + 3);
}

export function letteringOnPaper(image: PNG, template?: PNG) {
  const { width, height, data } = image;
  const output = new PNG({ width, height });
  if (trySoundProof(image, output, template)) return output;
  output.data.fill(255);
  for (let i = 0; i < data.length; i += 4)
    for (let j = 0; j < 3; j++)
      output.data[i + j] =
        255 - Math.round(((255 - data[i + j]) * data[i + 3]) / 255);
  if (template) visibleTitleGuide(output, template);
  return output;
}

type Hand = NonNullable<SoundComposition["hand"]>;
type Drawing = ReturnType<typeof strokeDrawing>;
type Fit = NonNullable<ReturnType<Drawing["fit"]>>;

// Keep real patches of pen work at their original scale, but break the
// source reading order when an edit copies the Japanese lettering.
function swatch(src: PNG) {
  const { width: w, height: h } = src;
  const mix = new PNG({ width: w, height: h });
  mix.data.fill(255);
  const tiles = [5, 6, 7, 8, 4, 0, 1, 2, 3];
  for (let i = 0; i < 9; i++) {
    const x = Math.ceil(((i % 3) * w) / 3),
      y = Math.ceil((Math.floor(i / 3) * h) / 3);
    const j = tiles[i];
    const a = Math.ceil(((j % 3) * w) / 3),
      b = Math.ceil((Math.floor(j / 3) * h) / 3);
    const width = Math.min(w - a, Math.ceil((((i % 3) + 1) * w) / 3) - x);
    const height = Math.min(
      h - b,
      Math.ceil(((Math.floor(i / 3) + 1) * h) / 3) - y,
    );
    PNG.bitblt(src, mix, a, b, width, height, x, y);
  }
  return mix;
}
type SecondReference = "letters" | "swatch" | "source";

// The primary reference and original style can be used again on a retry.
// Keep one pair for this selection only. A translucent or differently sized
// input must retain the original image validation and independent dimensions.
function references(
  guide: PNG,
  source: PNG,
  transport?: IdeogramEdit["transport"],
) {
  const { width, height } = guide;
  const rgb = (image: PNG) =>
    image.width === width && image.height === height
      ? opaqueRgb(image.data, width, height)
      : undefined;
  const letters = transport && rgb(guide);
  const stock = letters && rgb(source);
  let png: Buffer[] | undefined;
  return (
    sketch: PNG | undefined,
    reference: SecondReference,
  ): Pick<IdeogramEdit, "refs" | "transport"> => {
    if (stock && letters) {
      const first = sketch ? rgb(sketch) : letters;
      const second =
        reference === "swatch"
          ? tryTensorSwatch(stock, width)
          : reference === "letters"
            ? letters
            : stock;
      if (first && second) return { transport, refs: [first, second] };
    }
    png ??= [writeRgbaPng(guide), writeRgbaPng(source)];
    const first = sketch ? writeRgbaPng(sketch) : png[0];
    const second =
      reference === "swatch"
        ? writeRgbaPng(swatch(source))
        : png[Number(reference === "source")];
    return { refs: [first, second] };
  };
}
function decodedLetters(
  output: Buffer,
  direct: boolean,
  width: number,
  height: number,
): PNG {
  if (direct) {
    const image = new PNG({ width, height });
    readLetterPixels(output, width, image.data);
    return image;
  }
  const decoded = readRgbaPng(output);
  if (decoded.width !== width || decoded.height !== height)
    throw new Error("글자 생성 결과의 크기가 다릅니다.");
  return decoded;
}
export function letteringEdits(
  engine: {
    edit(job: IdeogramEdit): Promise<Buffer>;
    transport?: IdeogramEdit["transport"];
  },
  prepared: { guide: PNG; source: PNG; prompt: IdeogramEdit["prompt"] },
  reviewed: boolean,
  signal: AbortSignal,
) {
  const { guide } = prepared,
    { width, height } = guide;
  const prepare = references(guide, prepared.source, engine.transport);
  const standard = prepare(undefined, "source");
  return async (
    seed: number,
    sketch?: PNG,
    prompt = prepared.prompt,
    reference: SecondReference = "source",
  ) => {
    signal.throwIfAborted();
    const images =
      !sketch && reference === "source" ? standard : prepare(sketch, reference);
    const output = await engine.edit({
      width,
      height,
      prompt,
      seed,
      signal,
      ...images,
      steps: 6,
    });
    signal.throwIfAborted();
    const decoded = decodedLetters(
      output,
      images.transport === "rgb24",
      width,
      height,
    );
    return reviewed || sketch ? alignSoundPrint(guide, decoded) : decoded;
  };
}
type Draw = ReturnType<typeof letteringEdits>;
function prompt(text: string, refine: boolean) {
  const quote = '"' + text + '"';
  const count = text.replace(/[^가-힣]/gu, "").length;
  const high = refine
    ? "Draw the manga sound effect " +
      quote +
      " just once on white paper. Copy the style and handwriting of image 2. Write exactly " +
      count +
      " Hangul syllable" +
      (count > 1 ? "s" : "") +
      ", no extra text."
    : "Draw the manga sound effect " +
      quote +
      " once on white paper in the handwriting of image 2.";
  return {
    instruction_caption: {
      high_level_instruction: high,
      content_change_instructions: [],
      content_that_stay_the_same: [
        {
          type: "text_reference:text_same",
          desc:
            "The spelling " +
            quote +
            " from image 1, lettering alone on pure white paper.",
        },
        { type: "background_reference", desc: "A plain white background." },
      ],
      style_change_instructions: [
        {
          type: "style_transfer",
          desc: refine
            ? "Copy the brushwork of image 2 onto each Korean stroke in image 1. Redraw contours, slant, stroke endings and thickness like the original artist."
            : "Redraw each Korean stroke in image 1 with the brushwork of image 2. Match the contours, slant, stroke endings, pressure and thickness.",
        },
      ],
      style_that_stay_the_same: [],
    },
  };
}

function evaluate(drawing: Drawing, hand: Hand, raw: PNG, baseline: number) {
  const fit = drawing.fit(raw);
  if (!fit) return;
  const error = directionError(fit.layer, hand.profile, fit.measured.broad);
  const gain = Math.max(-0.18, Math.min(0.18, (baseline - error) * 1.3));
  const score = quality(drawing, hand, fit) + gain;
  return { fit, score, raw };
}
function quality(
  { base }: Drawing,
  hand: Hand,
  { risk, change, gesture, strength, measured }: Fit,
) {
  const motion = hand.energy * 0.51 + hand.swing * 0.49;
  const variation = hand.hollow ? 0.54 : 0.58 + hand.narrow * 0.2;
  const pen = hand.hollow ? base.broad : base.broad * (1 + 0.21 * hand.narrow);
  const pressure = Math.abs(Math.log(measured.broad / pen)) * 0.29;
  const uniform = Math.abs(measured.variation - variation) * 0.63;
  // Registration error describes the model. The accepted mask determines
  // how much handwriting is present on the page.
  const movement = Math.abs(gesture - (0.045 + 0.135 * motion));
  const uncertainty = Math.max(0, change - 0.16) * 0.41;
  return (
    1 -
    1.24 * risk -
    movement -
    pressure -
    uniform -
    uncertainty -
    (1 - strength) * 0.098
  );
}
function needsInk(candidate: ReturnType<typeof evaluate>) {
  return !candidate || candidate.score < 0.79 || candidate.fit.gesture < 0.049;
}

function secondGuide(candidate: ReturnType<typeof evaluate>) {
  if (!candidate || candidate.fit.risk >= 0.115) return;
  // A local registration can salvage a whole stem even when other parts
  // of the model's drawing were wrong. Pass on only the verified strokes.
  if (candidate.fit.strength < 0.95 || candidate.fit.change > 0.19)
    return letteringOnPaper(candidate.fit.layer);
  return candidate.raw;
}

// When both transfers drop or rearrange syllables, show the same Hangul
// twice: the local ink treatment and the positive stroke drawing. A model
// that copied the sample no longer has a second alphabet to pick from.
async function recoverRun(
  style: SoundComposition,
  ink: PNG,
  text: string,
  draw: Draw,
  drawing: Drawing,
  seed: number,
) {
  if (style.cells.length < 2) return;
  const print = letteringOnPaper(style.display(ink));
  const raw = await draw(seed, print, prompt(text, true), "letters");
  const candidate = drawing.fit(raw);
  if (candidate)
    return { layer: style.display(candidate.layer, raw), retry: seed };
}

export function retouchSound(style: SoundComposition, ink: PNG, text: string) {
  const { hand } = style;
  if (!hand) return;
  return async (
    draw: Draw,
    seed: number,
    retry: number,
    signal: AbortSignal,
  ): Promise<{ layer: PNG; retry?: number } | undefined> => {
    const drawing = strokeDrawing(ink);
    const baseline = directionError(ink, hand.profile, drawing.base.broad);
    const raw = await draw(seed, undefined, prompt(text, false));
    const first = evaluate(drawing, hand, raw, baseline);
    if (!needsInk(first) && first)
      return { layer: style.display(first.fit.layer, raw) };
    // A damaged first pass can provide pressure but must not seed the
    // next drawing with a missing stroke or a different syllable.
    const sketch = secondGuide(first);
    const refined = await draw(
      retry,
      sketch,
      prompt(text, true),
      sketch ? "source" : "swatch",
    ).catch((error: unknown) => {
      signal.throwIfAborted();
      if (!first || !(error instanceof Error) || error.name === "AbortError")
        throw error;
      return undefined;
    });
    const second = refined && evaluate(drawing, hand, refined, baseline);
    if (first && (!second || second.score <= first.score))
      return { layer: style.display(first.fit.layer, raw) };
    if (second)
      return { layer: style.display(second.fit.layer, second.raw), retry };
    return recoverRun(
      style,
      ink,
      text,
      draw,
      drawing,
      (retry + 1) % 2147483648,
    );
  };
}
