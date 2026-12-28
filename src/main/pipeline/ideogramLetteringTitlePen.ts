import { measureWear, type WearSource } from "./ideogramLetteringWear";
import type { PNG } from "pngjs";
import { measureBrush } from "./ideogramLetteringBrush";
import { composeHangul, type Letter } from "./ideogramLetteringHangul";
import type { Brush } from "./ideogramLetteringPen";
import { writeChecked, penWorkspace } from "./ideogramLetteringPenCheck";
import { letteringEnclosures } from "./ideogramLetteringFlourish";
import { bounds } from "./ideogramLetteringPixels";
import type { LetteringLayout } from "./ideogramLetteringPlacement";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import { inkCoverage, type layoutLettering } from "./ideogramLetteringLayout";

type Projection = NonNullable<ReturnType<typeof layoutLettering>>;

// Flatten the sides of round counters while retaining the pen's entire
// closed curve. Only a ring occupying its own row can grow sideways.
function roundSide(t: number, c: number, r: number, extend = 1) {
  return (
    c + r * Math.sign(t - c) * Math.pow(Math.abs((t - c) / r), 0.495) * extend
  );
}
function twoRows(letter: Letter) {
  return letter.components === 2 && letter.strokes.some((s) => s.xy[1] > 88);
}
function blockWeight(letter: Letter, pressure: number) {
  const spaced = twoRows(letter);
  for (const stroke of letter.strokes) {
    const { xy } = stroke;
    const xs = xy.filter((_, i) => !(i % 2)),
      ys = xy.filter((_, i) => i % 2);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2,
      y = (Math.min(...ys) + Math.max(...ys)) / 2;
    const w = Math.max(...xs) - Math.min(...xs),
      h = Math.max(...ys) - Math.min(...ys);
    if (stroke.round)
      stroke.xy = xy.map((v, i) =>
        i % 2
          ? roundSide(v, y, h / 2)
          : roundSide(v, x, w / 2, w > 50 ? 1.37 : 1),
      );
    else if (spaced && Math.max(...ys) < 60)
      stroke.xy = xy.map((v, i) => (i % 2 ? v * 0.89 : 50 + (v - 50) * 1.37));
    else if (!w && y > 74 && y < 92) stroke.xy[1] -= 5;
    else if (x > 60 && w > 0 && w < 22 && !h) stroke.xy[0] += 3;
    stroke.thickness *= pressure;
  }
}

function style(
  src: PNG,
  p: LetteringPalette,
  layout: LetteringLayout,
  fill: number,
) {
  if (!layout.title || !layout.brush?.auto || fill < 0.33) return;
  const { hx, vy, width, rough, steep, spread, taper } = measureBrush(src, p);
  if (
    Math.min(hx.concentration, vy.concentration) < 0.42 ||
    Math.max(Math.abs(hx.angle), Math.abs(vy.angle)) > 4 ||
    width < 14 ||
    spread < 0.2 ||
    steep < 0.08 ||
    rough > 0.08
  )
    return;
  const brush: Brush = {
    thickness: width,
    tilt: hx.angle * 0.008,
    lean: vy.angle * 0.008,
    rough: Math.min(0.02, rough),
    taper: Math.min(0.03, taper),
    sharp: Math.min(0.19, steep * 1.7),
    flare: Math.min(1.15, spread * 4),
    bend: 0.02,
    round: 0.4,
    dry: 0,
  };
  return brush;
}

function titleBox(
  src: PNG,
  layout: LetteringLayout,
  plan: Projection,
  fill: number,
) {
  if (plan.coverage > fill * 0.7) return;

  const { area, frame } = plan;
  const width = Math.round(area.w * 1.055),
    height = Math.round(area.h * 1.1);
  const text = layout.text.replaceAll(" ", "");
  const unit =
    width / (text.length + (layout.text.length - text.length) * 0.27);
  if (
    Math.abs(area.x + area.w / 2 - src.width / 2) > frame.w * 0.05 ||
    Math.abs(area.y + area.h / 2 - src.height / 2) > frame.h * 0.06 ||
    width > frame.w * 0.95 ||
    height > frame.h * 0.9 ||
    unit < 110 ||
    height < unit ||
    height > unit * 2
  )
    return;
  return { width, height, unit, text };
}

// Work on an independent mask. No component or counter may be lost and
// a tight crop or an ambiguous fit leaves the original guide in place.
export function setTitleWeight(
  src: PNG,
  p: LetteringPalette,
  layout: LetteringLayout,
  plan: Projection,
  fill: number,
) {
  const size = titleBox(src, layout, plan, fill);
  if (!size) return;
  const { width, height, unit, text } = size;
  const { frame } = plan;
  const brush = style(src, p, layout, fill);
  if (!brush) return;
  const { width: w, height: h } = src,
    mask = new Uint8Array(w * h),
    scratch = penWorkspace(mask.length);
  const letters = composeHangul(text, 16);
  let x = (w - width) * 0.5,
    k = 0,
    holes = 0,
    parts = 0;
  for (const ch of layout.text) {
    if (ch === " ") {
      x += unit * 0.27;
      continue;
    }
    const box = {
      x: x + unit * 0.5,
      y: Math.ceil((h - height) * 0.5) + height * 0.5,
      w: unit * 0.92,
      h: height,
    };
    const letter = letters[k++];
    blockWeight(letter, Math.min(1.52, (brush.thickness * 14) / unit));
    if (!writeChecked({ w, h, mask }, box, letter, brush, k, scratch)) return;
    holes += letter.holes;
    parts += letter.components;
    x += unit;
  }
  const next = bounds(mask, w, h),
    coverage = inkCoverage(mask);
  if (
    !coverage ||
    Math.abs(coverage - fill) > fill * 0.25 ||
    Math.min(
      next.x - frame.x,
      next.y - frame.y,
      frame.x + frame.w - next.x - next.w,
      frame.y + frame.h - next.y - next.h,
    ) < 8
  )
    return;
  const count = (ink: boolean) =>
    letteringEnclosures(mask, scratch.marked, w, scratch.queue, ink).count;
  if (count(true) !== parts || count(false) !== holes) return;
  plan.placed = mask;
  plan.area = next;
  plan.coverage = coverage;
  return true;
}

// Only a validated change of the automatic mask can expand the existing soft rim.
export function prepareWear(
  source: PNG,
  palette: LetteringPalette,
  layout: LetteringLayout,
  projection: Projection,
  paint: WearSource,
  unit: number,
) {
  const { effects } = paint;
  const wear = measureWear(source, palette, layout, paint);
  if (
    wear?.scratches.length &&
    setTitleWeight(source, palette, layout, projection, wear.shades[0].fill)
  )
    effects.blur = Math.max(
      effects.blur,
      Math.min(palette.inks[0].width * unit, effects.blur * 1.4),
    );
  return wear;
}
