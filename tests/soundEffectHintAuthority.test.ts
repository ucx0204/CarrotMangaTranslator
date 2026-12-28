import { describe, expect, it } from "vitest";
import type { MangaPage } from "../src/shared/libraryTypes";
import {
  soundEffectDrawingHints,
  type SoundEffectReview,
} from "../src/shared/soundEffectReview";
import { SoundEffectReviewSchema } from "../src/shared/ipcSoundEffectReviewSchemas";
import {
  makePage,
  makeBlock,
  makeChapter,
} from "./helpers/workspacePointerFixtures";
import {
  countChapterPendingSoundEffectRegions,
  resolveStoredSoundEffectTargets,
} from "../src/main/jobs/soundEffectTranslationTargets";
import {
  createPageRevision,
  createSoundEffectReviewPageRevision,
} from "../src/shared/pageRevision";
import { applySoundEffectReviewDraft } from "../src/main/libraryStore/librarySoundEffectReviewDraft";
import { restoreSoundEffectReviewPage } from "../src/main/libraryStore/librarySoundEffectRestore";
import { applyResolvedSoundEffectEntries } from "../src/main/libraryStore/librarySoundEffectMutations";
import { inspectTranslationSavedQuality } from "../src/main/application/mcpTranslationQuality";
import {
  createSoundEffectDraftPages,
  buildPrepareRequest,
} from "../src/renderer/src/components/soundEffectTranslationDraft";
import {
  restoreSoundEffectDraftPages,
  buildRestoreSoundEffectReviewRequest,
} from "../src/renderer/src/components/soundEffectReviewRestoreDraft";
import { summarizeSoundEffectReviewChapter } from "../src/renderer/src/lib/soundEffectReviewRegions";
import {
  captureSoundEffectPage,
  restoreSoundEffectPage,
} from "../src/shared/soundEffectPageSnapshot";

const bbox = { x: 80, y: 100, w: 90, h: 180 };
const overlap = { ...bbox, x: 169 };
const safe = { ...bbox, x: 650 };
const now = "2026-01-01T00:00:00.000Z";
const id = "manual-dcf087c4-53a8-4cc4-951e-3cdc53c40191";
function fixture(): SoundEffectReview {
  return {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: [{ id: "FX1", bbox: safe, detectorConfidence: 0.83 }],
    manualRegions: [],
    resolvedRegions: [],
    regionOverrides: [],
  };
}
const page = (): MangaPage => ({
  ...makePage(),
  blocks: [],
  soundEffectReview: fixture(),
});
function all(value: MangaPage) {
  const chapter = makeChapter(value);
  return resolveStoredSoundEffectTargets(chapter, {
    chapterId: chapter.id,
    targets: [
      {
        pageId: value.id,
        pageRevision: createSoundEffectReviewPageRevision(value),
      },
    ],
    inpaintAfterTranslation: true,
  })[0].regions.map((r) => r.id);
}

