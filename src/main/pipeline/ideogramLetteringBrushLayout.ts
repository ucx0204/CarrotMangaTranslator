import { screenedBrush } from "./ideogramLetteringScreen";
import { panelRun } from "./ideogramLetteringPanelRun";
import { preservePanelTail } from "./ideogramLetteringPanel";
import { descendingMarks } from "./ideogramLetteringMarks";
import { dryInkProfile } from "./ideogramLetteringDryInkRun";
import { inspectEngraving, contourLength } from "./ideogramLetteringRelief";
import {
  outlinedSound,
  uprightSound,
  hollowSound,
  compactStrokes,
} from "./ideogramLetteringBrushSpacing";
import type { PNG } from "pngjs";
import { fraction, difference, type InkSample } from "./ideogramLetteringEdges";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import type {
  LetteringLayout,
  placeLettering,
} from "./ideogramLetteringPlacement";
import { composeHangul, type Letter } from "./ideogramLetteringHangul";
import { measureBrush } from "./ideogramLetteringBrush";
import { writeChecked, penWorkspace } from "./ideogramLetteringPenCheck";
import { type Brush, type PenBox } from "./ideogramLetteringPen";

type Plan = NonNullable<ReturnType<typeof placeLettering>>;
type Placement = Plan["cells"][number];
const bound = (x: number, l: number, h: number) => Math.max(l, Math.min(x, h));
const radians = Math.PI / 180;
export function brushStyle(
  p: LetteringPalette,
  source: PNG,
  outlined?: InkSample[],
) {
  const {
    hx,
    vy,
    width,
    taper,
    spread,
    paired,
    steep,
    rough: grain,
  } = measureBrush(source, p, outlined);
  const dark = p.inks[0].hue === -2;
  const strength = fraction((hx.concentration - 0.17) * 3.1);
  const upright = fraction((vy.concentration - 0.18) * 3.4);
  const base = bound(hx.angle, -33, 29) * strength;
  const lean = bound(vy.angle, -28, 34) * upright;
  const rough = fraction((grain - 0.04) * 5.1);
  if (
    Math.max(Math.abs(base), Math.abs(lean)) < 4.5 &&
    rough < 0.22 &&
    steep < 0.33
  )
    return;
  const speed = dark ? fraction((steep + paired * 1.23 - 0.09) * 2.1) : 0;
  const rise = dark ? Math.min(base, -5 - 13 * speed) : base;
  const tilt = Math.tan(radians * rise * 0.92);
  const dry = dark
    ? fraction(paired * 1.55 + taper * 3.1 - 0.19 + speed * 0.47)
    : 0;
  const tip = dark
    ? fraction((spread - 0.1) * 2.5 + dry * 0.52 + 0.18)
    : fraction(rough * 0.37 + taper + 0.13);
  const round = dark ? 0.24 : 1 - rough * 0.7;
  return {
    edges: { hx, vy, rough: grain, spread },
    tilt,
    lean: Math.min(-Math.tan(radians * lean * 0.76), 0.15 - 0.355 * speed),
    thickness: width,
    paired,
    taper: tip,
    bend: dark ? 0.91 : 0.7,
    rough,
    dry,
    round,
    sharp: dark ? speed : 0.17,
  };
}
function distribute(
  cell: Placement,
  units: number[],
  scale: { x: number; y: number },
  w: number,
  h: number,
  vertical: boolean,
) {
  const count = units.length;
  const total = units.reduce((a, b) => a + b);
  let sum = 0;
  return units.map((unit) => {
    const t = (sum + unit * 0.5) / total - 0.5;
    const dx = vertical ? 0 : cell.width * t,
      dy = vertical ? cell.height * t : 0;
    const x = cell.x + dx * cell.c - dy * cell.s;
    const y = cell.y + dy * cell.c + dx * cell.s;
    sum += unit;
    let width = vertical ? cell.width : (cell.width * unit) / total;
    let height = vertical ? (cell.height * unit) / total : cell.height;
    if (count > 1) {
      if (vertical) height *= 0.907;
      else width *= 0.907;
    }
    if (unit < 0.5) {
      height *= 0.79;
      width *= 0.79;
    }
    return {
      x: w / 2 + x * scale.x,
      y: h / 2 + y * scale.y,
      w: width * scale.x,
      h: height * scale.y,
    };
  });
}
function slots(
  letters: ReturnType<typeof composeHangul>,
  plan: Plan,
  layout: LetteringLayout,
  w: number,
  h: number,
  scale: { x: number; y: number },
) {
  const { cells } = plan,
    vert = layout.vertical;
  const sum = cells.reduce((n, c) => n + (vert ? c.box.h : c.box.w), 0);
  const places: PenBox[] = [];
  let consumed = 0;
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    consumed += vert ? cell.box.h : cell.box.w;
    const end = Math.round((consumed / sum) * letters.length);
    const units = letters.slice(places.length, end).map((l) => l.unit);
    if (!units.length) return;
    places.push(...distribute(cell, units, scale, w, h, vert));
  }
  return places;
}
function adaptStyle(
  source: PNG,
  p: LetteringPalette,
  style: NonNullable<ReturnType<typeof brushStyle>>,
  scratch: ReturnType<typeof penWorkspace>,
) {
  const engraving = inspectEngraving(source, p, scratch);
  if (engraving?.kind === "hollow") {
    engraving.dry = dryInkProfile(source, p, style.edges);
    Object.assign(style, {
      tilt: 0.03,
      lean: -0.16,
      sharp: 0.07,
      taper: 0.36,
      round: 0.9,
      dry: 0,
      bend: 0.85,
    });
  }
  if (engraving?.kind === "hatch")
    Object.assign(style, {
      tilt: -0.31,
      lean: 0.16,
      sharp: 0.07,
      taper: 0.18,
      round: 0.54,
      dry: 0,
      bend: 0.67,
    });

  return engraving;
}
// For an unclaimed direction, allow a strong vertical column or a row
// of outlined rings to drive the advance. Otherwise preserve the layout.
function locate(
  source: PNG,
  p: LetteringPalette,
  layout: LetteringLayout,
  plan: Plan,
  scale: { x: number; y: number },
  initial: Letter[],
  engraving: ReturnType<typeof inspectEngraving>,
  outlined: InkSample[],
):
  | {
      boxes: PenBox[];
      vertical: boolean;
      outlined?: boolean;
      markLean?: number;
      panel?: boolean;
    }
  | undefined {
  const { width: w, height: h } = source;
  const count = initial.filter((l) => !l.punctuation).length;
  if (layout.balloon) {
    if (engraving) return;
    const run = slots(initial, plan, layout, w, h, scale);
    return descendingMarks(
      source,
      p,
      outlined,
      scale,
      run,
      layout.balloon,
      count,
    );
  }
  if (
    engraving?.kind === "hollow" &&
    !layout.vertical &&
    count === initial.length &&
    count > 1
  ) {
    return { boxes: hollowSound(p, count, scale, w, h), vertical: false };
  }
  if (!engraving && Math.abs(plan.angle) > 0.32) {
    const boxes = outlinedSound(
      source,
      p,
      outlined,
      plan.angle,
      count,
      initial,
      scale,
    );
    if (boxes) return { boxes, vertical: false, outlined: true };
  }
  const engraved = !!engraving;
  return regularRun(source, p, layout, plan, scale, initial, count, engraved);
}
function regularRun(
  source: PNG,
  p: LetteringPalette,
  layout: LetteringLayout,
  plan: Plan,
  scale: { x: number; y: number },
  initial: Letter[],
  count: number,
  engraved: boolean,
) {
  const { width: w, height: h } = source;
  if (layout.brush?.auto) {
    const upright = uprightSound(p, count, initial.length - count, scale, w, h);
    if (upright) return { boxes: upright, vertical: true };
  }
  const boxes = slots(initial, plan, layout, w, h, scale);
  if (!boxes) return;
  const prior =
    !layout.vertical && plan.cells.length === count
      ? compactStrokes(boxes, source, p, scale)
      : undefined;
  const guards = layout.brush?.panelGuards;
  if (!engraved && guards) {
    if (prior) preservePanelTail(source, p, scale, prior, boxes, guards);
    else {
      const run = panelRun(source, p, scale, boxes, guards, plan.angle, count);
      if (run) return { boxes: run, vertical: false, panel: true };
    }
  }
  return { boxes, vertical: layout.vertical };
}

