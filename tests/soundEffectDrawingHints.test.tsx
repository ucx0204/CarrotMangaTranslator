/** @vitest-environment jsdom */
import React from "react";
import {
  guideMarkerOffsets,
  resolvePagePoint,
} from "../src/renderer/src/components/soundEffectTranslationDraftModel";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { makeChapter, makePage } from "./helpers/workspacePointerFixtures";
import { SoundEffectTranslationModal } from "../src/renderer/src/components/SoundEffectTranslationModal";
import {
  createSoundEffectDraftPages,
  buildPrepareRequest,
} from "../src/renderer/src/components/soundEffectTranslationDraft";

afterEach(cleanup);
const button = (name: string | RegExp) =>
  screen.getByRole<HTMLButtonElement>("button", { name });
const guides = () => screen.getByRole("switch", { name: /추가 제안/ });
const add = () => button(/제안 1번을 수동 후보로 추가/);
const box = { x: 100, y: 150, w: 120, h: 230 };

function chapterWithGuides(ordinary = true) {
  const page = makePage();
  page.blocks = [];
  page.dataUrl = "data:image/png;base64,AA==";
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regionOverrides: [],
    manualRegions: [],
    resolvedRegions: [],
    regions: ordinary
      ? [{ id: "FX1", bbox: { ...box, x: 500 }, detectorConfidence: 0.9 }]
      : [],
  };
  const runId = "10000000-1234-4500-a000-000000000001";
  page.pageWorkflow = { runId, planKey: "first", steps: {}, findings: [] };
  return {
    ...makeChapter(page),
    drawingGuides: [
      { pageId: page.id, runId, boxes: [box, { ...box, y: 600 }] },
    ],
  };
}
function open(chapter = chapterWithGuides()) {
  const onStart = vi.fn(),
    onSaveText = vi.fn(),
    onPersistDefaults = vi.fn();
  const ui = render(
    <SoundEffectTranslationModal
      chapter={chapter}
      jobActive={false}
      onStart={onStart}
      onClose={vi.fn()}
      onSaveText={onSaveText}
      onPersistDefaults={onPersistDefaults}
    />,
  );
  return { onStart, onSaveText, onPersistDefaults, ui, chapter };
}

