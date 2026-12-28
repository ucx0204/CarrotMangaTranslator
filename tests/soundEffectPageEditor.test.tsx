// @vitest-environment jsdom
import React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSoundEffectPageEditor } from "../src/renderer/src/components/useSoundEffectPageEditor";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("discards a cancelled creation draft and ignores its later pointerup", () => {
  const editor = fixture();
  editor.begin(1, 100, 200);
  editor.dispatch("pointermove", 1, 400, 600);
  expect(editor.result.current.creationBbox).toEqual({
    x: 100,
    y: 200,
    w: 300,
    h: 400,
  });

  editor.dispatch("pointercancel", 1, 400, 600);
  expect(editor.result.current.creationBbox).toBeNull();
  expect(editor.result.current.suppressClickRef.current).toBe(false);
  expect(editor.onCreateRegion).not.toHaveBeenCalled();
  expect(editor.onUpdateRegion).not.toHaveBeenCalled();

  editor.dispatch("pointerup", 1, 400, 600);
  editor.dispatch("pointermove", 1, 500, 700);
  expect(editor.onCreateRegion).not.toHaveBeenCalled();
  expect(editor.result.current.creationBbox).toBeNull();
});

it("commits a normal creation exactly once on pointerup", () => {
  const editor = fixture();
  editor.begin(1, 100, 200);
  editor.dispatch("pointermove", 1, 400, 600);
  editor.dispatch("pointerup", 1, 400, 600);
  expect(editor.onCreateRegion).toHaveBeenCalledExactlyOnceWith({
    x: 100,
    y: 200,
    w: 300,
    h: 400,
  });
  expect(editor.onUpdateRegion).not.toHaveBeenCalled();
  expect(editor.result.current.creationBbox).toBeNull();
  editor.dispatch("pointerup", 1, 400, 600);
  expect(editor.onCreateRegion).toHaveBeenCalledOnce();
});

it("ignores another pointer's move, cancellation and release without losing the active draft", () => {
  const editor = fixture();
  editor.begin(1, 100, 200);
  editor.dispatch("pointermove", 2, 900, 900);
  expect(editor.result.current.creationBbox).toBeNull();
  editor.dispatch("pointermove", 1, 400, 600);
  const draft = editor.result.current.creationBbox;
  editor.dispatch("pointercancel", 2, 900, 900);
  editor.dispatch("pointerup", 2, 900, 900);
  expect(editor.result.current.creationBbox).toEqual(draft);
  expect(editor.onCreateRegion).not.toHaveBeenCalled();
  editor.dispatch("pointerup", 1, 400, 600);
  expect(editor.onCreateRegion).toHaveBeenCalledExactlyOnceWith({
    x: 100,
    y: 200,
    w: 300,
    h: 400,
  });
});

it.each([1000, 1600, 2400, 12000])(
  "suppresses activation on a single-pixel translation at %ipx",
  (height) => {
    const editor = fixture(height);
    const pointerId = 8;
    const nativeEvent = pointer("pointerdown", pointerId, 200, 200);
    const bbox = { x: 100, y: 120, w: 100, h: 100 };
    act(() =>
      editor.result.current.beginMove(
        { pointerId, nativeEvent } as React.PointerEvent,
        "FX",
        bbox,
      ),
    );
    editor.dispatch("pointermove", pointerId, 200, 201);
    editor.dispatch("pointerup", pointerId, 200, 201);
    expect(editor.onUpdateRegion).toHaveBeenCalledExactlyOnceWith("FX", {
      ...bbox,
      y: expect.closeTo(120 + 1000 / height, 9),
    });
    expect(editor.result.current.suppressClickRef.current).toBe(true);
  },
);

