import { PNG } from "pngjs";
import type { BackgroundSound } from "../application/backgroundSoundEvidence";
import { soundGuards } from "./ideogramLetteringNeighbors";
import { isolatedInk, type StyleInk } from "./ideogramLetteringEchoInk";
import { brushFibres } from "./ideogramLetteringFibres";
import { composeHangul, type Letter } from "./ideogramLetteringHangul";
import {
  pressureSheet,
  printSheet,
  type Impression as Pose,
} from "./ideogramLetteringPressureSheet";
import type { LetteringWork } from "./ideogramLetteringTemplate";

type Glyph = BackgroundSound["glyphs"][number];
type Scene = BackgroundSound & { width: number; height: number };

function selectBeats(glyphs: Glyph[], n: number) {
  // Preserve the reading order. Prefer the exposed beats when the
  // translation contracts a long echo, especially at either end.
  const beats = glyphs.slice();
  while (beats.length > n) {
    let k = 0,
      weakest = Infinity;
    beats.forEach((g, i) => {
      const size = Math.sqrt(g.w / glyphs[0].w);
      const end = i === 0 || i === beats.length - 1;
      const score = (end ? 1.38 : 1) * g.visible * size;
      if (score < weakest) {
        k = i;
        weakest = score;
      }
    });
    beats.splice(k, 1);
  }
  while (beats.length < n) {
    const best = beats.reduce((a, b) =>
      a.h * a.w * a.visible > b.h * b.w * b.visible ? a : b,
    );
    const h = best.h * 0.5,
      w = Math.min(best.w, h * 1.52);
    const x = best.x + (best.w - w) / 2;
    beats.splice(
      beats.indexOf(best),
      1,
      { ...best, x, h, w },
      { ...best, x, y: best.y + h, h, w },
    );
  }
  return beats;
}

function footprint(pose: Pose, scene: Scene, visit: (i: number) => void) {
  const { cx, cy, w, h, dx, dy } = pose;
  for (let j = -4; j <= 4; j++)
    for (let k = -4; k <= 4; k++) {
      const x = Math.floor(cx + (j * w + dy * k * h) / 9);
      const y = Math.floor(cy + (k * h + dx * j * w) / 9);
      if (x >= 0 && x < scene.width && y >= 0 && y < scene.height)
        visit(y * scene.width + x);
    }
}

function occupies(p: Pose, x: number, y: number) {
  const v = x - p.cx,
    u = y - p.cy;
  const det = 1 - p.dx * p.dy;
  return (
    Math.abs(v - p.dy * u) < p.w * det * 0.54 &&
    Math.abs(u - p.dx * v) < p.h * det * 0.54
  );
}

// Treat each pen stroke separately. A box can be almost entirely in the
// clear while the one short stroke distinguishing two vowels is hidden.
function penSamples({ strokes, unit }: Letter) {
  return strokes.map(({ xy }) => {
    const samples = [{ u: (xy[0] / unit - 50) / 114, v: (xy[1] - 50) / 114 }];
    for (let i = 2; i < xy.length; i += 2) {
      const x = xy[i - 2],
        y = xy[i - 1],
        a = xy[i] - x,
        b = xy[i + 1] - y;
      const n = Math.max(1, Math.ceil(Math.hypot(a, b) / 13));
      for (let k = 1; k <= n; k++)
        samples.push({
          u: ((x + (a * k) / n) / unit - 50) / 114,
          v: (y + (b * k) / n - 50) / 114,
        });
    }
    return samples;
  });
}

function legibility(
  samples: ReturnType<typeof penSamples>,
  p: Pose,
  scene: Scene,
) {
  let min = 1,
    total = 0;
  for (const stroke of samples) {
    let clear = 0;
    for (const { u, v } of stroke) {
      const x = Math.floor(p.cx + p.w * u + p.dy * p.h * v);
      const y = Math.floor(p.cy + p.h * v + p.dx * p.w * u);
      if (
        x >= 0 &&
        x < scene.width &&
        y >= 0 &&
        y < scene.height &&
        scene.open[y * scene.width + x]
      )
        clear++;
    }
    const ratio = clear / stroke.length;
    min = Math.min(min, ratio);
    total += ratio;
  }
  return 43 * min + (32 * total) / samples.length;
}

// Keep the same tilt and stroke direction. A partially hidden kana may
// have a tiny exposed corner. Look for nearby paper for the Korean onset
// and coda, without pulling the whole effect in front of the artwork.

type Choice = { pose: Pose; score: number };
function options(scene: Scene, g: Glyph, letter: Letter, accent: boolean) {
  const dx = Math.tan(g.angle),
    dy = Math.min(0.58, Math.max(-0.58, g.slant));
  const samples = penSamples(letter);
  function score(pose: Pose, scale: number, distance: number) {
    if (Math.min(pose.h, pose.w) < 12 && !letter.punctuation) return 0;
    let visible = 0,
      hits = 0;
    footprint(pose, scene, (k) => {
      if (scene.open[k]) {
        visible++;
        hits += scene.ink[k];
      }
    });
    if (visible < 25 || hits < 2) return 0;

    return (
      Math.min(70, legibility(samples, pose, scene)) * 1.48 +
      hits * 0.81 +
      (accent ? 114 : 91) * scale -
      distance * 4.2 -
      (81 - visible) * (accent ? 2.1 : 1.21)
    );
  }
  const choices: Choice[] = [];
  function atScale(scale: number) {
    const w = g.w * scale * (letter.punctuation ? 0.47 : 0.97),
      h = g.h * scale;
    for (let i = -6; i <= 6; i++)
      for (let j = -6; j <= 6; j++) {
        const x = g.x + g.w * (0.5 + i * 0.09),
          y = g.y + g.h * (0.5 + j * 0.09);
        const pose = {
          cx: x,
          cy: y,
          w,
          h,
          dx,
          dy,
        };
        const value = score(pose, scale, Math.hypot(i, j));
        if (value > 0) choices.push({ pose, score: value });
      }
  }
  for (const scale of [1.08, 0.96, 0.84, 0.72, 0.6, 0.5, 0.44, 0.38])
    atScale(scale);
  return choices.sort((a, b) => b.score - a.score);
}

