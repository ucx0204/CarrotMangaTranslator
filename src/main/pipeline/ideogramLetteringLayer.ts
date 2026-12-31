import {
  tryLetterMatte,
  trySeparateLetters,
} from "../runtimeSupport/nativeLettering";
import type { TranslationBlock } from "../../shared/textTypes";
import { restoreLetteringGrain } from "./ideogramLetteringGrain";
import { alignLetteringStrokes } from "./ideogramLetteringAlignment";
import {
  plainHangulContrast,
  outlinedEffectInk,
} from "./ideogramLetteringStroke";
import type { estimateLetteringStyle } from "./ideogramLetteringStyle";
import { joinedLetteringStrokes } from "./ideogramLetteringJoin";
import { PNG } from "pngjs";
import { mismatchedLettering } from "./ideogramLetteringCoverage";
import { border, spread } from "./ideogramLetteringPixels";

export function restorePlainLettering(
  block: TranslationBlock,
  prepared: {
    guide: PNG;
    source: PNG;
    stats: ReturnType<typeof estimateLetteringStyle>["stats"];
    soundEffect: boolean;
  },
  layer: PNG,
) {
  const { guide, source, stats } = prepared;
  const contrast = plainHangulContrast(block, stats);
  if (contrast) alignLetteringStrokes(guide, layer, contrast);
  else if (prepared.soundEffect) {
    const tone = outlinedEffectInk(block, stats);
    if (tone) restoreLetteringGrain(source, layer, tone);
  }
  return layer;
}

function matte(img: PNG) {
  const native = tryLetterMatte(img);
  if (native) return native;
  const { width, height, data } = img;
  const { paper, noise } = border(img);
  const green = paper[1] - Math.max(paper[0], paper[2]);
  const chroma = green > 96;
  const floor = Math.max(7, Math.min(28, noise + 3));
  const distances = new Uint8Array(width * height);
  const counts = new Uint32Array(256);
  for (let i = 0; i < distances.length; i++) {
    distances[i] = spread(data, i * 4, paper);
    counts[distances[i]]++;
  }
  let threshold = 255,
    n = 0;
  for (; threshold > 0; threshold--) {
    n += counts[threshold];
    if (n > distances.length * 0.005) break;
  }
  return { paper, noise, green, chroma, floor, distances, threshold };
}

function inkOpacity(img: PNG, sample: ReturnType<typeof matte>, i: number) {
  const { width, height, data } = img;
  const { chroma, green, distances, floor, threshold } = sample;
  if (distances[i] <= floor) return 0;
  if (chroma) {
    const k = i * 4;
    const excess = data[k + 1] - Math.max(data[k], data[k + 2]);
    const a = 1 - Math.max(0, excess) / green;
    return a < 0.12 ? 0 : a;
  }
  const x = i % width;
  if (x && x + 1 < width && i >= width && i < width * (height - 1)) {
    const min = Math.min(
      distances[i - width],
      distances[i + width],
      distances[i - 1],
      distances[i + 1],
    );
    if (min > threshold * 0.35) return 1;
  }
  return Math.min(1, distances[i] / Math.max(16, threshold));
}

function separateInk(
  img: PNG,
  sample: ReturnType<typeof matte>,
  invert: boolean,
) {
  const layer = new PNG({ width: img.width, height: img.height });
  const result = trySeparateLetters(img, sample, invert, layer.data);
  if (result !== undefined) return { layer, issue: result ?? undefined };
  for (let i = 0; i < sample.distances.length; i++) {
    const opacity = inkOpacity(img, sample, i);
    if (!opacity) continue;
    const k = i * 4;
    for (let j = 0; j < 3; j++) {
      const value =
        (img.data[k + j] - sample.paper[j] * (1 - opacity)) / opacity;
      const ink = Math.min(255, Math.max(0, Math.round(value)));
      layer.data[k + j] = invert ? 255 - ink : ink;
    }
    layer.data[k + 3] = Math.round(255 * opacity);
  }
  return { layer, issue: validateCoverage(layer, sample.chroma) };
}

function nearInk(layer: PNG, x: number, y: number) {
  const { width, height, data } = layer;
  for (let row = Math.max(0, y - 3); row <= Math.min(y + 3, height - 1); row++)
    for (let col = Math.max(0, x - 3); col <= Math.min(x + 3, width - 1); col++)
      if (data[(row * width + col) * 4 + 3] >= 128) return true;
  return false;
}

/** Remove isolated weak chroma specks. Solid ink touching a border always fails. */
function validateCoverage(layer: PNG, chroma: boolean) {
  const { width, height, data } = layer;
  let visible = 0,
    opaque = 0;
  for (let k = 0; k < data.length; k += 4) {
    const a = data[k + 3];
    if (!a) continue;
    const x = (k / 4) % width,
      y = Math.floor(k / 4 / width);
    if (chroma && a < 128 && !nearInk(layer, x, y)) {
      data.fill(0, k, k + 4);
      continue;
    }
    if (Math.min(x, y, width - 1 - x, height - 1 - y) < 2)
      return "edge" as const;
    if (a >= 128) opaque++;
    visible++;
  }
  const total = width * height;
  if (opaque < Math.max(12, total * 0.002) || visible > total * 0.7)
    return "coverage" as const;
}

export function extractIdeogramLetteringLayer(
  img: PNG,
  expected: { invert: boolean; chroma: boolean },
  guide?: PNG,
  marksOnly = false,
  components?: number,
) {
  const sample = matte(img);
  if (
    sample.chroma !== expected.chroma ||
    sample.noise > 22 ||
    (!sample.chroma && Math.min(...sample.paper) <= 218)
  )
    return { issue: "matte" as const };
  const { layer, issue } = separateInk(img, sample, expected.invert);
  if (issue) return { issue };
  if (
    guide &&
    mismatchedLettering(
      guide,
      layer,
      sample.chroma,
      sample.distances,
      marksOnly,
    )
  ) {
    // Repeated seeds can redraw the same source marks. Keep the guide
    // available and withhold the mismatched layer without another draw.
    if (marksOnly) return { issue: "coverage" as const };
    return { layer, mismatch: true };
  }
  if (
    expected.invert &&
    joinedLetteringStrokes(guide, layer, sample.distances, components)
  )
    return { issue: "coverage" as const };
  return { layer };
}
