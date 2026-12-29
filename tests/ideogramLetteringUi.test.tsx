/** @vitest-environment jsdom */

import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createIdeogramLetteringPreviewService } from "../src/main/application/ideogramLetteringPreview";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import { IdeogramLetteringModal } from "../src/renderer/src/components/IdeogramLetteringModal";
import { InpaintingModelSettings } from "../src/renderer/src/components/settingsModal/InpaintingModelSettings";
import {
  useIdeogramLettering,
  type LetteringEditor,
} from "../src/renderer/src/hooks/useIdeogramLettering";
import { FontsContext } from "../src/renderer/src/fonts/fontsContextValue";
import {
  DEFAULT_BLOCK_FONT_CATALOG,
  getBaseBlockFontOptions,
  getBlockFontOptions,
} from "../src/renderer/src/lib/fonts";
import type { IdeogramApi } from "../src/shared/ideogramContracts";
import { APP_I18N_RESOURCES } from "../src/shared/i18n/resources";
import type {
  IdeogramLetteringCandidate,
  IdeogramLetteringPreview,
} from "../src/shared/ideogramLettering";
import {
  createPageJobTargetSnapshot,
  createPageRevision,
} from "../src/shared/pageRevision";
import { makeChapter } from "./fixtures/linkedWorkspace";
import {
  chooseCustomSelectOption,
  customSelectOptionValues,
} from "./testUtils/customSelect";

