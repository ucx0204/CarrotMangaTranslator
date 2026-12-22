/** @vitest-environment jsdom */

import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShortcutsSettingsPanel } from "../src/renderer/src/components/settingsModal/ShortcutsSettingsPanel";

afterEach(cleanup);

describe("shortcut settings labels", () => {
  it("finds the fixed chapter keys by label and by shortcut without offering to rebind them", () => {
    render(<ShortcutsSettingsPanel overrides={{}} onChange={vi.fn()} />);
    const search = screen.getByRole("searchbox");
    for (const value of ["화 선택", "Alt+↑", "Alt+ArrowDown"]) {
      fireEvent.change(search, { target: { value } });
      const row =
        screen.getByText("화 선택 목록에서 선택한 화 이동").parentElement;
      expect(row?.textContent).toContain("Alt↑/Alt↓");
      expect(row?.querySelector("button")).toBeNull();
    }
  });

  it("uses the canonical renderer catalog for dynamic actions", () => {
    render(<ShortcutsSettingsPanel overrides={{}} onChange={vi.fn()} />);

    expect(screen.getByText("이전 페이지")).not.toBeNull();
    expect(screen.getByText("다음 페이지")).not.toBeNull();
    expect(screen.getByText("사각 지우개")).not.toBeNull();
    expect(
      screen.queryByText("settings.shortcuts.actions.page-previous"),
    ).toBeNull();
  });

  it("shows the unified primary keys and their built-in aliases", () => {
    render(<ShortcutsSettingsPanel overrides={{}} onChange={vi.fn()} />);

    expect(screen.queryByLabelText("단축키 프로필")).toBeNull();
    const selectTool = screen.getByRole("button", {
      name: "선택 도구 단축키 변경",
    });
    expect(within(selectTool).getByText("S")).not.toBeNull();
    expect(within(selectTool).getByText("1")).not.toBeNull();

    const chrome = screen.getByRole("button", {
      name: "배경/테두리 표시 전환 단축키 변경",
    });
    expect(within(chrome).getByText("Shift")).not.toBeNull();
    expect(within(chrome).getByText("B")).not.toBeNull();
  });

  it("rejects a conflict without clearing or moving the existing shortcut", () => {
    const onChange = vi.fn();
    render(<ShortcutsSettingsPanel overrides={{}} onChange={onChange} />);
    const blockToggle = screen.getByRole("button", {
      name: "블록 표시 전환 단축키 변경",
    });

    fireEvent.click(blockToggle);
    fireEvent.keyDown(window, { key: "ㅠ", code: "KeyB" });

    expect(onChange).not.toHaveBeenCalled();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(
      "B 키는 이미 ‘페인트 브러시’에 지정돼 있습니다.",
    );
    expect(alert.querySelector("kbd")?.textContent).toBe("B");
    expect(within(blockToggle).getByText("V")).not.toBeNull();
  });
});

