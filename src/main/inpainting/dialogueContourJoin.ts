import { readWindowMaskPixel } from "./koharuTypographyMask";
import type { InpaintingWindowMask } from "./inpaintingEngine";
import type { contourArc, Endpoint } from "./dialogueContourTrace";

type Image = {
  page: { width: number; height: number };
  original: Buffer;
  result: Buffer;
  changed: Uint8Array;
};
type Arc = NonNullable<ReturnType<typeof contourArc>>;
type CrossSection = ReturnType<typeof scanLine>;

// At a join, the newly closed arc can end on a second visible balloon.
// Trace the OTHER limb on the original page. Only copy real ink when a
// continuous stroke leads all the way back to a surviving section.
function scanLine(
  o: Image,
  alongX: boolean,
  t: number,
  masks: InpaintingWindowMask[],
) {
  const { width, height } = o.page;
  const address = (p: number) => (alongX ? p * width + t : t * width + p);
  const at = (mask: InpaintingWindowMask, p: number) =>
    alongX ? readWindowMaskPixel(mask, t, p) : readWindowMaskPixel(mask, p, t);
  return {
    address,
    at,
    inside: (p: number) => masks.some((m) => at(m, p)),
    valid: (p: number) =>
      p >= 18 &&
      t > 0 &&
      p < (alongX ? height : width) - 18 &&
      t < (alongX ? width : height),
    shade: (p: number) => o.original[address(p) * 4 + 1],
  };
}
function edgePosition(
  row: CrossSection,
  mask: InpaintingWindowMask,
  start: number,
  sign: number,
  radius: number,
) {
  let edge: number | undefined;
  for (let p = start - radius; p <= start + radius; p++) {
    if (
      !row.at(mask, p) ||
      row.at(mask, p + sign) ||
      !row.at(mask, p - 3 * sign)
    )
      continue;
    if (edge === undefined || Math.abs(p - start) < Math.abs(edge - start))
      edge = p;
  }
  return edge;
}
function sourceRun(row: CrossSection, edge: number, sign: number) {
  let hit = edge;
  while (Math.abs(hit - edge) <= 5 && row.shade(hit) >= 115) hit += sign;
  if (Math.abs(hit - edge) > 5) return;
  let left = hit,
    right = hit;
  while (left > hit - 9 && row.shade(left - 1) < 156) left--;
  while (right < hit + 9 && row.shade(right + 1) < 156) right++;
  const center = (left + right) / 2,
    offset = (center - edge) * sign;
  if (right - left >= 10 || right === left || offset < -1.5 || offset > 5.75)
    return;
  return { left, right, center };
}
function branchDirection(arc: Arc, end: Endpoint) {
  const alongX = Math.abs(arc.dx) > Math.abs(arc.dy);
  const step = Math.sign(alongX ? arc.dx : arc.dy) * (end === arc.q ? 1 : -1);
  return {
    alongX,
    step,
    base: Math.round(alongX ? end.x : end.y),
    start: alongX ? end.y : end.x,
  };
}
function missing(o: Image, i: number) {
  return (
    o.changed[i] && o.original[i * 4 + 1] < 118 && o.result[i * 4 + 1] > 180
  );
}
function scanBranch(
  o: Image,
  masks: InpaintingWindowMask[],
  arc: Arc,
  end: Endpoint,
  mask: InpaintingWindowMask,
  sign: number,
) {
  const { alongX, step, base, start } = branchDirection(arc, end);
  let previous = start,
    edge = Math.round(start);
  const samples: number[] = [];
  let restored = 0,
    single = 0,
    tail = 0,
    count = 0;
  const limit = Math.min(96, Math.ceil((arc.points.length - 1) * 1.5));
  for (let k = 1; k < limit; k++) {
    const row = scanLine(o, alongX, base + k * step, masks);
    if (!row.valid(edge)) break;
    const next = edgePosition(row, mask, edge, sign, k === 1 ? 5 : 2);
    if (next === undefined) break;
    edge = next;
    const run = sourceRun(row, edge, sign);
    if (!run || Math.abs(run.center - previous) > (k === 1 ? 4 : 2.65)) break;
    previous = run.center;
    const mid = Math.round(previous),
      j = row.address(mid);
    if (missing(o, j)) {
      restored++;
      tail = 0;
    } else tail++;
    single += Number(!row.inside(mid + 10 * sign));
    count++;
    for (let p = run.left - 1; p <= run.right + 1; p++)
      samples.push(row.address(p));
    if (tail >= 3 && restored >= 7) break;
  }
  return { samples, restored, tail, count, single };
}

function shared(masks: InpaintingWindowMask[], arc: Arc, end: Endpoint) {
  return masks.filter((mask) => {
    for (let d = -12; d <= 12; d += 4)
      if (
        readWindowMaskPixel(
          mask,
          Math.round(end.x + d * arc.dy),
          Math.round(end.y - d * arc.dx),
        )
      )
        return true;
    return false;
  });
}
function matchingLimb(
  o: Image,
  arc: Arc,
  end: Endpoint,
  masks: InpaintingWindowMask[],
) {
  const near = shared(masks, arc, end);
  if (near.length !== 2) return [];
  const options = near.flatMap((mask) =>
    [1, -1].map((dir) => scanBranch(o, near, arc, end, mask, dir)),
  );
  return options.filter(
    ({ count, tail, single, restored }) =>
      count >= 13 &&
      tail >= 3 &&
      restored >= 0.63 * count &&
      single >= 0.42 * count,
  );
}

export function restoreJoinedContour(
  o: Image,
  arc: Arc,
  masks: InpaintingWindowMask[],
  allowed: (index: number) => boolean,
) {
  if (masks.length < 2) return;
  const branches = [arc.p, arc.q].flatMap((p) =>
    matchingLimb(o, arc, p, masks),
  );
  if (branches.length !== 1) return;
  const ink = branches[0].samples.filter(
    (i) => o.changed[i] && o.original[4 * i + 1] < o.result[4 * i + 1],
  );
  if (!ink.every(allowed)) return;
  for (const i of ink)
    o.result.set(o.original.subarray(i * 4, i * 4 + 3), i * 4);
}
