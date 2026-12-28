import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadBuiltInFontMatchingCandidates } from "../src/main/builtInFontMatchingCatalog";
import { createCustomFontLibrary } from "../src/main/customFonts";
import { countFontCandidateCodePointsInRange } from "../src/main/fontCoverage";
import { resolveAutomaticFontDecisionV2 } from "../src/main/pipeline/automaticFontMatchingV2";
import { applyAutomaticFontDecisionV2 } from "../src/main/pipeline/automaticFontMatchingV2Apply";
import { assessAutomaticFontTranslations } from "../src/main/pipeline/automaticFontMatchingV2CandidateAssessment";
import {
  resolveFontMatchingV2CatalogVersion,
  snapshotFontMatchingCandidates,
} from "../src/main/pipeline/automaticFontMatchingV2Catalog";
import { createAutomaticFontPageCoordinatorV2 } from "../src/main/pipeline/automaticFontMatchingV2PageCoordinator";
import { attachRegisteredEditorialFonts } from "../src/main/pipeline/editorialRegisteredFonts";
import { STABLE_BALLOON_BODY_FONT_IDS } from "../src/main/pipeline/automaticFontMatchingV2PageFamily";
import { resolveFontChapterC18Style } from "../src/main/pipeline/fontChapterC18Apply";
import type { FontChapterC18Style } from "../src/main/pipeline/fontChapterC18Types";
import { registeredInkDistance } from "../src/renderer/src/lib/registeredFontMatch";
import {
  automaticFontChoicesSchema,
  canMatchRegisteredFont,
  editorialFontFaces,
} from "../src/shared/automaticFontChoices";
import { DEMOTED_BLOCK_FONTS } from "../src/shared/demotedBlockFonts";
import { FontLibrarySnapshotSchema } from "../src/shared/ipcContextSettingsContracts";
import {
  builtIn,
  makeBlock,
  makeItem,
  makePage,
  makeProfile,
} from "./helpers/automaticFontMatchingV2Fixtures";

const reference = "nanum-myeongjo";
const style: FontChapterC18Style = {
  fontId: reference,
  fontWeight: 700,
  groupId: reference + "/700",
  runtimeVersion: "editorial-reletter-v9",
};
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    if (dirname(dir) !== resolve(tmpdir()))
      throw Error("Invalid temporary root");
    rmSync(dir, { recursive: true, force: true });
  }
});

function testLibrary() {
  const fontsDir = mkdtempSync(join(resolve(tmpdir()), "editorial-fonts-"));
  dirs.push(fontsDir);
  const library = createCustomFontLibrary({
    getFontsDirectory: () => fontsDir,
    validateFontLoad: async () => {},
    reportError: vi.fn(),
  });
  const register = (name: string) =>
    library.registerCustomFontFromFile(
      resolve("src/renderer/src/assets/fonts", name),
    );
  function read() {
    const styles = new Map<string, FontChapterC18Style>([
      ["active", style],
      [
        "reviewed",
        { ...style, runtimeVersion: "editorial-confirmed-types-v1" },
      ],
      ["different", { ...style, fontWeight: 400, groupId: reference + "/400" }],
    ]);
    attachRegisteredEditorialFonts({ fontsDir }, styles);
    return styles;
  }
  return { library, register, read };
}

function choice(id: string, distance = 0) {
  return { id, distance, reference, weight: 700 };
}

function run(
  source: FontChapterC18Style | undefined,
  translatedText: string,
  locked = false,
) {
  const block = makeBlock({ translatedText, sourceText: "そうなの？" });
  const profile = makeProfile();
  if (locked)
    profile.userLocks.push({
      id: "manual",
      scope: {
        type: "block",
        chapterId: "chapter",
        pageId: makePage().id,
        blockId: block.id,
      },
      selection: { fontId: "jua", fontWeight: 400 },
      createdAt: "",
      updatedAt: "",
    });
  const decision = resolveAutomaticFontDecisionV2({
    block,
    item: makeItem("dialogue", 1),
    page: makePage(),
    options: {
      enabled: true,
      targetLanguage: "ko",
      workId: profile.workId,
      chapterId: "chapter",
      profile,
      candidates: [builtIn(reference), builtIn("jua")],
      pageCoordinator: {
        ...createAutomaticFontPageCoordinatorV2(),
        sourceStyleFor: () => source,
      },
    },
  });
  return applyAutomaticFontDecisionV2(block, decision);
}

