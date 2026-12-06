import { describe, expect, it } from "vitest";
import { editorialFontCrop } from "../src/main/pipeline/editorialFontCrop";
import { buildPreviousBlocksForPrompt } from "../src/main/pipeline/previousBlocksForPrompt";
import {
  makeBlock,
  makeItem,
  makePage,
} from "./helpers/automaticFontMatchingV2Fixtures";

describe("editorial font sampling on an existing block", () => {
  const item = makeItem(undefined, 1);
  const saved = { ...item.bbox, x: item.bbox.x + 0.42 };
  const page = { ...makePage(), blocks: [makeBlock({ bbox: saved })] };
  const options = {
    keepBlocksMode: true,
    previousBlocksForPrompt: buildPreviousBlocksForPrompt(page, [], {
      assignSequentialCandidateIds: true,
    }),
  };
  it("uses the fractional box that produced the reviewed crop", () => {
    expect(editorialFontCrop(page, options, item)).toEqual(saved);
  });
  it("uses fresh OCR for an actually different crop, source or unbound item", () => {
    const moved = { ...item, bbox: { ...item.bbox, w: item.bbox.w + 2 } };
    expect(editorialFontCrop(page, options, moved)).toBe(moved.bbox);
    expect(editorialFontCrop(page, options, { ...item, jp: "新しい" })).toBe(
      item.bbox,
    );
    expect(editorialFontCrop(page, options, { ...item, id: 7 })).toBe(
      item.bbox,
    );
    expect(
      editorialFontCrop(page, { ...options, keepBlocksMode: false }, item),
    ).toBe(item.bbox);
  });
  it("normalizes legacy pixel boxes against the actual image dimensions", () => {
    const pixelPage = {
      ...page,
      blocks: [
        makeBlock({
          bboxSpace: "pixels",
          bbox: { x: saved.x, y: 140, w: 200, h: 168 },
        }),
      ],
    };
    expect(editorialFontCrop(pixelPage, options, item)).toEqual(saved);
  });
});
