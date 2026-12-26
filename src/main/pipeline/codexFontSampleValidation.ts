import { BUILT_IN_BLOCK_FONTS } from "../../shared/blockFontCatalog";
import { extname } from "node:path";
import { PNG } from "pngjs";
import type { MangaPage } from "../../shared/libraryTypes";
import {
  normalizeParagraphWhitespace,
  segmentNaturalTextGraphemes,
} from "../../shared/naturalTextLayoutSegmentation";
import type { PageExportLayoutEvidence } from "../../shared/pageExportContracts";
import { resolveBlockFontPunctuationFallback } from "../../shared/blockFontPunctuationFallback";
import { assertExactMembership } from "../application/codexTypesettingValidation";
import { resolveBuiltInFontAssetRelativePath } from "../builtInFontMatchingCatalog";
import { resolveBundledFontFilePath } from "../bundledFontResolver";
import {
  assertFontFileLooksValid,
  normalizeFontUuid,
} from "../customFontFileValidation";
import { inspectCustomFontBuffer } from "../customFontInspection";
import { resolveCustomFontFilePath } from "../customFonts";
import { additionalFontCoverage } from "./fontCatalogReferenceExtension";
import { fontCandidateSupportsText } from "../fontCoverage";

// Separate bold faces selected by the export stylesheet. The other families
// use a single (possibly variable) file for both columns.
const boldFaces = new Map([
  ["nanum-gothic", "nanum-gothic-extra-bold.ttf"],
  ["nanum-myeongjo", "nanum-myeongjo-extra-bold.ttf"],
  ["nanum-barun-gothic", "nanum-barun-gothic-bold.ttf"],
  ["seoul-namsan", "seoul-namsan-extra-bold.ttf"],
  ["seoul-hangang", "seoul-hangang-extra-bold.ttf"],
  ["gaegu", "ko/gaegu-bold.ttf"],
  ["shilla-culture", "ko/shilla-bold.ttf"],
]);

function requireCoverage(
  path: string | null,
  text: string,
  restricted?: ReturnType<typeof additionalFontCoverage>,
) {
  if (!path) throw new Error("폰트 견본에 등록된 폰트를 지정해 주세요.");
  const font = inspectCustomFontBuffer(
    assertFontFileLooksValid(path, extname(path).toLowerCase()),
  );
  const supports = (glyph: string) =>
    fontCandidateSupportsText(font, glyph) &&
    (!restricted ||
      fontCandidateSupportsText({ unicodeRanges: restricted }, glyph));
  // A standalone character can have a different cmap entry from its NFC
  // equivalent (e.g. the angstrom sign). Compose only missing clusters.
  const compositions = new Map<string, string>();
  for (const glyph of segmentNaturalTextGraphemes(text)) {
    if (supports(glyph)) continue;
    if (Array.from(glyph).length > 1) {
      const composed = glyph.normalize("NFC");
      if (supports(composed)) {
        compositions.set(glyph, composed);
        continue;
      }
    }
    throw new Error("등록된 폰트가 견본 문구를 지원하지 않습니다.");
  }
  return compositions;
}

function checkFaces(id: string, text: string) {
  const regular = resolveBuiltInFontAssetRelativePath(id);
  if (!regular) {
    const path =
      normalizeFontUuid(id) === id ? resolveCustomFontFilePath(id) : null;
    return requireCoverage(path, text);
  }
  // These faces deliberately restrict their cmap to outlined glyphs in CSS.
  const unicodeRanges = additionalFontCoverage(id);
  const compositions = requireCoverage(
    resolveBundledFontFilePath(regular),
    text,
    unicodeRanges,
  );
  const bold = boldFaces.get(id);
  if (bold)
    requireCoverage(resolveBundledFontFilePath(bold), text, unicodeRanges);
  return compositions;
}

/** Validate the longest candidate before shortening. Keep joiners in the actual
 * render, but require coverage for visible marks and emoji, even in mixed text. */
