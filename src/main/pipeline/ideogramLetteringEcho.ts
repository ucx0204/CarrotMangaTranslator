import { backdropSound } from "./ideogramLetteringBackdrop";
import { readRgbaPng } from "../runtimeSupport/rasterPng";
import { PNG } from "pngjs";
import {
  clearedPoints,
  type SoundPoint,
} from "./ideogramLetteringSoundClusters";
import { echoTracks } from "./ideogramLetteringEchoTracks";
import {
  pressureSheet,
  printSheet,
  type Impression,
} from "./ideogramLetteringPressureSheet";
import { brushFibres } from "./ideogramLetteringFibres";
import {
  sharedPen,
  inkField,
  outlined,
  sampledDots,
  isolatedInk,
  type StyleInk,
} from "./ideogramLetteringEchoInk";
import { printSoundInk, printWidths } from "./ideogramLetteringSoundInk";
import { soundNib } from "./ideogramLetteringSoundNib";
import type { LetteringWork } from "./ideogramLetteringTemplate";
import { soundGuards } from "./ideogramLetteringNeighbors";

function scalePose(p: Impression, s: number) {
  return { ...p, cx: p.cx * s, cy: p.cy * s, w: p.w * s, h: p.h * s };
}

function clearOfText(work: LetteringWork, poses: Impression[]) {
  const { boxes } = soundGuards(work.page, work.block, 0);
  return !boxes.some((b) =>
    poses.some(
      (p) =>
        Math.abs(p.cx - (b.left + b.right) / 2) * 2 <
          b.right - b.left + p.w + Math.abs(p.dy) * p.h &&
        Math.abs(p.cy - (b.top + b.bottom) / 2) * 2 <
          b.bottom - b.top + p.h + Math.abs(p.dx) * p.w,
    ),
  );
}

// For a thin, doubled contour the local normals on the two edges
// cancel. Accumulate supporting segments along the visible ink instead.
function traceSlope(
  mask: Uint8Array,
  w: number,
  points: SoundPoint[],
  vertical: boolean,
) {
  const h = mask.length / w;
  const size = Math.max(6, Math.min(21, Math.round(Math.min(w, h) * 0.1)));
  function strength(p: SoundPoint, i: number) {
    let hits = 0;
    for (let j = 1; j <= size; j++) {
      const shift = Math.round(j * i * 0.05);
      const x = p.x + (vertical ? shift : j),
        y = p.y + (vertical ? j : shift);
      if (x < 0 || y < 0 || x >= w || y >= h) break;
      if (mask[y * w + x]) hits++;
    }
    return hits / size;
  }
  let best = 0,
    slope = 0,
    total = 0;
  for (let i = -12; i <= 12; i++) {
    let score = 0;
    for (let k = 0; k < points.length; k += Math.ceil(points.length / 1600)) {
      const p = points[k];
      const v = strength(p, i);
      score += v * v * v * v * v;
    }
    if (score > best) {
      best = score;
      slope = i * 0.05;
    }
    total += score;
  }
  if (best > Math.max(18, total * 0.06)) return slope;
}

function samplePen(
  src: PNG,
  paper: PNG,
  hollow: boolean,
  mask: Uint8Array,
  points: SoundPoint[],
) {
  const field = clearedPoints(src, paper, src);
  if (!field) return;
  const nib = soundNib(src, paper, field);
  const radians = Math.PI / 180;
  const through = hollow
    ? traceSlope(mask, src.width, points, true)
    : undefined;
  const across = hollow
    ? traceSlope(mask, src.width, points, false)
    : undefined;
  const dx = across ?? Math.tan(radians * nib.across);
  const dy = through ?? -Math.tan(radians * nib.stem);
  const sharp = Math.min(1, nib.energy * 0.53 + Math.hypot(dx, dy) * 0.83);
  return {
    dx: Math.max(-0.64, Math.min(0.64, dx * 0.84)),
    dy: Math.max(-0.43, Math.min(0.43, dy * 0.94)),
    swing: nib.swing,
    energy: nib.energy,
    hollow,
    sharp,
    narrow: nib.narrow,
  };
}

function supportsRun(
  { extent, split }: NonNullable<ReturnType<typeof echoTracks>>,
  area: number,
  nib: NonNullable<ReturnType<typeof samplePen>>,
  letters: number,
) {
  return (
    split ||
    extent.w * extent.h < area * 0.4 ||
    nib.hollow ||
    letters >= 5 ||
    nib.sharp >= 0.6
  );
}

