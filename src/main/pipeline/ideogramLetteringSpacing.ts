import { easeTitleWeight } from "./ideogramLetteringWeight";
import {
  compactOpening,
  profile,
  vowelOpening,
  type Channel,
  type Counter,
  type Profile,
} from "./ideogramLetteringVowel";
import { describeLetteringText } from "../../shared/letteringTextStructure";
import type { InkFrame } from "./ideogramLetteringEdges";
import type { LetteringLayout } from "./ideogramLetteringPlacement";
import { visitLetteringCounters } from "./ideogramLetteringStroke";

type Target = { x: number; y: number; kind: "double" | "vowel" | "compact" };
// The expected syllable only selects a search window. Both the guide and
// the reply must supply their own closed counter and intact outer strokes.
function unitWidth(text: string, area: InkFrame, count: number) {
  const spaces = text.split(" ").length - 1;
  return area.w / (count + 0.4 * spaces + (/[,.!?]$/.test(text) ? 0.25 : 0));
}
function openingKind(
  initial: string,
  vowel: string,
  final: string | null,
  heavy: boolean,
): Target["kind"] | undefined {
  if (initial === "ㄸ" && "ㅏㅐㅑㅒㅓㅔㅕㅖㅣ".includes(vowel)) return "double";
  if (initial === "ㅇ" && vowel === "ㅖ") return "vowel";
  if (heavy && initial === "ㅇ" && vowel === "ㅕ" && final) return "compact";
}
function probes(text: string, area: InkFrame, heavy: boolean) {
  if (!/^[가-힣]+(?: [가-힣]+)*[,.!?]?$/u.test(text)) return;
  const { hangul } = describeLetteringText(text);
  const unit = unitWidth(text, area, hangul.length);
  if (unit < 48 || area.h < 52) return;
  let index = 0,
    at = 0;
  const targets: Target[] = [];
  for (const char of text) {
    if (char === " ") {
      at += 0.4;
      continue;
    }
    const syllable = hangul[index++];
    if (!syllable) break;
    const { initial, vowel, final } = syllable;
    const x = area.x + (at + 0.28) * unit,
      y = area.y + area.h * (final ? 0.25 : 0.45);
    at++;
    const kind = openingKind(initial, vowel, final, heavy);
    if (kind) targets.push({ x, y, kind });
  }
  return { unit, targets };
}
function patch(
  mask: Uint8Array,
  width: number,
  target: Target,
  unit: number,
  area: InkFrame,
) {
  const x = Math.max(0, Math.floor(target.x - unit * 0.45)),
    y = Math.max(0, area.y - 3);
  const w = Math.min(width - x, Math.ceil(target.x + unit * 0.67) - x) + 2;
  const h = Math.min(mask.length / width - y, area.h + 6) + 2;
  const pixels = new Uint8Array(w * h);
  for (let j = 1; j < h - 1; j++) {
    const start = (y + j - 1) * width + x;
    pixels.set(mask.subarray(start, start + w - 2), j * w + 1);
  }
  const queue = new Uint32Array(pixels.length),
    marks = new Uint8Array(pixels.length);
  function bodies(ink: boolean, visit: (q: Uint32Array, n: number) => void) {
    for (let i = 0; i < marks.length; i++)
      marks[i] = Number(pixels[i] >= 128 !== ink);
    visitLetteringCounters(marks, w, visit, queue);
  }
  function count(ink: boolean) {
    let n = 0;
    bodies(ink, () => n++);
    return n;
  }
  function write() {
    for (let j = 1; j < h - 1; j++)
      mask.set(
        pixels.subarray(j * w + 1, (j + 1) * w - 1),
        (y + j - 1) * width + x,
      );
  }
  return { w, x: x - 1, y: y - 1, pixels, bodies, count, write };
}
type Patch = ReturnType<typeof patch>;
function counters(p: Patch) {
  const out: Counter[] = [];
  p.bodies(false, (q, n) => {
    if (n < 12) return;
    let l = p.w,
      t = p.pixels.length,
      r = 0,
      b = 0;
    for (let i = 0; i < n; i++) {
      const x = q[i] % p.w,
        y = Math.floor(q[i] / p.w);
      l = Math.min(l, x);
      t = Math.min(t, y);
      r = Math.max(r, x + 1);
      b = Math.max(b, y + 1);
    }
    const w = r - l,
      h = b - t;
    out.push({
      l,
      r,
      t,
      b,
      x: (l + r) * 0.5,
      y: (t + b) * 0.5,
      w,
      h,
      fill: n / (w * h),
    });
  });
  return out.sort((a, b) => a.l - b.l);
}
// Some heavy faces share both bars of ㄸ. Confirm an open mouth on
// the right, two similar stems, and full bars above and below the hole.
function rails(
  d: Profile,
  c: Counter,
  l: number,
  r: number,
  right: number,
  top: number,
  bottom: number,
) {
  const width = right - l;
  for (let j = top + 2; j < bottom - 2; j++) {
    if (
      !d.ink(c.l - 3, j) ||
      !d.ink(c.r + 2, j) ||
      Math.abs(l - d.l(c.l - 3, j)) > width * 0.05
    )
      return false;
    if (j < c.t - 1 || j > c.b) {
      if (
        !d.ink(c.x, j) ||
        Math.abs(d.r(c.x, j) - right) > width * 0.095 ||
        Math.abs(d.l(c.x, j) - l) > width * 0.055
      )
        return false;
    } else if (
      Math.abs(j + 0.5 - c.y) < c.h * 0.27 &&
      Math.abs(d.r(c.r + 2, j) - r) > width * 0.05
    )
      return false;
  }
  return true;
}
function doubleOpening(
  d: Profile,
  c: Counter,
  unit: number,
): Channel | undefined {
  const l = d.l(c.l - 1, c.y),
    r = d.r(c.r, c.y);
  const top = d.t(c.x, c.t - 1),
    bottom = d.b(c.x, c.b);
  const a = d.r(c.x, c.t - c.h * 0.5),
    b = d.r(c.x, c.b + c.h * 0.5);
  const right = Math.max(a, b),
    width = right - l,
    height = bottom - top;
  if (
    width < unit * 0.44 ||
    width > unit * 0.8 ||
    height < 24 ||
    c.w < 4 ||
    c.w > width * 0.27 ||
    c.h < 5 ||
    c.h > height * 0.45 ||
    c.fill < 0.72
  )
    return;
  if (!balanced(c, l, r, right, a - b, top, bottom)) return;
  if (!rails(d, c, l, r, right, top, bottom)) return;
  const gap = width * 0.095;
  const start = Math.max(
    c.r - gap * 0.5,
    c.l + Math.min(c.w * 0.72, width * 0.12),
  );
  if (r - start - gap < width * 0.2) return;
  return { top: top - 2, bottom: bottom + 2, width: gap, left: () => start };
}
function balanced(
  c: Counter,
  l: number,
  r: number,
  right: number,
  difference: number,
  top: number,
  bottom: number,
) {
  const width = right - l,
    height = bottom - top;
  return (
    Math.min(c.l - l, r - c.r) >= Math.max(5, width * 0.24) &&
    Math.abs(r - c.r - (c.l - l)) <= width * 0.18 &&
    right - r >= width * 0.06 &&
    right - r <= width * 0.25 &&
    Math.abs(difference) <= width * 0.1 &&
    Math.min(c.t - top, bottom - c.b) >= height * 0.24 &&
    Math.abs((top + bottom) / 2 - c.y) <= height * 0.08
  );
}

