import type { PixelRect } from "./maskGeometry";
import { visitMaskComponents } from "./rasterMasks";
import type { PrintField } from "./workflowPrintDetail";

type Reading = {
  f: PrintField;
  gray: Uint8Array;
  ink: Uint8Array;
  data: Uint8Array;
  exclamation: boolean;
};

// Furigana has neighbouring print in the same narrow column.
function neighbouringInk({ f, ink, gray }: Reading, box: PixelRect) {
  const {
    em,
    bounds: { w, h },
  } = f;
  const margin = Math.ceil(em * 0.75);
  const end = Math.min(h, box.y + box.h + margin);
  let nearby = 0;
  for (let v = Math.max(0, box.y - margin); v < end; v++) {
    if (v >= box.y && v < box.y + box.h) continue;
    const start = v * w + box.x;
    for (let i = start; i < start + box.w; i++)
      if (ink[i] && f.mark[i] && gray[i] < 155) nearby++;
  }
  return nearby >= 3;
}

// A final exclamation can have its dot joined by faint antialiasing.
function aligned(r: Reading, box: PixelRect, missing: number[]) {
  const {
    em,
    word,
    bounds: { w, x, y },
  } = r.f;
  if (box.h <= em * 0.65) return neighbouringInk(r, box);
  return (
    r.exclamation &&
    box.h >= 1.8 * box.w &&
    box.x + x - word.x <= em &&
    word.y + word.h - y - box.y - box.h <= em * 0.65 &&
    missing.every((i) => Math.floor(i / w) - box.y >= box.h * 0.6)
  );
}

function singleTip(missing: number[], box: PixelRect, width: number) {
  const bits = new Uint8Array(box.w * box.h);
  for (const i of missing)
    bits[(Math.floor(i / width) - box.y) * box.w + (i % width) - box.x] = 1;
  let compact = false;
  visitMaskComponents(bits, box.w, box.h, missing.length, (_runs, _area, r) => {
    compact = Math.max(r.w, r.h) <= 5;
  });
  return compact;
}

// Evaluate the original component with the faint tip left after padding.
// Never let a nearby unmarked or unowned dot join the edit.
function fragment(r: Reading, runs: readonly number[], area: number) {
  const { f, ink, gray, data } = r;
  const missing: number[] = [];
  let marked = 0,
    registered = 0,
    hits = 0,
    dark = 0;
  for (let j = 0; j < runs.length; j += 2) {
    for (let i = runs[j]; i < runs[j + 1]; i++) {
      if (!f.allowed(i)) return;
      marked += f.mark[i];
      if (data[i]) {
        registered += Number(ink[i] && f.mark[i]);
        continue;
      }
      missing.push(i);
      if (missing.length > 10) return;
      hits += f.mark[i];
      dark += Number(gray[i] < 155);
    }
  }
  if (
    hits &&
    dark >= 2 &&
    registered >= 3 &&
    marked >= 0.35 * area &&
    missing.length <= 0.35 * area
  )
    return missing;
}

export function finishBrushFragments(
  f: PrintField,
  gray: Uint8Array,
  ink: Uint8Array,
  data: Uint8Array,
  exclamation: boolean,
) {
  const { em, bounds, word } = f;
  if (
    em > 24 ||
    gray.length > 112_000 ||
    !f.mark.some((v, i) => v && !data[i] && gray[i] < 245)
  )
    return;
  const reading = { f, gray, ink, data, exclamation };
  const pending: number[] = [];
  visitMaskComponents(
    gray.map((v) => Number(v < 245)),
    bounds.w,
    bounds.h,
    12,
    (runs, area, box) => {
      if (box.w > em * 0.55 || box.h > em * 1.1) return;
      const x = box.x + bounds.x - word.x,
        y = box.y + bounds.y - word.y;
      if (x <= 0 || y <= 0 || x + box.w >= word.w || y + box.h >= word.h)
        return;
      const missing = fragment(reading, runs, area);
      if (
        missing &&
        aligned(reading, box, missing) &&
        singleTip(missing, box, bounds.w)
      )
        pending.push(...missing);
    },
  );
  for (const i of pending) ink[i] = data[i] = 1;
}
