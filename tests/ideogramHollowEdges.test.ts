import { expect, it } from "vitest";
import { restoreEdges } from "../src/main/inpainting/ideogramHollowEdges";
import {
  alignedBarrier,
  rayArc,
  extendRules,
} from "../src/main/inpainting/ideogramHollowCrossing";
import {
  sampleContour,
  rasterContour,
  contourArc,
  type Endpoint,
} from "../src/main/inpainting/dialogueContourTrace";
const width = 184,
  height = 184;
const at = (x: number, y: number) => Math.round(y) * width + Math.round(x);
function endpoint(x: number, y: number, dx: number, dy: number): Endpoint {
  const scale = Math.hypot(dx, dy);
  return {
    x,
    y,
    dx: dx / scale,
    dy: dy / scale,
    width: 2.25,
    noise: 0,
    shade: 10,
    length: 20,
  };
}
function canvas() {
  const total = width * height;
  const original = Buffer.alloc(4 * total, 255),
    stencil = new Uint8Array(total),
    mask = stencil.slice(),
    owner = stencil.slice().fill(1);
  const c = { width, height, original, stencil };
  const shade = (x: number, y: number, g: number) =>
    original.fill(g, 4 * at(x, y), 4 * at(x, y) + 3);
  const hide = (x: number, y: number) => {
    const i = at(x, y);
    mask[i] = stencil[i] = 1;
  };
  function exposed(t: Endpoint) {
    for (let d = 0; d <= 18; d++) {
      const u = t.x - (d * t.dx) / Math.abs(t.dy);
      const v = t.y - d * Math.sign(t.dy);
      for (let k = -2; k <= 2; k++) {
        const x = Math.round(u) + k;
        const cover = Math.min(
          1,
          Math.max(
            0,
            0.5 + (t.width * 0.52) / Math.abs(t.dy) - Math.abs(x - u),
          ),
        );
        if (cover) shade(x, v, Math.round(255 - 245 * cover));
      }
    }
  }
  function draft() {
    const out = Buffer.from(original);
    for (let k = 0; k < mask.length; k++)
      if (mask[k]) out.fill(255, 4 * k, 4 * k + 3);
    return out;
  }
  return { c, original, stencil, mask, owner, shade, hide, exposed, draft };
}
// Two converging foreground contours, measured only on the exposed side.
// The provisional restoration removed both borders and the tone between.
function sleeve() {
  const g = canvas();
  const p = endpoint(129.5, 57, -0.58, 1),
    q = endpoint(100.5, 142, 0.1, -1),
    pen = endpoint(106.5, 34, -0.06, 1);
  const edge = contourArc(p, q, Math.hypot(p.x - q.x, p.y - q.y));
  if (!edge) throw Error("Expected an open contour");
  const d = Math.hypot(pen.x - q.x, pen.y - q.y);
  const seam = sampleContour(pen, { ...q, dx: -0.49, dy: -1 }, d, d / 3);
  for (let v = 35; v < 142; v++)
    for (let u = 77; u < (v <= 57 ? 118 : 133); u++) g.hide(u, v);
  for (let y = 13; y <= 34; y++)
    for (let x = 110; x <= 124; x++) g.shade(x, y, 165 + 40 * ((y + x) % 2));
  for (const t of seam.points)
    for (let j = 2; j <= 8; j++)
      g.shade(t.x + j, t.y, 165 + 40 * ((Math.round(t.y) + j) % 2));
  for (const a of [edge, seam])
    rasterContour(g.c, a, (i, v) => {
      if (v < g.original[4 * i]) g.original.fill(v, 4 * i, 4 * i + 3);
    });
  for (const point of [p, q, pen]) g.exposed(point);
  return { ...g, p, q, pen, edge, seam };
}

// An interrupted pen separates white paper from a half-tone band. The
// original letters cover only some of the continuation, ruling out a
// simple copy of the original row.
function bank(sign: number, left = 67, right = 112) {
  const g = canvas();
  const map = (x: number, y: number) => at(x, 81 + y * sign);
  for (let y = -24; y <= 36; y++)
    for (let x = 21; x <= 139; x++) {
      const v = 81 + y * sign;
      if (y > 1) g.shade(x, v, 196);
      if (x > left && x < right && y >= -3 && y <= 3) g.hide(x, v);
      if ((y === 0 || y === 1) && (x <= left || x >= right || x % 3 !== 0))
        g.shade(x, v, 9);
    }
  return { ...g, map };
}

function wall() {
  const g = bank(1, 39, 116);
  const p = endpoint(39, 81, 1, 0),
    t = endpoint(69, 80, 0, -1);
  for (let x = 40; x <= 71; x++) {
    for (let y = -2; y <= 2; y++) g.mask[g.map(x, y)] = Number(x < 69);
    if (x >= 65) {
      g.shade(x, 81, 10);
      g.stencil[g.map(x, 0)] = 0;
    }
  }
  for (let y = 80; y < 103; y++) g.shade(69, y, 7);
  return { ...g, p, t };
}

