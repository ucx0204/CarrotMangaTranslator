/** @vitest-environment jsdom */
import React from "react";
import {
  RegionBatchBar,
  RegionBatchOverlays,
} from "../src/renderer/src/components/RegionBatchBar";
import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useWorkspaceRegionSelectionHandlers } from "../src/renderer/src/hooks/useWorkspaceRegionSelectionHandlers";
import { createWorkspaceInteractionPreviewStore } from "../src/renderer/src/lib/workspaceInteractionPreview";
import type { RegionSelectionState } from "../src/renderer/src/lib/appHelpers";
import {
  regionBatchState,
  addRegion,
} from "../src/renderer/src/lib/regionBatchSelection";
import { makePage } from "./helpers/workspacePointerFixtures";

afterEach(cleanup);
function setup() {
  const page = makePage({});
  const stageRef = { current: document.createElement("div") };
  const interactionPreviewStore = createWorkspaceInteractionPreviewStore();
  const translateSelectedRegion = vi.fn(async () => {});
  const initial = addRegion(
    { items: [], pageId: page.id, selectedId: null },
    { x: 50, y: 50, w: 100, h: 100 },
  );
  const hook = renderHook(
    ({ pageId }) => {
      const [regionSelection, setRegionSelection] =
        React.useState<RegionSelectionState | null>(regionBatchState(initial));
      const handlers = useWorkspaceRegionSelectionHandlers({
        getImagePointerRect: () => ({
          width: 1000,
          height: 1000,
          left: 0,
          top: 0,
        }),
        jobActive: false,
        pushStatus: vi.fn(),
        selectedPage: { ...page, id: pageId },
        regionTranslationReady: true,
        setInpaintingTool: vi.fn(),
        setSelectedBlockId: vi.fn(),
        regionSelection,
        setRegionSelection,
        stageRef,
        interactionPreviewStore,
        translateSelectedRegion,
      });
      return { handlers, batch: regionSelection?.batch };
    },
    { initialProps: { pageId: page.id } },
  );
  const frame = document.createElement("div");
  frame.dataset.regionId = initial.items[0].id;
  const handle = document.createElement("button");
  handle.dataset.resizeHandle = "se";
  frame.append(handle);
  function pointer(
    kind: "Down" | "Move" | "Up" | "Cancel",
    x: number,
    y: number,
    target: HTMLElement = stageRef.current,
  ) {
    const event = {
      type: "pointer" + kind.toLowerCase(),
      target: target as EventTarget,
      clientX: x,
      clientY: y,
      pointerId: 1,
      button: 0,
      stopPropagation: () => {},
      preventDefault: () => {},
    };
    act(() => {
      hook.result.current.handlers[
        `onRegionPointer${kind === "Cancel" ? "Up" : kind}`
      ](event as React.PointerEvent);
    });
  }
  return {
    pointer,
    frame,
    handle,
    hook,
    translateSelectedRegion,
    batch: () => hook.result.current.batch,
  };
}

it("adds, numbers, deletes, moves and resizes the selected region without launching a single job", () => {
  const { pointer, frame, handle, batch, translateSelectedRegion } = setup();
  pointer("Down", 200, 200);
  pointer("Up", 400, 500);
  expect(batch()?.items.map((item) => item.number)).toEqual([1, 2]);
  fireEvent.keyDown(window, { key: "Delete" });
  expect(batch()?.items).toHaveLength(1);
  pointer("Down", 55, 55, frame);
  pointer("Up", 75, 85);
  expect(batch()?.items[0].bbox).toEqual({ x: 70, y: 80, w: 100, h: 100 });
  pointer("Down", 170, 180, handle);
  pointer("Up", 260, 330);
  expect(batch()?.items[0].bbox).toEqual({ x: 70, y: 80, w: 190, h: 250 });
  expect(translateSelectedRegion).not.toHaveBeenCalled();
});
it("restores the region after a cancelled pointer drag", () => {
  const { pointer, frame, batch } = setup();
  pointer("Down", 70, 70, frame);
  pointer("Move", 120, 120);
  expect(batch()?.items[0].bbox.x).toBe(100);
  pointer("Cancel", 130, 130);
  expect(batch()?.items[0].bbox.x).toBe(50);
});
it("rolls back only the active drag on first Escape, then leaves the tool", () => {
  const { pointer, frame, batch } = setup();
  pointer("Down", 70, 70, frame);
  pointer("Move", 120, 120);
  expect(batch()?.items[0].bbox.x).toBe(100);
  fireEvent.keyDown(window, { key: "Escape" });
  pointer("Up", 130, 130);
  expect(batch()?.items[0].bbox.x).toBe(50);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(batch()).toBeUndefined();
});
it("never finishes a previous page's drag after a page switch", () => {
  const { pointer, hook, batch, translateSelectedRegion } = setup();
  pointer("Down", 300, 300);
  hook.rerender({ pageId: "next" });
  pointer("Up", 600, 600);
  expect(batch()?.items).toHaveLength(1);
  expect(translateSelectedRegion).not.toHaveBeenCalled();
});
it("operates the production toolbar and retry overlay using the original selection numbers", () => {
  const change = vi.fn();
  const run = vi.fn(async () => {});
  const bbox = { x: 40, y: 40, w: 160, h: 70 };
  const first = addRegion({ items: [], selectedId: null, pageId: "p" }, bbox);
  const selection = addRegion(first, { ...bbox, x: 550 });
  const controls = { selection, change, run, disabled: false };
  const view = render(
    <>
      <RegionBatchBar {...controls} />
      <RegionBatchOverlays {...controls} />
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "1번 영역" }));
  expect(change).toHaveBeenLastCalledWith({
    ...selection,
    selectedId: first.selectedId,
  });
  for (const name of ["마지막 선택 취소", "선택 삭제"]) {
    fireEvent.click(screen.getByRole("button", { name }));
    expect(change).toHaveBeenLastCalledWith(first);
  }
  fireEvent.click(screen.getByRole("button", { name: "전체 해제" }));
  expect(change).toHaveBeenLastCalledWith(
    expect.objectContaining({ items: [], selectedId: null }),
  );
  fireEvent.click(screen.getByRole("button", { name: "선택 영역 2개 번역" }));
  expect(run).toHaveBeenCalledTimes(1);
  view.rerender(
    <RegionBatchBar
      {...controls}
      selection={{
        ...selection,
        items: selection.items.slice(1),
        summary: { done: 0, empty: 1, failed: 1 },
      }}
    />,
  );
  expect(screen.getByText("2번 영역의 번역에 실패했습니다.")).toBeTruthy();
  expect(screen.getByText("글자가 없는 영역 1개")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "실패한 영역 다시 번역" }),
  );
  expect(run).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "닫기" }));
  expect(change).toHaveBeenLastCalledWith(null);
  view.rerender(
    <RegionBatchBar
      {...controls}
      selection={{
        ...selection,
        items: [],
        summary: { done: 1, empty: 1, failed: 0 },
      }}
    />,
  );
  expect(
    screen.queryByRole("button", { name: "실패한 영역 다시 번역" }),
  ).toBeNull();
});
