/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConditionalBatchResultsCard } from "../src/renderer/src/components/ConditionalBatchResultsCard";
import { createConditionalBatchPreview } from "../src/shared/conditionalBatchEngine";
import { batchChapter, sizeDraft } from "./fixtures/conditionalBatch";

afterEach(cleanup);

function resultNavigation() {
  const preview = createConditionalBatchPreview(
    batchChapter(),
    { kind: "chapter" },
    sizeDraft(),
  );
  const results = Array.from({ length: 101 }, (_, index) => ({
    ...preview.results[0],
    key: String(index + 1),
  }));
  const onSelectResult = vi.fn();
  const onToggleResult = vi.fn();
  function panel(current: number, count = results.length) {
    return (
      <ConditionalBatchResultsCard
        preview={{
          ...preview,
          results: results.slice(0, count),
          matchedCount: count,
        }}
        currentResult={results[current - 1] ?? null}
        currentResultIndex={Math.max(0, current - 1)}
        excludedResultKeys={new Set(["101"])}
        onMoveResult={vi.fn()}
        onSelectResult={onSelectResult}
        onSetAllResultsIncluded={vi.fn()}
        onToggleResult={onToggleResult}
      />
    );
  }
  const { rerender } = render(panel(99));
  return {
    show: (current: number, count?: number) => rerender(panel(current, count)),
    onSelectResult,
    onToggleResult,
  };
}

it("keeps the selected result visible and its original number across the 100-row boundary", () => {
  const { show, onSelectResult, onToggleResult } = resultNavigation();
  const list = screen.getByRole("list", { name: "결과 목록" });
  const active = () => list.querySelector('[aria-current="true"]');
  expect(list.children).toHaveLength(100);
  expect(active()?.getAttribute("aria-posinset")).toBe("99");
  const reveal = vi.fn();
  Object.defineProperty(list.children[99], "scrollIntoView", { value: reveal });
  show(100);
  expect(reveal).toHaveBeenCalledWith({ block: "nearest" });
  expect(active()?.getAttribute("aria-posinset")).toBe("100");
  const previous = screen.getByText("이전 페이지");
  const next = screen.getByText("다음 페이지");
  fireEvent.click(next);
  expect(onSelectResult).toHaveBeenCalledWith(
    expect.objectContaining({ key: "101" }),
  );
  show(101);
  expect(list.children).toHaveLength(1);
  expect(active()?.getAttribute("aria-posinset")).toBe("101");
  expect(active()?.getAttribute("aria-setsize")).toBe("101");
  expect(active()?.getAttribute("data-included")).toBe("false");
  const last = screen.getByLabelText("101번 결과 포함");
  expect(last).toHaveProperty("checked", false);
  fireEvent.click(last);
  expect(onToggleResult).toHaveBeenCalledWith("101", true);
  fireEvent.click(previous);
  expect(onSelectResult).toHaveBeenLastCalledWith(
    expect.objectContaining({ key: "1" }),
  );
  show(1);
  expect(active()?.getAttribute("aria-posinset")).toBe("1");
  expect(list.children).toHaveLength(100);
});

it("drops the extra controls when a refreshed preview fits in one page, then empties", () => {
  const { show } = resultNavigation();
  show(101);
  show(100, 100);
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(screen.getByText("적용 대상 100/100")).toBeTruthy();
  show(1, 1);
  expect(screen.getByRole("button", { name: "이전 변경 후보" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(screen.getByRole("button", { name: "다음 변경 후보" })).toHaveProperty(
    "disabled",
    true,
  );
  show(0, 0);
  expect(screen.queryByRole("list")).toBeNull();
  expect(screen.getByText("적용 대상 0/0")).toBeTruthy();
});
