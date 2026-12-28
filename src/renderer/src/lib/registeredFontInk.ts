import {
  completeHangulSans,
  isVisibleFontCharacter,
} from "../../../shared/blockFontPunctuationFallback";
import { getTextMeasureContext } from "./blockTextMeasurement";
import { clearSourceFontFaceRatioCache } from "./sourceFontSizeMatching";

// Editor, export and lettering guides all load one CSS face per registration.
// Inspect only the characters actually used, on that already loaded face.
// This also works for old projects and for CFF fonts without a glyf table.
type Ink = { checked: Set<string>; blank: Set<number> };
const inkByRule = new WeakMap<CSSFontFaceRule, Ink>();
const rulesBySheet = new WeakMap<CSSStyleSheet, Map<string, CSSFontFaceRule>>();

// Mounted previews can precede any page load, e.g. a new registration or
// an edit in a detached panel. Never scan or load the rest of the library.
export async function prepareRegisteredPreview(family: string, text: string) {
  if (!family.startsWith('"MGTUser-') || !text || !document.fonts) return;
  const primary = family.split(",")[0];
  const rule = registeredFontRule(primary.slice(1, -1));
  const sample = text.normalize("NFC");
  if (!rule || checkedSample(inkByRule.get(rule)?.checked, sample)) return;
  try {
    const faces = await document.fonts.load(`400 100px ${primary}`, sample);
    if (faces.length && rule === registeredFontRule(faces[0].family))
      checkRegisteredInk(rule, sample);
  } catch (error) {
    // Keep the existing browser fallback if the registration is unavailable.
    console.error("등록 글꼴의 미리보기를 불러오지 못했습니다.", error);
  }
}

export function checkedSample(
  checked: ReadonlySet<string> | undefined,
  sample: string,
) {
  if (!checked) return false;
  for (const char of sample) if (!checked.has(char)) return false;
  return true;
}

// Loading a CSS stack explicitly decodes the entire backup for every
// weight, including on fully supported pages. Let Chromium shape the real
// sample instead. This starts the matching cut only if needed, including
// unmapped characters. Await that face alone before measuring the layout.
export async function waitForRegisteredFallback(css: string, sample: string) {
  if (!document.fonts.values) return;
  const context = getTextMeasureContext();
  context.save();
  try {
    context.font = css;
    context.measureText(sample);
  } finally {
    context.restore();
  }
  for (const face of document.fonts.values()) {
    if (`"${face.family}"` !== completeHangulSans.cssFamily) continue;
    if (face.status === "loading") await face.loaded;
  }
}

export function checkRegisteredInk(
  rule: CSSFontFaceRule,
  sample: string,
): boolean {
  const ink = inkByRule.get(rule) ?? {
    checked: new Set<string>(),
    blank: new Set<number>(),
  };
  if (checkedSample(ink.checked, sample)) return false;
  const context = getTextMeasureContext();
  const before = ink.blank.size;
  context.save();
  try {
    context.font = `normal 400 100px ${rule.style.fontFamily}`;
    context.textAlign = "left";
    context.textBaseline = "alphabetic";
    for (const char of sample) {
      if (ink.checked.has(char)) continue;
      // Combining marks, spacing and controls can be intentionally empty.
      if (
        isVisibleFontCharacter(char) &&
        hasNoBounds(context.measureText(char))
      )
        ink.blank.add(char.charCodeAt(0));
      ink.checked.add(char);
    }
    if (ink.blank.size !== before) {
      rule.style.setProperty("unicode-range", except(ink.blank));
      clearSourceFontFaceRatioCache();
    }
    inkByRule.set(rule, ink);
    return ink.blank.size !== before;
  } finally {
    context.restore();
  }
}

// Chromium rebuilds the CSS-backed FontFace on export viewport changes.
// The owning rule must keep the exclusions across that reflow.
export function registeredFontRule(family: string) {
  const style = document.querySelector<HTMLStyleElement>(
    "style[data-mgt-custom-fonts]",
  );
  const sheet = style?.sheet;
  if (!sheet) return;
  let index = rulesBySheet.get(sheet);
  if (!index) {
    index = new Map();
    for (const rule of Array.from(sheet.cssRules)) {
      if (rule instanceof CSSFontFaceRule)
        index.set(rule.style.fontFamily.replaceAll('"', ""), rule);
    }
    rulesBySheet.set(sheet, index);
  }
  return index.get(family);
}

function hasNoBounds(m: TextMetrics) {
  return (
    m.actualBoundingBoxLeft === 0 &&
    m.actualBoundingBoxRight === 0 &&
    m.actualBoundingBoxAscent === 0 &&
    m.actualBoundingBoxDescent === 0
  );
}

function except(blank: Set<number>) {
  let first = 0;
  const ranges: string[] = [];
  for (const c of [...blank].sort((a, b) => a - b)) {
    if (first < c)
      ranges.push(`U+${first.toString(16)}-${(c - 1).toString(16)}`);
    first = c + 1;
  }
  ranges.push(`U+${first.toString(16)}-10ffff`);
  return ranges.join(",");
}
