import type { InkSample, InkFrame } from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";

// Score an interval by the missing stroke support relative to its width.
// Permit some weak votes from the artwork between two groups of lettering.
function widestGap(p: LetteringPalette, vertical: boolean, minimum: number) {
  const axis = vertical ? "y" : "x";
  const start = p.frame[axis],
    length = vertical ? p.frame.h : p.frame.w;
  const n = 40,
    sum = new Float64Array(n + 1);
  for (const s of p.samples)
    sum[1 + Math.floor((n * (s[axis] - start)) / length)] += s.weight;
  for (let i = 1; i <= n; i++) sum[i] += sum[i - 1];
  const total = sum[n];
  let best = 0,
    from = 0,
    to = 0;
  for (let i = 4; i < n - 4; i++) {
    if (sum[i] < total * 0.16) continue;
    for (let j = i + minimum; j <= n - 4; j++) {
      const mass = (sum[j] - sum[i]) / total;
      const width = (j - i) / n;
      if (mass > width * 0.13 || sum[j] > total * 0.84) continue;
      const score = width - mass * 3;
      if (score <= best) continue;
      best = score;
      from = start + (length * i) / n;
      to = start + (length * j) / n;
    }
  }
  if (!best) return;
  return [
    p.samples.filter((s) => s[axis] < from),
    p.samples.filter((s) => s[axis] >= to),
  ];
}

function extent(
  samples: InkSample[],
  axis: "x" | "y",
  total: number,
  pad: number,
) {
  samples.sort((a, b) => a[axis] - b[axis]);
  let start = 0,
    end = 0,
    count = 0;
  for (const s of samples) {
    if (count < total * 0.03) start = s[axis];
    count += s.weight;
    end = s[axis];
    if (count >= total * 0.97) break;
  }
  return { center: (start + end) / 2, length: end - start + pad };
}

function sourcePart(samples: InkSample[], pad: number) {
  const mass = samples.reduce((total, s) => total + s.weight, 0);
  const x = extent(samples, "x", mass, pad),
    y = extent(samples, "y", mass, pad);
  return { mass, x: x.center, y: y.center, w: x.length, h: y.length, samples };
}

function joined(boxes: InkFrame[]) {
  const a = boxes[0],
    b = boxes[boxes.length - 1];
  return { x: a.x, y: a.y, w: b.x + b.w - a.x, h: b.y + b.h - a.y };
}

// If a source has a small detached mark but the translation contains a
// single syllable, place that syllable on the main stroke. Never add a mark.
function mainPart(
  parts: ReturnType<typeof sourcePart>[],
  box: InkFrame,
  vertical: boolean,
) {
  const [a, b] = parts.sort((u, v) => v.mass - u.mass);
  const breadth = vertical ? "w" : "h";
  if (b.mass > 0.56 * a.mass || b[breadth] > 0.68 * a[breadth]) return;
  return [{ ...a, box }];
}

export function letteringRegions(
  p: LetteringPalette,
  vertical: boolean,
  boxes: InkFrame[],
) {
  if (!boxes.length || p.inks.length !== 1) return;
  const groups = widestGap(p, vertical, boxes.length === 1 ? 6 : 8);
  if (!groups || groups.some((g) => g.length < 24)) return;
  const pad = p.inks[0].width * 1.8;
  const parts = groups.map((g) => sourcePart(g, pad));
  if (boxes.length === 1) return mainPart(parts, boxes[0], vertical);
  const axis = vertical ? "h" : "w";
  const f = parts[0][axis] / (parts[0][axis] + parts[1][axis]);
  const boundary = Math.max(
    1,
    Math.min(boxes.length - 1, Math.round(f * boxes.length)),
  );
  return [
    { ...parts[0], box: joined(boxes.slice(0, boundary)) },
    { ...parts[1], box: joined(boxes.slice(boundary)) },
  ];
}
