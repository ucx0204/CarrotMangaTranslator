import type { PNG } from "pngjs";
import {
  letteringColorField,
  interpolateInk,
  byte,
} from "./ideogramLetteringColors";
import type { ColumnCell } from "./ideogramLetteringColumnInk";
import {
  difference,
  sampleLetteringEdges,
  type InkSample,
  toneAt,
} from "./ideogramLetteringEdges";
import { inkLuminance } from "./ideogramLetteringSurface";
import { measureLetteringPalette } from "./ideogramLetteringPalette";
import type { RGB } from "./ideogramLetteringPixels";

export function titleReference(
  src: PNG,
  style: PNG,
  clean: PNG | undefined,
  styleClean: PNG | undefined,
  automatic: boolean,
) {
  const reference =
    style === src ? undefined : { image: style, clean: styleClean };
  const active = automatic && !!clean;
  return {
    reference,
    active,
    local: active && !reference ? clean : undefined,
    clean,
  };
}

// Both edges of a white border can look like a white stroke. On a
// confirmed cleared print let the underlying paper break that tie.
function separateEdge(samples: InkSample[], clean: PNG) {
  const bright = samples.filter((s) => s.hue === -1);
  if (
    bright.length < samples.length * 0.15 ||
    bright.length > samples.length * 0.85
  )
    return samples;
  const light = bright.reduce(
    (v, s) => v + inkLuminance(toneAt(clean.data, s.y * clean.width + s.x)),
    0,
  );
  return light < 134 * bright.length
    ? bright
    : samples.filter((s) => s.hue !== -1);
}

type TitleReference = NonNullable<
  ReturnType<typeof titleReference>["reference"]
>;

function referenceInk({ image, clean }: TitleReference) {
  const palette = measureLetteringPalette(image);
  const proof = palette ?? sampleLetteringEdges(image, undefined, false, true);
  if (!proof) return;
  const { samples, frame, paper } = proof;
  if (clean && clean.width === image.width && clean.height === image.height) {
    const removed = samples.filter(
      (s) =>
        difference(s.color, toneAt(clean.data, s.y * image.width + s.x)) > 38,
    );
    if (removed.length >= Math.max(24, samples.length * 0.12))
      return {
        samples: palette ? removed : separateEdge(removed, clean),
        frame,
      };
  }
  if (palette) return palette;
  const stock = (paper[0] << 16) | (paper[1] << 8) | paper[2];
  const distinct = samples.filter((s) => difference(s.color, stock) > 54);
  if (distinct.length >= 32) return { samples: distinct, frame };
}

function extent(cells: ColumnCell[], horizontal: boolean) {
  const start = horizontal ? "x" : "y";
  const length = horizontal ? "w" : "h";
  const low = Math.min(...cells.map((c) => c[start]));
  const high = Math.max(...cells.map((c) => c[start] + c[length]));
  return (c: ColumnCell) => (c[start] + c[length] * 0.5 - low) / (high - low);
}

// The group's sample can have a different position, reading direction,
// line count, or aspect ratio. Transfer pigment and rim from normalized
// stroke positions only after the destination has chosen its own geometry.
export function matchTitleStyle(
  cells: ColumnCell[],
  reference: TitleReference,
) {
  const proof = referenceInk(reference);
  if (!proof) return;
  const colors = {
    ...letteringColorField(proof.samples, proof.frame),
    rows: undefined,
    split: undefined,
  };
  const u = extent(cells, true),
    v = extent(cells, false);
  const tone = new Float64Array(6);
  const rgb = (i: number): RGB => [
    byte(tone[i]),
    byte(tone[i + 1]),
    byte(tone[i + 2]),
  ];
  for (const c of cells) {
    if (c.panel) continue;
    interpolateInk(colors, u(c), v(c), tone);
    const ink = rgb(0),
      halo = rgb(3);
    if (ink.every((channel, i) => Math.abs(channel - halo[i]) < 44)) continue;
    c.ink = ink;
    c.halo = halo;
    c.glow = 0.09;
  }
}