describe("shortcut wheel capture", () => {
  it("names the conflicting wheel gesture and its owner without changing the binding", () => {
    const onChange = vi.fn();
    render(
      <ShortcutsSettingsPanel
        overrides={{ "zoom-in": "alt+wheelup" }}
        onChange={onChange}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "이미지 축소 단축키 변경" }),
    );
    fireEvent.wheel(window, { altKey: true, deltaX: 0, deltaY: -120 });

    expect(screen.getByRole("alert").textContent).toBe(
      "Alt+Wheel ↑ 동작은 이미 ‘이미지 확대’에 지정돼 있습니다.",
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  it("captures modified wheel gestures for zoom actions", () => {
    const onChange = vi.fn();
    render(<ShortcutsSettingsPanel overrides={{}} onChange={onChange} />);

    fireEvent.click(
      screen.getByRole("button", { name: "이미지 확대 단축키 변경" }),
    );
    fireEvent.wheel(window, { altKey: true, deltaX: 0, deltaY: -120 });

    expect(onChange).toHaveBeenCalledWith({
      "zoom-in": "alt+wheelup",
    });
  });

  it("does not capture wheel gestures for non-zoom actions", () => {
    const onChange = vi.fn();
    render(<ShortcutsSettingsPanel overrides={{}} onChange={onChange} />);

    fireEvent.click(
      screen.getByRole("button", { name: "블록 표시 전환 단축키 변경" }),
    );
    fireEvent.wheel(window, { deltaX: 0, deltaY: 120 });

    expect(onChange).not.toHaveBeenCalled();
  });

  it("renders saved wheel gestures as readable shortcut tokens", () => {
    render(
      <ShortcutsSettingsPanel
        overrides={{ "zoom-out": "ctrl+shift+wheeldown" }}
        onChange={vi.fn()}
      />,
    );

    const binding = screen.getByRole("button", {
      name: "이미지 축소 단축키 변경",
    });
    expect(within(binding).getByText("Ctrl")).not.toBeNull();
    expect(within(binding).getByText("Shift")).not.toBeNull();
    expect(within(binding).getByText("Wheel ↓")).not.toBeNull();
  });
});

it("clears and restores one shortcut without changing unrelated overrides", () => {
  const onChange = vi.fn();
  const { rerender } = render(
    <ShortcutsSettingsPanel
      overrides={{ "toggle-text-blocks": "alt+v", "zoom-in": "alt+wheelup" }}
      onChange={onChange}
    />,
  );
  const button = screen.getByRole("button", {
    name: "블록 표시 전환 단축키 변경",
  });
  const row = button.closest(".shortcut-binding-row");
  if (!(row instanceof HTMLElement)) throw new Error("Missing shortcut row");
  fireEvent.click(within(row).getByRole("button", { name: "비우기" }));
  expect(onChange).toHaveBeenLastCalledWith({
    "toggle-text-blocks": "",
    "zoom-in": "alt+wheelup",
  });
  rerender(
    <ShortcutsSettingsPanel
      overrides={{ "toggle-text-blocks": "", "zoom-in": "alt+wheelup" }}
      onChange={onChange}
    />,
  );
  fireEvent.click(within(row).getByRole("button", { name: "기본값" }));
  expect(document.activeElement).toBe(button);
  expect(onChange).toHaveBeenLastCalledWith({ "zoom-in": "alt+wheelup" });
});

describe("shortcut search and conflict recovery", () => {
  it("searches translated names, effective combos and aliases, restoring the list on Escape", () => {
    const onChange = vi.fn();
    render(
      <ShortcutsSettingsPanel
        overrides={{ "history-undo": "alt+z" }}
        onChange={onChange}
      />,
    );
    const search = screen.getByRole("searchbox", { name: "명령 검색" });
    const find = (value: string) =>
      fireEvent.change(search, { target: { value } });
    find(" 실행취소 ");
    expect(screen.getByText("실행 취소")).toBeTruthy();
    expect(screen.queryByText("다시 실행")).toBeNull();
    find("ctrl+z");
    expect(screen.getByRole("status").textContent).toBe(
      "일치하는 명령이 없습니다.",
    );
    expect(screen.queryByRole("heading")).toBeNull();
    find(" ALT + Z ");
    expect(screen.getByText("실행 취소")).toBeTruthy();
    find("ctrl+y");
    expect(screen.getByText("다시 실행")).toBeTruthy();
    find("Ctrl + Wheel ↓");
    expect(screen.getByText("이미지 축소")).toBeTruthy();
    find("Ｂ");
    expect(screen.getByText("페인트 브러시")).toBeTruthy();
    expect(screen.queryByText("배경/테두리 표시 전환")).toBeNull();
    fireEvent.keyDown(search, { key: "Enter", isComposing: true });
    fireEvent.keyDown(search, { key: "Escape", isComposing: true });
    expect(search).toHaveProperty("value", "Ｂ");
    expect(fireEvent.keyDown(search, { key: "Escape" })).toBe(false);
    expect(search).toHaveProperty("value", "");
    expect(screen.getByText("실행 취소")).toBeTruthy();
    expect(fireEvent.keyDown(search, { key: "Escape" })).toBe(true);
    find("   ");
    expect(screen.getByText("설정 열기")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("returns focus to search when a changed key leaves the filtered list", () => {
    const onChange = vi.fn();
    render(<ShortcutsSettingsPanel overrides={{}} onChange={onChange} />);
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "Ctrl+Z" } });
    const undo = screen.getByRole("button", { name: "실행 취소 단축키 변경" });
    fireEvent.click(undo);
    fireEvent.keyDown(window, { key: "z", code: "KeyZ", altKey: true });
    expect(onChange).toHaveBeenCalledWith({ "history-undo": "alt+z" });
    expect(document.activeElement).toBe(search);
  });

  it("puts the alert with its action, cancels capture, and supports retry with a free combo", () => {
    const onChange = vi.fn();
    render(<ShortcutsSettingsPanel overrides={{}} onChange={onChange} />);
    const button = screen.getByRole("button", {
      name: "설정 열기 단축키 변경",
    });
    fireEvent.click(button);
    fireEvent.keyDown(window, { key: "ㅠ", code: "KeyB" });
    const alert = screen.getByRole("alert");
    expect(alert.closest(".shortcut-binding-row")).toBe(
      button.closest(".shortcut-binding-row"),
    );
    expect(button.getAttribute("aria-describedby")).toBe(alert.id);
    fireEvent.click(button);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.keyDown(window, { key: "b", code: "KeyB", altKey: true });
    fireEvent.click(button);
    fireEvent.blur(button);
    fireEvent.focus(screen.getByRole("searchbox"));
    fireEvent.keyDown(window, { key: "b", code: "KeyB", altKey: true });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(button);
    fireEvent.keyDown(window, { key: "Alt", altKey: true });
    fireEvent.keyDown(window, { key: "b", code: "KeyB", altKey: true });
    expect(onChange).toHaveBeenCalledWith({ "open-settings": "alt+b" });
  });

  it.each(["s", "1"])(
    "protects another action using %s on both reset and retyping the primary",
    (combo) => {
      const onChange = vi.fn();
      render(
        <ShortcutsSettingsPanel
          overrides={{
            "stage-tool-select": "alt+m",
            "toggle-text-blocks": combo,
          }}
          onChange={onChange}
        />,
      );
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "선택 도구" },
      });
      const select = screen.getByRole("button", {
        name: "선택 도구 단축키 변경",
      });
      const reset = screen.getByRole("button", { name: "기본값" });
      fireEvent.click(reset);
      expect(reset.getAttribute("aria-describedby")).toBe(
        screen.getByRole("alert").id,
      );
      const message = `기본값에 포함된 ${combo.toUpperCase()} 키는 ‘블록 표시 전환’에서 사용 중입니다.`;
      expect(screen.getByRole("alert").textContent).toBe(message);
      expect(screen.getByRole("alert").querySelector("kbd")?.textContent).toBe(
        combo.toUpperCase(),
      );
      fireEvent.click(select);
      fireEvent.keyDown(window, { key: "s", code: "KeyS" });
      expect(screen.getByRole("alert").textContent).toBe(message);
      expect(within(select).getByText("M")).toBeTruthy();
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it("labels a directly entered digit as a key without suggesting a reset", () => {
    const onChange = vi.fn();
    render(<ShortcutsSettingsPanel overrides={{}} onChange={onChange} />);
    fireEvent.click(
      screen.getByRole("button", { name: "블록 표시 전환 단축키 변경" }),
    );
    fireEvent.keyDown(window, { key: "1", code: "Digit1" });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(
      "1 키는 이미 ‘선택 도구’에 지정돼 있습니다.",
    );
    expect(alert.querySelector("kbd")?.textContent).toBe("1");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("removes an override when retyping the default and ignores a horizontal wheel", () => {
    const onChange = vi.fn();
    render(
      <ShortcutsSettingsPanel
        overrides={{ "stage-tool-select": "alt+m" }}
        onChange={onChange}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "이미지 축소 단축키 변경" }),
    );
    fireEvent.wheel(window, { deltaX: 120, deltaY: 0 });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "선택 도구 단축키 변경" }),
    );
    fireEvent.keyDown(window, { key: "ㄴ", code: "KeyS" });
    expect(onChange).toHaveBeenCalledWith({});
  });
});
