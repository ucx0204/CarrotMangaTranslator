import {
  letteringReferenceFrame,
  splitTitle,
} from "./ideogramLetteringTitleEvidence";
import { titleTracks } from "./ideogramLetteringTitleTrack";
import { titleEmblems } from "./ideogramLetteringTitleEmblems";
import { columnSamples } from "./ideogramLetteringTitlePanels";
import type { PNG } from "pngjs";

type Lane = { capacity: number };
type Cue = { at: number; end: number; rank: number };
type Glyphs = ReturnType<typeof splitTitle>[number];

// A smaller terminal on the source line is not sufficient to shrink a
// translated syllable. Require an attached particle in both readings.
const particles: Record<string, RegExp> = {
  で: /(으로|에서|로)$/u,
  へ: /(으로|로|에)$/u,
  に: /(에게|에)$/u,
  は: /(은|는)$/u,
  が: /(이|가)$/u,
  を: /(을|를)$/u,
  の: /의$/u,
  と: /(와|과)$/u,
  も: /도$/u,
};

function ending(original: string, word: string) {
  const rows = original.trim().split(/\r?\n/u);
  if (rows.length !== 3) return;
  const source = rows[1].trim().match(/^\p{Script=Han}{2,6}(.)$/u);
  if (!source || !particles[source[1]]) return;
  const last = word.slice(word.lastIndexOf(" ") + 1);
  const n = last.match(particles[source[1]])?.[0].length;
  return n && n < last.length ? n : undefined;
}

// Keep explicit lines fixed. For an automatic break, the only permitted
// adjustment is to move a whole leading word to the preceding line.
export function ruledTitleWords(
  original: string,
  text: string,
  groups: Glyphs[],
  capacity: number,
) {
  if (groups.length !== 3 || groups.some((g) => g.length < 3)) return;
  const [top, middle, bottom] = groups;
  const words = groups.map((g) =>
    g.map(({ c, space }) => (space ? " " : "") + c).join(""),
  );
  if (
    !/^[가-힣 ]+$/u.test(words[1]) ||
    words.join(" ") !== text.trim().replace(/\s+/gu, " ")
  )
    return;
  const tail = ending(original, words[1]);
  if (!tail || middle.length - tail < 2) return;
  const limit = Math.floor(capacity + tail * 0.5);
  if (middle.length <= limit) return { words: groups, tail };
  if (text.includes("\n")) return;
  const at = middle.findIndex((g, i) => g.space && middle.length - i <= limit);
  if (at < 1 || middle.length - at - tail < 2) return;
  return {
    tail,
    words: [
      [...top, { ...middle[0], space: true }, ...middle.slice(1, at)],
      [{ ...middle[at], space: false }, ...middle.slice(at + 1)],
      bottom,
    ],
  };
}

const korean = new Intl.Collator("ko", { sensitivity: "base" });
const closing = /^[.!?,:;…。、「」♪☆★♥]$/u;
function punctuation(c: string) {
  return c.normalize("NFKC").replace("、", ",").replace("。", ".");
}

// Some Kanji and Korean readings collate alike. They only locate emphasis
// and line breaks. We never substitute characters or try to translate here.
function sameReading(a: string, b: string) {
  if (!/\p{Script=Han}/u.test(a) || !/[가-힣]/u.test(b)) return false;
  return korean.compare(a, b) === 0;
}

function align(source: string[], target: string[]) {
  const matches = [{ i: 0, j: 0 }];
  let prev = 0;
  for (const [index, c] of source.entries()) {
    const i = index + 1;
    const expected = (i * target.length) / source.length;
    const mark = closing.test(punctuation(c));
    let cost = Math.max(2.5, target.length * 0.19),
      pick = 0;
    for (let j = prev + 1; j <= target.length; j++) {
      if (Math.abs(j - expected) >= cost) continue;
      const t = target[j - 1];
      if (mark ? punctuation(c) !== punctuation(t) : !sameReading(c, t))
        continue;
      cost = Math.abs(j - expected);
      pick = j;
    }
    if (!pick) continue;
    matches.push({ i, j: pick });
    prev = pick;
  }
  matches.push({ i: source.length, j: target.length });
  return matches;
}

function projection(links: ReturnType<typeof align>, at: number) {
  const next = links.findIndex((p) => p.i >= at);
  const b = links[next],
    a = links[next - 1];
  if (b.i === at) return b.j;
  return a.j + ((b.j - a.j) * (at - a.i)) / (b.i - a.i);
}

