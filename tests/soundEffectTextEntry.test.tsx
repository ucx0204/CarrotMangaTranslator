/** @vitest-environment jsdom */
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  makeBlock,
  makePage,
  makeChapter as wrap,
} from "./helpers/workspacePointerFixtures";
import { SoundEffectTranslationModal } from "../src/renderer/src/components/SoundEffectTranslationModal";
import { useSaveSoundEffectTextAction } from "../src/renderer/src/hooks/useRestoreSoundEffectReviewAction";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import {
  buildPrepareRequest,
  createSoundEffectDraftPages,
} from "../src/renderer/src/components/soundEffectTranslationDraft";
import {
  selectedSoundText,
  finishSoundText,
} from "../src/renderer/src/components/soundEffectTextDraft";
const TS = "2026-01-01T00:00:00.000Z";
const original = window.mangaApi;
afterEach(() => {
  cleanup();
  window.mangaApi = original;
});
function makeChapter() {
  const page = makePage();
  page.blocks = [];
  page.dataUrl = "data:image/png;base64,AA==";
  page.soundEffectReview = {
    contractVersion: 3,
    producer: "hayai-regions-v1",
    regions: ["FX-left", "FX-right", "third"].map((id, i) => ({
      id,
      bbox: { x: 80 + 220 * i, y: 60, w: 120, h: 90 },
      detectorConfidence: 0.9,
    })),
    manualRegions: [],
    regionOverrides: [],
    resolvedRegions: [],
  };
  return wrap(page);
}
describe("SFX text-only input", () => {
  const action = (name: string | RegExp) =>
    screen.getByRole<HTMLButtonElement>("button", { name });
  function open(
    onSaveText: NonNullable<
      React.ComponentProps<typeof SoundEffectTranslationModal>["onSaveText"]
    >,
  ) {
    const onStart = vi.fn(),
      onClose = vi.fn(),
      onRestore = vi.fn(),
      onPersistDefaults = vi.fn();
    render(
      <SoundEffectTranslationModal
        chapter={makeChapter()}
        jobActive={false}
        autoFontMatchingDefault
        inpaintAfterTranslationDefault
        onStart={onStart}
        onClose={onClose}
        onRestore={onRestore}
        onSaveText={onSaveText}
        onPersistDefaults={onPersistDefaults}
      />,
    );
    expect(action("직접 입력").disabled).toBe(true);
    expect(action("직접 입력").hasAttribute("aria-describedby")).toBe(true);
    fireEvent.click(action("전체 해제"));
    fireEvent.click(action(/효과음 후보 1,/));
    fireEvent.click(action("직접 입력"));
    const source = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "원문",
    });
    const target = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "번역문",
    });
    expect(document.activeElement).toBe(source);
    expect(source.value).toBe("");
    expect(target.value).toBe("");
    const save = action("문구 저장");
    expect(save.disabled).toBe(true);
    fireEvent.change(target, { target: { value: "휙!" } });
    expect(save.disabled).toBe(true);
    fireEvent.change(source, { target: { value: "語\n字" } });
    expect(save.disabled).toBe(false);
    return {
      source,
      target,
      save,
      onStart,
      onClose,
      onRestore,
      onPersistDefaults,
    };
  }
  it("saves just the active candidate and retains excluded drafts and settings", async () => {
    const next = makeChapter();
    const page = next.pages[0],
      review = page.soundEffectReview;
    if (!review) throw new Error("missing fixture");
    review.resolvedRegions = [
      { regionId: "FX-left", blockId: "manual", resolvedAt: TS },
    ];
    page.blocks = [
      {
        ...makeBlock(false, { id: "manual", bbox: review.regions[0].bbox }),
        textRole: "sound",
        sourceText: "語\n字",
        translatedText: "휙!",
      },
    ];
    const submit = vi.fn(async () => next);
    const { save, onStart, onClose, onRestore, onPersistDefaults } =
      open(submit);
    await act(async () => {
      fireEvent.click(save);
      fireEvent.click(save);
    });
    expect(submit).toHaveBeenCalledExactlyOnceWith({
      chapterId: "chapter-1",
      pageId: "page-1",
      pageRevision: expect.any(String),
      regionId: "FX-left",
      sourceText: "語\n字",
      translatedText: "휙!",
    });
    expect(screen.getByText("후보 2개 중 0개 포함")).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByText("선택한 효과음의 문구를 저장했습니다."),
    );
    act(() => action("전체 선택").focus());
    expect(
      screen.queryByText("선택한 효과음의 문구를 저장했습니다."),
    ).toBeNull();
    expect(screen.queryByRole("textbox", { name: "원문" })).toBeNull();
    for (const f of [onStart, onClose, onRestore, onPersistDefaults])
      expect(f).not.toHaveBeenCalled();
  });
  it("keeps typed text after a failed save and cancels only the focused input", async () => {
    const submit = vi.fn(async () => {
      throw new Error("저장에 실패했습니다.");
    });
    const { save, source, target, onStart, onClose } = open(submit);
    fireEvent.keyDown(source, { key: "Backspace" });
    fireEvent.compositionStart(target);
    fireEvent.keyDown(target, { key: "Escape", isComposing: true });
    fireEvent.compositionEnd(target);
    expect(screen.getByRole("textbox", { name: "번역문" })).toBe(target);
    expect(submit).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(save);
    });
    expect(screen.getByRole("alert").textContent).toContain("실패");
    expect(document.activeElement).toBe(source);
    expect(source.value).toBe("語\n字");
    expect(target.value).toBe("휙!");
    fireEvent.keyDown(target, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "원문" })).toBeNull();
    expect(document.activeElement).toBe(action("직접 입력"));
    expect(action("직접 입력").hasAttribute("aria-describedby")).toBe(false);
    expect(screen.getByText("후보 3개 중 0개 포함")).toBeTruthy();
    expect(onStart).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
  it("locks the edit during publication and keeps typed text on unknown errors", async () => {
    let reject: (reason: unknown) => void = () => {
      throw new Error("missing request");
    };
    const submit = vi.fn(
      () =>
        new Promise<ReturnType<typeof makeChapter>>((_, fail) => {
          reject = fail;
        }),
    );
    const { save, source, target, onClose } = open(submit);
    act(() => save.focus());
    fireEvent.click(save);
    expect(save.disabled).toBe(true);
    expect(action("취소").disabled).toBe(true);
    expect(source.disabled).toBe(true);
    fireEvent.keyDown(target, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => reject("unavailable"));
    expect(screen.getByRole("alert").textContent).toContain("다시 시도");
    expect(document.activeElement).toBe(source);
    expect(source.value).toBe("語\n字");
    expect(target.value).toBe("휙!");
    expect(submit).toHaveBeenCalledTimes(1);
  });
  it("rejects a missing commit acknowledgement and does not silently remove an area", async () => {
    const { save } = open(async () => makeChapter());
    await act(async () => {
      fireEvent.click(save);
    });
    expect(screen.getByRole("alert").textContent).toContain("다시");
    fireEvent.click(action("취소"));
    expect(screen.getByText("후보 3개 중 0개 포함")).toBeTruthy();
  });
});

