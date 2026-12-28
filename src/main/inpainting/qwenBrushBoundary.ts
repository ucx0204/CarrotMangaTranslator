import type { printMaskGrid } from "./qwenPrintedPigment";
import type { BrushFace, BrushField } from "./qwenSoundRim";

type Grid = ReturnType<typeof printMaskGrid>;
type Stroke = BrushFace["part"];
type Face = BrushFace & { aspect: number };
type Outline = {
  matte: Uint8Array;
  composite: Uint8Array;
  distance: Float32Array;
};
type Edge = {
  inside: (p: number) => boolean;
  touches: (s: Stroke) => boolean;
};

// A rule can connect an otherwise strongly owned letter to a whole panel.
// Probe only the ends of the detector's selection, on the native crop.
function terminalRule(
  field: BrushField,
  vertical: boolean,
  sign: number,
  end: number,
): Edge | undefined {
  const { width: w, height: h, tone } = field;
  const extent = vertical ? h : w;
  if (end < 4 || end + 4 >= (vertical ? w : h)) return;
  function fraction(at: number, limit: number) {
    let count = 0;
    for (let i = 0; i < extent; i++)
      if (tone[vertical ? i * w + at : at * w + i] < limit) count++;
    return count / extent;
  }
  let last: number | undefined;
  for (let offset = -2; offset <= 3; offset++) {
    const at = end + sign * offset;
    if (
      fraction(at, 168) > 0.96 &&
      fraction(at - sign, 108) > 0.96 &&
      fraction(at - 2 * sign, 108) > 0.96
    )
      last = at;
  }
  if (last === undefined || fraction(last + sign, 196) > 0.21) return;
  const boundary = last;
  return {
    inside: (p) =>
      sign * ((vertical ? p % w : Math.floor(p / w)) - boundary) > 0,
    touches: ({ rect: r }) => {
      const start = vertical ? r.x : r.y;
      const length = vertical ? r.w : r.h;
      return (sign > 0 ? start : start + length - 1) === boundary + sign;
    },
  };
}

function missingEdge(field: BrushField, matte: Uint8Array) {
  const { width: w, height: h, tone, owned } = field;
  let left = w,
    right = 0,
    top = h,
    bottom = 0,
    missing = 0;
  for (let p = 0; p < owned.length; p++) {
    if (!owned[p]) continue;
    const x = p % w,
      y = Math.floor(p / w);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
    if (!matte[p] && tone[p] < 108) missing++;
  }
  if (missing < 480) return;
  const edges = [
    terminalRule(field, true, 1, left),
    terminalRule(field, true, -1, right),
    terminalRule(field, false, 1, top),
    terminalRule(field, false, -1, bottom),
  ].filter((edge) => edge !== undefined);
  if (edges.length === 1) return edges[0];
}

function missedBody(s: Face, { matte, distance }: Outline) {
  const { area, rect } = s.part;
  return (
    area >= 500 &&
    area < 0.4 * rect.w * rect.h &&
    s.thick >= 5 &&
    s.aspect < 3 &&
    s.positions.every((p) => !matte[p]) &&
    s.positions.some((p) => distance[p] <= 28)
  );
}

// Keep the established brush radius and stencil unchanged elsewhere. A
// second, narrow stencil covers the recovered ink, including its dry tips.
function joinedInk(
  grid: Grid,
  faces: Face[],
  split: Uint8Array,
  outline: Outline,
) {
  const bodies = faces.filter((s) => missedBody(s, outline));
  if (bodies.length !== 1) return;
  const core = new Uint8Array(split.length);
  for (const p of bodies[0].positions) core[p] = 1;
  const near = grid.distance(core);
  for (const s of faces) {
    if (
      s.part.area <= 420 &&
      s.thick >= 2.4 &&
      s.aspect >= 2.6 &&
      s.positions.some((p) => near[p] <= 12)
    )
      for (const p of s.positions) core[p] = 1;
  }
  for (let p = 0; p < core.length; p++) if (core[p]) split[p] = 0;
  const pen = grid.distance(split);
  if (core.some((v, i) => v && pen[i] <= 3)) return;
  return { ink: grid.distance(core), pen };
}

export function recoverRuleJoinedBrush(
  field: BrushField,
  grid: Grid,
  outline: Outline,
  measure: (s: Stroke) => Face | undefined,
) {
  const edge = missingEdge(field, outline.matte);
  if (!edge) return;
  // Cutting the rule only on a separate detection plane keeps its original
  // pixels out of the sampler and the final composite on either orientation.
  const split = field.tone.map((v, p) => Number(v < 144 && edge.inside(p)));
  const faces: Face[] = [];
  for (const part of grid.components(split, 72)) {
    if (!edge.touches(part)) continue;
    const face = measure(part);
    if (face && face.overlap >= 0.93 && face.dark >= 0.72) faces.push(face);
  }
  const patch = joinedInk(grid, faces, split, outline);
  if (!patch) return;
  const { ink, pen } = patch;
  for (let p = 0; p < ink.length; p++)
    if (ink[p] <= 4 && edge.inside(p) && pen[p] > 2.5)
      outline.matte[p] = outline.composite[p] = 1;
}
