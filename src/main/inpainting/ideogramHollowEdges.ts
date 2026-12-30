import { drawArc, type Crop, type Arc } from "./ideogramPatchPaper";
import { restoreBoundaries } from "./ideogramHollowBanks";
import {
  contourEnds,
  contourArc,
  sampleContour,
  type Endpoint,
} from "./dialogueContourTrace";
import { maskBoundsInRect } from "./imageRaster";
import { pointInRect, type PixelRect } from "./maskGeometry";

function tips(c: Crop, draft: Buffer, frame: PixelRect) {
  const result: Endpoint[] = [];
  for (let y = frame.y; y < frame.y + frame.h; y += 84) {
    const band = { ...frame, y, h: Math.min(102, frame.y + frame.h - y) };
    for (const t of [
      ...contourEnds(draft, c, band, 24),
      ...contourEnds(c.original, c, band, 24),
    ]) {
      if (
        t.noise >= 0.13 ||
        t.width <= 1.2 ||
        t.width >= 3.8 ||
        t.length < 12 ||
        t.shade >= 105
      )
        continue;
      if (!result.some((q) => Math.hypot(q.x - t.x, q.y - t.y) < 2.5))
        result.push(t);
    }
  }
  return result;
}

function verifiedArc(a: Endpoint, b: Endpoint) {
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  if (
    d < 9 ||
    d > 114 ||
    Math.abs(a.width - b.width) > 0.22 * Math.max(a.width, b.width)
  )
    return;
  const dx = (b.x - a.x) / d,
    dy = (b.y - a.y) / d;
  if (Math.min(a.dx * dx + a.dy * dy, -b.dx * dx - b.dy * dy) < 0.939) return;
  return contourArc(a, b, d);
}

function confirmed(
  c: Crop,
  draft: Buffer,
  mask: Uint8Array,
  owner: Uint8Array,
  arc: Arc,
) {
  let covered = 0,
    supported = 0,
    erased = 0;
  for (const pt of arc.points) {
    const j = Math.round(pt.y) * c.width + Math.round(pt.x);
    if (!owner[j]) return false;
    const read = (off: number) =>
      c.original[
        4 *
          (Math.round(pt.y + arc.dx * off) * c.width +
            Math.round(pt.x - arc.dy * off)) +
          1
      ];
    covered += mask[j];
    supported += Number(Math.min(read(-1), read(0), read(1)) < 116);
    erased += Number(draft[4 * j + 1] > 155);
  }
  const n = arc.points.length;
  return covered > 0.82 * n && supported > 0.73 * n && erased > 0.79 * n;
}

export function restoreEdges(
  c: Crop,
  draft: Buffer,
  mask: Uint8Array,
  owner: Uint8Array,
) {
  const { width: w, height: h } = c;
  const frame = maskBoundsInRect(mask, w, { x: 0, y: 0, w, h });
  if (!frame) return;
  const all = tips(c, draft, frame),
    queued: Arc[] = [];
  for (const [i, a] of all.entries())
    for (const b of all.slice(i + 1)) {
      const arc = verifiedArc(a, b);
      if (arc && confirmed(c, draft, mask, owner, arc)) queued.push(arc);
    }
  restoreBoundaries(c, draft, mask, all, frame);
  for (const arc of queued) pairedPatch(c, draft, mask, arc, all);
  for (const arc of queued.sort((a, b) => b.points.length - a.points.length))
    drawArc(c, draft, mask, arc);
}