function opening(p: Patch, t: Target, u: number, height: number) {
  const holes = counters(p);
  const matches = holes.filter(
    (c) =>
      Math.abs(c.x + p.x - t.x) < u * 0.155 &&
      Math.abs(c.y + p.y - t.y) < height * 0.13,
  );
  if (matches.length !== 1) return;
  const c = matches[0],
    d = profile(p);
  const other = holes.find(
    (v) => v.l > c.r && Math.abs(c.y - v.y) < c.h * 0.14,
  );
  const cut =
    t.kind === "double"
      ? doubleOpening(d, c, u)
      : t.kind === "compact"
        ? compactOpening(d, c, other, u)
        : vowelOpening(d, c, holes[holes.indexOf(c) + 1], u);
  if (cut) return { ...cut, x: c.x, y: c.y };
}
// Only an opening that separates one joined component and removes one
// closed space may be committed. Every other pixel stays in place.
function separate(p: Patch, cut: Channel) {
  const ink = p.count(true),
    spaces = p.count(false);
  for (let j = cut.top; j < cut.bottom; j++) {
    const start = cut.left(j),
      end = cut.tip ?? start + cut.width;
    for (let x = Math.floor(start); x < end; x++) {
      const i = j * p.w + x;
      p.pixels[i] = Math.round(
        p.pixels[i] * Math.max(0, start - x, x + 1 - end),
      );
    }
  }
  return p.count(true) === ink + 1 && p.count(false) === spaces - 1;
}
// Use the guide only to veto unrelated or displaced model ink.
// Never add an opaque pixel from the guide to the response.
function matchesGuide(before: Uint8Array | undefined, mask: Uint8Array) {
  if (!before || before.length !== mask.length) return false;
  let a = 0,
    b = 0,
    n = 0;
  for (let i = 0; i < mask.length; i++) {
    const x = before[i] >= 128,
      y = mask[i] >= 128;
    if (x) a++;
    if (y) b++;
    if (x && y) n++;
  }
  return n > 0.78 * Math.max(a, b);
}
export function titleSpacing(
  layout: LetteringLayout,
  area: InkFrame,
  heavy = false,
) {
  if (layout.vertical) return;
  heavy = heavy && !!layout.title;
  const search = probes(layout.text, area, heavy);
  if (!search || (!heavy && !search.targets.length)) return;
  const { unit, targets } = search;
  const guide = new Map<Target, { x: number; y: number }>();
  function apply(
    mask: Uint8Array,
    w: number,
    model: boolean,
    compact: boolean,
  ) {
    for (const t of targets) {
      if ((t.kind === "compact") !== compact) continue;
      const prior = guide.get(t);
      if (model && !prior) continue;
      const p = patch(mask, w, t, unit, area);
      const cut = opening(p, t, unit, area.h);
      if (!cut) continue;
      if (prior && Math.hypot(prior.x - cut.x, prior.y - cut.y) > cut.width)
        continue;
      if (!separate(p, cut)) continue;
      if (!model) guide.set(t, { x: cut.x, y: cut.y });
      p.write();
    }
  }
  if (!heavy)
    return (mask: Uint8Array, w: number, model: boolean) =>
      apply(mask, w, model, false);
  const seen = new WeakSet<Uint8Array>();
  let reference: number | undefined, source: Uint8Array | undefined;
  return (mask: Uint8Array, w: number, model: boolean) => {
    if (seen.has(mask)) return;
    if (model && !matchesGuide(source, mask)) return;
    if (!model) source = mask.slice();
    seen.add(mask);
    apply(mask, w, model, false);

    const stroke = easeTitleWeight(
      mask,
      w,
      area,
      model ? reference : undefined,
    );
    if (!model) {
      reference = stroke;
      if (!stroke) source = undefined;
    }
    if (stroke) apply(mask, w, model, true);
  };
}