describe("the review ledger and ignored drawing guides", () => {
  it("keeps old schemas, ordinary revisions and unnamed translation scopes unchanged", () => {
    const item = page();
    const prior = fixture();
    const old = { ...item, soundEffectReview: prior };
    expect(createPageRevision(item)).toBe(createPageRevision(old));
    expect(createSoundEffectReviewPageRevision(item)).toBe(
      createSoundEffectReviewPageRevision(old),
    );
    expect(SoundEffectReviewSchema.parse(prior)).toStrictEqual(prior);
    expect(
      SoundEffectReviewSchema.parse(JSON.parse(JSON.stringify(fixture()))),
    ).toEqual(fixture());
    expect(
      SoundEffectReviewSchema.safeParse({
        ...prior,
        drawingHints: Array(5).fill(bbox),
      }).success,
    ).toBe(false);
    for (const contractVersion of [1, 2]) {
      const legacy = {
        contractVersion,
        producer: prior.producer,
        regions: prior.regions,
        ...(contractVersion === 2 ? { resolvedRegions: [] } : {}),
      };
      expect(SoundEffectReviewSchema.parse(legacy)).toEqual(prior);
    }
    expect(summarizeSoundEffectReviewChapter([item])).toEqual(
      summarizeSoundEffectReviewChapter([old]),
    );
    expect(inspectTranslationSavedQuality(item)).toEqual(
      inspectTranslationSavedQuality(old),
    );
    expect(all(item)).toEqual(["FX1"]);
    expect(countChapterPendingSoundEffectRegions(makeChapter(item))).toBe(1);
    item.soundEffectReview = { ...fixture(), regions: [] };
    expect(() => all(item)).toThrow("번역할 효과음이 남아 있지 않습니다");
    expect(countChapterPendingSoundEffectRegions(makeChapter(item))).toBe(0);
    expect(inspectTranslationSavedQuality(item).pendingSoundEffects).toBe(0);
    expect(
      buildPrepareRequest(
        "chapter",
        createSoundEffectDraftPages(makeChapter(item)),
      ).pages,
    ).toEqual([]);
  });
  it("rejects a one-unit overlap with any source, destination or other drawing, including edits and ignores", () => {
    const r = fixture();
    expect(soundEffectDrawingHints(r, [])).toEqual([]);
    expect(soundEffectDrawingHints(r, [], [], [bbox, overlap])).toEqual([]);
    expect(
      soundEffectDrawingHints(
        r,
        [],
        [],
        [
          { ...bbox, w: 3 },
          { ...safe, h: 3 },
        ],
      ),
    ).toEqual([]);
    expect(soundEffectDrawingHints(undefined, [], [], [bbox])).toEqual([]);
    expect(soundEffectDrawingHints(r, [], [], [bbox])).toEqual([bbox]);
    const near = { ...r.regions[0], bbox: overlap };
    for (const review of [
      { ...r, producer: "hunyuan-regions-v1" as const },
      { ...r, regions: [near], dismissedRegionIds: [near.id] },
      {
        ...r,
        regions: [near],
        resolvedRegions: [{ regionId: near.id, blockId: "x", resolvedAt: now }],
      },
      {
        ...r,
        regionOverrides: [{ regionId: near.id, bbox: overlap, updatedAt: now }],
      },
      {
        ...r,
        manualRegions: [
          { id, bbox: overlap, detectorConfidence: 1 as const, createdAt: now },
        ],
      },
    ])
      expect(soundEffectDrawingHints(review, [], [], [bbox])).toEqual([]);
    expect(soundEffectDrawingHints(r, [{ bbox: overlap }], [], [bbox])).toEqual(
      [],
    );
    expect(
      soundEffectDrawingHints(
        r,
        [{ bbox: safe, renderBbox: overlap }],
        [],
        [bbox],
      ),
    ).toEqual([]);
    expect(
      soundEffectDrawingHints(
        r,
        [{ bbox: safe, bboxSpace: "pixels" }],
        [],
        [bbox],
      ),
    ).toEqual([]);
    expect(
      soundEffectDrawingHints(
        r,
        [{ bbox: safe, renderBboxSpace: "pixels" }],
        [],
        [bbox],
      ),
    ).toEqual([]);
    expect(soundEffectDrawingHints(r, [], [{ bbox: overlap }], [bbox])).toEqual(
      [],
    );
    expect(
      soundEffectDrawingHints(
        r,
        [],
        [{ bbox: safe, originalBbox: overlap }],
        [bbox],
      ),
    ).toEqual([]);
  });
  it("persists one explicitly added drawing, restores the real decision and never resurrects the guide", () => {
    const initial = page();
    const chapter = {
      ...makeChapter(initial),
      drawingGuides: [{ pageId: initial.id, runId: "r", boxes: [bbox] }],
    };
    const prior = captureSoundEffectPage(initial);
    const request = buildPrepareRequest(
      chapter.id,
      createSoundEffectDraftPages(chapter),
    ).pages[0];
    const added = {
      ...initial,
      ...applySoundEffectReviewDraft(
        initial,
        {
          ...request,
          addedRegions: [{ regionId: id, bbox }],
          includedRegionIds: [id],
          excludedRegionIds: ["FX1"],
        },
        now,
      ).page,
    };
    expect(all(added)).toEqual(["FX1", id]);
    expect(
      soundEffectDrawingHints(added.soundEffectReview, [], [], [bbox]),
    ).toEqual([]);
    const dismissed = {
      ...added,
      ...applySoundEffectReviewDraft(
        added,
        { ...request, dismissedRegionIds: [id] },
        now,
      ).page,
    };
    expect(all(dismissed)).toEqual(["FX1"]);
    expect(
      soundEffectDrawingHints(dismissed.soundEffectReview, [], [], [bbox]),
    ).toEqual([]);
    const current = createSoundEffectDraftPages(makeChapter(dismissed));
    const saved = buildRestoreSoundEffectReviewRequest(chapter.id, current);
    expect(saved.pages[0].regionIds).toEqual([id]);
    const restored = {
      ...dismissed,
      ...restoreSoundEffectReviewPage(dismissed, saved.pages[0], now),
    };
    const drafts = restoreSoundEffectDraftPages(current, makeChapter(restored));
    expect(drafts[0].regions.map((r) => r.id)).toEqual(["FX1", id]);
    const updated = {
      ...restored,
      ...applyResolvedSoundEffectEntries(
        restored,
        [
          {
            regionId: id,
            block: makeBlock(false, {
              id: "sound",
              textRole: "sound",
              bbox,
              translatedText: "쿵",
            }),
          },
        ],
        now,
      ),
    };
    expect(all(updated)).toEqual(["FX1"]);
    expect(
      soundEffectDrawingHints(
        updated.soundEffectReview,
        updated.blocks,
        [],
        [bbox],
      ),
    ).toEqual([]);
    expect(restoreSoundEffectPage(updated, prior).soundEffectReview).toEqual(
      initial.soundEffectReview,
    );
  });
});