export function gesture(
  style: Brush,
  letter: Letter,
  i: number,
  markLean?: number,
) {
  // A descending branch of ㅅ must stay below the joint. Keep a straight
  // medial ㅣ distinct from an angled exclamation mark.
  const dense = letter.components >= 3;
  const { split, thin } = letter;
  const tilt = bound(
    style.tilt + Math.sin(i * 4 + 0.2) * 0.08,
    split ? -0.258 : dense ? -0.354 : -0.418,
    split ? 0.235 : 0.385,
  );
  const lean = bound(
    style.lean + Math.sin(i * 2 + 1) * 0.07,
    thin ? -0.072 : dense ? -0.24 : -0.3,
    0.31,
  );
  const taper = thin
    ? 0.29 * style.taper
    : split
      ? 0.82 * style.taper
      : style.taper;

  return {
    ...style,
    tilt,
    lean: letter.punctuation ? (markLean ?? lean) : lean,
    taper,
  };
}
// A fast diagonal reference can retain its slant even on a crowded syllable.
// Keep explicit directions and engraved or colored lettering on their own paths.
function sweepReference(
  layout: LetteringLayout,
  column: boolean,
  dark: boolean,
  engraving: ReturnType<typeof inspectEngraving>,
  style: Brush,
) {
  if (
    layout.title &&
    !layout.vertical &&
    layout.brush?.auto &&
    column &&
    dark &&
    !engraving &&
    style.sharp >= 0.7 &&
    style.tilt < -0.33 &&
    style.lean < -0.22
  )
    return style;
}
export function brushLettering(
  source: PNG,
  p: LetteringPalette,
  layout: LetteringLayout,
  plan: Plan,
  scale: { x: number; y: number },
  placed: Uint8Array,
) {
  const requested = layout.brush?.ink;
  if (requested !== undefined && difference(requested, p.inks[0].color) > 16)
    return;
  if (!/^[가-힣]{1,8}[!！]{0,3}$/u.test(layout.text) || p.inks.length !== 1)
    return;
  const { width: w, height: h } = source;
  const outlined: InkSample[] = [];
  const style = brushStyle(p, source, layout.vertical ? undefined : outlined);
  if (!style) return;

  const scratch = penWorkspace(w * h);
  const engraving = adaptStyle(source, p, style, scratch);
  const initial = composeHangul(layout.text, 12);
  const run = locate(
    source,
    p,
    layout,
    plan,
    scale,
    initial,
    engraving,
    outlined,
  );
  if (!run) return;
  const { boxes, vertical } = run;
  const thickness = style.thickness * Math.min(scale.x, scale.y);
  const darker = p.inks[0].hue === -2;
  const raster = { mask: placed, w, h };
  const weights = initial.map((l, i) => {
    const box = boxes[i];
    const short = Math.min(box.w / l.unit, box.h);
    const factor = (thickness * 100) / short;
    const simple = l.strokes.length <= 3;
    const t = engraving
      ? 16
      : bound(factor * 1.47, darker ? 10.4 : 12.2, darker ? 14.8 : 15) +
        (simple ? 2.1 : 0);
    return run.outlined ? (simple ? t : t * 0.94) : t;
  });
  const glyphs = composeHangul(
    layout.text,
    weights,
    run.outlined,
    run.panel && boxes.length === 2,
  );
  const context = { vertical, engraving, angle: plan.angle, style, boxes };
  const screen = screenedBrush(source, p, layout, scratch, context);
  const reference = sweepReference(layout, vertical, darker, engraving, style);
  for (let i = 0; i < boxes.length; i++) {
    if (
      !writeChecked(
        raster,
        boxes[i],
        glyphs[i],
        gesture(style, glyphs[i], i, run.markLean),
        i + 1,
        scratch,
        reference,
      )
    ) {
      placed.fill(0);
      return;
    }
  }
  const hue = p.inks[0].hue;
  return finishBrush(raster, glyphs, vertical, engraving, hue, style, screen);
}

// Never peel intentional hollow or hatched black lettering. On colored
// lettering, keep parallel lines when they recur on the source.
function finishBrush(
  { mask: placed, w }: Parameters<typeof writeChecked>[0],
  glyphs: Letter[],
  vertical: boolean,
  engraving: ReturnType<typeof inspectEngraving>,
  hue: number,
  { paired }: { paired: number },
  screen: ReturnType<typeof screenedBrush>,
) {
  if (engraving) engraving.contour = contourLength(placed, w);
  const outline =
    hue < -1 || engraving || (hue >= 0 && paired > 0.14)
      ? undefined
      : {
          contour: contourLength(placed, w),
          components: glyphs.reduce((sum, g) => sum + g.components, 0),
          holes: glyphs.reduce((sum, g) => sum + g.holes, 0),
        };
  return { vertical, engraving, outline, screen };
}
