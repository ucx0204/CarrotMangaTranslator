/** @vitest-environment jsdom */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import { SoundEffectPagePreview } from "../src/renderer/src/components/SoundEffectPagePreview";
import { createSoundEffectDraftPages } from "../src/renderer/src/components/soundEffectTranslationDraft";
import { makeChapter, makePage } from "./helpers/workspacePointerFixtures";
import { SoundEffectTranslationModal } from "../src/renderer/src/components/SoundEffectTranslationModal";
import { selectedScale } from "../src/renderer/src/components/useSoundEffectZoom";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const action = (name: string | RegExp) =>
  screen.getByRole<HTMLButtonElement>("button", { name });
const box = { x: 600, y: 200, w: 100, h: 100 };
function open(width = 1200, height = 2000) {
  const page = makePage();
  page.width = width;
  page.height = height;
  page.blocks = [];
  page.dataUrl = "data:image/png;base64,AA==";
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    manualRegions: [],
    resolvedRegions: [],
    regionOverrides: [],
    regions: [{ id: "FX1", bbox: box, detectorConfidence: 1 }],
  };
  const chapter = makeChapter(page);
  chapter.pages.push({
    ...page,
    id: "p2",
    name: "second.png",
    imagePath: "second.png",
  });
  chapter.pageOrder.push("p2");
  const start = vi.fn();
  render(
    <SoundEffectTranslationModal
      chapter={chapter}
      jobActive={false}
      onStart={start}
      onClose={vi.fn()}
    />,
  );
  const stage = document.querySelector<HTMLElement>("[data-preview-page-id]");
  if (!stage || !stage.parentElement) throw new Error("missing image geometry");
  const panel = stage.parentElement;
  Object.defineProperties(panel, {
    clientWidth: { value: 800 },
    clientHeight: { value: 700 },
  });
  vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(
    new DOMRect(50, 40, 800, 700),
  );
  vi.spyOn(stage, "getBoundingClientRect").mockImplementation(() => {
    const width = Number.parseFloat(stage.style.width),
      height = Number.parseFloat(stage.style.height);
    return new DOMRect(
      50 + Math.max(0, (800 - width) / 2) - panel.scrollLeft,
      40 + Math.max(0, (700 - height) / 2) - panel.scrollTop,
      width,
      height,
    );
  });
  const candidate = action(/효과음 후보 1,/);
  return { stage, panel, start, candidate };
}