function cues(original: string, text: string) {
  const from = Array.from(original.normalize("NFC").replace(/\s/gu, ""));
  const to = Array.from(text.replace(/\s/gu, ""));
  if (from.length < 3 || from.length > 256) return [];
  const links = align(from, to);
  const out = wordCues(text, original, links, from, to);
  for (const { i, j } of links.slice(1, -1)) {
    if (i >= from.length || j >= to.length) continue;
    if (
      closing.test(punctuation(from[i - 1])) &&
      !closing.test(punctuation(from[i]))
    )
      out.push({ at: i / from.length, end: j, rank: 2 });
  }
  return out;
}
function phraseStart(
  gaps: Set<number>,
  links: ReturnType<typeof align>,
  i: number,
  j: number,
) {
  const after = links.find((s) => s.i > i);
  if (
    after &&
    after.i - i <= 2 &&
    gaps.has(after.j - 1) &&
    Math.abs(after.j - 1 - j) < 2.4
  )
    return after.j - 1;
  return Array.from(gaps).sort((a, b) => Math.abs(j - a) - Math.abs(j - b))[0];
}
function wordCues(
  text: string,
  original: string,
  links: ReturnType<typeof align>,
  from: string[],
  to: string[],
) {
  const gaps = new Set<number>();
  let i = 0;
  for (const c of text)
    if (/\s/u.test(c)) gaps.add(i);
    else i++;
  const out: Cue[] = [];
  const near = (at: number) => Math.abs(at - Math.round(at));
  i = 0;
  for (const c of original.normalize("NFC")) {
    if (!/\s/u.test(c)) {
      i++;
      continue;
    }
    if (!i || i >= from.length) continue;
    const j =
      projection(links, i) * 0.52 + ((i * to.length) / from.length) * 0.48;
    const end = phraseStart(gaps, links, i, j);
    if (end && Math.abs(end - j) <= Math.max(2, to.length * 0.08))
      out.push({
        at: i / from.length,
        end,
        rank: (c === "\n" ? 3 : 1) - near(j) * 0.3,
      });
  }
  return out;
}

// A translated clause can be much shorter than its original. Match a
// shared pause to a measured baseline, then fit each side independently.
// Do not move an author's explicit line break to improve the geometry.
export function reserveTitleBreaks(
  text: string,
  lanes: { reverse?: boolean; light?: boolean }[],
  measured: boolean,
  input: { reference?: unknown; compareRows: boolean },
) {
  return (
    !input.reference &&
    text.includes("\n") &&
    !lanes.some((l) => l.reverse) &&
    !(measured && (input.compareRows || lanes.every((l) => l.light)))
  );
}
export function titleGroups(
  text: string,
  original: string,
  lanes: Lane[],
  measured: boolean,
) {
  const authored = text.split(/\r?\n/u);
  if (authored.length > 1) {
    if (authored.length !== lanes.length || authored.some((t) => !t.trim()))
      return;
    return authored.map((t) => splitTitle(t, [{ capacity: 1 }])[0]);
  }
  if (!measured) return splitTitle(text, lanes);
  const marks = cues(original, text);
  if (!marks.length) return splitTitle(text, lanes, 3.25);
  const glyphs = splitTitle(text, [{ capacity: 1 }])[0];
  const total = lanes.reduce((s, l) => s + l.capacity, 0);
  const result: Glyphs[] = [];
  let start = 0,
    first = 0,
    at = 0;
  const fit = (end: number, row: number) => {
    const str = glyphs
      .slice(start, end)
      .map((g) => (g.space ? " " : "") + g.c)
      .join("");
    result.push(...splitTitle(str, lanes.slice(first, row), 3.25));
    start = end;
    first = row;
  };
  for (let i = 0; i < lanes.length - 1; i++) {
    at += lanes[i].capacity;
    const reach = (lanes[i].capacity + lanes[i + 1].capacity) * 0.23;
    const anchors = marks.filter(
      (c) =>
        Math.abs(c.at * total - at) < reach &&
        c.end >= ((glyphs.length * at) / total) * 0.56 &&
        glyphs.length - c.end >= (1 - at / total) * glyphs.length * 0.56 &&
        c.end - start >= i + 1 - first &&
        glyphs.length - c.end >= lanes.length - i - 1,
    );
    const score = (c: Cue) =>
      Math.abs(c.at * total - at) / reach - c.rank * 0.4;
    const cue = anchors.sort((a, b) => score(a) - score(b))[0];
    if (cue) fit(cue.end, i + 1);
  }
  fit(glyphs.length, lanes.length);
  return result;
}