it("recovers the two converging pens, uses only measured tones between them and preserves the exterior", () => {
  const { c, mask, owner, edge, seam, draft } = sleeve();
  const original = Buffer.from(c.original),
    result = draft(),
    before = Buffer.from(result);
  restoreEdges(c, result, mask, owner);
  for (const arc of [edge, seam]) {
    const dark = arc.points.filter((t) => result[4 * at(t.x, t.y)] < 88);
    expect(dark.length).toBeGreaterThan(0.94 * arc.points.length);
  }
  const tones = new Set(
    Array.from({ length: 17 }, (_, i) => result[4 * at(101, 85 + i)]),
  );
  expect(tones).toEqual(new Set([165, 205]));
  expect(result[4 * at(83, 60)]).toBeGreaterThan(247);
  for (let i = 0; i < mask.length; i++)
    if (mask[i]) result.copy(before, 4 * i, 4 * i, 4 * i + 4);
  expect(result.equals(before)).toBe(true);
  expect(c.original.equals(original)).toBe(true);
});

it("skips the second border if the visible patch does not contain a usable tone", () => {
  const g = sleeve();
  for (let y = 12; y < 34; y++)
    for (let x = 110; x <= 124; x++) g.shade(x, y, 255);
  const draft = g.draft();
  restoreEdges(g.c, draft, g.mask, g.owner);
  expect(draft[4 * at(101, 87)]).toBe(255);
  expect(
    g.seam.points.filter((t) => draft[4 * at(t.x, t.y)] < 90).length,
  ).toBeLessThan(6);
  expect(
    g.edge.points.filter((t) => draft[4 * at(t.x, t.y)] < 90).length,
  ).toBeGreaterThan(86);
});

it("does not bridge a gap through an unowned foreground patch", () => {
  const g = sleeve();
  for (let x = 106; x < 125; x++)
    for (let y = 56; y < 85; y++) {
      g.owner[at(x, y)] = g.mask[at(x, y)] = 0;
      g.shade(x, y, 255);
    }
  const draft = g.draft();
  restoreEdges(g.c, draft, g.mask, g.owner);
  for (const arc of [g.edge, g.seam])
    expect(
      arc.points.filter((t) => draft[4 * at(t.x, t.y)] < 90).length,
    ).toBeLessThan(6);
});

it.each([1, -1])(
  "restores an interrupted boundary with screen on side %i only",
  (sign) => {
    const g = bank(sign),
      draft = g.draft();
    const read = (x: number, y: number) => draft[4 * g.map(x, y)];
    restoreEdges(g.c, draft, g.mask, g.owner);
    for (let x = 68; x < 112; x++) {
      expect(read(x, -2)).toBeGreaterThan(244);
      expect(read(x, 0)).toBeLessThan(50);
      expect(read(x, 3)).toBe(196);
    }
  },
);

it("does not extend a stroke from a single tip without an independent continuation", () => {
  const g = bank(1, 42, 55),
    p = endpoint(42, 81, 1, 0);
  const read = () => rayArc(g.c, g.draft(), g.mask, p);
  expect(read()?.q).toMatchObject({ x: 55, y: 81 });
  for (let x = 55; x < 65; x++)
    for (let y = 80; y < 83; y++) g.shade(x, y, 255);
  expect(read()).toBeUndefined();
  expect(rayArc(g.c, g.draft(), g.mask, { ...p, dx: 0.51 })).toBeUndefined();
});

it("stops the repaired boundary at the exposed upright instead of crossing into adjacent text", () => {
  const g = wall();
  for (let y = 76; y <= 90; y++) g.mask[at(69, y)] = 0;
  const draft = g.draft();
  restoreEdges(g.c, draft, g.mask, g.owner);
  expect(draft[4 * at(60, 82)]).toBeLessThan(20);
  expect(draft[4 * at(69, 82)]).toBe(7);
  expect(draft[4 * at(80, 82)]).toBe(255);
});

it("connects a perpendicular print edge only at its existing ink shoulder", () => {
  const g = wall(),
    { c, p, t, mask } = g;
  const arc = (end = t) => alignedBarrier(c, mask, g.draft(), p, 1, end);
  expect(arc()?.q).toMatchObject({ x: 69, y: 81 });
  expect(arc({ ...t, dy: 1 })).toBeUndefined();
  expect(arc({ ...t, x: 99 })).toBeUndefined();
  g.stencil.fill(1);
  expect(arc()).toBeUndefined();
});

it("copies a long horizontal rule only between its banks and excludes colour or prior edits", () => {
  const g = canvas();
  for (let x = 31; x <= 132; x++) {
    for (const y of [71, 72]) g.shade(x, y, 18);
    if (x >= 61 && x <= 92) g.hide(x, 72);
  }
  g.owner[at(64, 72)] = g.mask[at(64, 72)] = 0;
  g.original[4 * at(91, 72) + 2] = 180;
  g.shade(77, 72, 255);
  const draft = g.draft();
  draft.fill(208, 4 * at(64, 72), 4 * at(64, 72) + 3);
  extendRules(g.c, draft, g.mask, g.owner);
  expect(draft[4 * at(65, 72)]).toBe(18);
  expect(draft[4 * at(64, 72)]).toBe(208);
  expect(draft[4 * at(77, 72)]).toBe(18);
  expect(draft[4 * at(91, 72)]).toBe(255);
});

it("requires both exposed ends to meet across a short break", () => {
  const g = canvas();
  for (let x = 43; x < 80; x++)
    if (x < 50 || x >= 72) g.shade(x, 31, 25);
    else g.hide(x, 31);
  const draft = g.draft();
  extendRules(g.c, draft, g.mask, g.owner);
  expect(draft[4 * at(62, 31)]).toBe(25);
  g.shade(47, 31, 255);
  g.shade(48, 31, 255);
  const missing = g.draft();
  extendRules(g.c, missing, g.mask, g.owner);
  expect(missing[4 * at(62, 31)]).toBe(255);
});
