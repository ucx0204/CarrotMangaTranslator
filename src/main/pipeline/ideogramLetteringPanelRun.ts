import type { PNG } from "pngjs";
import type { InkFrame } from "./ideogramLetteringEdges";
import type { PenBox } from "./ideogramLetteringPen";
import type { LetteringPalette } from "./ideogramLetteringPalette";
import { crowding } from "./ideogramLetteringBrushSpacing";
import {
  clearPanelBoxes,
  descendingPanelInk,
  outlinedTail,
} from "./ideogramLetteringPanel";

type Scale = { x: number; y: number };
type Band = { x: number; y: number; w: number };
type Evidence = NonNullable<ReturnType<typeof descendingPanelInk>>;

function toFrame(box: PenBox, scale: Scale): PenBox {
  return {
    x: box.x * scale.x,
    y: box.y * scale.y,
    w: box.w * scale.x,
    h: box.h * scale.y,
  };
}

function splitBand(
  b: Band,
  cap: number,
  count: number,
  slope: number,
  stroke: number,
  bottom: number,
) {
  const step = b.w / count;
  const width = step - (count === 1 ? 0 : stroke * 0.6);
  const h = Math.min(cap, 1.45 * width);
  return Array.from({ length: count }, (_, i) => {
    const offset = step * (i + 0.5 - count / 2);
    const y = Math.max(
      stroke + h / 2,
      Math.min(b.y + slope * offset, bottom - h / 2),
    );
    return { x: b.x + offset, y, w: width, h };
  });
}

function syllables(
  p: LetteringPalette,
  ink: Evidence,
  n: number,
  angle: number,
) {
  const {
    frame: f,
    inks: [{ width: s }],
  } = p;
  const { lead, center, top } = ink;
  const left = lead.x - f.x,
    mid = center.x - f.x,
    space = mid - left;
  const first =
    n === 2
      ? lead.w - 2 * s
      : Math.min(
          lead.w + 3 * s,
          2 * (space - center.w / 2 - s),
          2 * (left - s),
        );
  // Pull the lower edge in by the measured outline clearance before
  // dividing the middle group. Its low right corner can border a face.
  const edge = mid + center.w / 2 - 2 * s;
  const second = Math.min(center.w - s, edge - left - first / 2 - s / 2);
  const rise = Math.tan(angle),
    cap = top - (n === 2 ? s : 2 * s);
  const start = splitBand(
    { x: left, y: top - cap / 2, w: first },
    cap,
    n === 2 ? 1 : 2,
    rise,
    s,
    top,
  );
  const rest = splitBand(
    { x: edge - second / 2, y: center.y - f.y, w: second },
    top - 2 * s,
    n === 5 ? 2 : 1,
    rise,
    s,
    f.h - s,
  );
  return start.concat(rest);
}

function ending(
  source: PNG,
  p: LetteringPalette,
  scale: Scale,
  ink: Evidence,
  mark: boolean,
) {
  const { end, lower } = ink,
    stroke = p.inks[0].width,
    f = p.frame;
  const slot = toFrame(
    {
      x: end.x - f.x + stroke,
      y: end.y - f.y,
      w: end.w + stroke,
      h: (end.h * 2) / 3,
    },
    scale,
  );
  const tail = outlinedTail(source, p, scale, slot, lower);
  if (!tail) return;
  if (mark) {
    tail.x -= stroke * scale.x;
    tail.w = 2 * stroke * scale.x;
  }
  return tail;
}

function clearMargins(boxes: PenBox[], source: PNG, margin: number) {
  return boxes.every(
    ({ x, y, w, h }, i) =>
      Math.min(w, h) >= 24 &&
      x - w / 2 >= margin / 2 &&
      y - h / 2 >= margin / 2 &&
      x + w / 2 <= source.width - margin / 2 &&
      y + h / 2 <= source.height - margin / 2 &&
      (!i || x - w / 2 > boxes[i - 1].x + boxes[i - 1].w / 2),
  );
}

// Only displace a busier placement when the outlines and both panel
// rules support the same descending rhythm. Leave an unused mark empty.
export function panelRun(
  source: PNG,
  p: LetteringPalette,
  scale: Scale,
  prior: PenBox[],
  guards: InkFrame[],
  angle: number,
  count: number,
) {
  const n = prior.length;
  if (![2, 4, 5].includes(n) || angle <= 0 || angle > 0.32) return;
  if (
    Math.round(p.frame.w * scale.x) !== source.width ||
    Math.round(p.frame.h * scale.y) !== source.height
  )
    return;
  const ink = descendingPanelInk(source, p);
  if (!ink) return;
  const tail = ending(source, p, scale, ink, n > count);
  if (!tail) return;
  const boxes = syllables(p, ink, n, angle).map((b) => toFrame(b, scale));
  if (n > 2) boxes.push(tail);
  const pad = p.inks[0].width * Math.max(scale.x, scale.y);
  if (
    !clearMargins(boxes, source, pad) ||
    !clearPanelBoxes(source, boxes, guards, pad)
  )
    return;
  const cost = (set: PenBox[]) =>
    set.reduce((sum, b) => sum + crowding(source, p, scale, b), 0);
  if (cost(boxes) < cost(prior)) return boxes;
}
