import type { HayaiRegion } from "../textDetection/hayaiRegionManifest";

type Hint = { id: number; ocrText: string; recognitionSegments?: unknown[] };
type Reading = { region: HayaiRegion; text: string };
type Join = {
  upper: Reading;
  lower: Reading;
  span: number;
  corner: HayaiRegion["bbox"];
  column: HayaiRegion["bbox"];
};

export function ordinaryReading(
  region: HayaiRegion,
  h?: Hint,
): Reading | undefined {
  if (!h || region.recognitionBboxes?.length || h.recognitionSegments?.length)
    return;
  const text = h.ocrText;
  if (
    text.length < 5 ||
    text.length > 200 ||
    !/\p{Script=Hiragana}/u.test(text) ||
    /[\p{Script=Latin}\p{Script=Hangul}\s]/u.test(text)
  )
    return;
  return { region, text };
}

const kanaOrKanji =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u;
function commonEdge(left: string, right: string) {
  const limit = Math.min(8, left.length - 3, right.length - 3);
  for (let size = limit; size >= 2; size--) {
    const a = left.slice(-size),
      b = right.slice(0, size);
    if (!kanaOrKanji.test(a + b) || new Set(a).size === 1) continue;
    if (a === b) return size;
    // The last kana can be cut across its accent or final stroke.
    if (
      size >= 3 &&
      a.slice(0, -1) === b.slice(0, -1) &&
      /\p{Script=Hiragana}$/u.test(a) &&
      /\p{Script=Hiragana}$/u.test(b)
    )
      return size;
  }
  return 0;
}

export function readingPitch({ region, text }: Reading) {
  const [x, y, r, d] = region.bbox;
  return Math.sqrt(((r - x) * (d - y)) / text.length);
}

// The height of the overlapping corner must be consistent with the
// glyphs both blocks appear to contain.
function junction(upper: Reading, lower: Reading): Join | undefined {
  const [x, y, r, d] = upper.region.bbox;
  const [u, v, s, t] = lower.region.bbox;
  const width = s - x,
    height = d - v;
  if (
    width < 8 ||
    height < 16 ||
    Math.min(x - u, r - s) < width * 0.5 ||
    Math.min(v - y, t - d) < width
  )
    return;
  if (
    Math.min((d - y) / (r - x), (t - v) / (s - u)) < 0.9 ||
    height < width * 0.95
  )
    return;
  const span = commonEdge(upper.text, lower.text);
  if (!span || height > width * span * 4 || height < width * span * 0.45)
    return;
  // A detector may cut through both sides of the same stroke. Widen
  // only across the text column, never into a different row.
  const glyph = Math.min(readingPitch(upper), readingPitch(lower));
  const pad = Math.max(
    0,
    Math.round(Math.min(width * 0.5, (glyph * 0.9 - width) * 0.5)),
  );
  return {
    upper,
    lower,
    span,
    corner: [x - pad, v, s + pad, d],
    column: [x - pad, y, s + pad, t],
  };
}

function matchesCorner(q: string, edge: string) {
  return q === edge || (q.length === edge.length + 1 && q.endsWith(edge));
}

function evidence({ upper, lower, span }: Join, q: string, line: string) {
  const a = upper.text,
    b = lower.text;
  const end = a.slice(-span),
    start = b.slice(0, span);
  if (!matchesCorner(q, start) && !matchesCorner(q, end)) return;
  if (line.length < span + 2 || line.length > 48) return;
  const hasEnd = line.includes(end),
    hasStart = line.includes(start);
  if (hasEnd === hasStart && end !== start) return;
  const edge = hasEnd ? end : start;
  const at = line.indexOf(edge);
  if (at < 0 || at !== line.lastIndexOf(edge)) return;
  const before = line.slice(0, at),
    after = line.slice(at + span);
  if (!a.endsWith(before + end) || !b.startsWith(start + after)) return;
  return { before, after, edge };
}

function clippedKana(
  before: string,
  after: string,
  upper: string,
  edge: string,
) {
  return (
    after.length === 1 &&
    before.length >= 4 &&
    /^\p{Script=Hiragana}$/u.test(after) &&
    upper.endsWith(edge)
  );
}

function splitAfterBreak(
  before: string,
  upper: string,
  edge: string,
  q: string,
) {
  return (
    /[!?。！？]$/u.test(before) || (!upper.endsWith(edge) && upper.endsWith(q))
  );
}

function confirmedText(j: Join, q: string, line: string) {
  const match = evidence(j, q, line);
  if (!match) return;
  const { before, after, edge } = match;
  const a = j.upper.text,
    b = j.lower.text;
  const withoutEnd = a.slice(0, -j.span),
    withoutStart = b.slice(j.span);
  // A second reading must reproduce the entire column, including text
  // outside the overlap. Never use OCR from the probes as replacement text.
  if (!after && a.endsWith(line)) return [a, withoutStart];
  if (!before && b.startsWith(line)) return [withoutEnd, b];
  if (before.length < 2) return;
  if (clippedKana(before, after, a, edge) && withoutStart.length >= 4)
    return [a + withoutStart[0], withoutStart.slice(1)];
  if (after.length < 2 || !b.startsWith(edge)) return;
  // Two speakers can occupy the same vertical line. Only break before
  // the lower phrase at hard punctuation or when the preceding crop
  // misread a clipped syllable independently confirmed by the column.
  if (splitAfterBreak(before, a, edge, q)) return [withoutEnd, b];
}

function candidate(regions: HayaiRegion[], hints: Map<number, Hint>) {
  const texts: Reading[] = [];
  for (const region of regions) {
    const r = ordinaryReading(region, hints.get(region.id));
    if (r) texts.push(r);
  }
  texts.sort((a, b) => a.region.bbox[0] - b.region.bbox[0]);
  let found: Join | undefined;
  for (const [i, lower] of texts.entries()) {
    for (let k = i + 1; k < texts.length; k++) {
      const upper = texts[k];
      if (upper.region.bbox[0] >= lower.region.bbox[2]) break;
      const pair = junction(upper, lower);
      if (!pair) continue;
      // A chain of overlapping readings has no unique two-block owner.
      if (found) return;
      found = pair;
    }
  }
  return found;
}

/** The two probes use the existing worker and never increase the original
 * batch size. Their ids and boxes stay out of the page and detector data. */
export async function confirmSharedColumn(
  regions: HayaiRegion[],
  readings: Hint[],
  probe: (regions: HayaiRegion[]) => Promise<Hint[]>,
) {
  if (regions.length !== readings.length) return;
  const byId = new Map(readings.map((h) => [h.id, h]));
  if (byId.size !== regions.length) return;
  const pair = candidate(regions, byId);
  if (!pair) return;
  const answers = await probe(
    [pair.corner, pair.column].map((bbox, i) => ({
      id: i + 1,
      regionId: "column-" + (i + 1),
      kind: "dialogue",
      bbox,
      detectorConfidence: Math.min(
        pair.upper.region.detectorConfidence,
        pair.lower.region.detectorConfidence,
      ),
      sourceDetectionIds: [],
    })),
  );
  if (
    answers.length !== 2 ||
    answers.some((h) => h.recognitionSegments?.length)
  )
    return;
  const corner = answers.find((h) => h.id === 1)?.ocrText;
  const column = answers.find((h) => h.id === 2)?.ocrText;
  if (!corner || !column) return;
  const text = confirmedText(pair, corner, column);
  if (!text) return;
  return new Map([
    [pair.upper.region.id, text[0]],
    [pair.lower.region.id, text[1]],
  ]);
}
