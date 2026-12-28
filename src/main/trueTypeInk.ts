import { isVisibleFontCharacter } from "../shared/blockFontPunctuationFallback";
type Table = { offset: number; length: number };

// A spacing character or a mark can deliberately have no independent ink.
// Limit the check to visible BMP text. Supplementary glyphs and fonts with
// alternative colour/bitmap strikes retain their ordinary cmap behaviour.
const alternativeStrikes = ["COLR", "SVG ", "CBDT", "sbix", "EBDT"];

export function trueTypeInkProbe(bytes: Buffer, tables: Map<string, Table>) {
  const head = tables.get("head");
  const loca = tables.get("loca");
  const glyf = tables.get("glyf");
  const maxp = tables.get("maxp");
  if (!head || !loca || !glyf || !maxp) return;
  if (alternativeStrikes.some((tag) => tables.has(tag))) return;
  if (head.length < 52 || maxp.length < 6)
    throw new Error("Truncated TrueType glyph metadata.");
  const format = bytes.readInt16BE(head.offset + 50);
  const count = bytes.readUInt16BE(maxp.offset + 4);
  return collectBlankGlyphs(readBlanks(bytes, loca, glyf, format, count));
}

function readBlanks(
  bytes: Buffer,
  loca: Table,
  glyf: Table,
  format: number,
  count: number,
) {
  const step = format === 0 ? 2 : 4;
  if ((format !== 0 && format !== 1) || loca.length < (count + 1) * step)
    throw new Error("Invalid TrueType location table.");
  const location = (id: number) =>
    format === 0
      ? bytes.readUInt16BE(loca.offset + id * 2) * 2
      : bytes.readUInt32BE(loca.offset + id * 4);
  const blank = new Uint8Array(count);
  let start = location(0);
  for (let id = 0; id < count; id++) {
    const end = location(id + 1);
    if (end < start || end > glyf.length || (end > start && end - start < 10))
      throw new Error("Invalid TrueType glyph bounds.");
    // Negative contour counts are composites and may have real ink.
    if (end === start || bytes.readInt16BE(glyf.offset + start) === 0)
      blank[id] = 1;
    start = end;
  }
  return blank;
}

function collectBlankGlyphs(blank: Uint8Array) {
  // A second Unicode subtable may provide a drawable mapping for the
  // same code point. Retain it in that case. Bound expanded range work
  // even for overlapping format 4 segments and repeated format 13 groups.
  const flags = new Uint8Array(0x10000);
  let remaining = 1_200_000;
  function record(first: number, last: number, glyph: number, delta = 1) {
    const end = Math.min(last, 0xffff);
    if (end < first) return;
    remaining -= end - first + 1;
    if (remaining < 0) throw new Error("Too many TrueType glyph mappings.");
    for (let c = first; c <= end; c++, glyph += delta) {
      const id = glyph & 0xffff;
      if (id) flags[c] |= blank[id] ? 1 : 2;
    }
  }
  function emptyGlyphs() {
    let result: Buffer | undefined;
    for (let c = 0; c < flags.length; c++) {
      if (flags[c] !== 1) continue;
      const char = String.fromCharCode(c);
      if (isVisibleFontCharacter(char)) {
        result ??= Buffer.alloc(0x2000);
        result[c >>> 3] |= 1 << (c & 7);
      }
    }
    return result?.toString("latin1");
  }
  return { record, emptyGlyphs };
}