function measureEcho(
  source: PNG,
  clean: PNG,
  run: string,
  work: LetteringWork,
) {
  const letters = run.replace(/[!?]$/u, "");
  const field = inkField(source, clean);
  if (!field) return;
  const hollow = outlined(source, field);
  const points = sampledDots(field, source.width);
  if (points.length < 28) return;
  const nib = samplePen(source, clean, hollow, field.mask, points);
  if (!nib) return;
  const tracks = echoTracks(points, run.length, nib, source);
  if (!tracks) return;
  const { poses } = tracks;
  const area = source.width * source.height;
  if (!supportsRun(tracks, area, nib, letters.length)) return;
  if (!clearOfText(work, poses)) return;
  const last = poses[poses.length - 1];
  if (letters.length !== run.length) last.w *= 0.51;
  const paint = poses.reduce((a, p) => a + p.w * p.h, 0);
  const density = field.ink / paint;
  if (density < 0.05 || density > 1.25) return;
  return { nib, poses, field, density, area, paint };
}

function echoSheet(
  source: PNG,
  reference: PNG,
  run: string,
  plan: NonNullable<ReturnType<typeof measureEcho>>,
  brush: boolean,
  shared?: StyleInk,
) {
  const { nib, poses, field, density, paint } = plan;
  const { hollow } = nib;
  // Match the observed nib in page pixels. Dense kana can represent
  // several different widths of pen, especially next to a tiny last kana.
  const average = Math.sqrt(paint / poses.length);
  const width = printWidths(field.mask, source.width)(0.93);
  const weight = hollow
    ? 16
    : Math.min(
        brush ? 13.6 : 14,
        Math.max(
          6.1,
          (81 * Math.max(1, width - 0.48)) / average + 3 * (density - 0.24),
        ),
      );

  return pressureSheet(
    run,
    shared?.reference ??
      (field.retained > field.ink * 0.25
        ? isolatedInk(source, field.mask, reference)
        : reference),
    shared?.brush ?? { ...nib, weight, dry: brush ? 0.75 : 0 },
  );
}

function echoSound(
  source: PNG,
  clean: PNG,
  reference: PNG,
  run: string,
  work: LetteringWork,
  shared?: StyleInk,
) {
  const plan = measureEcho(source, clean, run, work);
  if (!plan) return;
  const { nib, poses, field, area, paint } = plan;
  const { hollow } = nib;
  const brush =
    !shared && !hollow ? brushFibres(source, field.mask) : undefined;
  const { style, cells, proof } = echoSheet(
    source,
    reference,
    run,
    plan,
    !!brush,
    shared,
  );
  const scale = Math.max(1, Math.min(3, Math.floor(Math.sqrt(920000 / area))));
  const size = { width: source.width * scale, height: source.height * scale };
  const output = poses.map((p) => scalePose(p, scale));
  const rim =
    field.rim > field.ink * 0.067
      ? 1.9
      : field.retained / area > 0.061
        ? 0.8
        : 0;
  const pen = Math.max(
    1.15,
    Math.min(4, Math.sqrt(paint / poses.length) * 0.033),
  );
  const place = (layer: PNG) => {
    const drawing = printSheet(size, output, cells, layer);
    if (shared) return shared.paint(drawing, scale);
    const ink = printSoundInk(drawing, {
      rim: rim * scale,
      tone: 6,
      hollow,
      pen: pen * scale,
    });
    return brush?.(ink, scale) ?? ink;
  };
  return { style, place, proof };
}

function projectedRun(work: LetteringWork, text: string) {
  const run = text.replaceAll(" ", "");
  const repeated = /([가-힣\p{Script=Katakana}\p{Script=Hiragana}])\1/u;
  if (!/^[가-힣]{2,16}[!?]?$/u.test(run)) return;
  if (!repeated.test(run) && !repeated.test(work.block.sourceText)) return;
  const { width, height } = work.dimensions.target;
  if (Math.min(width, height) < 19 || width * height > 2000000) return;
  return run;
}

// Use the native crop for brush texture and positions, before the model
// aspect ratio, reference padding and ink separation alter their scale.
export function measuredSoundRun(
  work: LetteringWork,
  reference: PNG,
  text: string,
  original: Buffer,
  clean?: Buffer,
  sample?: { paper?: PNG },
) {
  const run = projectedRun(work, text);
  if (!run) return;
  const { width, height } = work.dimensions.target;
  const source = readRgbaPng(original);
  if (
    Math.abs(source.width - width) > 1 ||
    Math.abs(source.height - height) > 1
  )
    return;
  const shared = sample && sharedPen(reference, sample.paper);
  if (sample && !shared) return;
  const backdrop = backdropSound(source, run, work, shared);
  if (backdrop) return backdrop;
  if (!clean || run.length < 3 || run.length > 10) return;
  return echoSound(source, readRgbaPng(clean), reference, run, work, shared);
}