describe("registered fonts in ordinary Korean translation", () => {
  it("preserves the page matcher's ordered set of ordinary faces", () => {
    expect([...STABLE_BALLOON_BODY_FONT_IDS]).toEqual([
      "nanum-gothic",
      "nanum-myeongjo",
      "nanum-barun-gothic",
      "seoul-namsan",
      "seoul-namsan-vertical",
      "seoul-hangang",
      "ridi-batang",
    ]);
  });

  it("keeps accent matches for titles and strong speech and tries the next cut for body", async () => {
    const { library, register, read } = testLibrary();
    const accent = await register("nanum-myeongjo-bold.ttf");
    const body = await register("nanum-myeongjo-regular.ttf");
    const limited = { ...choice(accent.id), emphasisOnly: true } as const;
    library.saveFontPreferences({ autoMatches: [limited] });
    const saved = FontLibrarySnapshotSchema.parse(
      library.getFontLibrarySnapshot(),
    );
    expect(saved.preferences.autoMatches).toEqual([limited]);
    expect(run(read().get("active"), "한글").fontFamily).toBe(reference);
    library.saveFontPreferences({
      autoMatches: [choice(body.id, 0.01), limited],
    });
    const styles = read();
    const resolveRole = (
      role: Parameters<typeof resolveFontChapterC18Style>[0]["role"],
    ) =>
      resolveFontChapterC18Style({
        role,
        pageId: "page",
        blockId: "block",
        translatedText: "한글",
        style: styles.get("active"),
        candidates: [builtIn(reference)],
      })?.fontId;
    for (const role of [
      "dialogue",
      "narration",
      "thought",
      "whisper",
      "unknown_needs_review",
    ] as const)
      expect(resolveRole(role)).toBe(body.id);
    for (const role of ["emphasis_dialogue", "shout", "sign_ui_title"] as const)
      expect(resolveRole(role)).toBe(accent.id);
    expect(run(styles.get("active"), "한글", true).fontFamily).toBe("jua");
  });

  it("reserves secondary matches for emphasis and gives a direct choice priority", async () => {
    const { library, register, read } = testLibrary();
    const accent = await register("ko/gaegu-regular.ttf");
    const ordinary = await register("nanum-myeongjo-bold.ttf");
    const secondary = {
      ...choice(accent.id, 0.01),
      emphasisOnly: true,
      emphasisAlternative: { reference, weight: 400, distance: 0.02 },
    } as const;
    expect(
      automaticFontChoicesSchema.safeParse([
        { ...secondary, emphasisOnly: undefined },
      ]).success,
    ).toBe(false);
    expect(
      automaticFontChoicesSchema.safeParse([
        {
          ...secondary,
          emphasisAlternative: {
            ...secondary.emphasisAlternative,
            weight: 500,
          },
        },
      ]).success,
    ).toBe(false);
    library.saveFontPreferences({ autoMatches: [secondary] });
    const only = read().get("different")?.registeredFontFor;
    expect(only?.("한글", false)).toBeUndefined();
    expect(only?.("한글", true)).toBe(accent.id);
    expect(only?.("한글…", true)).toBeUndefined();
    const direct = { ...choice(ordinary.id, 0.03), weight: 400 };
    library.saveFontPreferences({ autoMatches: [secondary, direct] });
    expect(library.readFontPreferences().autoMatches).toEqual([
      secondary,
      direct,
    ]);
    const both = read().get("different")?.registeredFontFor;
    expect(both?.("한글", true)).toBe(ordinary.id);
    expect(both?.("한글", false)).toBe(ordinary.id);
  });

  it("uses the registered cut at native CSS weight only in the measured slot", async () => {
    const { library, register, read } = testLibrary();
    const { id } = await register("nanum-myeongjo-bold.ttf");
    expect(run(read().get("active"), "한글").fontFamily).toBe(reference);
    library.saveFontPreferences({ autoMatches: [choice(id), choice(id)] });
    const snapshot = FontLibrarySnapshotSchema.parse(
      library.getFontLibrarySnapshot(),
    );
    expect(snapshot.preferences.autoMatches).toEqual([choice(id)]);
    const styles = read();
    expect(run(styles.get("active"), "[b]한글[/b]…")).toMatchObject({
      fontFamily: id,
      fontWeight: 400,
      bold: false,
    });
    expect(run(styles.get("different"), "한글")).toMatchObject({
      fontFamily: reference,
      fontWeight: 400,
    });
    expect(run(styles.get("reviewed"), "한글").fontFamily).toBe(reference);
    expect(run(styles.get("active"), "한글", true).fontFamily).toBe("jua");
    expect(run(styles.get("active"), "123!").fontFamily).toBe(reference);
    expect(run(styles.get("active"), "한글🦊").fontFamily).toBe(reference);
    library.removeCustomFont(id);
    expect(library.readFontPreferences().autoMatches).toBeUndefined();
    expect(run(read().get("active"), "한글").fontFamily).toBe(reference);
  });

  it("checks all translated glyphs before accepting the closest registered sample", async () => {
    const { library, register, read } = testLibrary();
    const closest = await register("ko/gaegu-regular.ttf");
    const full = await register("nanum-myeongjo-bold.ttf");
    const latin = await register("en/comic-neue.ttf");
    const matches = [
      choice(full.id, 0.02),
      choice(closest.id, 0.01),
      choice(latin.id),
    ];
    library.saveFontPreferences({ autoMatches: matches });
    const active = read().get("active");
    expect(run(active, "가나다").fontFamily).toBe(closest.id);
    expect(run(active, "가나다…").fontFamily).toBe(full.id);
    library.saveFontPreferences({ hiddenIds: [full.id], autoMatches: matches });
    expect(run(read().get("active"), "가나다…").fontFamily).toBe(reference);
    library.saveFontPreferences({
      autoMatches: [{ ...choice(full.id), weight: 500 }],
    });
    expect(library.readFontPreferences().autoMatches).toBeUndefined();
    expect(
      automaticFontChoicesSchema.safeParse([choice(full.id, 1)]).success,
    ).toBe(false);
    expect(
      DEMOTED_BLOCK_FONTS.every(
        (font) => !canMatchRegisteredFont(font.customId),
      ),
    ).toBe(true);
  });

  it("uses the next checked registration when the closest maps blank outlines", async () => {
    const { library, register, read } = testLibrary();
    const sparse = await register("ko/jua.ttf");
    const full = await register("ko/ridi-batang.otf");
    library.saveFontPreferences({
      autoMatches: [choice(sparse.id), choice(full.id, 0.02)],
    });
    const active = read().get("active");
    expect(run(active, "가나다 **한글**").fontFamily).toBe(sparse.id);
    expect(run(active, "한글 **쒹**").fontFamily).toBe(full.id);
    expect(run(active, "한글 쒹".normalize("NFD")).fontFamily).toBe(full.id);
    expect(run(active, "「한글」").fontFamily).toBe(full.id);
    expect(run(active, "쒹", true).fontFamily).toBe("jua");
    library.saveFontPreferences({ autoMatches: [choice(sparse.id)] });
    expect(run(read().get("active"), "가갂").fontFamily).toBe(reference);
  });

  it("retains spatial shape, stroke mass and a safe result for blank probes", () => {
    const sample = Float32Array.of(2, 1, 0);
    expect(registeredInkDistance(sample, sample)).toBe(0);
    expect(registeredInkDistance(sample, Float32Array.of(4, 2, 0))).toBeCloseTo(
      0.2,
    );
    expect(
      registeredInkDistance(sample, Float32Array.of(0, 1, 2)),
    ).toBeGreaterThan(0.2);
    expect(
      registeredInkDistance(new Float32Array(3), new Float32Array(3)),
    ).toBe(1);
  });
});