describe("reviewing a sound at original-page scale", () => {
  it("enlarges around the selected area without changing source geometry", () => {
    const { stage, panel, candidate, start } = open();
    expect(stage.style.width).toBe("420px");
    expect(action("화면에 맞추기").disabled).toBe(true);
    fireEvent.click(candidate);
    fireEvent.click(action("선택 영역 확대"));
    expect(stage.style.width).toBe("2800px");
    expect(panel.scrollLeft).toBeCloseTo(1420);
    expect(panel.scrollTop).toBeCloseTo(816.75);
    fireEvent.click(action("확대"));
    expect(stage.style.width).toBe("3500px");
    fireEvent.click(action("축소"));
    expect(stage.style.width).toBe("2800px");
    fireEvent.click(action("화면에 맞추기"));
    expect(stage.style.width).toBe("420px");
    fireEvent.click(action("선택한 효과음 2개 번역"));
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        pages: expect.arrayContaining([
          expect.objectContaining({
            pageId: "page-1",
            editedRegions: [],
            includedRegionIds: ["FX1"],
          }),
        ]),
      }),
      false,
      false,
    );
  });
  it("resets on page changes and caps the display of tiny regions", () => {
    const { stage } = open();
    fireEvent.click(action("실제 크기"));
    expect(stage.style.height).toBe("2000px");
    for (let i = 0; i < 10; i++) fireEvent.click(action("확대"));
    expect(action("확대").disabled).toBe(true);
    expect(stage.style.height).toBe("8000px");
    fireEvent.click(action(/second.png, 후보/));
    const next = document.querySelector<HTMLElement>(
      '[data-preview-page-id="p2"]',
    );
    expect(next?.style.height).toBe("700px");
    expect(action("화면에 맞추기").disabled).toBe(true);
  });
  it("moves only the chosen handle by one source pixel and keeps its inclusion", () => {
    const { candidate, start } = open();
    fireEvent.keyDown(candidate, { key: "ArrowRight" });
    fireEvent.click(candidate);
    fireEvent.click(action("선택 영역 확대"));
    const south = document.querySelector<HTMLElement>(
      '[data-resize-handle="s"]',
    );
    if (!south) throw new Error("no south handle");
    fireEvent.keyDown(candidate, { key: "ArrowRight" });
    fireEvent.keyDown(candidate, { key: "ArrowLeft", ctrlKey: true });
    fireEvent.keyDown(candidate, { key: "ArrowLeft", isComposing: true });
    fireEvent.keyDown(candidate, { key: "ArrowDown" });
    fireEvent.keyDown(candidate, { key: "ArrowUp" });
    expect(south.getAttribute("aria-keyshortcuts")).toBe("ArrowUp ArrowDown");
    fireEvent.keyDown(south, { key: "ArrowRight" });
    fireEvent.keyDown(south, { key: "ArrowDown" });
    expect(candidate.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(action("선택한 효과음 2개 번역"));
    const sent = start.mock.calls[0][0].pages[0];
    expect(sent.editedRegions).toEqual([
      {
        regionId: "FX1",
        bbox: {
          x: expect.closeTo(600 + 1000 / 1200, 8),
          y: 200,
          w: 100,
          h: 100.5,
        },
      },
    ]);
    expect(sent.includedRegionIds).toEqual(["FX1"]);
  });
  it("preserves the cursor zoom anchor and blocks wheel changes while dragging", async () => {
    const { stage, panel, candidate } = open();
    fireEvent.click(action("실제 크기"));
    const wheel = () =>
      fireEvent.wheel(panel, {
        ctrlKey: true,
        deltaY: -100,
        clientX: 450,
        clientY: 390,
      });
    const frame = () =>
      act(async () => {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
    const pixel = () => {
      const rect = stage.getBoundingClientRect();
      return [(450 - rect.x) / rect.width, (390 - rect.y) / rect.height];
    };
    const before = pixel();
    wheel();
    await frame();
    expect(stage.style.width).toBe("1212px");
    expect(pixel()[0]).toBeCloseTo(before[0]);
    expect(pixel()[1]).toBeCloseTo(before[1]);
    fireEvent.pointerDown(candidate, {
      button: 0,
      pointerId: 3,
      clientX: 460,
      clientY: 400,
    });
    expect(wheel()).toBe(false);
    fireEvent.click(action("확대"));
    await frame();
    expect(stage.style.width).toBe("1212px");
    fireEvent.blur(window);
    fireEvent.click(action("확대"));
    expect(stage.style.width).toBe("1515px");
  });
  it("uses the available space on unusually tall pages", () => {
    expect(
      selectedScale(
        { width: 1200, height: 40000 },
        { x: 400, y: 912, w: 120, h: 5 },
        { width: 780, height: 225 },
      ),
    ).toBeCloseTo(0.75);
  });
});

it("keeps actual pixels distinct from fit for artwork smaller than the preview", () => {
  const { stage } = open(300, 400);
  expect(stage.style.height).toBe("700px");
  fireEvent.click(action("실제 크기"));
  expect(stage.style.height).toBe("400px");
  expect(action("축소").disabled).toBe(true);
  fireEvent.click(action("화면에 맞추기"));
  expect(stage.style.height).toBe("700px");
});

it("uses a single original source request for zoom, restore and layer changes", async () => {
  const original = window.mangaApi;
  const getPageImageDataUrl = vi.fn(async () => "data:image/png;base64,AA==");
  window.mangaApi = createTestMangaGatewayStub({ getPageImageDataUrl });
  try {
    const page = makePage();
    page.blocks = [];
    const item = createSoundEffectDraftPages(makeChapter(page))[0];
    const props = {
      item,
      selectedRegion: null,
      onCreateRegion: vi.fn(),
      onUpdateRegion: vi.fn(),
      onToggleRegion: vi.fn(),
      onSelectedRegionChange: vi.fn(),
    };
    const app = render(
      <SoundEffectPagePreview {...props} showTranslations={false} />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    const stage = document.querySelector<HTMLElement>("[data-preview-page-id]");
    if (!stage) throw new Error("no preview");
    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 700, 700),
    );
    fireEvent.click(action("확대"));
    expect(stage.style.width).toBe("875px");
    app.rerender(<SoundEffectPagePreview {...props} showTranslations />);
    fireEvent.click(action("화면에 맞추기"));
    expect(stage.style.width).toBe("700px");
    expect(getPageImageDataUrl).toHaveBeenCalledExactlyOnceWith(page.imagePath);
  } finally {
    window.mangaApi = original;
  }
});

it("keeps the focused handle visible and cancels delayed scrolling after focus leaves", async () => {
  const { candidate } = open();
  fireEvent.click(candidate);
  const east = document.querySelector<HTMLElement>('[data-resize-handle="e"]');
  if (!east) throw new Error("no handle");
  const reveal = vi.fn();
  Object.defineProperty(east, "scrollIntoView", { value: reveal });
  act(() => east.focus());
  fireEvent.keyDown(east, { key: "ArrowLeft" });
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  expect(reveal).toHaveBeenCalledExactlyOnceWith({
    block: "nearest",
    inline: "nearest",
  });
  fireEvent.keyDown(east, { key: "ArrowRight" });
  act(() => candidate.focus());
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  expect(reveal).toHaveBeenCalledTimes(1);
});
