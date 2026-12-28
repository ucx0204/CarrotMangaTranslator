import type { PNG } from "pngjs";
import { occlusion } from "./ideogramLetteringPlacement";
import type { InkFrame, InkSample } from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import type { Letter } from "./ideogramLetteringHangul";
import type { PenBox } from "./ideogramLetteringPen";
const clip = (n: number, l: number, h: number) => Math.max(l, Math.min(n, h));
export function measureSoundRun(samples: InkSample[], padding: number) {
  const sum = samples.reduce((a, s) => a + s.weight, 0);
  function range(key: "x" | "y") {
    const sorted = samples.slice().sort((a, b) => a[key] - b[key]);
    let n = 0,
      lo = 0,
      mid = 0,
      hi = 0;
    for (const s of sorted) {
      const v = s[key];
      if (n < 0.027 * sum) lo = v;
      if (n < 0.5 * sum) mid = v;
      if (n < 0.973 * sum) hi = v;
      n += s.weight;
    }
    return {
      center: 0.31 * mid + 0.345 * (lo + hi),
      length: hi - lo + padding,
    };
  }
  const x = range("x"),
    y = range("y");
  return { x: x.center, y: y.center, w: x.length, h: y.length, weight: sum };
}

function marks(line: PenBox[], count: number, frame: InkFrame, gap: number) {
  const box = line[line.length - 1];
  const w = box.w / (1 + 0.236 * count);
  const original = box.x;
  const tail = Math.min(w * 0.248, 0.31 * box.h);
  const start = Math.min(
    original + box.w * 0.523 - tail * count,
    frame.w * 0.962 - tail * count,
  );
  box.x = start - w * 0.5 - gap * 0.5;
  box.w = w - gap * 0.5;
  for (let i = 0; i < count; i++)
    line.push({
      x: start + tail * (i + 0.5),
      y: box.y + box.h * 0.05,
      w: tail * 0.806,
      h: box.h * 0.75,
    });
}
function stabilize(box: PenBox, w: number, h: number) {
  box.w = Math.min(box.w, w * 0.91);
  box.h = Math.min(box.h, h * 0.91);
  box.x = clip(box.x, w * 0.045 + box.w / 2, w * 0.955 - box.w / 2);
  box.y = clip(box.y, h * 0.045 + box.h / 2, h * 0.955 - box.h / 2);
}
export function crowding(
  src: PNG,
  p: LetteringPalette,
  scale: { x: number; y: number },
  box: PenBox,
) {
  const x = (box.x - src.width * 0.5) / scale.x,
    y = (box.y - src.height * 0.5) / scale.y;
  return occlusion(src, p, {
    x,
    y,
    ex: (box.w * 0.5) / scale.x,
    ey: (box.h * 0.5) / scale.y,
  });
}
// A small, detached sound mark has less room than a complete syllable.
// Only fold it back into a descending run if both lines stay clear.
function detachedTail(src: PNG, places: PenBox[]) {
  const [a, b, c] = places,
    { height: h } = src;
  if (a.y > 0.46 * h || c.y < 0.68 * h || c.w > a.w * 0.61 || c.h > a.h * 0.67)
    return;
  if (b.w < a.w * 0.7 || b.w > a.w * 1.46 || b.h < a.h * 0.49) return;
  if (b.x < a.x + a.w || c.x < b.x + b.w * 0.78) return;

  return true;
}
function folded(
  src: PNG,
  p: LetteringPalette,
  scale: { x: number; y: number },
  places: PenBox[],
) {
  if (places.length !== 3 || !detachedTail(src, places)) return;
  const [a, b, c] = places,
    { height: h } = src;
  const first = {
    x: a.x - 0.06 * a.w,
    y: a.y - 0.095 * a.h,
    w: a.w * 1.12,
    h: a.h * 0.81,
  };
  const middle = {
    x: b.x - 0.257 * b.w,
    y: b.y - 0.51 * b.h,
    w: b.w * 0.758,
    h: b.h * 0.65,
  };
  if (
    middle.x - middle.w * 0.5 < first.x + first.w * 0.53 ||
    middle.y < middle.h * 0.65
  )
    return;
  const y = middle.y + 1.18 * middle.h,
    w = middle.w * 0.84;
  const step = { x: middle.x + 0.48 * middle.w, y, w, h: middle.h * 1.19 };
  if (y + 0.51 * step.h > h * 0.96) return;
  const cost = (box: PenBox) => crowding(src, p, scale, box);
  if (cost(first) > cost(a) * 1.14 + 1.8) return;
  const open = cost(c) + 0.38 * cost(b);
  let best = Infinity,
    last = step;
  for (let d = -2; d <= 2; d++) {
    const candidate = { ...step, x: step.x + w * 0.093 * d };
    const value = cost(candidate) + 0.42 * d * d;
    if (value < best) {
      last = candidate;
      best = value;
    }
  }
  if (best + 0.38 * cost(middle) > open + 2.2) return;
  return [first, middle, last];
}
export function compactStrokes(
  places: PenBox[],
  src: PNG,
  p: LetteringPalette,
  scale: { x: number; y: number },
) {
  if (places.length < 3) return;
  const fold = folded(src, p, scale, places);
  if (fold) return places.splice(0, places.length, ...fold);
  for (let i = 1; i < places.length; i++) {
    const a = places[i - 1],
      b = places[i];
    const space = b.x - 0.5 * b.w - a.x - 0.5 * a.w;
    const room = space - 0.045 * Math.min(a.w, b.w);
    if (room < 4 || space > Math.max(a.w, b.w) * 0.83) continue;
    const left = Math.min(room * 0.55, a.w * 0.39);
    const right = Math.min(room * 0.45, b.w * 0.36);
    a.x += left * 0.5;
    a.w += left;
    b.x -= right * 0.5;
    b.w += right;
  }
}
export function hollowSound(
  p: LetteringPalette,
  count: number,
  scale: { x: number; y: number },
  w: number,
  h: number,
) {
  const f = p.frame,
    pad = p.inks[0].width;
  const all = measureSoundRun(p.samples, pad * 1.34);
  const width = Math.min(all.w, f.w * 0.93);
  const left = clip(
    all.x - 0.5 * width,
    f.x + 0.035 * f.w,
    f.x + 0.965 * f.w - width,
  );
  const step = width / count;
  const boxes: PenBox[] = [];
  for (let i = 0; i < count; i++) {
    const x = left + (i + 0.5) * step;
    const local = p.samples.filter((s) => Math.abs(s.x - x) < 0.62 * step);
    const band = local.length > 10 ? measureSoundRun(local, pad) : all;
    const y = band.y * 0.72 + all.y * 0.28;
    const box = {
      x: x - f.x,
      y: y - f.y,
      w: step * 0.89,
      h: clip(band.h, step * 0.99, step * 1.74),
    };
    stabilize(box, f.w, f.h);
    boxes.push({
      x: w * 0.5 + (box.x - f.w * 0.5) * scale.x,
      y: h * 0.5 + (box.y - f.h * 0.5) * scale.y,
      w: box.w * scale.x,
      h: box.h * scale.y,
    });
  }
  return boxes;
}
function trailingMarks(
  p: LetteringPalette,
  line: PenBox[],
  punctuation: number,
  step: number,
) {
  const f = p.frame,
    pad = p.inks[0].width,
    count = line.length;
  const tail = line[count - 1],
    previous = line[count - 2];
  if (tail.x - previous.x > f.w * 0.15) {
    const points = p.samples.filter(
      (s) =>
        s.x > f.x + (tail.x + previous.x) * 0.5 &&
        s.y > f.y + tail.y - step * 0.52,
    );
    if (points.length > 18) {
      const group = measureSoundRun(points, pad * 1.55);
      const width = clip(group.w * 1.09, step * 0.77, tail.w);
      tail.x = group.x - f.x;
      tail.y = group.y - f.y - 0.217 * step;
      tail.w = width;
      tail.h = Math.min(width * 0.72, tail.h);
      previous.w *= 0.91;
      previous.y += 0.043 * step;
      stabilize(tail, f.w, f.h);
    }
  }

  marks(line, punctuation, f, pad * 0.2);
}
export function uprightSound(
  p: LetteringPalette,
  count: number,
  punctuation: number,
  scale: { x: number; y: number },
  w: number,
  h: number,
) {
  const f = p.frame,
    pad = p.inks[0].width;
  const all = measureSoundRun(p.samples, pad * 1.42);
  if (all.h < all.w * 0.78 || count > 4 || count < 2 || f.h < f.w * 0.88)
    return;
  if (all.h < all.w * 1.08 && p.inks[0].width > all.w * 0.069) return;
  const height = Math.min(f.h * 0.92, all.h * 1.04);
  const step = height / count;
  const top = clip(
    all.y - height * 0.5,
    f.y + 0.04 * f.h,
    f.y + 0.96 * f.h - height,
  );
  const line: PenBox[] = [];
  for (let i = 0; i < count; i++) {
    const y = top + (i + 0.5) * step;
    const points = p.samples.filter((s) => Math.abs(s.y - y) <= step * 0.51);
    if (points.length < 15) return;
    const group = measureSoundRun(points, pad * 1.7);
    const factor = clip(
      ((group.weight * count) / all.weight) ** 0.28,
      0.76,
      1.08,
    );
    const width =
      clip(group.w, 0.81 * step, step * (count > 2 ? 1.4 : 1.58)) * factor;
    const height = step * (count > 2 ? 0.935 : 0.878) * factor;
    line.push({ x: group.x - f.x, y: y - f.y, w: width, h: height });
  }
  if (punctuation) {
    trailingMarks(p, line, punctuation, step);
  }
  return line.map((box) => {
    stabilize(box, f.w, f.h);
    return {
      x: w * 0.5 + (box.x - f.w * 0.5) * scale.x,
      y: h * 0.5 + (box.y - f.h * 0.5) * scale.y,
      w: box.w * scale.x,
      h: box.h * scale.y,
    };
  });
}

