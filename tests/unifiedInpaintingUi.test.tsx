import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
/** @vitest-environment jsdom */

import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterAll,
  afterEach,
  beforeEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AppRightQuickRail } from "../src/renderer/src/components/AppRightQuickRail";
import { AppRightRail } from "../src/renderer/src/components/AppRightRail";
import { AppSidebar } from "../src/renderer/src/components/AppSidebar";
import { StageToolbar } from "../src/renderer/src/components/StageToolbar";
import { StageToolbarCurrentTool } from "../src/renderer/src/components/StageToolbarCurrentTool";
import { FontsContext } from "../src/renderer/src/fonts/fontsContextValue";
import {
  DEFAULT_BLOCK_FONT_CATALOG,
  getBaseBlockFontOptions,
  getBlockFontOptions,
} from "../src/renderer/src/lib/fonts";
import {
  PanelSessionContext,
  type PanelSessionValue,
} from "../src/renderer/src/panels/panelSession";
import {
  makeRightRailProps,
  makeQuickRailChromeProps,
  makeBlock,
  makeChapter,
} from "./unifiedInpaintingUiFixtures";

class ResizeObserverStub {
  disconnect(): void {}

  observe(): void {}

  unobserve(): void {}
}

vi.stubGlobal("ResizeObserver", ResizeObserverStub);

const originalGetContext = HTMLCanvasElement.prototype.getContext;

beforeAll(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: () => ({
      font: "",
      measureText(this: { font: string }, text: string) {
        const fontSize = Number(/([\d.]+)px/.exec(this.font)?.[1] ?? 16);
        return {
          width: Array.from(text).length * fontSize,
          actualBoundingBoxAscent: fontSize * 0.8,
          actualBoundingBoxDescent: fontSize * 0.2,
          actualBoundingBoxLeft: fontSize * 0.5,
          actualBoundingBoxRight: fontSize * 0.5,
        };
      },
    }),
  });
});

afterAll(() => {
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: originalGetContext,
  });
});

