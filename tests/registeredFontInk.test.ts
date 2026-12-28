import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBlock } from "./helpers/automaticFontMatchingV2Fixtures";
import {
  createBlockFontCatalog,
  DEFAULT_BLOCK_FONT_CATALOG,
} from "../src/renderer/src/lib/fonts";
import {
  areBlockFontsReadyForKey,
  clearBlockFontLoadCache,
  createBlockFontLoadKey,
  loadBlockFontsForKey,
} from "../src/renderer/src/lib/blockFontLoading";
import { prepareRegisteredPreview } from "../src/renderer/src/lib/registeredFontInk";

const family = "MGTUser-Sample";
const id = "custom-sample";
const catalog = createBlockFontCatalog(
  [{ id, label: "서체", family, fileName: "sample.ttf" }],
  { ...DEFAULT_BLOCK_FONT_CATALOG.preferences, defaultFontId: id },
);
const cssFamily = catalog.customOptions[0].cssFamily;
const canvas = { getContext: vi.fn() };
class Rule {
  style = { fontFamily: '"' + family + '"', setProperty: vi.fn() };
}
function mount() {
  const rule = new Rule();
  const style = { sheet: { cssRules: [rule] } };
  const measureText = vi.fn((char: string) => ({
    actualBoundingBoxLeft: 0,
    actualBoundingBoxRight: 0,
    actualBoundingBoxAscent: "쒹갂".includes(char) ? 0 : 50,
    actualBoundingBoxDescent: 0,
  }));
  canvas.getContext.mockReturnValue({
    save: vi.fn(),
    restore: vi.fn(),
    measureText,
  });
  const load = vi.fn(async () => [{ family } as FontFace]);
  const doc = {
    fonts: { load },
    createElement: () => canvas,
    querySelector: () => style,
  };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("CSSFontFaceRule", Rule);
  return { rule, style, doc, load, measureText };
}
const key = (translatedText: string, fontFamily?: string) =>
  createBlockFontLoadKey([makeBlock({ translatedText, fontFamily })], catalog);
afterEach(() => {
  canvas.getContext.mockReset();
  vi.unstubAllGlobals();
});

describe("registered ink in lists, editor and export", () => {
  it("shares preview measurements, tests only newly typed characters and retains previous exclusions", async () => {
    const { doc, rule, measureText, load } = mount();
    await prepareRegisteredPreview('"MGT Jua"', "가");
    expect(load).not.toHaveBeenCalled();
    await prepareRegisteredPreview(cssFamily, "가 쒹".normalize("NFD"));
    expect(measureText).toHaveBeenCalledTimes(2);
    expect(rule.style.setProperty).toHaveBeenCalledOnce();
    const first = key("가쒹");
    expect(first).toBe(key("쒹가쒹".normalize("NFD")));
    expect(areBlockFontsReadyForKey(doc, first)).toBe(false);
    await loadBlockFontsForKey(doc, first);
    expect(areBlockFontsReadyForKey(doc, first)).toBe(true);
    expect(measureText).toHaveBeenCalledTimes(2);
    const edited = key("쒹갂\uFE0F\u200D\u3164\u0301");
    expect(areBlockFontsReadyForKey(doc, edited)).toBe(false);
    await loadBlockFontsForKey(doc, edited);
    expect(measureText).toHaveBeenCalledTimes(3);
    const point = "쒹".charCodeAt(0);
    expect(rule.style.setProperty).toHaveBeenLastCalledWith(
      "unicode-range",
      `U+0-ac01,U+ac03-${(point - 1).toString(16)},U+${(point + 1).toString(16)}-10ffff`,
    );
    await loadBlockFontsForKey(doc, edited);
    await prepareRegisteredPreview(cssFamily, "쒹갂");
    expect(measureText).toHaveBeenCalledTimes(3);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("checks inline styles, recovers after a load error and invalidates a replaced face", async () => {
    const { doc, style, rule, measureText, load } = mount();
    const request = key("[font=" + id + "]**갂**[/font]", "nanum-gothic");
    const first = key("가");
    await loadBlockFontsForKey(doc, first);
    load.mockRejectedValueOnce(new Error("font offline"));
    expect(
      (await loadBlockFontsForKey(doc, key("가갂"))).failures,
    ).toHaveLength(1);
    expect(areBlockFontsReadyForKey(doc, first)).toBe(false);
    await loadBlockFontsForKey(doc, request);
    expect(areBlockFontsReadyForKey(doc, request)).toBe(true);
    expect(rule.style.setProperty).toHaveBeenCalledOnce();
    style.sheet = { cssRules: [new Rule()] };
    clearBlockFontLoadCache(doc);
    expect(areBlockFontsReadyForKey(doc, request)).toBe(false);
    await loadBlockFontsForKey(doc, request);
    expect(style.sheet.cssRules[0].style.setProperty).toHaveBeenCalledOnce();
    expect(measureText).toHaveBeenCalledTimes(3);
  });

  it("does not let a loaded fallback mask a missing registration", async () => {
    const { doc, load } = mount();
    load.mockResolvedValueOnce([
      { family: "MGT Nanum Barun Gothic" } as FontFace,
    ]);
    const report = await loadBlockFontsForKey(doc, key("글자"));
    expect(report.missingFamilies).toEqual([cssFamily]);
  });

  it("decodes the registration first and waits for a requested backup before marking the edit ready", async () => {
    const { doc, load } = mount();
    const request = key("갂");
    let finish: () => void = () => undefined;
    const backup = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const started = vi.fn(() => backup);
    Object.assign(doc.fonts, {
      values: () => [
        {
          family: "Other",
          status: "loading",
          get loaded() {
            throw new Error("unrelated font");
          },
        },
        {
          family: "MGT Nanum Barun Gothic",
          status: "loading",
          get loaded() {
            return started();
          },
        },
      ],
    });
    const pending = loadBlockFontsForKey(doc, request);
    await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
    expect(areBlockFontsReadyForKey(doc, request)).toBe(false);
    expect(load).toHaveBeenCalledWith(
      'normal 400 16px "MGTUser-Sample"',
      expect.any(String),
    );
    finish();
    expect((await pending).failures).toEqual([]);
    expect(areBlockFontsReadyForKey(doc, request)).toBe(true);
  });

  it("defers unnecessary bundled faces only for a proven range shared by every cut", () => {
    const face = { family: "MGT Dohyeon", unicodeRange: "U+AC00-AC01, U+20" };
    const request = (text: string) => JSON.parse(key(text, "dohyeon"))[0].css;
    const backup = "MGT Nanum Barun Gothic";
    vi.stubGlobal("document", { fonts: new Set([face]) });
    expect(request("가 각".normalize("NFD"))).not.toContain(backup);
    expect(request("갂")).toContain(backup);
    expect(request("가😀")).toContain(backup);
    vi.stubGlobal("document", {
      fonts: new Set([face, { ...face, unicodeRange: "U+20" }]),
    });
    expect(request("가")).toContain(backup);
    vi.stubGlobal("document", {
      fonts: new Set([{ ...face, unicodeRange: "U+0-10FFFF" }]),
    });
    expect(request("가")).toContain(backup);
  });
});