// Rays surrounded by a matching double contour vote on the rhythm of a
// descending or rising run. A balloon with an isolated punctuation mark
// can have the same fill and edge colors but not the repeated outer line.
function outlinedGroups(
  rays: InkSample[],
  angle: number,
  count: number,
  letters: Letter[],
  width: number,
) {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  if (count < 2 || count > 4) return;
  const advance = (p: InkSample) => p.x * c + p.y * s;
  rays.sort((a, b) => advance(a) - advance(b));
  const start = advance(rays[0]);
  const span = advance(rays[rays.length - 1]) - start;
  const step = span / letters.reduce((sum, l) => sum + l.unit, 0);
  const groups: InkSample[][] = [];
  let last = 0;
  for (let i = 1; i < count + Number(count < letters.length); i++) {
    const target = start + step * i;
    let best = width * 1.35,
      cut = 0;
    for (let j = last + 12; j < rays.length - 11; j++) {
      const a = advance(rays[j - 1]),
        b = advance(rays[j]);
      const distance = Math.abs((a + b) * 0.5 - target);
      if (distance > step * 0.34) continue;
      const score = b - a - 0.48 * distance;
      if (score > best) {
        best = score;
        cut = j;
      }
    }
    if (!cut) return;
    groups.push(rays.slice(last, cut));
    last = cut;
  }
  groups.push(rays.slice(last));
  return groups;
}
function horizontalSpan(rays: InkSample[], frame: InkFrame, pad: number) {
  let min = Infinity,
    max = 0;
  for (const s of rays) {
    min = Math.min(min, s.x);
    max = Math.max(max, s.x);
  }
  return { left: min - frame.x - pad, right: max - frame.x + pad };
}
function appendMarks(
  boxes: PenBox[],
  mark: PenBox,
  zone: { left: number; right: number },
  punctuation: number,
  f: InkFrame,
) {
  const width = (Math.min(f.w * 0.953, zone.right) - zone.left) / punctuation;
  for (let i = 0; i < punctuation; i++) {
    const box = {
      x: zone.left + width * (i + 0.5),
      y: clip(mark.y, mark.h * 0.5, f.h * 0.9 - mark.h * 0.46),
      w: width * 0.89,
      h: mark.h * 0.92,
    };
    stabilize(box, f.w, f.h);
    boxes.push(box);
  }
}