type Join = {
  start: Endpoint;
  stop: Endpoint;
  pen: Endpoint;
  u: number;
  v: number;
};
// A second contour running into the same corner may bound a foreground
// object. Require its measured neighbouring screen and a white balloon
// on opposite sides of the gap before reconstructing either surface.
function sleevePen(start: Endpoint, stop: Endpoint, all: Endpoint[]) {
  const h = Math.abs(stop.y - start.y),
    v = Math.sign(stop.y - start.y),
    u = Math.sign(stop.x - start.x);
  if (
    h < 42 ||
    h > 120 ||
    Math.abs(stop.x - start.x) > 0.65 * h ||
    Math.abs(stop.dy) < 0.945 ||
    Math.abs(start.dy) < 0.69
  )
    return;
  const options = all.filter((t) => {
    const inward = (t.x - start.x) * u,
      before = (start.y - t.y) * v;
    return (
      inward > 0.08 * h &&
      inward < 0.51 * h &&
      before > 0.06 * h &&
      before < 0.54 * h &&
      t.dy * v > 0.88 &&
      t.width >= 1.72 &&
      t.length >= 14 &&
      t.shade < 48
    );
  });
  const pen = options[0];
  if (
    pen &&
    options.every(
      (t) =>
        Math.abs((t.x - pen.x) * pen.dy - (t.y - pen.y) * pen.dx) < 1.2 &&
        Math.abs(t.y - pen.y) < 8 &&
        t.dx * pen.dx + t.dy * pen.dy > 0.98,
    )
  )
    return { start, stop, u, v, pen };
}
function pairedEvidence(c: Crop, mask: Uint8Array, candidate: Arc, j: Join) {
  let ink = 0,
    near = 0,
    owns = 0,
    tone = 0,
    left = 0,
    right = 0;
  for (const t of candidate.points) {
    const x = Math.round(t.x);
    if (x < 6 || x >= c.width - 6) return;
    const i = Math.round(t.y) * c.width + x;
    owns += mask[i];
    const at = (k: number) => c.original[(i + k * j.u) * 4 + 1];
    ink += Number(at(0) < 120);
    near += Number(Math.min(at(-2), at(-1), at(0), at(1), at(2)) < 144);
    for (let k = 3; k <= 6; k++) {
      const inner = at(-k),
        air = at(k);
      tone += Number(inner > 92 && inner < 226);
      left += Number(inner < 224);
      right += Number(air < 224);
    }
  }
  const n = candidate.points.length;
  if (
    ink < 0.5 * n ||
    owns < 0.93 * n ||
    near < 0.83 * n ||
    left < 2.54 * n ||
    tone < n ||
    right > 2.42 * n
  )
    return;
  return 2 * ink + near + 0.44 * tone + 0.33 * (left - right);
}
function cloth(c: Crop, draft: Buffer, mask: Uint8Array, j: Join) {
  const { pen, u, v } = j;
  const donor: number[] = [];
  const visible = { x: 14, y: 0, w: c.width - 28, h: c.height };
  let n = 0,
    light = 0,
    dark = 0;
  for (let y = 1; y < 16; y++) {
    const px = Math.round(pen.x - (y * v * pen.dx) / pen.dy),
      py = Math.round(pen.y - y * v);
    if (!pointInRect({ x: px, y: py }, visible)) return;
    for (let k = 4; k < 15; k++) {
      const line = py * c.width + px,
        inner = line - k * u,
        outer = line + k * u;
      if (draft[4 * outer + 1] > 228) light++;
      n++;
      if (mask[inner]) continue;
      const g = c.original[4 * inner + 1];
      if (g < 104) {
        dark++;
        continue;
      }
      donor.push(g);
    }
  }
  if (donor.length < 0.6 * n || light < 0.61 * n || dark > 0.06 * n) return;
  const mean = donor.reduce((a, b) => a + b, 0) / donor.length;
  const dev = Math.sqrt(
    donor.reduce((a, b) => a + (b - mean) ** 2, 0) / donor.length,
  );
  if (Math.abs(mean - 185) < 37 && Math.abs(dev - 28) < 19) return donor;
}
function pairedCurve(c: Crop, mask: Uint8Array, j: Join) {
  const { pen: p, stop: q, u, v } = j;
  const dist = Math.hypot(q.x - p.x, q.y - p.y);
  let best = 0,
    line: Arc | undefined;
  for (let slope = 0.14; slope <= 0.96; slope += 0.07) {
    const candidate = sampleContour(
      p,
      { ...q, dx: u * slope, dy: -v },
      dist,
      dist / 3,
    );
    const score = pairedEvidence(c, mask, candidate, j);
    if (score && score > best) {
      line = candidate;
      best = score;
    }
  }
  return line;
}

function faceX(arc: Arc, y: number) {
  let best = Infinity,
    x = 0;
  for (const p of arc.points) {
    const d = Math.abs(p.y - y);
    if (d < best) {
      best = d;
      x = p.x;
    }
  }
  return x;
}

function whiteBank(c: Crop, arc: Arc, u: number) {
  const visible = { x: 0, y: 0, w: c.width, h: c.height };
  let fixed = 0;
  for (const point of arc.points) {
    const x = Math.round(point.x) - u * 6,
      y = Math.round(point.y);
    if (!pointInRect({ x, y }, visible)) return false;
    fixed += Number(c.original[4 * (y * c.width + x) + 1] > 236);
  }
  return fixed >= 0.87 * arc.points.length;
}

function pairedPatch(
  c: Crop,
  draft: Buffer,
  mask: Uint8Array,
  arc: Arc,
  all: Endpoint[],
) {
  const j = sleevePen(arc.p, arc.q, all) ?? sleevePen(arc.q, arc.p, all);
  if (!j) return;
  const { u, v, start } = j;
  const donor = cloth(c, draft, mask, j);
  if (!donor) return;
  const line = pairedCurve(c, mask, j);
  if (!line || !whiteBank(c, arc, u)) return;
  const visible = { x: 0, y: 0, w: c.width, h: c.height };
  for (const t of line.points) {
    const y = Math.round(t.y),
      x = Math.round(t.x);
    const right =
      (y - start.y) * v >= 0
        ? Math.round(faceX(arc, y))
        : Math.round(start.x - u * 4);
    for (let k = -21; k < Math.abs(x - right); k++) {
      const px = x - u * k,
        idx = y * c.width + px;
      if (!pointInRect({ x: px, y }, visible) || !mask[idx]) continue;
      const tone =
        k < 0
          ? 253
          : donor[(Math.imul(px, 19) + Math.imul(y, 43)) % donor.length];
      draft.fill(tone, 4 * idx, 4 * idx + 3);
    }
  }
  drawArc(c, draft, mask, line);
}