// A display title can arrive as one sentence even when its source has
// several printed rows. Reuse the authored-row renderer only when both
// the row measurements and a second cue support the same line count.
export function measuredTitleBreaks(
  src: PNG,
  clean: PNG,
  target: { width: number; height: number },
  text: string,
  original: string,
) {
  if (
    src.width < src.height * 1.4 ||
    src.height < 144 ||
    text.length > 36 ||
    !/^[가-힣]+(?: [가-힣]+)+$/u.test(text)
  )
    return;
  const n = text.replaceAll(" ", "").length;
  if (n < 6) return;
  const rows = titleTracks(
    src,
    clean,
    columnSamples(src, false, true),
    false,
    n,
  )?.lines;
  if (!rows || rows.length > 4 || rows.some((l) => l.reverse || l.light))
    return;
  return verifiedBreaks(rows, src, target, text, original);
}
function verifiedBreaks(
  rows: Lane[],
  src: PNG,
  target: { width: number; height: number },
  text: string,
  original: string,
) {
  const groups = titleGroups(text, original, rows, true);
  if (!groups) return;
  const lines = groups.map((g) =>
    g.map((t) => (t.space ? " " : "") + t.c).join(""),
  );
  if (lines.join(" ") !== text) return;
  const proposed = lines.join("\n");
  const stated = original.trim().split(/\r?\n/u);
  if (stated.length === rows.length && stated.every((s) => s.trim()))
    return proposed;
  if (titleEmblems(src, letteringReferenceFrame(src, target), proposed))
    return proposed;
}

export function isVerticalTitle(
  target: { width: number; height: number },
  original: string,
) {
  return (
    target.height > target.width * 1.23 &&
    /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}]/u.test(original)
  );
}
export function titleLength(text: string, auto: boolean) {
  const n = Array.from(text.replace(/\s/gu, "")).length;
  if (
    auto &&
    n >= 6 &&
    n <= 160 &&
    /^[가-힣A-Za-z0-9\p{P}\p{S}\s]+$/u.test(text) &&
    (text.match(/[가-힣]/gu)?.length ?? 0) >= n * 0.45
  )
    return n;
  if (!/^(?=.*[가-힣])[가-힣0-9\p{P}\p{S} ]+$/u.test(text)) return;
  return n <= 96 ? n : undefined;
}

export function regularTitleLines(
  src: { width: number; height: number },
  n: number,
  vertical: boolean,
  aspect: number,
) {
  const { width: w, height: h } = src;
  const count = Math.max(
    1,
    Math.min(n, Math.round(Math.sqrt(n * aspect * (vertical ? 0.84 : 0.74)))),
  );
  const lane = ((vertical ? w : h) * 0.9) / count;
  return Array.from({ length: count }, (_, i) =>
    vertical
      ? {
          x: w * 0.95 - (i + 1) * lane,
          y: h * 0.054,
          w: lane,
          h: h * 0.892,
          capacity: n / count,
        }
      : {
          x: w * 0.05,
          y: h * 0.05 + i * lane,
          w: w * 0.9,
          h: lane,
          capacity: n / count,
        },
  );
}

type Column = Lane & {
  x: number;
  y?: number;
  w: number;
  h: number;
  panels?: boolean;
  flank?: boolean;
  extra?: number;
};
// When the large final words no longer fit in a single column, their
// original overhang is available below the preceding stack. Keep the
// printed squares separate and leave an inset before resuming the text.
function belowStack<T extends Column>(panel: T | undefined, body: T) {
  if (
    !panel?.panels ||
    panel.y === undefined ||
    body.y === undefined ||
    !body.extra ||
    body.extra < panel.w ||
    body.x + body.w > panel.x
  )
    return;
  const y = panel.y + panel.h + panel.w * 0.25;
  const h = body.y + body.h - y;
  if (h < panel.w * 3) return;
  return { ...body, x: panel.x, y, w: panel.w, h, extra: 0, flank: false };
}

// A translation many times longer than the source cannot preserve every
// individual advance. Keep the reversed strips and divide only the wide
// outer columns. A short strip must not absorb a whole paragraph.
export function fitTitleStacks<T extends Column>(
  lanes: T[],
  n: number,
  total: number,
) {
  if (total > n * 0.6) return lanes;
  const panels = lanes.filter((l) => l.panels);
  if (panels.length < 2) return;
  const body = lanes.filter((l) => !l.panels);
  const area = body.reduce((a, l) => a + l.w * l.h, 0);
  if (area < n * 64) return;
  const size = Math.sqrt(area / n);
  const tracks = lanes.flatMap((l, index) => {
    if (!l.flank) return [l];
    const count = Math.max(1, Math.min(3, Math.round(l.w / (size * 1.38))));
    const w = l.w / count;
    const split = Array.from({ length: count }, (_, i) => ({
      ...l,
      x: l.x + l.w - (i + 1) * w,
      w,
      extra: 0,
    }));
    const continuation = count > 1 && belowStack(lanes[index - 1], l);
    return continuation ? [continuation, ...split] : split;
  });
  const open = tracks.reduce((a, l) => a + (l.panels ? 0 : l.h), 0);
  const budget = n - panels.reduce((a, l) => a + l.capacity, 0);
  return tracks.map((l) =>
    l.panels ? l : { ...l, capacity: (l.h * budget) / open },
  );
}