describe("render bank and real installed glyphs", () => {
  it("counts real Hangul outlines without changing the render bank or old profiles", () => {
    const faces = snapshotFontMatchingCandidates(
      loadBuiltInFontMatchingCandidates("ko", vi.fn()),
    );
    const raw = faces.map((face) => ({ ...face, emptyGlyphs: undefined }));
    expect(resolveFontMatchingV2CatalogVersion(faces)).toBe(
      resolveFontMatchingV2CatalogVersion(raw),
    );
    const syllables = Array.from({ length: 11172 }, (_, index) =>
      String.fromCharCode(0xac00 + index),
    ).join("");
    const all = assessAutomaticFontTranslations(faces, syllables);
    const counts = {
      dohyeon: 2437,
      "chosun-gungseo": 2932,
      jua: 2367,
      kkubulim: 2780,
      "shilla-culture": 2574,
      "black-han-sans": 2581,
      "gasoek-one": 2780,
      "nanum-barun-gothic": 11172,
      "nanum-myeongjo": 11172,
      "cafe24-gowoonbam": 11172,
    };
    for (const [id, count] of Object.entries(counts)) {
      const face = faces.find((f) => f.fontId === id);
      if (!face) throw new Error(id);
      expect(
        countFontCandidateCodePointsInRange(face, 0xac00, 0xd7a3),
        id,
      ).toBe(count);
      expect(all.find((f) => f.fontId === id)?.missingGlyphCount, id).toBe(0);
    }
    const limited = faces.filter((face) =>
      ["dohyeon", "black-han-sans", "gasoek-one"].includes(face.fontId),
    );
    const text = "**쒹**".normalize("NFD");
    expect(
      assessAutomaticFontTranslations(limited, text).map(
        (f) => f.missingGlyphCount,
      ),
    ).toEqual([1, 1, 1]);
  });
  it("isolates the job digest from changes to the caller's candidate and nested ranges", () => {
    const range: [number, number] = [65, 90];
    const source = [
      { ...builtIn("gaegu"), unicodeRanges: Object.freeze([range]) },
    ];
    const snapshot = snapshotFontMatchingCandidates(source);
    const initial = resolveFontMatchingV2CatalogVersion(source);
    expect(resolveFontMatchingV2CatalogVersion(snapshot)).toBe(initial);
    range[0]++;
    expect(resolveFontMatchingV2CatalogVersion(source)).not.toBe(initial);
    expect(resolveFontMatchingV2CatalogVersion(snapshot)).toBe(initial);
    expect(Object.isFrozen(snapshot[0].unicodeRanges[0])).toBe(true);
  });
  it("covers missing punctuation and modern syllables with installed companions only", () => {
    const candidates = loadBuiltInFontMatchingCandidates("ko", vi.fn());
    expect(candidates).toHaveLength(21);
    expect(editorialFontFaces).toHaveLength(38);
    const snapshot = snapshotFontMatchingCandidates(candidates);
    expect(snapshot[0].unicodeRanges).toBe(candidates[0].unicodeRanges);
    for (const id of [
      "gaegu",
      "black-han-sans",
      "gasoek-one",
      "shilla-culture",
    ]) {
      const text = id === "shilla-culture" ? "『한글』" : "『갂…힣』";
      const assessment = assessAutomaticFontTranslations(snapshot, text);
      expect(
        assessment.find((entry) => entry.fontId === id)?.glyphsRenderable,
      ).toBe(true);
      const primary = snapshot.filter((candidate) => candidate.fontId === id);
      expect(
        assessAutomaticFontTranslations(primary, text)[0].glyphsRenderable,
      ).toBe(false);
    }
  });
});