describe("opt-in SFX drawing guides", () => {
  it("never sends a drawing guide during select all or clear all, even when visible", () => {
    const { onStart, chapter, onSaveText, onPersistDefaults } = open();
    const old = buildPrepareRequest(
      chapter.id,
      createSoundEffectDraftPages(chapter),
    );
    expect(guides().getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByRole("button", { name: /제안 1번/ })).toBeNull();
    fireEvent.click(guides());
    expect(add()).toBeTruthy();
    fireEvent.click(button("전체 해제"));
    expect(button("직접 입력").disabled).toBe(true);
    fireEvent.click(button("전체 선택"));
    fireEvent.click(button("선택한 효과음 1개 번역"));
    expect(onStart.mock.calls[0][0]).toEqual(old);
    expect(onSaveText).not.toHaveBeenCalled();
    expect(onPersistDefaults).not.toHaveBeenCalled();
  });
  it("adds exactly one editable manual region only after a separate click", () => {
    const { chapter, onStart, onSaveText } = open();
    const before = structuredClone(chapter);
    fireEvent.click(button("전체 해제"));
    fireEvent.click(guides());
    const control = add();
    fireEvent.pointerDown(control, { button: 0, clientX: 70, clientY: 120 });
    fireEvent.pointerUp(control);
    const marker = control.querySelector("svg");
    expect(marker?.getAttribute("aria-hidden")).toBe("true");
    expect(guides().querySelector("svg")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    if (!marker) throw new Error("missing guide marker");
    fireEvent.click(marker);
    expect(button("직접 입력").disabled).toBe(false);
    expect(document.activeElement).toBe(button(/효과음 후보 2, 포함/));
    expect(guides().textContent).toContain("1");
    fireEvent.click(guides());
    fireEvent.click(button("선택한 효과음 1개 번역"));
    const [draft] = onStart.mock.calls[0][0].pages;
    expect(draft.excludedRegionIds).toEqual(["FX1"]);
    expect(draft.includedRegionIds).toEqual([
      expect.stringMatching(/^manual-/u),
    ]);
    expect(draft.addedRegions).toEqual([
      { regionId: draft.includedRegionIds[0], bbox: box },
    ]);
    expect(draft.editedRegions).toEqual([]);
    expect(onSaveText).not.toHaveBeenCalled();
    expect(chapter).toEqual(before);
  });
  it("keeps projected markers separate in rows, columns, corners and at larger zoom", () => {
    const sizes = [
      { width: 126, height: 183 },
      { width: 129, height: 183 },
      { width: 130, height: 183 },
      { width: 540, height: 760 },
      { width: 1880, height: 2700 },
    ];
    for (const size of sizes) {
      for (const [x, y] of [
        [0, 0],
        [720, 0],
        [0, 740],
        [720, 740],
      ]) {
        for (const [dx, dy] of [
          [70, 0],
          [0, 65],
        ]) {
          const drawingHints = [0, 1, 2, 3].map((i) => ({
            x: x + dx * i,
            y: y + dy * i,
            w: 65,
            h: 58,
          }));
          const item = { drawingHints, regions: [] };
          const offsets = guideMarkerOffsets(item, size);
          expect(offsets.filter(Boolean)).toHaveLength(4);
          const markers = offsets.map((m, i) => {
            if (!m) throw new Error("missing corner");
            return {
              x: m.left + 3 + (drawingHints[i].x * size.width) / 1000,
              y: m.top + 3 + (drawingHints[i].y * size.height) / 1000,
            };
          });
          markers.forEach((m, i) => {
            expect(m.x).toBeGreaterThanOrEqual(-10);
            expect(m.y).toBeGreaterThanOrEqual(-10);
            expect(m.x + 16).toBeLessThanOrEqual(size.width + 10);
            expect(m.y + 16).toBeLessThanOrEqual(size.height + 10);
            for (const n of markers.slice(0, i))
              expect(
                Math.max(Math.abs(m.x - n.x), Math.abs(m.y - n.y)),
              ).toBeGreaterThan(15.99);
          });
        }
      }
    }
  });
  it("reserves the selected handle area while keeping the full page coordinate space", () => {
    const size = { width: 1000, height: 1000 };
    const item = createSoundEffectDraftPages(chapterWithGuides(true))[0];
    const base = { x: 440, y: 150, w: 55, h: 110 };
    item.drawingHints = [base];
    const markers = guideMarkerOffsets(item, size, item.regions[0].id);
    expect(markers[0]).toBeDefined();
    expect(
      resolvePagePoint(null, { clientX: 440, clientY: 150 }, size),
    ).toEqual({ x: 440, y: 150 });
  });
  it("drops only an unavailable marker and keeps the box at extreme zoom-out", () => {
    const item = {
      drawingHints: [box],
      regions: [
        { bbox: box, deleted: false },
        { bbox: box, deleted: true },
      ],
    } as Parameters<typeof guideMarkerOffsets>[0];
    expect(guideMarkerOffsets(item, { width: 1, height: 1 })).toEqual([
      undefined,
    ]);
    expect(item.drawingHints).toEqual([box]);
  });
  it("drops a deleted local addition and closes the opt-in state on reentry", () => {
    const { chapter, onStart, ui } = open();
    fireEvent.click(guides());
    fireEvent.click(add());
    fireEvent.keyDown(button(/효과음 후보 2,/), { key: "Delete" });
    fireEvent.click(button("전체 선택"));
    fireEvent.click(button("선택한 효과음 1개 번역"));
    expect(onStart.mock.calls[0][0].pages[0].addedRegions).toEqual([]);
    ui.unmount();
    open(chapter);
    expect(guides().getAttribute("aria-checked")).toBe("false");
  });
  it("makes a page with zero pending regions reachable without selecting a guide", () => {
    const chapter = chapterWithGuides();
    const other = chapterWithGuides(false).pages[0];
    const page = {
      ...other,
      id: "second",
      name: "other.png",
      imagePath: "other.png",
    };
    chapter.pages.push(page);
    chapter.drawingGuides.push({
      ...chapter.drawingGuides[0],
      pageId: page.id,
    });
    chapter.pageOrder.push(page.id);
    const { onStart } = open(chapter);
    expect(screen.queryByRole("button", { name: /other.png/ })).toBeNull();
    fireEvent.click(guides());
    fireEvent.click(button(/other.png/));
    expect(add()).toBeTruthy();
    fireEvent.click(button("전체 선택"));
    fireEvent.click(button("선택한 효과음 1개 번역"));
    expect(
      onStart.mock.calls[0][0].pages.map((p: { pageId: string }) => p.pageId),
    ).toEqual([chapter.pages[0].id]);
  });
  it("supports manual text entry with a single guide when the detector reported no effects", () => {
    const { onSaveText, onStart } = open(chapterWithGuides(false));
    fireEvent.click(guides());
    fireEvent.click(add());
    fireEvent.click(button("직접 입력"));
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "원문" }).value,
    ).toBe("");
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "번역문" })
        .value,
    ).toBe("");
    expect(onStart).not.toHaveBeenCalled();
    expect(onSaveText).not.toHaveBeenCalled();
  });
});
