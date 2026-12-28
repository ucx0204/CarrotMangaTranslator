/** @vitest-environment jsdom */

import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_BLOCK_FONT_ID } from "../src/shared/blockFontCatalog";
import type { FontPreferences } from "../src/shared/libraryTypes";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import { FontManagerModal } from "../src/renderer/src/components/FontManagerModal";
import { FontsContext } from "../src/renderer/src/fonts/fontsContextValue";
import { FontsProvider } from "../src/renderer/src/fonts/FontsProvider";
import {
  createBlockFontCatalog,
  getBaseBlockFontOptions,
  getBlockFontOptions,
} from "../src/renderer/src/lib/fonts";
import { dismissToast, getToasts } from "../src/renderer/src/lib/toastStore";
import * as fontMatch from "../src/renderer/src/lib/registeredFontMatch";

afterEach(() => {
  cleanup();
  for (const item of getToasts()) {
    dismissToast(item.id);
  }
  document.getElementById("mgt-custom-fonts")?.remove();
  vi.restoreAllMocks();
});

describe("FontManagerModal", () => {
  it("offers only registered faces, shares the measured draft and withdraws hidden candidates", async () => {
    const id = "7432f752-8615-4708-a3d6-57bbcb05bdda";
    const choice = {
      id,
      reference: "nanum-gothic",
      weight: 400,
      distance: 0.03,
    };
    const measure = vi
      .spyOn(fontMatch, "measureRegisteredFontMatch")
      .mockResolvedValue(choice);
    const catalog = createBlockFontCatalog(
      [
        {
          id,
          label: "우리 서체",
          family: `MGTUser-${id}`,
          fileName: `${id}.ttf`,
        },
      ],
      {
        favoriteIds: [],
        orderedIds: [],
        hiddenIds: [],
        defaultFontId: DEFAULT_BLOCK_FONT_ID,
      },
    );
    const savePreferences = vi.fn(async () => {});
    render(
      <FontsContext.Provider
        value={{
          catalog,
          baseOptions: getBaseBlockFontOptions(catalog),
          options: getBlockFontOptions(catalog),
          ready: true,
          busy: false,
          registerFont: async () => {},
          removeFont: async () => {},
          savePreferences,
        }}
      >
        <FontManagerModal onClose={vi.fn()} />
      </FontsContext.Provider>,
    );
    const matching = () =>
      screen.getByRole("checkbox", { name: "우리 서체 자동 맞춤 후보에 포함" });
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    fireEvent.click(matching());
    await waitFor(() => expect(matching()).toHaveProperty("checked", true));
    expect(matching().closest("label")?.title).toContain("나눔고딕 400");
    fireEvent.click(matching());
    measure.mockResolvedValueOnce({ ...choice, emphasisOnly: true });
    fireEvent.click(matching());
    const limited = await screen.findByRole("checkbox", {
      name: "우리 서체 자동 맞춤은 강조·제목만",
    });
    expect(limited).toHaveProperty("checked", true);
    expect(limited.closest("label")?.title).toContain("강조 대사와 제목에만");
    expect(limited.closest("label")?.textContent).toContain("강조·제목만");
    fireEvent.click(
      screen.getByRole("button", { name: "우리 서체 목록에서 숨기기" }),
    );
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "우리 서체 목록에 다시 표시" }),
    );
    expect(matching()).toHaveProperty("checked", false);
    fireEvent.click(matching());
    await waitFor(() => expect(matching()).toHaveProperty("checked", true));
    expect(measure).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() =>
      expect(savePreferences).toHaveBeenCalledWith(
        expect.objectContaining({ autoMatches: [choice] }),
      ),
    );
  });
  it("shows registration failure and re-enables the import button", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const source = createTestMangaGatewayStub({
      getFontLibrary: async () => ({
        customFonts: [],
        preferences: {
          hiddenIds: [],
          favoriteIds: [],
          orderedIds: [],
          defaultFontId: DEFAULT_BLOCK_FONT_ID,
        },
      }),
      onFontLibraryChanged: () => () => undefined,
      registerCustomFont: async () => {
        throw new Error("OTS invalid font");
      },
    });
    render(
      <FontsProvider source={source}>
        <FontManagerModal onClose={vi.fn()} />
      </FontsProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "설치된 폰트" }));
    const button = await screen.findByRole("button", {
      name: /폰트.*추가|폰트.*등록/,
    });
    await waitFor(() =>
      expect((button as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(button);
    await waitFor(() =>
      expect(
        getToasts().some((item) =>
          item.message.includes("폰트를 등록하지 못했습니다"),
        ),
      ).toBe(true),
    );
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(getToasts()[0]?.duration).toBe(0);
  });
  it("keeps a deletion failure visible and makes retry available", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const removeCustomFont = vi.fn(async () => {
      throw Error("file busy");
    });
    const source = createTestMangaGatewayStub({
      getFontLibrary: async () => ({
        customFonts: [
          {
            id: "custom",
            label: "Retry Font",
            family: "RetryFont",
            fileName: "retry.otf",
          },
        ],
        preferences: {
          hiddenIds: [],
          favoriteIds: [],
          orderedIds: [],
          defaultFontId: DEFAULT_BLOCK_FONT_ID,
        },
      }),
      onFontLibraryChanged: () => () => {},
      removeCustomFont,
    });
    render(
      <FontsProvider source={source}>
        <FontManagerModal onClose={vi.fn()} />
      </FontsProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "설치된 폰트" }));
    const button = await screen.findByRole("button", {
      name: "Retry Font 삭제",
    });
    fireEvent.click(button);
    await waitFor(() =>
      expect(getToasts()).toContainEqual(
        expect.objectContaining({
          variant: "error",
          duration: 0,
          message: expect.stringContaining("폰트를 삭제하지 못했습니다"),
        }),
      ),
    );
    expect(button).toHaveProperty("disabled", false);
    fireEvent.click(button);
    await waitFor(() => expect(removeCustomFont).toHaveBeenCalledTimes(2));
  });
  it("saves hidden fonts and keeps the default font visible", async () => {
    const saveFontPreferences = vi.fn(async (preferences) => ({
      customFonts: [],
      preferences,
    }));
    Object.defineProperty(window, "mangaApi", {
      configurable: true,
      value: createTestMangaGatewayStub({
        getFontLibrary: async () => ({
          customFonts: [],
          preferences: {
            hiddenIds: [],
            favoriteIds: [],
            orderedIds: [],
            defaultFontId: DEFAULT_BLOCK_FONT_ID,
          },
        }),
        onFontLibraryChanged: () => () => undefined,
        saveFontPreferences,
      }),
    });

    render(
      <FontsProvider>
        <FontManagerModal onClose={vi.fn()} />
      </FontsProvider>,
    );

    const hideButtons = await screen.findAllByRole("button", {
      name: /목록에서 숨기기$/,
    });
    const enabledHide = hideButtons.find(
      (button) => !(button as HTMLButtonElement).disabled,
    );
    expect(enabledHide).toBeTruthy();
    fireEvent.click(enabledHide as HTMLButtonElement);
    expect(screen.getByRole("heading", { name: "숨긴 폰트" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "설치된 폰트" }));
    fireEvent.click(screen.getByRole("button", { name: "뒤로" }));
    expect(screen.getByRole("heading", { name: "숨긴 폰트" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "저장" }));

    await waitFor(() => expect(saveFontPreferences).toHaveBeenCalledOnce());
    const saved = saveFontPreferences.mock.calls[0]?.[0];
    expect(saved?.hiddenIds).toHaveLength(1);
    expect(saved?.hiddenIds).not.toContain(DEFAULT_BLOCK_FONT_ID);
  });

  it("restores hidden fonts and deletes custom fonts from the manager", async () => {
    const customId = "7432f752-8615-4708-a3d6-57bbcb05bdda";
    const removeCustomFont = vi.fn(async () => undefined);
    const preferences: FontPreferences = {
      hiddenIds: [customId],
      favoriteIds: [],
      orderedIds: [],
      defaultFontId: DEFAULT_BLOCK_FONT_ID,
    };
    const catalog = createBlockFontCatalog(
      [
        {
          id: customId,
          label: "My Font",
          family: "MGTUser-MyFont",
          fileName: "my-font.otf",
        },
      ],
      preferences,
    );

    render(
      <FontsContext.Provider
        value={{
          catalog,
          baseOptions: getBaseBlockFontOptions(catalog),
          options: getBlockFontOptions(catalog),
          ready: true,
          busy: false,
          registerFont: () => Promise.resolve(),
          removeFont: removeCustomFont,
          savePreferences: () => Promise.resolve(),
        }}
      >
        <FontManagerModal onClose={vi.fn()} />
      </FontsContext.Provider>,
    );

    fireEvent.click(
      await screen.findByRole("button", {
        name: "My Font 목록에 다시 표시",
      }),
    );
    expect(
      screen.getByRole("button", { name: "My Font 목록에서 숨기기" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "설치된 폰트" }));
    fireEvent.click(screen.getByRole("button", { name: "My Font 삭제" }));
    await waitFor(() =>
      expect(removeCustomFont).toHaveBeenCalledWith(customId),
    );
  });

  it("keeps the modal open and reports a preference save failure", async () => {
    const error = new Error("disk full");
    const saveFontPreferences = vi.fn().mockRejectedValue(error);
    const onClose = vi.fn();
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    Object.defineProperty(window, "mangaApi", {
      configurable: true,
      value: createTestMangaGatewayStub({
        getFontLibrary: async () => ({
          customFonts: [],
          preferences: {
            hiddenIds: [],
            favoriteIds: [],
            orderedIds: [],
            defaultFontId: DEFAULT_BLOCK_FONT_ID,
          },
        }),
        onFontLibraryChanged: () => () => undefined,
        saveFontPreferences,
      }),
    });

    render(
      <FontsProvider>
        <FontManagerModal onClose={onClose} />
      </FontsProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "저장" }));

    await waitFor(() => expect(saveFontPreferences).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(getToasts()).toContainEqual(
        expect.objectContaining({
          variant: "error",
          message: "폰트 설정을 저장하지 못했습니다.",
        }),
      ),
    );
    expect(consoleError).toHaveBeenCalledWith(error);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "폰트 관리" })).toBeTruthy();
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "저장" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
  });
});
