import { describe, expect, it } from "vitest";
import { earlierEditorialReference } from "../src/main/pipeline/editorialReviewedPages";
import { makeBlock, makePage } from "./helpers/automaticFontMatchingV2Fixtures";
import { makeChapter } from "./helpers/workspacePointerFixtures";

describe("earlier editorial typography", () => {
  const block = makeBlock({
    fontFamily: "nanum-myeongjo",
    fontWeight: 700,
    bold: true,
  });
  const page = { ...makePage(), blocks: [block] };
  const chapter = { ...makeChapter(page), workId: "book", id: "earlier" };

  it("uses saved Codex typesetting and explicitly reviewed Korean text across distinct pages", () => {
    const prior = {
      ...chapter,
      pages: [
        { ...page, typesettingMethod: "codex" as const },
        {
          ...page,
          id: "second",
          blocks: [{ ...block, reviewStatus: "reviewed" as const }],
        },
        { ...page, id: "automatic" },
      ],
    };
    const selected = earlierEditorialReference([prior], "book", "next");
    expect(selected?.pages.map((p) => [p.id, p.blocks[0].fontWeight])).toEqual([
      [page.id, 700],
      ["second", 700],
    ]);
    expect(
      earlierEditorialReference([prior], "another", "next"),
    ).toBeUndefined();
    expect(
      earlierEditorialReference([prior], "book", prior.id),
    ).toBeUndefined();
  });

  it("does not reuse an old review flag after automatic typography rewrites the page", () => {
    const result = {
      status: "completed" as const,
      inputKey: "i",
      outputKey: "o",
    };
    const old = {
      ...page,
      typesettingMethod: "codex" as const,
      blocks: [{ ...block, reviewStatus: "reviewed" as const }],
      pageWorkflow: {
        runId: "run",
        planKey: "plan",
        findings: [],
        steps: { typography: result },
      },
    };
    expect(
      earlierEditorialReference(
        [{ ...chapter, pages: [old, { ...old, id: "two" }] }],
        "book",
        "next",
      ),
    ).toBeUndefined();
  });
});