function choose(scene: Scene, options: Choice[], other: Pose[]) {
  let best: Choice | undefined,
    score = 0;
  for (const c of options) {
    if (c.score <= score) break;
    let overlap = 0;
    footprint(c.pose, scene, (k) => {
      if (
        scene.open[k] &&
        other.some((p) =>
          occupies(p, k % scene.width, Math.floor(k / scene.width)),
        )
      )
        overlap++;
    });
    if (overlap > 2) continue;
    const value = c.score - overlap * 14;
    if (value > score) {
      score = value;
      best = { pose: c.pose, score };
    }
  }
  return best;
}

// A large cell placed first can starve the smaller marks next to it.
// Resolve the tightest group first, then check both reading directions.
// Always emit the positions in reading order, including repeated letters.
function layout(scene: Scene, beats: Glyph[], reading: string) {
  const letters = composeHangul(reading, 14);
  const choices = beats.map((g, i) =>
    options(
      scene,
      g,
      letters[i],
      i === 0 || (i === beats.length - 1 && reading[i] !== reading[i - 1]),
    ),
  );
  const order = beats.map((_, i) => i);
  let best: Pose[] | undefined,
    high = 0;
  // Let every syllable claim its best patch once. A column passing
  // behind two balloons can have ample room overall, yet the second or
  // third letter may be left with just a dot under the balloon.
  const leads = order.slice(1).map((i) => [i, ...order.filter((j) => j !== i)]);
  for (const indices of [
    order,
    order.slice().reverse(),
    order.slice().sort((a, b) => choices[a].length - choices[b].length),
    ...leads,
  ]) {
    const poses: Pose[] = [];
    let total = 0;
    for (const i of indices) {
      const next = choose(scene, choices[i], poses);
      if (!next) {
        total = 0;
        break;
      }
      total += next.score;
      poses[i] = next.pose;
    }
    if (total > high) {
      high = total;
      best = poses;
    }
  }
  return best;
}

function protectedScene(
  { page, block }: LetteringWork,
  { width, height }: PNG,
  match: BackgroundSound,
) {
  const { boxes, frame } = soundGuards(page, block, 0);
  for (const box of boxes) {
    const left = Math.max(0, Math.floor((box.left * width) / frame.w));
    const right = Math.min(width, Math.ceil((box.right * width) / frame.w));
    const top = Math.max(0, Math.floor((box.top * height) / frame.h));
    const bottom = Math.min(height, Math.ceil((box.bottom * height) / frame.h));
    for (let y = top; y < bottom; y++)
      match.open.fill(0, y * width + left, y * width + right);
  }
  return { ...match, width, height };
}

// Detect at source resolution, before padding or resampling. Only a
// sequence of large, partially occluded brush marks opts into this path.
export function backdropSound(
  source: PNG,
  run: string,
  work: LetteringWork,
  shared?: StyleInk,
) {
  const { detectBackgroundSound } = work;
  const { width, height } = source;
  if (!detectBackgroundSound || Math.min(width, height) < 70) return;
  const match = detectBackgroundSound(source, {
    x: 0,
    y: 0,
    w: width,
    h: height,
  });
  if (
    !match ||
    (!match.speedLines && !match.glyphs.some((g) => g.visible < 0.77)) ||
    run.length > match.glyphs.length * 2
  )
    return;
  const scene = protectedScene(work, source, match);
  const poses = layout(scene, selectBeats(scene.glyphs, run.length), run);
  if (!poses) return;

  return backdropPrint(run, scene, poses, source, work, shared);
}

function backdropPrint(
  run: string,
  scene: Scene,
  poses: Pose[],
  source: PNG,
  { dimensions }: LetteringWork,
  shared?: StyleInk,
) {
  const reference =
    shared?.reference ?? isolatedInk(source, scene.ink, dimensions);
  const { style, cells, proof } = pressureSheet(
    run,
    reference,
    shared?.brush ?? {
      weight: 14.3,
      dry: 0.91,
      hollow: false,
      swing: 0.23,
      sharp: 0.18,
      energy: Math.min(0.9, Math.abs(poses[0].dy) + 0.32),
    },
  );
  const brush = shared ? undefined : brushFibres(source, scene.ink);
  const place = (layer: PNG) => {
    const drawing = printSheet(scene, poses, cells, layer, scene.open);
    if (!shared) return brush?.(drawing) ?? drawing;
    // Clip again after paint. A white rim extends beyond the pigment
    // and must not overwrite ink in front of the echo.
    const overlay = shared.paint(drawing);
    for (let i = 0; i < scene.open.length; i++)
      if (!scene.open[i]) overlay.data[i * 4 + 3] = 0;
    return overlay;
  };
  return { style, place, proof };
}