function fixture(height = 1000) {
  const stage = document.createElement("div");
  vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1000, height),
  );
  const stageRef = { current: stage };
  const visualSize = { width: 1000, height };
  const onCreateRegion = vi.fn();
  const onUpdateRegion = vi.fn();
  const { result } = renderHook(() =>
    useSoundEffectPageEditor({
      stageRef,
      visualSize,
      onCreateRegion,
      onUpdateRegion,
    }),
  );
  return {
    result,
    onCreateRegion,
    onUpdateRegion,
    begin: (pointerId: number, clientX: number, clientY: number) => {
      const nativeEvent = pointer("pointerdown", pointerId, clientX, clientY);
      act(() =>
        result.current.beginCreate({
          pointerId,
          nativeEvent,
        } as React.PointerEvent),
      );
    },
    dispatch: (
      type: string,
      pointerId: number,
      clientX: number,
      clientY: number,
    ) => {
      act(() =>
        window.dispatchEvent(pointer(type, pointerId, clientX, clientY)),
      );
    },
  };
}

function pointer(
  type: string,
  pointerId: number,
  clientX: number,
  clientY: number,
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    clientX,
    clientY,
    button: 0,
  });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  return event;
}

it("leaves a stationary press and a clamped press available to toggle", () => {
  const editor = fixture(3200),
    pointerId = 9;
  const start = () =>
    act(() =>
      editor.result.current.beginMove(
        {
          pointerId,
          nativeEvent: pointer("pointerdown", pointerId, 200, 200),
        } as React.PointerEvent,
        "FX",
        { x: 0, y: 0, w: 100, h: 100 },
      ),
    );
  for (const point of [200, 199]) {
    start();
    editor.dispatch("pointermove", pointerId, point, point);
    editor.dispatch("pointerup", pointerId, point, point);
    expect(editor.result.current.suppressClickRef.current).toBe(false);
  }
  start();
  editor.dispatch("pointermove", pointerId, 201, 201);
  editor.dispatch("pointermove", pointerId, 200, 200);
  editor.dispatch("pointerup", pointerId, 200, 200);
  expect(editor.result.current.suppressClickRef.current).toBe(true);
  // A subsequent real gesture cannot be eaten if the browser did not click.
  start();
  expect(editor.result.current.suppressClickRef.current).toBe(false);
  editor.dispatch("pointerup", pointerId, 200, 200);
  expect(editor.result.current.suppressClickRef.current).toBe(false);
});

it("does not let a second pointer take over a drawing", () => {
  const editor = fixture();
  editor.begin(1, 200, 120);
  const other = {
    pointerId: 2,
    nativeEvent: pointer("pointerdown", 2, 70, 80),
  } as React.PointerEvent;
  const bbox = { x: 0, y: 0, w: 80, h: 70 };
  editor.begin(2, 110, 102);
  editor.result.current.beginMove(other, "FX", bbox);
  editor.result.current.beginResize(other, "FX", bbox, "e");
  editor.dispatch("pointermove", 2, 91, 61);
  editor.dispatch("pointerup", 2, 91, 61);
  editor.dispatch("pointermove", 1, 370, 490);
  editor.dispatch("pointerup", 1, 370, 490);
  expect(editor.onCreateRegion).toHaveBeenCalledExactlyOnceWith({
    x: 200,
    y: 120,
    w: 170,
    h: 370,
  });
  expect(editor.onUpdateRegion).not.toHaveBeenCalled();
  editor.begin(3, 140, 199);
  editor.dispatch("pointerup", 3, 140, 199);
  expect(editor.onCreateRegion).toHaveBeenCalledTimes(1);
});

it("does not write a clamped or unrelated keyboard edit", () => {
  const editor = fixture();
  const region = { id: "FX", bbox: { x: 0, y: 0, w: 80, h: 70 } };
  const event = (key: string) =>
    ({
      key,
      nativeEvent: new KeyboardEvent("keydown", { key }),
      preventDefault: () => {},
      stopPropagation: () => {},
    }) as React.KeyboardEvent<HTMLButtonElement>;
  const step = (key: string) =>
    editor.result.current.step(
      event(key),
      { width: 500, height: 1000 },
      region,
    );
  step("ArrowLeft");
  step("Tab");
  editor.begin(1, 100, 60);
  step("ArrowRight");
  expect(editor.onUpdateRegion).not.toHaveBeenCalled();
  editor.dispatch("pointercancel", 1, 100, 60);
});