beforeEach(() => {
  window.mangaApi = createTestMangaGatewayStub();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("unified workspace toolbar", () => {
  it("keeps global activity available without putting editor tools over the empty workspace", () => {
    renderQuickRail(makeRightRailProps({ currentChapter: null }));
    expect(screen.queryByRole("toolbar")).toBeNull();
    expect(
      document.querySelector('[data-right-quick-group="view"]'),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "작업 센터 열기" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "작업 센터 열기" }));
    expect(screen.getByRole("region", { name: "작업 센터" })).toBeTruthy();
  });

  it("keeps the collapsed toolbar available as a compact restore control", () => {
    const onToggleHidden = vi.fn();
    render(
      <StageToolbar
        brushColor="#ffffff"
        disabled={false}
        hidden
        lastRetouchTool="brush"
        onSelectTool={() => undefined}
        onToggleRegionTranslation={() => undefined}
        onToggleHidden={onToggleHidden}
        regionTranslationActive={false}
        regionTranslationAvailable={true}
        tool="select"
      />,
    );

    expect(screen.queryByText("현재 도구: 선택")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "도구 모음 표시 (4)" }));
    expect(onToggleHidden).toHaveBeenCalledOnce();
  });

  it("shows the current tool beside the right rail only while the stage toolbar is hidden", () => {
    const props = makeRightRailProps({ stageTool: "brush" });
    const chromeProps = makeQuickRailChromeProps();
    const view = render(<AppRightQuickRail {...props} {...chromeProps} />, {
      wrapper: RightRailTestProviders,
    });

    expect(screen.queryByText("현재 도구: 브러시")).toBeNull();
    view.rerender(
      <AppRightQuickRail {...props} {...chromeProps} stageToolbarHidden />,
    );
    expect(screen.getByText("현재 도구: 브러시")).not.toBeNull();
    view.rerender(
      <AppRightQuickRail
        {...props}
        {...chromeProps}
        stageToolbarHidden={false}
      />,
    );
    expect(screen.queryByText("현재 도구: 브러시")).toBeNull();
    view.rerender(
      <AppRightQuickRail
        {...props}
        {...chromeProps}
        regionTranslationActive
        stageToolbarHidden
      />,
    );
    expect(screen.getByText("현재 도구: 영역 번역")).not.toBeNull();
  });

  it("keeps the standalone current-tool announcement class minimal", () => {
    const { container } = render(<StageToolbarCurrentTool label="선택" />);
    expect(container.firstElementChild?.className).toBe(
      "stage-toolbar-current-tool",
    );
  });

  it("collapses quick-rail groups for constrained viewports and releases listeners", () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      window,
      "matchMedia",
    );
    const queryStates = new Map<
      string,
      {
        matches: boolean;
        listener: ((event: MediaQueryListEvent) => void) | null;
        removeEventListener: ReturnType<typeof vi.fn>;
      }
    >();
    const matchMedia = vi.fn((query: string) => {
      let state = queryStates.get(query);
      if (!state) {
        state = {
          matches: query.includes("430px"),
          listener: null,
          removeEventListener: vi.fn(),
        };
        queryStates.set(query, state);
      }
      return {
        get matches() {
          return state?.matches ?? false;
        },
        media: query,
        onchange: null,
        addEventListener: (_type: string, listener: EventListener) => {
          if (state) {
            state.listener = listener as (event: MediaQueryListEvent) => void;
          }
        },
        removeEventListener: state.removeEventListener,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(() => true),
      } as MediaQueryList;
    });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: matchMedia,
    });

    try {
      const view = renderQuickRail(makeRightRailProps());
      expect(
        document.querySelector(".right-quick-controls-frame.collapsed"),
      ).not.toBeNull();

      const bottom = [...queryStates.entries()].find(([query]) =>
        query.includes("620px"),
      )?.[1];
      const top = [...queryStates.entries()].find(([query]) =>
        query.includes("430px"),
      )?.[1];
      if (!top?.listener || !bottom?.listener) {
        throw new Error("Missing viewport listeners");
      }
      top.matches = false;
      bottom.matches = false;
      act(() => bottom.listener?.({} as MediaQueryListEvent));
      top.matches = true;
      bottom.matches = true;
      act(() => bottom.listener?.({} as MediaQueryListEvent));
      expect(
        document.querySelectorAll(".right-quick-controls-frame.collapsed"),
      ).toHaveLength(2);

      view.unmount();
      for (const state of queryStates.values()) {
        expect(state.removeEventListener).toHaveBeenCalledOnce();
      }
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(window, "matchMedia", originalDescriptor);
      } else {
        delete (window as Partial<Window>).matchMedia;
      }
    }
  });

  it("opens all three lower quick-rail controls", () => {
    const props = makeRightRailProps();
    const { container } = renderQuickRail(props);

    const viewControl = screen.getByRole("button", {
      name: "보기 조절 펼치기",
    });
    fireEvent.click(viewControl);
    expect(viewControl.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector(".workspace-view-controls")).not.toBeNull();
    fireEvent.click(viewControl);

    const opacityControl = screen.getByRole("button", {
      name: "원본 불투명도 조절 열기",
    });
    fireEvent.click(opacityControl);
    expect(opacityControl.getAttribute("aria-expanded")).toBe("true");
    expect(
      container.querySelector(".workspace-original-opacity-panel"),
    ).not.toBeNull();
    fireEvent.click(opacityControl);

    const statusControl = screen.getByRole("button", {
      name: "작업 센터 열기",
    });
    fireEvent.click(statusControl);
    expect(statusControl.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector(".status-popover")).not.toBeNull();
  });

  it("renders one mutually-exclusive toolbar for translation and retouch tools", () => {
    const onSelectTool = vi.fn();
    const onToggleRegionTranslation = vi.fn();
    const { container } = render(
      <StageToolbar
        bubbleLayoutAvailable
        brushColor="#fa8128"
        disabled={false}
        hidden={false}
        lastRetouchTool="brush"
        onSelectTool={onSelectTool}
        onToggleRegionTranslation={onToggleRegionTranslation}
        onToggleHidden={() => undefined}
        regionTranslationActive={false}
        regionTranslationAvailable={true}
        tool="brush"
      />,
    );

    expect(screen.getAllByRole("button")).toHaveLength(9);
    expect(screen.queryByText("현재 도구: 브러시")).toBeNull();
    const groupTriggers = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        ".stage-toolbar-group-trigger",
      ),
    );
    expect(groupTriggers).toHaveLength(2);
    expect(groupTriggers[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(groupTriggers[0]?.dataset.activeTool).toBe("brush");
    expect(
      Array.from(
        container.querySelectorAll<HTMLElement>("[data-stage-toolbar-section]"),
      ).map((section) => section.dataset.stageToolbarSection),
    ).toEqual(["primary", "layout", "retouch", "collapse"]);
    expect(container.querySelectorAll("[data-stage-tool-swatch]")).toHaveLength(
      1,
    );
    expect(
      container.querySelector('[data-stage-tool-group="text-shape"]'),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "원근" })).toBeNull();
    expect(screen.queryByRole("button", { name: "곡선" })).toBeNull();
    expect(screen.getByRole("button", { name: "말풍선 영역" })).toBeTruthy();

    fireEvent.pointerEnter(screen.getByRole("button", { name: "칠하기 도구" }));
    const brush = screen.getByRole("menuitemradio", { name: "브러시" });
    expect(
      screen.queryByRole("tooltip", {
        name: "브러시·도형·색 추출 도구",
      }),
    ).toBeNull();
    expect(brush.getAttribute("aria-checked")).toBe("true");
    expect(brush.textContent).toContain("브러시");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("tooltip", { name: "보정 브러시" })).toBeTruthy();
    expect(brush.hasAttribute("title")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "마스크" }));
    expect(onSelectTool).toHaveBeenCalledWith("mask");

    fireEvent.click(screen.getByRole("button", { name: "말풍선 영역" }));
    expect(onSelectTool).toHaveBeenCalledWith("bubble");

    fireEvent.click(screen.getByRole("button", { name: "영역 번역" }));
    expect(onToggleRegionTranslation).toHaveBeenCalledOnce();
  });

  it("activates the remembered retouch tool directly from the group button", () => {
    const onSelectTool = vi.fn();
    const { container } = render(
      <StageToolbar
        bubbleLayoutAvailable
        brushColor="#ffffff"
        disabled={false}
        hidden={false}
        lastRetouchTool="ellipse"
        onSelectTool={onSelectTool}
        onToggleRegionTranslation={() => undefined}
        onToggleHidden={() => undefined}
        regionTranslationActive={false}
        regionTranslationAvailable={true}
        tool="hand"
      />,
    );
    const retouch = container.querySelector<HTMLButtonElement>(
      '[data-stage-tool-group="paint"]',
    );

    expect(retouch?.dataset.activeTool).toBeUndefined();
    expect(retouch?.dataset.selectedTool).toBe("ellipse");
    expect(retouch?.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(retouch as HTMLButtonElement);

    expect(onSelectTool).toHaveBeenCalledOnce();
    expect(onSelectTool).toHaveBeenCalledWith("ellipse");
    expect(
      screen
        .getByRole("menuitemradio", { name: "원형" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("separates paint and restore tools and exposes rectangle restore", () => {
    const onSelectTool = vi.fn();
    render(
      <StageToolbar
        bubbleLayoutAvailable
        brushColor="#ffffff"
        disabled={false}
        hidden={false}
        lastRetouchTool="eraser"
        onSelectTool={onSelectTool}
        onToggleRegionTranslation={() => undefined}
        onToggleHidden={() => undefined}
        regionTranslationActive={false}
        regionTranslationAvailable={true}
        tool="eraser"
      />,
    );

    fireEvent.pointerEnter(screen.getByRole("button", { name: "복원 도구" }));
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(2);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "사각 지우개" }));
    expect(onSelectTool).toHaveBeenCalledWith("eraser-rectangle");
  });

  it("opens retouch tools on hover and keeps the pointer gap stable", () => {
    vi.useFakeTimers();
    const { container } = render(
      <StageToolbar
        bubbleLayoutAvailable
        brushColor="#ffffff"
        disabled={false}
        hidden={false}
        lastRetouchTool="brush"
        onSelectTool={() => undefined}
        onToggleRegionTranslation={() => undefined}
        onToggleHidden={() => undefined}
        regionTranslationActive={false}
        regionTranslationAvailable={true}
        tool="select"
      />,
    );
    const retouch = container.querySelector<HTMLButtonElement>(
      '[data-stage-tool-group="paint"]',
    );
    const group = retouch?.closest(".stage-toolbar-group-control");
    fireEvent.pointerEnter(retouch as HTMLButtonElement);
    const menu = screen.getByRole("menu");
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(5);

    fireEvent.pointerLeave(group as HTMLElement);
    fireEvent.pointerEnter(menu);
    vi.advanceTimersByTime(200);
    expect(screen.getByRole("menu")).toBeTruthy();

    fireEvent.pointerLeave(group as HTMLElement);
    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("supports keyboard focus, Escape, and outside interaction", () => {
    const { container } = render(
      <StageToolbar
        bubbleLayoutAvailable
        brushColor="#ffffff"
        disabled={false}
        hidden={false}
        lastRetouchTool="brush"
        onSelectTool={() => undefined}
        onToggleRegionTranslation={() => undefined}
        onToggleHidden={() => undefined}
        regionTranslationActive={false}
        regionTranslationAvailable={true}
        tool="select"
      />,
    );
    const retouch = container.querySelector<HTMLButtonElement>(
      '[data-stage-tool-group="paint"]',
    );
    fireEvent.focus(retouch as HTMLButtonElement);
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.keyDown(retouch as HTMLButtonElement, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.pointerEnter(retouch as HTMLButtonElement);
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.click(retouch as HTMLButtonElement);
    const firstItem = screen.getByRole("menuitemradio", { name: "브러시" });
    expect(document.activeElement).toBe(firstItem);
    fireEvent.keyDown(firstItem, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(retouch);

    fireEvent.pointerEnter(retouch as HTMLButtonElement);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens a tool group with arrow keys and closes it from the trigger", () => {
    const { container } = render(
      <StageToolbar
        bubbleLayoutAvailable
        brushColor="#ffffff"
        disabled={false}
        hidden={false}
        lastRetouchTool="brush"
        onSelectTool={() => undefined}
        onToggleRegionTranslation={() => undefined}
        onToggleHidden={() => undefined}
        regionTranslationActive={false}
        regionTranslationAvailable={true}
        tool="select"
      />,
    );
    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-stage-tool-group="paint"]',
    );
    if (!trigger) throw new Error("Missing paint group trigger");

    fireEvent.keyDown(trigger, { key: "ArrowRight" });
    expect(screen.getByRole("menu")).not.toBeNull();
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps unavailable bubble editing disabled as a direct tool", () => {
    render(
      <StageToolbar
        brushColor="#ffffff"
        disabled={false}
        hidden={false}
        lastRetouchTool="brush"
        onSelectTool={() => undefined}
        onToggleRegionTranslation={() => undefined}
        onToggleHidden={() => undefined}
        regionTranslationActive={false}
        regionTranslationAvailable={true}
        tool="select"
      />,
    );
    expect(
      (
        screen.getByRole("button", {
          name: "말풍선 영역",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("keeps region translation visible and exposes its active state", () => {
    render(
      <StageToolbar
        brushColor="#ffffff"
        disabled={false}
        hidden={false}
        lastRetouchTool="brush"
        onSelectTool={() => undefined}
        onToggleRegionTranslation={() => undefined}
        onToggleHidden={() => undefined}
        regionTranslationActive={true}
        regionTranslationAvailable={true}
        tool="select"
      />,
    );

    const regionButton = screen.getByRole("button", { name: "영역 번역" });
    const selectButton = screen.getByRole("button", { name: "선택" });
    expect(regionButton.getAttribute("aria-pressed")).toBe("true");
    expect(selectButton.getAttribute("aria-pressed")).toBe("false");
    expect(selectButton.classList.contains("active")).toBe(false);
    expect((regionButton as HTMLButtonElement).disabled).toBe(false);
  });

  it("disables region translation until the selected page image is ready", () => {
    render(
      <StageToolbar
        brushColor="#ffffff"
        disabled={false}
        hidden={false}
        lastRetouchTool="brush"
        onSelectTool={() => undefined}
        onToggleRegionTranslation={() => undefined}
        onToggleHidden={() => undefined}
        regionTranslationActive={false}
        regionTranslationAvailable={false}
        tool="select"
      />,
    );

    expect(
      (
        screen.getByRole("button", {
          name: "영역 번역",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("disables every interaction tool while a job owns the canvas", () => {
    render(
      <StageToolbar
        brushColor="#ffffff"
        disabled={true}
        hidden={false}
        lastRetouchTool="brush"
        onSelectTool={() => undefined}
        onToggleRegionTranslation={() => undefined}
        onToggleHidden={() => undefined}
        regionTranslationActive={false}
        regionTranslationAvailable={true}
        tool="select"
      />,
    );

    for (const name of ["선택", "블록", "영역 번역", "손바닥", "말풍선 영역"]) {
      expect(
        (screen.getByRole("button", { name }) as HTMLButtonElement).disabled,
      ).toBe(true);
    }
    for (const trigger of document.querySelectorAll<HTMLButtonElement>(
      ".stage-toolbar-group-trigger",
    )) {
      expect(trigger.disabled).toBe(true);
    }
  });
});

describe("unified right rail", () => {
  it("opens global chat without a chapter and retains its panel while switching modes", () => {
    const onOpenChat = vi.fn(),
      onCloseChat = vi.fn();
    const props = makeRightRailProps({
      currentChapter: null,
      selectedPage: null,
      chatOpen: true,
      onOpenChat,
      onCloseChat,
      chatPanel: <span>보존할 대화 초안</span>,
    });
    const view = renderRightRail(props);
    const draft = screen.getByText("보존할 대화 초안");
    expect(
      document.querySelector(".right-rail")?.classList.contains("is-open"),
    ).toBe(true);
    expect(
      document
        .querySelector(".right-rail")
        ?.classList.contains("is-context-expanded"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("tab", { name: "편집" }));
    expect(onCloseChat).toHaveBeenCalledOnce();
    expect(
      screen.getAllByRole("tablist", { name: "오른쪽 패널" }),
    ).toHaveLength(1);
    view.rerender(
      <AppRightRail
        {...props}
        {...{ currentChapter: makeChapter(), chatOpen: false }}
      />,
    );
    expect(screen.getByText("보존할 대화 초안")).toBe(draft);
    expect(draft.closest('[role="tabpanel"]')?.hasAttribute("hidden")).toBe(
      true,
    );
    expect(
      screen.getByRole("tab", { name: "편집" }).closest(".right-rail")
        ?.textContent,
    ).toContain("1화");
    fireEvent.click(screen.getByRole("tab", { name: "채팅" }));
    expect(onOpenChat).toHaveBeenCalledOnce();
    view.rerender(
      <AppRightRail
        {...props}
        onOpenChat={undefined}
        onCloseChat={undefined}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "편집" }));
    fireEvent.click(screen.getByRole("tab", { name: "채팅" }));
    expect(screen.getByText("보존할 대화 초안")).toBe(draft);
  });

  it("hands the chat panel the header slot for its conversation controls", () => {
    const chatPanel = vi.fn((slot: HTMLElement | null) => (
      <span>{slot ? "슬롯 연결됨" : "슬롯 대기"}</span>
    ));
    renderRightRail(makeRightRailProps({ chatOpen: true, chatPanel }));
    expect(screen.getByText("슬롯 연결됨")).toBeTruthy();
    expect(chatPanel).toHaveBeenLastCalledWith(expect.any(HTMLDivElement));
  });

  it("keeps the rail hidden until a chapter is opened", () => {
    const view = renderRightRail(
      makeRightRailProps({ currentChapter: null, selectedPage: null }),
    );
    const hiddenRail = document.querySelector(".right-rail");
    expect(hiddenRail?.classList.contains("is-hidden")).toBe(true);
    expect(hiddenRail?.getAttribute("aria-hidden")).toBe("true");
    // Faded out only visually; inert keeps its tabs out of the Tab order.
    expect(hiddenRail?.hasAttribute("inert")).toBe(true);

    view.rerender(<AppRightRail {...makeRightRailProps()} />);
    const openRail = document.querySelector(".right-rail");
    expect(openRail?.classList.contains("is-open")).toBe(true);
    expect(openRail?.hasAttribute("aria-hidden")).toBe(false);
    expect(openRail?.hasAttribute("inert")).toBe(false);

    fireEvent.click(
      screen.getByRole("button", { name: "검수·편집 패널 펼치기" }),
    );
    expect(openRail?.classList.contains("is-context-expanded")).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(openRail?.classList.contains("is-context-expanded")).toBe(false);
  });

  it("keeps all page quick actions in one icon toolbar off the canvas", () => {
    const props = makeRightRailProps({
      canRedo: false,
      showBlockChrome: false,
      showTextBlocks: true,
      undoLabel: "텍스트 편집",
    });
    renderQuickRail(props);

    const toolbar = screen.getByRole("toolbar", { name: "캔버스 작업" });
    const translations = screen.getByRole("button", {
      name: "번역문 표시",
    });
    const chrome = screen.getByRole("button", { name: "배경/테두리" });
    expect(translations.getAttribute("aria-pressed")).toBe("true");
    expect(chrome.getAttribute("aria-pressed")).toBe("false");
    expect(
      Array.from(toolbar.querySelectorAll("button")).map((button) =>
        button.getAttribute("aria-label"),
      ),
    ).toEqual([
      "텍스트 편집 실행 취소 (Ctrl+Z)",
      "다시 실행 (Ctrl+Y / Ctrl+Shift+Z)",
      "원본과 비교",
      "이 페이지를 원본 이미지로 초기화 (확인 후 실행)",
      "번역문 표시",
      "배경/테두리",
      "텍스트 모아보기",
      "용어/기억",
    ]);
    expect(toolbar.closest(".right-quick-rail")).not.toBeNull();
    expect(toolbar.closest(".right-rail")).toBeNull();
    expect(document.querySelector(".canvas-action-bar")).toBeNull();
    expect(
      Array.from(
        toolbar.querySelectorAll<HTMLElement>("[data-chapter-quick-group]"),
      ).map((group) => group.dataset.chapterQuickGroup),
    ).toEqual(["history", "original", "display", "documents"]);
    expect(
      Array.from(
        document.querySelectorAll<HTMLElement>("[data-right-quick-group]"),
      ).map((group) => group.dataset.rightQuickGroup),
    ).toEqual(["view", "original-opacity", "status"]);

    const undo = screen.getByRole("button", {
      name: "텍스트 편집 실행 취소 (Ctrl+Z)",
    });
    const redo = screen.getByRole("button", {
      name: "다시 실행 (Ctrl+Y / Ctrl+Shift+Z)",
    }) as HTMLButtonElement;
    const compare = screen.getByRole("button", { name: "원본과 비교" });
    const reset = screen.getByRole("button", {
      name: "이 페이지를 원본 이미지로 초기화 (확인 후 실행)",
    });
    expect(redo.disabled).toBe(true);
    expect(undo.hasAttribute("title")).toBe(false);
    expect(
      screen.getByRole("tooltip", {
        name: "텍스트 편집 실행 취소 (Ctrl+Z)",
      }),
    ).not.toBeNull();

    fireEvent.click(translations);
    fireEvent.click(chrome);
    fireEvent.click(undo);
    fireEvent.click(compare);
    fireEvent.click(reset);
    fireEvent.click(screen.getByRole("button", { name: "텍스트 모아보기" }));
    fireEvent.click(screen.getByRole("button", { name: "용어/기억" }));
    expect(props.onToggleBlocks).toHaveBeenCalledOnce();
    expect(props.onToggleChrome).toHaveBeenCalledOnce();
    expect(props.onUndo).toHaveBeenCalledOnce();
    expect(props.onPeekToggle).toHaveBeenCalledOnce();
    expect(props.onResetPage).toHaveBeenCalledOnce();
    expect(props.onOpenTextView).toHaveBeenCalledOnce();
    expect(props.onOpenStyleGuide).toHaveBeenCalledOnce();
  });

  it("keeps chapter utilities directly available without an overflow menu", () => {
    const props = makeRightRailProps();
    const { container } = renderQuickRail(props);
    fireEvent.click(screen.getByRole("button", { name: "텍스트 모아보기" }));
    expect(props.onOpenTextView).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "용어/기억" }));
    expect(props.onOpenStyleGuide).toHaveBeenCalledOnce();
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it("hides the upper and lower quick-tool groups independently", () => {
    const props = makeRightRailProps();
    renderQuickRail(props);

    expect(screen.getByRole("toolbar", { name: "캔버스 작업" })).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "보기 조절 펼치기" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "작업 센터 열기" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "원본 불투명도 조절 열기" }),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "위쪽 도구 숨기기" }));
    expect(screen.queryByRole("toolbar", { name: "캔버스 작업" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "보기 조절 펼치기" }),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "아래쪽 도구 숨기기" }));
    expect(
      screen.queryByRole("button", { name: "보기 조절 펼치기" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "작업 센터 열기" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "원본 불투명도 조절 열기" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "위쪽 도구 보이기" }));
    expect(screen.getByRole("toolbar", { name: "캔버스 작업" })).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "보기 조절 펼치기" }),
    ).toBeNull();
  });

  it("opens the page-selection erase dialog directly", () => {
    const props = makeRightRailProps({ onOpenChat: vi.fn() });
    renderRightRail(props);

    expect(
      (
        screen.getByRole("button", {
          name: "일반 번역",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(
      screen.queryByRole("button", {
        name: "전체 1페이지 중 번역할 페이지를 고를 수 있어요.",
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "다시 번역한 페이지의 기존 결과는 새 결과로 바뀝니다.",
      }),
    ).toBeNull();
    expect(
      document.querySelectorAll(".run-panel-translation-warning-icon"),
    ).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "채팅으로 번역" }));
    expect(props.onOpenChat).toHaveBeenCalledOnce();
    expect(screen.getAllByText("1화")).toHaveLength(1);
    expect(
      Array.from(document.querySelectorAll(".run-panel button")).filter(
        (button) => button.className.includes("_primary_"),
      ),
    ).toHaveLength(2);
    expect(screen.getByRole("heading", { name: "페이지 작업" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "페이지 작업" })).toBeNull();
    expect(
      (
        screen.getByRole("button", {
          name: "현재 페이지 원문 지우기",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(
      (
        screen.getByRole("button", {
          name: "결과물 출력",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "결과물 출력" }));
    expect(props.onOpenExport).toHaveBeenCalledOnce();

    fireEvent.click(
      screen.getByRole("button", { name: "현재 페이지 원문 지우기" }),
    );
    expect(props.onOpenAutoInpaintingOptions).toHaveBeenCalledOnce();
    expect(props.onOpenAutoInpaintingOptions).toHaveBeenCalledWith("select");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("shows bubble detection as its own action and only requires text blocks", () => {
    const props = makeRightRailProps({ canRunBubbleLayout: true });
    const view = renderRightRail(props);
    const bubbleLayout = screen.getByRole("button", {
      name: "현재 페이지 말풍선 자동 감지",
    }) as HTMLButtonElement;

    expect(bubbleLayout.disabled).toBe(false);
    fireEvent.click(bubbleLayout);
    expect(props.onRunBubbleLayout).toHaveBeenCalledOnce();
    expect(
      Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          ".current-page-actions button",
        ),
      ).map((button) => button.getAttribute("aria-label")),
    ).toEqual(["현재 페이지 원문 지우기", "현재 페이지 말풍선 자동 감지"]);

    view.rerender(<AppRightRail {...props} canRunBubbleLayout={false} />);
    const disabledBubbleLayout = screen.getByRole("button", {
      name: "현재 페이지 말풍선 자동 감지",
    }) as HTMLButtonElement;
    expect(disabledBubbleLayout.disabled).toBe(true);
    const hint = disabledBubbleLayout.closest("[data-control-tooltip]");
    if (!hint) throw new Error("Missing disabled bubble action tooltip");
    expect(hint.getAttribute("tabindex")).toBe("0");
    fireEvent.pointerEnter(hint);
    expect(
      screen.getByRole("tooltip", {
        name: "블록이 있는 페이지에서 원문을 먼저 지우세요.",
      }),
    ).not.toBeNull();
    fireEvent.pointerLeave(hint);
    expect(
      screen.queryByRole("tooltip", {
        name: "블록이 있는 페이지에서 원문을 먼저 지우세요.",
      }),
    ).toBeNull();
    expect(disabledBubbleLayout.hasAttribute("title")).toBe(false);
  });

  it("allows opening source erase options while work is busy", () => {
    const props = makeRightRailProps();
    const view = renderRightRail(props);
    const eraseButton = screen.getByRole("button", {
      name: "현재 페이지 원문 지우기",
    }) as HTMLButtonElement;
    expect(eraseButton.disabled).toBe(false);

    view.rerender(<AppRightRail {...props} jobActive={true} />);
    const disabledEraseButton = screen.getByRole("button", {
      name: "현재 페이지 원문 지우기",
    }) as HTMLButtonElement;
    expect(disabledEraseButton.disabled).toBe(false);
    fireEvent.click(disabledEraseButton);
    expect(props.onOpenAutoInpaintingOptions).toHaveBeenCalledOnce();
  });

  it("hides current-page actions without a selected page", () => {
    const props = makeRightRailProps({ selectedPage: null });
    renderRightRail(props);

    expect(
      screen.queryByRole("button", {
        name: "현재 페이지 원문 지우기",
      }),
    ).toBeNull();
  });

  it("uses manual tool, editor, then the page block list", () => {
    const view = renderRightRail(
      makeRightRailProps({
        selectedBlock: makeBlock(),
        stageTool: "brush",
      }),
    );
    expect(screen.getByRole("heading", { name: "보정 설정" })).not.toBeNull();
    expect(document.querySelector(".editor-panel")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "되돌리기 (Ctrl+Z)" }),
    ).toBeNull();

    view.rerender(
      <AppRightRail
        {...makeRightRailProps({
          selectedBlock: makeBlock(),
          stageTool: "select",
        })}
      />,
    );
    expect(document.querySelector(".editor-panel.has-block")).not.toBeNull();

    view.rerender(<AppRightRail {...makeRightRailProps()} />);
    expect(screen.queryByRole("heading", { name: "상태" })).toBeNull();

    view.rerender(
      <AppRightRail
        {...makeRightRailProps({
          statusLines: ["완료한 작업이 있습니다."],
        })}
      />,
    );
    expect(screen.queryByRole("heading", { name: "상태" })).toBeNull();
    expect(
      screen.getByRole("heading", { name: "현재 페이지 블록" }),
    ).not.toBeNull();
  });

  it("does not keep completed work in the right rail", () => {
    renderRightRail(
      makeRightRailProps({
        jobState: {
          id: "job-completed",
          kind: "inpainting",
          status: "completed",
          progressText: "자동 지우기 완료",
        },
        progressSnapshot: {
          mode: "determinate",
          current: 3,
          total: 3,
          ratio: 1,
        },
        showProgressBar: true,
      }),
    );

    expect(document.querySelector(".progress-card")).toBeNull();
    expect(screen.queryByText("자동 지우기 완료")).toBeNull();
    expect(screen.queryByRole("heading", { name: "상태" })).toBeNull();
  });

  it("removes the progress card as soon as determinate progress reaches its total", () => {
    renderRightRail(
      makeRightRailProps({
        jobState: {
          id: "job-running-at-total",
          kind: "inpainting",
          status: "running",
          progressText: "자동 지우기 완료",
        },
        progressSnapshot: {
          mode: "determinate",
          current: 1,
          total: 1,
          ratio: 1,
        },
        showProgressBar: true,
      }),
    );

    expect(document.querySelector(".progress-card")).toBeNull();
    expect(screen.queryByText("자동 지우기 완료")).toBeNull();
  });

  it("shows an accessible full-width color row for every paint tool", () => {
    const props = makeRightRailProps({
      brushColor: "#fa8128",
      stageTool: "brush",
    });
    const view = renderRightRail(props);

    const brushColorTrigger = screen.getByRole("button", { name: /^붓 색상/ });
    const brushHexInput =
      screen.getByLabelText<HTMLInputElement>("붓 색상 HEX");
    expect(brushHexInput.value).toBe("#FA8128");
    expect(document.querySelector(".brush-size-control")).not.toBeNull();
    expect(document.querySelector(".retouch-color-label")?.textContent).toBe(
      "색상",
    );
    expect(document.querySelector(".retouch-color-tool")).toBeNull();
    brushColorTrigger.focus();
    expect(document.activeElement).toBe(brushColorTrigger);

    fireEvent.change(brushHexInput, { target: { value: "#123456" } });
    expect(props.onBrushColorChange).toHaveBeenCalledWith("#123456");

    const palette = screen.getByRole("group", { name: "팔레트" });
    expect(palette.closest(".retouch-color-control")).not.toBeNull();
    fireEvent.click(within(palette).getByRole("button", { name: "#FFFFFF" }));
    expect(props.onBrushColorChange).toHaveBeenCalledWith("#ffffff");

    for (const [tool, label] of [
      ["rectangle", "사각형 색상"],
      ["ellipse", "원형 색상"],
    ] as const) {
      view.rerender(
        <AppRightRail
          {...makeRightRailProps({
            brushColor: "#abcdef",
            stageTool: tool,
          })}
        />,
      );

      const shapeHex = screen.getByLabelText<HTMLInputElement>(`${label} HEX`);
      expect(shapeHex.value).toBe("#ABCDEF");
      expect(document.querySelector(".brush-size-control")).toBeNull();
    }
  });

  it("keeps the raw job failure visible in the activity center while the block editor replaces status", () => {
    const rawFailure =
      "HIP runtime initialization failed: GPU architecture gfx1201 is unsupported";
    const props = makeRightRailProps({
      jobState: {
        id: "job-ocr-running",
        kind: "gemma-analysis",
        status: "running",
        progressText: "OCR 실행 중",
      },
      progressSnapshot: {
        mode: "determinate",
        current: 1,
        total: 3,
        ratio: 1 / 3,
      },
      selectedBlock: makeBlock(),
      showProgressBar: true,
    });
    const view = renderQuickRail(props);

    fireEvent.click(screen.getByRole("button", { name: "작업 센터 열기" }));
    expect(document.querySelector(".progress-card")).not.toBeNull();
    view.rerender(
      <AppRightQuickRail
        {...props}
        {...makeQuickRailChromeProps()}
        jobState={{
          id: "job-ocr-failed",
          kind: "gemma-analysis",
          status: "failed",
          progressText: "OCR GPU 실행 실패",
          detail: rawFailure,
        }}
      />,
    );

    expect(screen.queryByRole("heading", { name: "상태" })).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      "OCR GPU 실행 실패",
    );
    expect(screen.getByRole("alert").textContent).toContain(rawFailure);
    expect(document.querySelector(".progress-card")).toBeNull();
  });

  it("keeps the raw job failure visible in the activity center without a progress snapshot", () => {
    const rawFailure = "Paddle OCR process exited with code 3221225781";
    renderQuickRail(
      makeRightRailProps({
        jobState: {
          id: "job-ocr-failed-no-progress",
          kind: "gemma-analysis",
          status: "failed",
          progressText: "OCR 실패",
          detail: rawFailure,
        },
        progressSnapshot: null,
        selectedBlock: makeBlock(),
        showProgressBar: false,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "작업 센터 열기" }));
    expect(screen.getByRole("alert").textContent).toContain(rawFailure);
  });
});

describe("persistent library sidebar", () => {
  it("keeps the library tree and page list mounted", () => {
    render(
      <AppSidebar
        currentChapter={makeChapter()}
        jobActive={false}
        library={{ workOrder: [], works: [] }}
        onOpenBatchImport={() => undefined}
        onOpenChapter={() => undefined}
        onOpenLibraryFolder={() => undefined}
        onOpenSettings={() => undefined}
        onOpenShareExport={() => undefined}
        onOpenShareImport={() => undefined}
        onOpenTranslationSource={() => undefined}
        onRemovePage={() => undefined}
        onRenameChapter={() => undefined}
        onRenameWork={() => undefined}
        onReorderChapter={() => undefined}
        onReorderPage={() => undefined}
        onRetranslatePage={() => undefined}
        onSelectPage={() => undefined}
        selectedPageId={null}
        settingsBusy={false}
        settingsOpen={false}
      />,
    );

    expect(screen.getByRole("heading", { name: "보관함" })).not.toBeNull();
    expect(screen.getByText("page-1.png")).not.toBeNull();
    expect(screen.queryByText("원문 지우기 종료")).toBeNull();
    const addSource = screen.getByRole("button", { name: "원본 추가" });
    expect(addSource.className.includes("_primary_")).toBe(false);
    fireEvent.click(addSource);
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["새 원본 추가", "여러 화 추가"]);
    expect(screen.queryByRole("button", { name: "채팅" })).toBeNull();
    fireEvent.click(addSource);
    expect(screen.queryByRole("menu")).toBeNull();

    const sidebar = document.querySelector(".sidebar");
    fireEvent.click(screen.getByRole("button", { name: "탐색 패널 열기" }));
    expect(sidebar?.classList.contains("is-context-expanded")).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(sidebar?.classList.contains("is-context-expanded")).toBe(false);
  });
});

type RightRailProps = React.ComponentProps<typeof AppRightRail>;

function renderRightRail(props: RightRailProps) {
  return render(<AppRightRail {...props} />, {
    wrapper: RightRailTestProviders,
  });
}

function renderQuickRail(props: RightRailProps) {
  return render(
    <AppRightQuickRail {...props} {...makeQuickRailChromeProps()} />,
    {
      wrapper: RightRailTestProviders,
    },
  );
}

function RightRailTestProviders({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const baseOptions = getBaseBlockFontOptions(DEFAULT_BLOCK_FONT_CATALOG);
  const options = getBlockFontOptions(DEFAULT_BLOCK_FONT_CATALOG);
  const panelSession: PanelSessionValue = {
    areaTranslateAvailable: false,
    areaTranslateSelecting: false,
    disableChapterApply: false,
    editorDisabled: false,
    editorFloating: false,
    editorPoppedOut: false,
    editorTextTabRequestToken: 0,
    formatSelection: { common: {}, mixedFields: [] },
    selectionKey: "[]",
    blockStylePresets: [],
    canCreateStylePreset: true,
    onAdjustFontSize: () => undefined,
    onApplyBlockBackgroundOpacity: () => undefined,
    onApplyFormat: () => undefined,
    onApplyStylePreset: () => undefined,
    onBackToPageBlocks: () => undefined,
    onCreateStylePreset: async () => true,
    onDeleteStylePreset: async () => true,
    onDeleteBlock: () => undefined,
    onDockEditorWindow: () => undefined,
    onDuplicateBlock: () => undefined,
    onInsertBlockLibraryEntry: () => undefined,
    onOpenBlockLibrary: () => undefined,
    onOpenFontManager: () => undefined,
    onOpenStylePresetManager: () => undefined,
    onOverwriteStylePreset: async () => true,
    onRenameStylePreset: async () => true,
    onEraseBlockOriginal: () => undefined,
    onFitBlockBubble: () => undefined,
    onPopOutEditor: () => undefined,
    onRemoveBubbleLayout: () => undefined,
    onSelectTransformMode: () => undefined,
    onStartAreaTranslate: () => undefined,
    onToggleEditorFloat: () => undefined,
    onUpdateBlock: () => undefined,
    onUpdateFormat: () => undefined,
    selectedBlock: makeBlock(),
    selectedBlockCount: 1,
    selectedPageSize: { width: 1000, height: 1600 },
    showDetachControls: false,
    transformMode: "select",
  };
  return (
    <FontsContext.Provider
      value={{
        baseOptions,
        busy: false,
        catalog: DEFAULT_BLOCK_FONT_CATALOG,
        options,
        registerFont: async () => undefined,
        removeFont: async () => undefined,
        savePreferences: async () => undefined,
      }}
    >
      <PanelSessionContext.Provider value={panelSession}>
        {children}
      </PanelSessionContext.Provider>
    </FontsContext.Provider>
  );
}

it("disables generated erasure offline while leaving manual mask editing available", () => {
  const props = makeRightRailProps({
    selectedBlock: makeBlock(),
    stageTool: "mask",
    aiUnavailable: true,
    maskStrokeCount: 1,
  });
  renderRightRail(props);
  const actions = screen.getAllByRole("button");
  const erase = actions.find((button) =>
    button.textContent?.includes("그린 영역 지우기"),
  );
  expect(erase).toBeDefined();
  expect(erase?.hasAttribute("disabled")).toBe(true);
  expect(
    screen
      .getAllByRole("slider")
      .some((input) => !input.hasAttribute("disabled")),
  ).toBe(true);
});