describe("manual sound text contracts", () => {
  it("isolates geometry of the selected addition or override without submitting sibling drafts", () => {
    const chapter = makeChapter(),
      pages = createSoundEffectDraftPages(chapter);
    const select = { pageId: "page-1", regionId: "FX-left" },
      region = pages[0].regions[0];
    const target = () =>
      selectedSoundText(buildPrepareRequest(chapter.id, pages), pages, select)
        ?.request;
    expect(target()?.edit).toBeUndefined();
    expect(
      selectedSoundText(buildPrepareRequest(chapter.id, pages), pages, {
        ...select,
        pageId: "missing",
      }),
    ).toBeUndefined();
    region.deleted = true;
    expect(target()).toBeUndefined();
    region.deleted = false;
    region.bbox.x += 20;
    expect(target()?.edit).toEqual({ kind: "adjust", bbox: region.bbox });
    region.newlyAdded = true;
    expect(target()?.edit).toEqual({ kind: "add", bbox: region.bbox });
    const request = target();
    if (!request) throw new Error("missing input");
    expect(JSON.stringify(request)).not.toContain("FX-right");
    const next = makeChapter();
    const first = next.pages[0];
    first.soundEffectReview?.resolvedRegions.push({
      regionId: select.regionId,
      blockId: "new",
      resolvedAt: TS,
    });
    expect(finishSoundText(pages, request, next)).toBeUndefined();
    request.sourceText = "글";
    request.translatedText = "휙!";
    first.blocks.push(makeBlock(false, { id: "new", textRole: "sound" }));
    expect(finishSoundText(pages, request, next)).toBeUndefined();
    first.blocks[0].sourceText = request.sourceText;
    first.blocks[0].translatedText = request.translatedText;
    pages[0].regions[1].included = false;
    pages[0].regions[2].deleted = true;
    pages.push({ ...pages[0], page: { ...pages[0].page, id: "other" } });
    const written = finishSoundText(pages, request, next);
    expect(written?.[0].regions).toEqual(pages[0].regions.slice(1));
    expect(written?.[1]).toBe(pages[1]);
    expect(written?.[0].page).toBe(first);
  });
  it("guards dirty pages, job changes and unrelated chapter arrivals", async () => {
    const before = makeChapter(),
      after = makeChapter(),
      applyChapter = vi.fn(),
      currentChapterRef = { current: before };
    const save = vi.fn(async () => after);
    window.mangaApi = createTestMangaGatewayStub({ saveSoundEffectText: save });
    const { result, rerender } = renderHook(
      ({ dirty, mask }) =>
        useSaveSoundEffectTextAction({
          currentChapterRef,
          dirty,
          hasPendingInpaintingMask: mask,
          applyChapter,
        }),
      { initialProps: { dirty: true, mask: false } },
    );
    const request = {
      chapterId: before.id,
      pageId: "page-1",
      regionId: "FX-left",
      pageRevision: "old",
      sourceText: "字",
      translatedText: "글",
    };
    await expect(result.current(request)).rejects.toThrow(/저장/);
    rerender({ dirty: false, mask: true });
    await expect(result.current(request)).rejects.toThrow(/저장/);
    rerender({ dirty: false, mask: false });
    await expect(
      result.current({ ...request, chapterId: "wrong" }),
    ).rejects.toThrow(/변경/);
    expect(save).not.toHaveBeenCalled();
    save.mockImplementationOnce(async () => {
      currentChapterRef.current = makeChapter();
      return after;
    });
    await expect(result.current(request)).rejects.toThrow(/변경/);
    expect(applyChapter).not.toHaveBeenCalled();
    await expect(result.current(request)).resolves.toBe(after);
    expect(applyChapter).toHaveBeenCalledExactlyOnceWith(after);
  });
});
