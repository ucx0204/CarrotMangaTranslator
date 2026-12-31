import { PNG } from "pngjs";
import { letterArtStage } from "../runtimeSupport/nativeLettering";
import { sampleLetteringPlane } from "./ideogramLetteringAlignment";
import { alpha } from "./ideogramLetteringPixels";
import { swingSoundLetter } from "./ideogramLetteringSoundNib";
import { checkedPen, soundPressure } from "./ideogramLetteringSoundPen";
import type {
  SoundCell,
  SoundComposition,
} from "./ideogramLetteringSoundLayout";

export type Impression = {
  cx: number;
  cy: number;
  w: number;
  h: number;
  dx: number;
  dy: number;
};
export type PressureBrush = {
  weight: number;
  dry: number;
  hollow: boolean;
  swing: number;
  sharp: number;
  energy: number;
  narrow?: number;
};
type Size = { width: number; height: number };

function sheet({ width, height }: Size, n: number) {
  const cols = Math.max(
    1,
    Math.min(n, Math.round(Math.sqrt((n * width) / height))),
  );
  const rows = Math.ceil(n / cols);
  const w = width / cols,
    h = height / rows,
    side = Math.min(w, h) * 0.83;
  return Array.from({ length: n }, (_, i) => ({
    x: ((i % cols) + 0.5) * w - side * 0.5,
    y: (Math.floor(i / cols) + 0.5) * h - side * 0.5,
    w: side,
    h: side,
  }));
}

function strokeShape(letters: string, pen: PressureBrush) {
  const { weight, dry, hollow, swing, sharp } = pen;
  const brush = {
    tilt: 0,
    lean: 0,
    thickness: weight,
    taper: 0.18 + 0.5 * sharp,
    bend: 0.13 + swing * 0.45,
    rough: 0.13 + 0.24 * dry,
    dry: 0.37 * dry,
    round: 0.1,
    sharp,
    flatTail: 0.93 - sharp * 0.4,
  };
  const motion = {
    across: 0,
    stem: 0,
    swing,
    energy: pen.energy,
    narrow: pen.narrow ?? 0.38,
  };
  const shape =
    dry > 0.8
      ? undefined
      : (g: Parameters<typeof swingSoundLetter>[0], i: number) =>
          swingSoundLetter(g, motion, i);
  const draw = checkedPen(letters, brush, weight, shape, hollow);
  return (image: PNG, boxes: SoundCell[]) =>
    draw(image, boxes.slice(0, letters.length));
}

// Ask for complete Hangul even if it will eventually sit behind a balloon.
// A regular sheet prevents neighboring slanted glyphs from joining during
// transfer. Its total area and reference count are the usual model inputs.
export function pressureSheet(
  text: string,
  reference: PNG,
  pen: PressureBrush,
) {
  // Repeated kana often become a single repeated Korean syllable. The
  // model can add or drop copies on a long sheet. Only ask for one of
  // each and expand the verified impressions in the original order.
  const symbols = Array.from(new Set(text));
  const proof = symbols.join("");
  const letters = proof.replace(/[^가-힣]/gu, "");
  const { weight, hollow, swing, energy } = pen;
  const style: SoundComposition = {
    cells: sheet(reference, proof.length),
    fontFamily: hollow ? "black-han-sans" : "dohyeon",
    shape: strokeShape(letters, pen),
    hand: {
      weight,
      across: 0,
      stem: 0,
      pen: (weight * 0.008) / Math.sqrt(proof.length),
      swing,
      narrow: pen.narrow ?? 0.38,
      hollow,
      energy,
      density: Math.min(0.34, weight * 0.022),
    },
    keepText: true,
    arrangement: "separate Hangul syllables, in reading order across the rows",
    reference,
    display: soundPressure,
  };
  const cells = Array.from(text, (g) => style.cells[symbols.indexOf(g)]);
  return { style, proof, cells };
}

function impression(
  to: PNG,
  visible: Uint8Array | undefined,
  pose: Impression,
  plane: Uint8Array,
  grid: { w: number; h: number },
  cell: SoundCell,
) {
  const { dx, dy, w, h, cx, cy } = pose,
    det = 1 - dx * dy;
  const reachX = (w + h * Math.abs(dy)) * 0.56,
    reachY = (h + w * Math.abs(dx)) * 0.56;
  function sample(x: number, y: number) {
    let opacity = 0;
    for (let j = 0.25; j < 1; j += 0.5)
      for (let k = 0.25; k < 1; k += 0.5) {
        const u = (x + j - cx - dy * (y + k - cy)) / det / w + 0.5;
        const v = (y + k - cy - dx * (x + j - cx)) / det / h + 0.5;
        if (Math.min(u, v) < -0.063 || Math.max(u, v) > 1.063) continue;
        opacity += sampleLetteringPlane(
          plane,
          grid,
          cell.x + u * cell.w - 0.5,
          cell.y + v * cell.h - 0.5,
        );
      }
    return opacity;
  }
  const { width, height, data } = to;
  for (
    let y = Math.max(0, Math.floor(cy - reachY));
    y < Math.min(height, cy + reachY);
    y++
  ) {
    for (
      let x = Math.max(0, Math.floor(cx - reachX));
      x < Math.min(width, cx + reachX);
      x++
    ) {
      const index = y * width + x;
      if (visible && !visible[index]) continue;
      const opacity = sample(x, y);
      const a = 4 * index + 3;
      data[a] = Math.max(data[a], Math.round(opacity / 4));
    }
  }
}

export function printSheet(
  { width, height }: Size,
  poses: Impression[],
  cells: SoundCell[],
  layer: PNG,
  visible?: Uint8Array,
) {
  const result = new PNG({ width, height });
  const print = letterArtStage("inkImpressions", layer);
  if (print && poses.length <= 256 && cells.length >= poses.length) {
    const geometry = new Float64Array(poses.length * 10);
    poses.forEach(({ cx, cy, w, h, dx, dy }, i) => {
      const cell = cells[i];
      geometry.set(
        [cx, cy, w, h, dx, dy, cell.x, cell.y, cell.w, cell.h],
        i * 10,
      );
    });
    if (
      print(
        width,
        layer.data,
        visible ?? Uint8Array.of(0),
        Uint32Array.of(layer.width, layer.height, Number(!!visible)),
        geometry,
        result.data,
      ) === 1
    )
      return result;
  }
  const plane = alpha(layer);
  const grid = { w: layer.width, h: layer.height };
  poses.forEach((pose, i) =>
    impression(result, visible, pose, plane, grid, cells[i]),
  );
  return result;
}
