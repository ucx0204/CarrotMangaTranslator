import type { PixelRect } from "./maskGeometry";
import type { InkPart } from "./qwenBalloonStrokes";
import { isStandaloneEllipsis } from "./qwenBalloonEllipsis";
import { includePaperRinging } from "./flatDialoguePaper";

type Field = {
  o: { bitmap: Buffer; width: number };
  word: PixelRect;
  bounds: PixelRect;
  em: number;
  gray: Uint8Array;
  core: Uint8Array;
  inside: Uint8Array;
  ink: Uint8Array;
  denseReading?: string;
};

export function columnKind(reading?: string) {
  if (!reading) return "shared";
  return /(?:[…⋯︙]|\.{3})\s*$/u.test(reading) ? "ellipsis" : "dense";
}

// Accept the middle stop only when its two neighbours were labelled,
// the original ends in an ellipsis and all three dots have the right pitch.
export function terminalBridge(
  f: Field,
  parts: InkPart[],
  hits: (p: InkPart) => number,
) {
  if (columnKind(f.denseReading) !== "ellipsis") return;
  const { word, bounds, em } = f;
  const dots = parts.filter(
    ({ rect: r }) =>
      r.y + bounds.y >= word.y + word.h - em &&
      r.y + bounds.y + r.h <= word.y + word.h,
  );
  if (dots.length !== 3 || !isStandaloneEllipsis(dots)) return;
  const [a, b, c] = dots.sort((l, r) => l.rect.y - r.rect.y);
  if (c.rect.y - a.rect.y < 0.32 * em) return;
  if (hits(a) > 0.36 * a.area && hits(c) > 0.36 * c.area) return b;
}

function whiteGutter(f: Field, near: Float32Array, barrier: Float32Array) {
  let paper = 0,
    bright = 0,
    marked = 0,
    support = 0;
  for (let i = 0; i < f.gray.length; i++) {
    if (f.core[i] && !f.inside[i]) return false;
    if (f.ink[i]) {
      if (barrier[i] <= 5) return false;
      marked++;
      support += f.core[i];
    } else if (f.inside[i] && near[i] > 3 && barrier[i] > 3) {
      paper++;
      bright += Number(f.gray[i] >= 245);
    }
  }
  return (
    paper >= 0.33 * f.word.w * f.word.h &&
    bright >= 0.975 * paper &&
    marked >= 800 &&
    support >= 0.83 * marked
  );
}
// In a dense block of upright text the outermost glyph can graze the
// balloon box. Keep the actual line and its antialiasing as a barrier.
export function denseColumnPaper(
  f: Field,
  near: Float32Array,
  barrier: Float32Array,
) {
  if (!whiteGutter(f, near, barrier)) return;
  const { o, word, bounds, inside, ink, gray } = f;
  const data = ink.map((_, i) =>
    Number(
      !!inside[i] &&
        gray[i] < 255 &&
        barrier[i] > 3 &&
        (near[i] <= 4 || (near[i] <= 7 && gray[i] >= 222)),
    ),
  );
  const pixels = Uint8Array.of(255, 255, 255);
  includePaperRinging(
    { bounds, original: o.bitmap, stride: o.width, ink, data, pixels },
    word,
    (i) => !!inside[i] && barrier[i] > 4,
  );
  return { data, bounds, pixels };
}