const guide = "data:image/png;base64,Zw==";
const generated = "data:image/png;base64,bQ==";
const erased = {
  rect: { x: 100, y: 300, w: 350, h: 600 },
  dataUrl: "data:image/png;base64,RQ==",
};
const request = { variant: "guide", guideStyle: "current", seed: 0 } as const;
const erasedRequest = {
  ...request,
  variant: "ideogram-4.6-q4",
  eraseOriginal: true,
  matchOriginal: true,
} as const;
const family = "Ideogram 4.6";
const version = (label: string) => radio("버전 (VRAM)", label);
const warning = /RAM을 더 사용해/;
function fixture(size = 1, withBackground = false) {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    font: "",
    measureText: (text: string) => ({ width: Array.from(text).length * 10 }),
  } as CanvasRenderingContext2D);
  const chapter = makeChapter();
  const page = chapter.pages[0];
  page.blocks = ["철컥!", "잠깐!", "쿵"]
    .slice(0, size)
    .map((translatedText, i) => ({
      ...page.blocks[0],
      id: "b" + i,
      translatedText,
    }));
  page.blockOrder = page.blocks.map((b) => b.id);
  const target = createPageJobTargetSnapshot(chapter.id, page);
  const editor = {
    page,
    target,
    image: guide,
    original: generated,
    blockIds: page.blockOrder,
    q4LowMemory: "off",
    save: vi.fn(async () => target),
    check: vi.fn(),
    apply: vi.fn<LetteringEditor["apply"]>(),
    onClose: vi.fn(),
  } satisfies LetteringEditor;
  const service = createIdeogramLetteringPreviewService({
    createPageRevision,
    openPage: async () => page,
    async prepare(_page, { blockIds, variant, eraseOriginal }) {
      return blockIds.map((blockId): IdeogramLetteringCandidate => {
        const block = page.blocks.find((b) => b.id === blockId);
        if (!block) throw new Error("Missing test block");
        const { sourceText, translatedText } = block;
        const item = { blockId, sourceText, translatedText, guide };
        if (variant === "guide") return item;
        if (withBackground && eraseOriginal)
          return { ...item, generated, erased };
        if (blockId === "b1") return { ...item, issue: "coverage" };
        return blockId === "b2"
          ? { ...item, generated, retrySeed: 0 }
          : { ...item, generated, hollow: true };
      });
    },
  });
  const unsubscribe = vi.fn();
  const api = {
    previewIdeogramLettering: vi.fn(service.previewIdeogramLettering),
    approveIdeogramLettering: vi.fn(service.approveIdeogramLettering),
    cancelIdeogramLettering: vi.fn(service.cancelIdeogramLettering),
    onIdeogramLetteringProgress: vi.fn<
      IdeogramApi["onIdeogramLetteringProgress"]
    >(() => unsubscribe),
  };
  window.mangaApi = createTestMangaGatewayStub(api);
  return { api, unsubscribe, editor };
}
function modal(editor: LetteringEditor) {
  return (
    <FontsContext.Provider
      value={{
        catalog: DEFAULT_BLOCK_FONT_CATALOG,
        baseOptions: getBaseBlockFontOptions(DEFAULT_BLOCK_FONT_CATALOG),
        options: getBlockFontOptions(DEFAULT_BLOCK_FONT_CATALOG),
        ready: true,
        busy: false,
        registerFont: () => Promise.resolve(),
        removeFont: () => Promise.resolve(),
        savePreferences: () => Promise.resolve(),
      }}
    >
      <IdeogramLetteringModal {...editor} />
    </FontsContext.Provider>
  );
}
function button(name: string | RegExp) {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}
function pauseRequest() {
  let resume!: () => void;
  const pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  return { pending, resume };
}
function radio(group: string, name: string) {
  return within(screen.getByRole("radiogroup", { name: group })).getByRole(
    "radio",
    { name },
  );
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "mangaApi");
});
describe("Ideogram lettering review", () => {
  it("starts in original style with SFX erasure enabled, respecting a switch to current formatting or an offline guide", async () => {
    const { api, editor } = fixture();
    render(modal(editor));
    expect(radio("가이드 서체", "원문 맞춤").getAttribute("aria-checked")).toBe(
      "true",
    );
    const erase = screen.getByRole("switch", { name: "원문 지우기" });
    expect(erase.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(erase);
    fireEvent.click(radio("가이드 서체", "현재 서식"));
    fireEvent.click(button("글자 생성"));
    await screen.findByText("이 블록에 쓸 글자");
    expect(api.previewIdeogramLettering.mock.calls[0][0]).toMatchObject({
      matchOriginal: false,
      eraseOriginal: false,
      guideStyle: "current",
    });
    chooseCustomSelectOption("생성 방식", "가이드만 만들기");
    expect(screen.queryByRole("switch", { name: "원문 지우기" })).toBeNull();
    fireEvent.click(button("가이드 만들기"));
    await waitFor(() =>
      expect(api.previewIdeogramLettering).toHaveBeenCalledTimes(2),
    );
    expect(api.previewIdeogramLettering.mock.calls[1][0]).not.toHaveProperty(
      "eraseOriginal",
    );
    expect(api.previewIdeogramLettering.mock.calls[1][0]).not.toHaveProperty(
      "matchOriginal",
    );
  });

  it("shows the cleaned area only with the candidate and commits held picks from multiple previews in one operation", async () => {
    const { api, editor } = fixture(3, true);
    const commit = vi
      .fn<NonNullable<LetteringEditor["commit"]>>()
      .mockResolvedValue(undefined);
    render(modal({ ...editor, commit }));
    fireEvent.click(button("글자 생성"));
    await screen.findByText("이 블록에 쓸 글자");
    expect(api.previewIdeogramLettering.mock.calls[0][0]).toMatchObject({
      matchOriginal: true,
      eraseOriginal: true,
    });
    const crop = () =>
      document.querySelector<HTMLImageElement>(
        'img[src="' + erased.dataUrl + '"]',
      );
    expect(crop()?.style.left).toBe("10%");
    expect(crop()?.style.top).toBe("20%");
    expect(crop()?.style.width).toBe("35%");
    expect(crop()?.style.height).toBe("40%");
    fireEvent.click(radio("비교할 이미지", "현재"));
    expect(crop()).toBeNull();
    fireEvent.click(radio("비교할 이미지", "원본"));
    expect(crop()).toBeNull();
    fireEvent.click(radio("비교할 이미지", "가이드"));
    expect(crop()).toBeTruthy();
    expect(commit).not.toHaveBeenCalled();
    fireEvent.click(radio("이 블록에 쓸 글자", "생성본"));
    fireEvent.click(button(/선택 보관 후 나머지/));
    await waitFor(() =>
      expect(api.previewIdeogramLettering).toHaveBeenCalledTimes(2),
    );
    expect(api.previewIdeogramLettering.mock.calls[1][0].blockIds).toEqual([
      "b1",
      "b2",
    ]);
    expect(commit).not.toHaveBeenCalled();
    fireEvent.click(button("다음 블록"));
    fireEvent.click(radio("이 블록에 쓸 글자", "가이드"));
    fireEvent.click(button("선택한 2개 적용"));
    await waitFor(() => expect(editor.onClose).toHaveBeenCalledOnce());
    const holdId = api.approveIdeogramLettering.mock.calls[0][0].holdId;
    expect(holdId).toBeTruthy();
    expect(api.approveIdeogramLettering.mock.calls[0][0].retryId).toBe(
      api.previewIdeogramLettering.mock.calls[1][0].requestId,
    );
    expect(
      api.approveIdeogramLettering.mock.calls[1][0].retryId,
    ).toBeUndefined();
    expect(api.approveIdeogramLettering.mock.calls[1][0].holdId).toBe(holdId);
    expect(commit).toHaveBeenCalledExactlyOnceWith({
      requestId: holdId,
      target: editor.target,
      blockIds: ["b0", "b1"],
    });
    expect(editor.apply).not.toHaveBeenCalled();
  });

  it("retains the approved layers when saving fails and never applies an unpaired bitmap", async () => {
    const { editor, api } = fixture(1, true);
    const commit = vi
      .fn<NonNullable<LetteringEditor["commit"]>>()
      .mockRejectedValueOnce(new Error("Busy page"))
      .mockResolvedValue(undefined);
    render(modal({ ...editor, commit }));
    fireEvent.click(button("글자 생성"));
    await screen.findByText("이 블록에 쓸 글자");
    fireEvent.click(radio("이 블록에 쓸 글자", "생성본"));
    fireEvent.click(button("선택한 1개 적용"));
    await screen.findByRole("alert");
    expect(editor.onClose).not.toHaveBeenCalled();
    expect(editor.apply).not.toHaveBeenCalled();
    fireEvent.click(button("선택한 1개 적용"));
    await waitFor(() => expect(editor.onClose).toHaveBeenCalledOnce());
    expect(api.previewIdeogramLettering).toHaveBeenCalledOnce();
    expect(commit.mock.calls[1]).toEqual(commit.mock.calls[0]);
  });
  it("keeps Tab and arrow-key focus inside the dialog and cancels a review on Escape", async () => {
    const { api, editor } = fixture();
    vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockReturnValue(
      document.body,
    );
    render(modal(editor));
    chooseCustomSelectOption("생성 방식", "가이드만 만들기");
    const dialog = screen.getByRole("dialog");
    dialog.focus();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(button("취소"));
    fireEvent.keyDown(button("취소"), { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(button("취소"));
    fireEvent.keyDown(radio("가이드 서체", "현재 서식"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(radio("가이드 서체", "나눔명조 굵게"));
    fireEvent.click(button("가이드 만들기"));
    await screen.findByText("이 블록에 쓸 글자");
    fireEvent.keyDown(radio("비교할 이미지", "가이드"), { key: "Home" });
    expect(document.activeElement).toBe(radio("비교할 이미지", "원본"));
    expect(button("선택한 0개 적용").disabled).toBe(true);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(editor.onClose).toHaveBeenCalledOnce();
    expect(api.cancelIdeogramLettering).toHaveBeenCalledOnce();
    expect(editor.apply).not.toHaveBeenCalled();
  });
  it("offers three versions under one method without prompting on selection", () => {
    const { api, editor } = fixture();
    const view = render(modal(editor));
    const group = () => screen.getByRole("radiogroup", { name: "버전 (VRAM)" });
    expect(
      within(group())
        .getAllByRole("radio")
        .map((item) => item.textContent),
    ).toEqual(["Q4(12GB)", "Q4(8GB)", "Q8(16GB)"]);
    expect(version("Q4(12GB)").getAttribute("aria-checked")).toBe("true");
    expect(
      screen.queryByText(/첫 실행|초성·모음|선택한 글자만 적용/),
    ).toBeNull();
    expect(screen.queryByText(warning)).toBeNull();
    view.rerender(modal({ ...editor, q4LowMemory: "unavailable" }));
    expect(version("Q4(8GB)")).toHaveProperty("disabled", true);
    expect(
      screen.getByText("현재 설정에서는 Q4(8GB)를 사용할 수 없습니다."),
    ).toBeTruthy();
    view.rerender(modal({ ...editor, q4LowMemory: "on" }));
    expect(version("Q4(8GB)").getAttribute("aria-checked")).toBe("true");
    expect(
      document.getElementById(group().getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("RAM을 더 사용해 처리 속도가 느려질 수 있습니다.");
    fireEvent.click(version("Q8(16GB)"));
    expect(screen.queryByText(/첫 실행|15\.50 GB/)).toBeNull();
    expect(screen.queryByText(warning)).toBeNull();
    chooseCustomSelectOption("생성 방식", "가이드만 만들기");
    expect(screen.queryByText(/모델 설치나 GPU/)).toBeNull();
    expect(
      screen.queryByRole("radiogroup", { name: "버전 (VRAM)" }),
    ).toBeNull();
    chooseCustomSelectOption("생성 방식", family);
    expect(version("Q8(16GB)").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(version("Q4(12GB)"));
    expect(version("Q4(12GB)").getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText(warning)).toBeNull();
    expect(api.previewIdeogramLettering).not.toHaveBeenCalled();
  });
  it("starts with the saved Q8 lettering model and keeps version overrides in the editor", () => {
    const { api, editor } = fixture();
    const saved = { ...editor, initialModel: "ideogram-4.6-q8" as const };
    const view = render(modal(saved));
    expect(version("Q8(16GB)").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(version("Q4(8GB)"));
    expect(screen.getByText(warning)).toBeTruthy();
    view.unmount();
    render(modal(saved));
    expect(version("Q8(16GB)").getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText(warning)).toBeNull();
    expect(api.previewIdeogramLettering).not.toHaveBeenCalled();
  });

  it("overrides Q4 per request, preserves the seed when changing versions and restores the saved choice on reopen", async () => {
    const { api, editor } = fixture();
    const saved = { ...editor, q4LowMemory: "on" as const };
    const view = render(modal(saved));
    for (const [idx, label] of [
      "Q4(8GB)",
      "Q4(12GB)",
      "Q4(8GB)",
      "Q8(16GB)",
    ].entries()) {
      fireEvent.click(version(label));
      fireEvent.click(button("글자 생성"));
      await screen.findByText("다른 시드로 다시 생성");
      const request = api.previewIdeogramLettering.mock.calls[idx][0];
      expect(request.seed).toBe(42);
      if (label === "Q8(16GB)")
        expect(request).not.toHaveProperty("q4LowMemory");
      else
        expect(request).toMatchObject({
          variant: "ideogram-4.6-q4",
          q4LowMemory: label === "Q4(8GB)",
        });
    }
    expect(editor.apply).not.toHaveBeenCalled();
    view.unmount();
    render(modal(saved));
    expect(version("Q4(8GB)").getAttribute("aria-checked")).toBe("true");
  });
  it("previews Q4 on the first click and waits for a separate apply action", async () => {
    const { api, editor } = fixture();
    render(modal(editor));
    expect(
      screen.getByRole("combobox", { name: "생성 방식" }).textContent,
    ).toBe(family);
    expect(editor.save).not.toHaveBeenCalled();
    expect(api.previewIdeogramLettering).not.toHaveBeenCalled();
    fireEvent.click(button("글자 생성"));
    await screen.findByText("이 블록에 쓸 글자");
    expect(editor.save).toHaveBeenCalledOnce();
    expect(api.previewIdeogramLettering).toHaveBeenCalledOnce();
    expect(api.previewIdeogramLettering.mock.calls[0][0]).toMatchObject({
      variant: "ideogram-4.6-q4",
      guideStyle: "current",
      seed: 42,
    });
    expect(editor.apply).not.toHaveBeenCalled();
    expect(api.approveIdeogramLettering).not.toHaveBeenCalled();
  });
  it("replaces a disposable Q4 preview with a new seed and preserves the style on a second guide", async () => {
    const { api, editor } = fixture();
    render(modal(editor));
    expect(
      screen.getByRole("combobox", { name: "생성 방식" }).textContent,
    ).toBe(family);
    fireEvent.click(button("글자 생성"));
    const retry = await screen.findByText("다른 시드로 다시 생성");
    expect(api.previewIdeogramLettering.mock.calls[0][0]).toMatchObject({
      variant: "ideogram-4.6-q4",
      guideStyle: "current",
      seed: 42,
    });
    fireEvent.click(retry);
    await waitFor(() =>
      expect(api.previewIdeogramLettering).toHaveBeenCalledTimes(2),
    );
    expect(api.previewIdeogramLettering.mock.calls[1][0]).toMatchObject({
      variant: "ideogram-4.6-q4",
      seed: 43,
    });
    expect(api.cancelIdeogramLettering).toHaveBeenCalledWith({
      requestId: api.previewIdeogramLettering.mock.calls[0][0].requestId,
    });
    chooseCustomSelectOption("생성 방식", "가이드만 만들기");
    fireEvent.click(radio("가이드 서체", "나눔명조 굵게"));
    fireEvent.click(button("가이드 만들기"));
    await waitFor(() =>
      expect(api.previewIdeogramLettering).toHaveBeenCalledTimes(3),
    );
    expect(api.previewIdeogramLettering.mock.calls[2][0]).not.toHaveProperty(
      "q4LowMemory",
    );
    expect(api.previewIdeogramLettering.mock.calls[2][0]).toMatchObject({
      variant: "guide",
      guideStyle: "myeongjo-bold",
    });
    expect(api.approveIdeogramLettering).not.toHaveBeenCalled();
    expect(editor.apply).not.toHaveBeenCalled();
  });
  it("uses the current text or a bold guide, keeping comparison separate from selection", async () => {
    const { api, editor } = fixture();
    render(modal(editor));
    expect(customSelectOptionValues("생성 방식")).toEqual([
      "ideogram",
      "guide",
    ]);
    chooseCustomSelectOption("생성 방식", "가이드만 만들기");
    expect(button("선택한 0개 적용").disabled).toBe(true);
    expect(radio("가이드 서체", "현재 서식").getAttribute("aria-checked")).toBe(
      "true",
    );
    fireEvent.click(radio("가이드 서체", "나눔명조 굵게"));
    fireEvent.click(button("가이드 만들기"));
    await screen.findByText("이 블록에 쓸 글자");
    expect(api.previewIdeogramLettering).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: "guide",
        guideStyle: "myeongjo-bold",
        target: editor.target,
        blockIds: ["b0"],
      }),
    );
    expect(button("다음 블록").disabled).toBe(true);
    fireEvent.click(radio("미리보기 범위", "전체 페이지"));
    fireEvent.click(radio("비교할 이미지", "원본"));
    expect(
      screen.getByRole("region", { name: "원본" }).querySelector("img")?.src,
    ).toBe(generated);
    fireEvent.click(radio("비교할 이미지", "현재"));
    fireEvent.click(radio("미리보기 범위", "블록 확대"));
    fireEvent.click(radio("비교할 이미지", "가이드"));
    expect(
      radio("이 블록에 쓸 글자", "현재 유지").getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(radio("이 블록에 쓸 글자", "가이드"));
    fireEvent.click(radio("이 블록에 쓸 글자", "현재 유지"));
    expect(button("선택한 0개 적용").disabled).toBe(true);
    fireEvent.click(radio("이 블록에 쓸 글자", "가이드"));
    fireEvent.click(button("선택한 1개 적용"));
    await waitFor(() => expect(editor.onClose).toHaveBeenCalledTimes(1));
    expect(
      editor.apply.mock.calls[0][0].patches[0].generatedLettering.dataUrl,
    ).toBe(guide);
  });
  it("keeps chosen art through a retry and applies only the selected blocks once", async () => {
    const { api, editor } = fixture(3);
    render(modal(editor));
    fireEvent.click(version("Q8(16GB)"));
    const seed = screen.getByLabelText("시드");
    fireEvent.change(seed, { target: { value: "2147483647" } });
    fireEvent.blur(seed);
    button("글자 생성").focus();
    fireEvent.click(button("글자 생성"));
    await screen.findByText(/획 안이 비어/);
    expect(api.previewIdeogramLettering).toHaveBeenCalledOnce();
    expect(api.previewIdeogramLettering.mock.calls[0][0]).toMatchObject({
      variant: "ideogram-4.6-q8",
      seed: 2147483647,
    });
    expect(button("선택한 0개 적용").disabled).toBe(true);
    fireEvent.click(radio("비교할 이미지", "가이드"));
    expect(screen.queryByText(/획 안이 비어/)).toBeNull();
    fireEvent.click(radio("이 블록에 쓸 글자", "생성본"));
    fireEvent.click(button("다음 블록"));
    expect(screen.getByRole("alert").textContent).toContain("글자 면적");
    expect(
      within(
        screen.getByRole("radiogroup", { name: "이 블록에 쓸 글자" }),
      ).queryByRole("radio", { name: "생성본" }),
    ).toBeNull();
    fireEvent.click(button("다음 블록"));
    expect(radio("비교할 이미지", "생성본").getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(screen.queryByText(/시드 0 결과/)).toBeNull();
    fireEvent.click(button("이전 블록"));
    fireEvent.click(button("선택 보관 후 나머지 2개 생성"));
    await waitFor(() =>
      expect(api.previewIdeogramLettering).toHaveBeenCalledTimes(2),
    );
    expect(api.previewIdeogramLettering.mock.calls[1][0]).toMatchObject({
      target: editor.target,
      blockIds: ["b1", "b2"],
      seed: 0,
    });
    expect(api.approveIdeogramLettering.mock.calls[0][0].selections).toEqual([
      { blockId: "b0", choice: "generated" },
    ]);
    expect(editor.apply).not.toHaveBeenCalled();
    fireEvent.click(button("이전 블록"));
    expect(screen.getByText(/다시 생성하려면 ‘현재 유지’/)).toBeTruthy();
    fireEvent.click(button("다음 블록"));
    fireEvent.click(radio("이 블록에 쓸 글자", "가이드"));
    fireEvent.click(button("선택한 2개 적용"));
    await waitFor(() => expect(editor.apply).toHaveBeenCalledTimes(1));
    const { patches, target } = editor.apply.mock.calls[0][0];
    expect(target).toEqual(editor.target);
    expect(
      patches.map((p) => [p.blockId, p.generatedLettering.dataUrl]),
    ).toEqual([
      ["b0", generated],
      ["b1", guide],
    ]);
  });
  it("announces why GPU work is waiting, resumes progress and can stop while waiting", async () => {
    const { api, editor, unsubscribe } = fixture(2);
    let resolve!: (preview: IdeogramLetteringPreview) => void;
    api.previewIdeogramLettering.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    render(modal({ ...editor, q4LowMemory: "on" }));
    fireEvent.click(button("글자 생성"));
    await waitFor(() =>
      expect(api.previewIdeogramLettering).toHaveBeenCalledOnce(),
    );
    const payload = api.previewIdeogramLettering.mock.calls[0][0];
    const progress = api.onIdeogramLetteringProgress.mock.calls[0][0];
    const status = () => screen.getByRole("status").textContent;
    const { requestId } = payload;

    act(() => progress({ requestId, phase: "downloading" }));
    expect(status()?.trim()).toBe("파일 다운로드 중");
    act(() => progress({ requestId, phase: "preparing" }));
    expect(status()).toBe("미리보기 준비 중…");
    act(() => progress({ requestId, phase: "erasing" }));
    expect(status()).toBe("원문 지우는 중");

    const batch = { requestId, total: 2 };
    act(() =>
      progress({ ...batch, phase: "waiting", gpuWaitReason: "memory" }),
    );
    expect(status()).toBe(
      "0 / 2 · GPU 메모리에 여유가 생길 때까지 기다립니다.",
    );
    act(() => progress({ ...batch, phase: "rendering" }));
    expect(status()).toBe("글자 준비 중 0 / 2");

    const counts = { ...batch, completed: 1 };
    for (const [gpuWaitReason, text] of [
      ["memory", "GPU 메모리에 여유가"],
      ["inference", "다른 GPU 추론이"],
      ["telemetry", "GPU 메모리 상태를 다시 확인"],
    ] as const) {
      act(() => progress({ ...counts, phase: "waiting", gpuWaitReason }));
      expect(status()).toContain("1 / 2 · " + text);
      expect(button("생성 취소").disabled).toBe(false);
      expect(button("글자 생성").disabled).toBe(true);
      act(() => progress({ ...counts, phase: "rendering" }));
      expect(status()).toContain("글자 준비 중 1 / 2");
    }
    act(() =>
      progress({ requestId, phase: "waiting", gpuWaitReason: "memory" }),
    );
    expect(status()).toBe("GPU 메모리에 여유가 생길 때까지 기다립니다.");
    fireEvent.click(button("생성 취소"));
    await waitFor(() => expect(button("글자 생성").disabled).toBe(false));
    expect(api.cancelIdeogramLettering).toHaveBeenCalledWith({ requestId });
    expect(unsubscribe).toHaveBeenCalledOnce();
    await act(async () => resolve({ ...payload, items: [] }));
    expect(editor.apply).not.toHaveBeenCalled();
  });
  it("ignores unrelated progress, stops without applying and closes an unused review", async () => {
    const { api, editor, unsubscribe } = fixture();
    let resolve!: (preview: IdeogramLetteringPreview) => void;
    api.previewIdeogramLettering.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    render(modal(editor));
    chooseCustomSelectOption("생성 방식", "가이드만 만들기");
    fireEvent.click(button("가이드 만들기"));
    await waitFor(() =>
      expect(api.previewIdeogramLettering).toHaveBeenCalledTimes(1),
    );
    const payload = api.previewIdeogramLettering.mock.calls[0][0];
    const progress = api.onIdeogramLetteringProgress.mock.calls[0][0];
    act(() =>
      progress({
        requestId: payload.requestId,
        phase: "downloading",
        progressPercent: 0.49,
      }),
    );
    expect(screen.getByText(/49%/)).toBeTruthy();
    act(() =>
      progress({
        requestId: "other",
        phase: "rendering",
        completed: 1,
        total: 2,
      }),
    );
    expect(screen.getByText(/49%/)).toBeTruthy();
    act(() =>
      progress({
        requestId: payload.requestId,
        phase: "rendering",
        completed: 1,
        total: 2,
      }),
    );
    expect(screen.getByText(/글자 준비 중 1 \/ 2/)).toBeTruthy();
    fireEvent.click(button("생성 취소"));
    await waitFor(() => expect(button("가이드 만들기").disabled).toBe(false));
    expect(api.cancelIdeogramLettering).toHaveBeenCalledWith({
      requestId: payload.requestId,
    });
    await act(async () => resolve({ ...payload, items: [] }));
    expect(screen.queryByText("이 블록에 쓸 글자")).toBeNull();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    fireEvent.click(button("가이드 만들기"));
    await screen.findByText("이 블록에 쓸 글자");
    fireEvent.click(button("취소"));
    expect(editor.onClose).toHaveBeenCalledTimes(1);
    expect(api.cancelIdeogramLettering).toHaveBeenCalledTimes(2);
    expect(editor.apply).not.toHaveBeenCalled();
  });
  it("invalidates a preview and the user's selection after a page change", async () => {
    const { api, editor } = fixture();
    const { rerender } = render(modal({ ...editor, original: "" }));
    fireEvent.click(radio("비교할 이미지", "원본"));
    expect(screen.getByText(/이미지를 기다리는/)).toBeTruthy();
    chooseCustomSelectOption("생성 방식", "가이드만 만들기");
    fireEvent.click(button("가이드 만들기"));
    await screen.findByText("이 블록에 쓸 글자");
    fireEvent.click(radio("이 블록에 쓸 글자", "가이드"));
    rerender(
      modal({
        ...editor,
        target: { ...editor.target, revision: "page-v1:different" },
      }),
    );
    expect(screen.getByText(/페이지가 변경됐습니다/)).toBeTruthy();
    expect(button("선택한 0개 적용").disabled).toBe(true);
    expect(api.cancelIdeogramLettering).toHaveBeenCalledTimes(1);
    expect(editor.apply).not.toHaveBeenCalled();
  });
  it("retains approved picks when canceling only the remaining batch and can drop a pick", async () => {
    const { api, editor } = fixture(3);
    const { result } = renderHook(() => useIdeogramLettering(editor));
    await act(() => result.current.run(request));
    act(() => result.current.choose("b0", "guide"));
    let resolve!: (preview: IdeogramLetteringPreview) => void;
    api.previewIdeogramLettering.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.run(request);
      void result.current.run(request);
    });
    await waitFor(() =>
      expect(api.previewIdeogramLettering).toHaveBeenCalledTimes(2),
    );
    const payload = api.previewIdeogramLettering.mock.calls[1][0];
    expect(payload.blockIds).toEqual(["b1", "b2"]);
    await act(() => result.current.stop());
    await act(async () => {
      resolve({ ...payload, items: [] });
      await pending;
    });
    act(() => result.current.choose("b0", "generated"));
    expect(result.current.review.held.get("b0")?.choice).toBe("guide");
    expect(result.current.review.preview).toBeUndefined();
    expect(editor.apply).not.toHaveBeenCalled();
    act(() => result.current.choose("b0", "keep"));
    expect(result.current.count).toBe(0);
    await act(() =>
      result.current.run({ ...request, guideStyle: "myeongjo-bold" }),
    );
    expect(api.previewIdeogramLettering.mock.calls[2][0].blockIds).toEqual(
      editor.blockIds,
    );
  });
  it("fails closed on save, preview and one-shot approval errors; retries a locked edit locally", async () => {
    const { api, editor } = fixture();
    const { result } = renderHook(() => useIdeogramLettering(editor));
    editor.save.mockRejectedValueOnce(new Error());
    await act(() => result.current.run(request));
    expect(result.current.error).toBe("saving");
    expect(api.previewIdeogramLettering).not.toHaveBeenCalled();
    api.previewIdeogramLettering.mockImplementationOnce(async (p) => ({
      ...p,
      requestId: "expired",
      items: [],
    }));
    await act(() => result.current.run(request));
    expect(result.current.error).toBe("preview");
    await act(() => result.current.run(request));
    act(() => result.current.choose("b0", "guide"));
    api.approveIdeogramLettering.mockResolvedValueOnce({
      target: editor.target,
      patches: [],
    });
    await act(() => result.current.run());
    expect(result.current.error).toBe("approving");
    expect(result.current.count).toBe(0);
    expect(editor.apply).not.toHaveBeenCalled();
    await act(() => result.current.run(request));
    act(() => result.current.choose("b0", "guide"));
    editor.apply.mockImplementationOnce(() => {
      throw new Error();
    });
    await act(() => result.current.run());
    expect(result.current.error).toBe("applying");
    expect(result.current.count).toBe(1);
    expect(editor.onClose).not.toHaveBeenCalled();
    await act(() => result.current.run());
    expect(result.current.error).toBeUndefined();
    expect(api.approveIdeogramLettering).toHaveBeenCalledTimes(2);
    expect(editor.onClose).toHaveBeenCalledTimes(1);
  });
  it("can close a review when an old render box has moved entirely off the page", () => {
    const { editor, api } = fixture();
    editor.page.blocks[0].renderBbox = { x: 1200, y: -500, w: 120, h: 80 };
    render(modal(editor));
    fireEvent.click(radio("비교할 이미지", "원본"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(editor.onClose).toHaveBeenCalledOnce();
    expect(api.previewIdeogramLettering).not.toHaveBeenCalled();
  });
  it("does not save or preview if stopped in the same turn", async () => {
    const { api, editor } = fixture();
    const { result } = renderHook(() => useIdeogramLettering(editor));
    await act(async () => {
      const pending = result.current.run(request);
      await result.current.stop();
      await pending;
    });
    expect(editor.save).not.toHaveBeenCalled();
    expect(api.previewIdeogramLettering).not.toHaveBeenCalled();
  });
  it.each(["resolved", "rejected"])(
    "ignores a late %s editor save after stopping",
    async (outcome) => {
      const { api, editor } = fixture();
      const gate = pauseRequest();
      editor.save.mockImplementationOnce(async () => {
        await gate.pending;
        if (outcome === "rejected") throw new Error("Stale save");
        return editor.target;
      });
      const { result } = renderHook(() => useIdeogramLettering(editor));
      let running!: Promise<void>;
      act(() => {
        running = result.current.run(request);
      });
      await waitFor(() => expect(editor.save).toHaveBeenCalledOnce());
      await act(() => result.current.stop());
      await act(async () => {
        gate.resume();
        await running;
      });
      expect(result.current.error).toBeUndefined();
      expect(result.current.busy).toBeUndefined();
      expect(api.previewIdeogramLettering).not.toHaveBeenCalled();
    },
  );
  it("surfaces a worker cancellation failure without applying the abandoned preview", async () => {
    const { api, editor } = fixture();
    const error = new Error("Worker disconnected");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(() => useIdeogramLettering(editor));
    await act(() => result.current.run(request));
    api.cancelIdeogramLettering.mockRejectedValueOnce(error);
    await act(() => result.current.stop());
    expect(result.current.error).toBe("stopping");
    expect(log).toHaveBeenCalledWith("Could not cancel lettering", error);
    expect(result.current.review.preview).toBeUndefined();
    expect(editor.apply).not.toHaveBeenCalled();
  });
  it.each(["stop", "wrong bitmap"])(
    "releases the erasure retry on %s before the next preview",
    async (action) => {
      const { api, editor } = fixture(2, true);
      const gate = pauseRequest();
      const commit = vi.fn<NonNullable<LetteringEditor["commit"]>>();
      const approve = api.approveIdeogramLettering.getMockImplementation();
      if (!approve) throw new Error("Missing preview approval service");
      api.approveIdeogramLettering.mockImplementationOnce(async (payload) => {
        const response = await approve(payload);
        await gate.pending;
        if (action === "wrong bitmap")
          response.patches[0].generatedLettering.dataUrl = guide;
        return response;
      });
      const { result } = renderHook(() =>
        useIdeogramLettering({ ...editor, commit }),
      );
      await act(() => result.current.run(erasedRequest));
      act(() => result.current.choose("b0", "generated"));
      let running!: Promise<void>;
      act(() => {
        running = result.current.run(erasedRequest);
      });
      await waitFor(() =>
        expect(api.approveIdeogramLettering).toHaveBeenCalledOnce(),
      );
      const { requestId, retryId } =
        api.approveIdeogramLettering.mock.calls[0][0];
      expect(retryId).toBeTruthy();
      if (action === "stop") await act(() => result.current.stop());
      await act(async () => {
        gate.resume();
        await running;
      });
      expect(result.current.error).toBe(
        action === "stop" ? undefined : "approving",
      );
      expect(api.cancelIdeogramLettering).toHaveBeenCalledWith({
        requestId: retryId,
      });
      expect(api.cancelIdeogramLettering).toHaveBeenCalledWith({ requestId });
      expect(api.previewIdeogramLettering).toHaveBeenCalledOnce();
      expect(result.current.count).toBe(0);
      expect(commit).not.toHaveBeenCalled();
    },
  );
  it("never applies lettering over an unerased background when the editor cannot commit both", async () => {
    const { editor } = fixture(1, true);
    const { result } = renderHook(() => useIdeogramLettering(editor));
    await act(() => result.current.run(erasedRequest));
    act(() => result.current.choose("missing", "guide"));
    expect(result.current.count).toBe(0);
    act(() => result.current.choose("b0", "generated"));
    await act(() => result.current.run());
    expect(result.current.error).toBe("applying");
    expect(editor.apply).not.toHaveBeenCalled();
    expect(editor.onClose).not.toHaveBeenCalled();
  });
  it("keeps the modal open and choices stable until the combined save finishes", async () => {
    const { editor } = fixture(1, true);
    const gate = pauseRequest();
    const commit = vi.fn(() => gate.pending);
    const { result } = renderHook(() =>
      useIdeogramLettering({ ...editor, commit }),
    );
    await act(() => result.current.run(erasedRequest));
    act(() => result.current.choose("b0", "generated"));
    let running!: Promise<void>;
    act(() => {
      running = result.current.run();
    });
    await waitFor(() => expect(result.current.busy).toBe("applying"));
    act(() => {
      result.current.choose("b0", "keep");
      result.current.close();
    });
    expect(result.current.count).toBe(1);
    expect(editor.onClose).not.toHaveBeenCalled();
    await act(async () => {
      gate.resume();
      await running;
    });
    expect(editor.onClose).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledOnce();
  });
});
describe("Ideogram inpainting choices", () => {
  it.each(Object.entries(APP_I18N_RESOURCES))(
    "keeps the VRAM labels and warnings without setup and retry explanations in %s",
    (_locale, { components: { ideogram, settings } }) => {
      expect(ideogram.version).toContain("VRAM");
      expect(ideogram.versions).toEqual({
        q4: "Q4(12GB)",
        lowMemory: "Q4(8GB)",
        q8: "Q8(16GB)",
      });
      expect(ideogram.lowMemory.warning).not.toMatch(/CUDA|VRAM|MiB|GB/);
      for (const key of [
        "download",
        "confirmed",
        "check",
        "checking",
        "terms",
        "termsNotice",
        "agreeSelect",
        "agreeGenerate",
        "guideHint",
        "review",
        "notApplied",
        "retrySeed",
      ])
        expect(ideogram).not.toHaveProperty(key);
      expect(settings.image).not.toHaveProperty("ideogramHint");
      expect(settings.models).not.toHaveProperty("ideogramRuntime");
    },
  );
  function settings() {
    const { api } = fixture();
    const props = {
      controlsBusy: false,
      allowUnsafeLowMemoryFlux: false,
      usesAppleHardware: false,
      usesNvidiaHardware: true,
      unifiedMemoryMb: null,
      inpaintingModel: "qwen-image-2.1",
      setInpaintingModel: vi.fn(),
      setAllowUnsafeLowMemoryFlux: vi.fn(),
      clearTestState: vi.fn(),
    } as const;
    const { rerender } = render(<InpaintingModelSettings {...props} />);
    return { api, props, rerender };
  }
  it("lists Ideogram once and preserves the saved erasure model", () => {
    const { api, props, rerender } = settings();
    const options = within(
      screen.getByRole("group", { name: "원문 지우기 모델" }),
    ).getAllByRole("button");
    expect(options.slice(0, 2)).toEqual([
      button(family),
      button("Qwen Image 2.1"),
    ]);
    expect(button("Qwen Image 2.1").getAttribute("aria-pressed")).toBe("true");
    rerender(
      <InpaintingModelSettings {...props} inpaintingModel="ideogram-4.6-q8" />,
    );
    expect(button(family).getAttribute("aria-pressed")).toBe("true");
    expect(version("Q8(16GB)").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(button(family));
    expect(props.setInpaintingModel).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /약관|동의/ })).toBeNull();
    expect(api.previewIdeogramLettering).not.toHaveBeenCalled();
  });
  it("selects Ideogram Q4 immediately like Qwen without requesting a preview", () => {
    const { api, props, rerender } = settings();
    fireEvent.click(button(family));
    expect(props.setInpaintingModel).toHaveBeenCalledExactlyOnceWith(
      "ideogram-4.6-q4",
    );
    expect(props.clearTestState).toHaveBeenCalledTimes(1);
    rerender(
      <InpaintingModelSettings {...props} inpaintingModel="ideogram-4.6-q4" />,
    );
    expect(screen.queryByRole("button", { name: /약관|동의/ })).toBeNull();
    expect(button(family).getAttribute("aria-pressed")).toBe("true");
    expect(api.previewIdeogramLettering).not.toHaveBeenCalled();
  });
  it("disables unsupported or busy devices", () => {
    const { props, rerender } = settings();
    rerender(<InpaintingModelSettings {...props} controlsBusy />);
    expect(button(family).disabled).toBe(true);
    rerender(<InpaintingModelSettings {...props} usesNvidiaHardware={false} />);
    expect(button(family).disabled).toBe(true);
    rerender(
      <InpaintingModelSettings
        {...props}
        usesNvidiaHardware={false}
        usesAmdHardware
      />,
    );
    expect(button(family).disabled).toBe(false);
  });
});