export function prepareSampleSpecimens(
  fonts: readonly { fontId: string }[],
  sample: string,
) {
  const graphemes = segmentNaturalTextGraphemes(
    normalizeParagraphWhitespace(sample),
  );
  const specimens = [
    ...new Set(
      [8, 4, 1].map((limit) => graphemes.slice(0, limit).join("").trimEnd()),
    ),
  ].filter((text) => /[^\s\p{Default_Ignorable_Code_Point}]/u.test(text));
  if (!specimens.length) throw new Error("폰트 견본 문구가 비어 있습니다.");
  const ids = new Set(fonts.map(({ fontId }) => fontId));
  if (!ids.size || ids.size !== fonts.length)
    throw new Error("폰트 견본 목록이 비어 있거나 중복되었습니다.");
  const text = specimens[0].replace(/\p{Default_Ignorable_Code_Point}/gu, "");
  const byFont = new Map<string, string[]>();
  for (const id of ids) {
    const fallback = resolveBlockFontPunctuationFallback(id);
    if (!fallback) {
      const compositions = checkFaces(id, text);
      // Jua's CSS range excludes decomposed jamo. Paint the same supported
      // clusters we inspect, or Chromium may select a system fallback.
      if (id === "jua" && compositions.size)
        byFont.set(
          id,
          specimens.map((sample) =>
            segmentNaturalTextGraphemes(sample)
              .map((g) =>
                g.replace(
                  /[^\p{Default_Ignorable_Code_Point}]+/gu,
                  (part) => compositions.get(part) ?? part,
                ),
              )
              .join(""),
          ),
        );
      continue;
    }
    const characters = Array.from(text);
    const quotes = characters
      .filter((c) => fallback.characters.includes(c))
      .join("");
    checkFaces(
      id,
      characters.filter((c) => !fallback.characters.includes(c)).join(""),
    );
    if (quotes) checkFaces(fallback.fontId, quotes);
  }
  return (fontId: string) => byFont.get(fontId) ?? specimens;
}

// Jua maps blank glyphs in its cmap. Check the primary face's live CSS
// unicode-range without allowing the rest of the fallback stack.
export function requiredSampleFace(id: string, specimen: string) {
  if (id !== "jua") return undefined;
  const [font] = BUILT_IN_BLOCK_FONTS.filter((face) => face.id === id);
  return {
    family: font.cssFamily.split(",")[0],
    text: specimen.replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, ""),
  };
}

export function validateSampleLayout(
  page: MangaPage,
  specimen: string,
  measurements: PageExportLayoutEvidence,
) {
  assertExactMembership(
    page.blocks.map((block) => block.id),
    measurements.map((item) => item.blockId),
    "Font sample measurements",
  );
  measurements.forEach((item) => {
    const block = page.blocks.find((b) => b.id === item.blockId);
    if (
      !block ||
      item.fontSizePx !== block.fontSizePx ||
      item.innerWidth !== 564 ||
      item.innerHeight !== 180 ||
      item.lines?.join("").replace(/\s/gu, "") !== specimen.replace(/\s/gu, "")
    )
      throw new Error("폰트 견본 측정값이 올바르지 않습니다.");
  });
}

export function compositeInkFits(bytes: Buffer, page: MangaPage): boolean {
  let image: PNG;
  try {
    image = PNG.sync.read(bytes);
  } catch (cause) {
    throw new Error("폰트 견본 PNG를 읽을 수 없습니다.", { cause });
  }
  if (image.width !== page.width || image.height !== page.height)
    throw new Error("폰트 견본 해상도가 다릅니다.");
  // On a white sheet, ink in a gutter proves overflow. A clean gutter
  // cannot prove containment: disconnected glyphs can jump across it.
  // The six fixed 564 × 180 cells start at x = 24/624, y = 12/198/384.
  // Each bit records the presence of ink, never its ownership.
  let painted = 0;
  for (let y = 0; y < image.height; y++) {
    const row = Math.floor((y - 12) / 186);
    const inRow = row >= 0 && row < 3 && y < 12 + row * 186 + 180;
    const columns = paintedSampleColumns(image, y);
    if (columns < 0 || (!inRow && columns !== 0)) return false;
    painted |= columns << (row * 2);
  }
  if (painted !== 0b111111)
    throw new Error("합성 폰트 견본에 표시된 글자가 없습니다.");
  return true;
}

/** Two column bits, or -1 when ink crosses a horizontal boundary. */
function paintedSampleColumns({ data, width }: PNG, y: number): number {
  let columns = 0;
  for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    if (
      !data[i + 3] ||
      (data[i] === 255 && data[i + 1] === 255 && data[i + 2] === 255)
    )
      continue;
    const column = x < 600 ? 0 : 1;
    const left = 24 + column * 600;
    if (x < left || x >= left + 564) return -1;
    columns |= 1 << column;
    // Once this cell has ink, only its following gutter still matters.
    x = left + 563;
  }
  return columns;
}