export function outlinedSound(
  src: PNG,
  p: LetteringPalette,
  rays: InkSample[],
  angle: number,
  count: number,
  letters: Letter[],
  scale: { x: number; y: number },
) {
  if (rays.length < Math.max(30, p.samples.length * 0.04)) return;
  const f = p.frame,
    ink = p.inks[0];
  const groups = outlinedGroups(rays, angle, count, letters, ink.width);
  if (!groups) return;
  const pad = ink.width * 1.5;
  const bands = groups.map((g) => {
    const a = measureSoundRun(g, ink.width * 1.8);
    return { x: a.x - f.x, y: a.y - f.y, w: a.w, h: Math.max(a.h, a.w * 0.81) };
  });
  const spans = groups.map((g) => horizontalSpan(g, f, pad));
  bands[0].y += pad * 0.3 * Math.sign(angle);
  let left = spans[0].left;
  for (let i = 0; i < count; i++) {
    const first = bands[i],
      next = bands[i + 1];
    const right = next ? spans[i + 1].left : spans[i].right;
    const width = right - left;
    if (width <= Math.max(pad, first.h * 0.57) || width > first.h * 1.52)
      return;
    first.x = (left + right) * 0.5 - pad * 0.42;
    first.w = Math.min(width - pad, first.h * 0.78);
    first.h = Math.min(first.w * 1.42, first.h * 1.015);
    if (next && (next.y - first.y) * Math.sign(angle) < first.h * 0.25) return;

    stabilize(first, f.w, f.h);
    left = right;
  }
  const boxes = bands.slice(0, count);
  if (count < letters.length) {
    if (spans[count].left >= f.w * 0.953) return;
    appendMarks(boxes, bands[count], spans[count], letters.length - count, f);
  }
  return boxes.map((box) => ({
    x: src.width * 0.5 + (box.x - f.w * 0.5) * scale.x,
    y: src.height * 0.5 + (box.y - f.h * 0.5) * scale.y,
    w: box.w * scale.x,
    h: box.h * scale.y,
  }));
}
