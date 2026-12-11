import { expect, it } from "vitest";
import { moveChapterSelection } from "../src/renderer/src/lib/chapterBulkSelection";

it.each([
  { chapterIds: [], target: "b" },
  { chapterIds: ["a", "removed"], target: "b" },
  { chapterIds: ["a", "c"], target: "c" },
  { chapterIds: ["a", "c"], target: "removed" },
])(
  "preserves the order for an invalid drop of $chapterIds at $target",
  ({ chapterIds, target }) => {
    const order = ["a", "b", "c"];
    expect(
      moveChapterSelection(order, { chapterIds, edge: "before" }, target),
    ).toBe(order);
  },
);
