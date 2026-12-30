import { act, renderHook } from "@testing-library/react";
import { createCodexTypesettingPreferences } from "../src/shared/codexTypesettingDefaults";
/** @vitest-environment jsdom */

import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import exampleSettings from "../settings.example.json";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import { appI18n, initializeAppI18n } from "../src/renderer/src/appI18n";
import { ToastViewport } from "../src/renderer/src/components/ui/ToastViewport";
import { useSettingsDialog } from "../src/renderer/src/hooks/useSettingsDialog";
import { dismissToast, getToasts } from "../src/renderer/src/lib/toastStore";
import type { AppSettings } from "../src/shared/settingsTypes";
import { SETTINGS_CREDENTIALS_UNAVAILABLE } from "../src/shared/settingsSecrets";

const initialSettings = structuredClone(exampleSettings) as AppSettings;

afterEach(async () => {
  cleanup();
  for (const item of getToasts()) dismissToast(item.id);
  vi.clearAllMocks();
  await appI18n.changeLanguage("ko");
});

describe("settings dialog save flow", () => {
  it("applies the locale returned by the settings store only after a successful save", async () => {
    const restored = {
      ...initialSettings,
      ui: { ...initialSettings.ui, locale: "ko" as const },
    };
    const draft = {
      ...restored,
      ui: { ...restored.ui, locale: "ja" as const },
    };
    const saved = {
      ...restored,
      ui: { ...restored.ui, locale: "en" as const },
    };
    const save = vi
      .fn<() => Promise<AppSettings>>()
      .mockRejectedValueOnce(new Error("Conflicting settings"))
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce(restored);
    window.mangaApi = createTestMangaGatewayStub({
      getSettings: async () => restored,
      saveSettings: save,
    });
    const status = vi.fn();
    const hook = renderHook(() => useSettingsDialog(status));
    await act(async () => {
      await hook.result.current.openSettings();
    });
    act(() => hook.result.current.closeSettings());
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      await hook.result.current.submitSettings(draft);
    });
    expect(appI18n.language).toBe("ko");
    expect(hook.result.current.settings?.ui?.locale).toBe("ko");
    await act(async () => {
      await hook.result.current.submitSettings(draft);
    });
    expect(appI18n.language).toBe("en");
    expect(status).toHaveBeenLastCalledWith("Settings saved.");
    expect(hook.result.current.settings?.ui?.locale).toBe("en");
    await act(async () => {
      await hook.result.current.submitSettings(restored);
    });
    expect(appI18n.language).toBe("ko");
    expect(hook.result.current.settings?.ui?.locale).toBe("ko");
  });

  it("opens a recovery state on a failed read and returns to settings after explicit recovery", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const recoverSettingsCredentials = vi.fn(async () =>
      structuredClone(initialSettings),
    );
    window.mangaApi = createTestMangaGatewayStub({
      getSettings: vi.fn(async () => {
        throw new Error(SETTINGS_CREDENTIALS_UNAVAILABLE);
      }),
      recoverSettingsCredentials,
    });
    await initializeAppI18n("ko");
    const hook = renderHook(() => useSettingsDialog(vi.fn()));
    await act(async () => {
      await hook.result.current.openSettings();
    });
    expect(hook.result.current.settingsOpen).toBe(true);
    expect(hook.result.current.settings).toBeNull();
    expect(hook.result.current.settingsFailure).toContain(
      SETTINGS_CREDENTIALS_UNAVAILABLE,
    );
    expect(recoverSettingsCredentials).not.toHaveBeenCalled();
    await act(async () => {
      await hook.result.current.recoverCredentials();
    });
    expect(recoverSettingsCredentials).toHaveBeenCalledWith(true);
    expect(hook.result.current.settings).toEqual(initialSettings);
    expect(hook.result.current.settingsFailure).toBeNull();
    expect(hook.result.current.settingsOpen).toBe(true);
    log.mockRestore();
  });

  it("retries a load failure without resetting credentials", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const getSettings = vi
      .fn<() => Promise<AppSettings>>()
      .mockRejectedValue(new Error("Read failed"));
    const recoverSettingsCredentials = vi.fn();
    window.mangaApi = createTestMangaGatewayStub({
      getSettings,
      recoverSettingsCredentials,
    });
    const hook = renderHook(() => useSettingsDialog(vi.fn()));
    await act(async () => {
      await hook.result.current.openSettings();
    });
    expect(hook.result.current.settingsOpen).toBe(true);
    getSettings.mockResolvedValue(structuredClone(initialSettings));
    await act(async () => {
      await hook.result.current.openSettings();
    });
    expect(hook.result.current.settings).toEqual(initialSettings);
    expect(hook.result.current.settingsFailure).toBeNull();
    expect(recoverSettingsCredentials).not.toHaveBeenCalled();
    log.mockRestore();
  });
  it("keeps the dialog open and shows a success toast after saving", async () => {
    const saveSettings = vi.fn(async (settings: AppSettings) =>
      structuredClone(settings),
    );
    window.mangaApi = createTestMangaGatewayStub({
      getSettings: vi.fn(async () => structuredClone(initialSettings)),
      saveSettings,
    });
    await initializeAppI18n("ko");
    const pushStatus = vi.fn();

    render(
      <I18nextProvider i18n={appI18n}>
        <SettingsDialogHarness pushStatus={pushStatus} />
        <ToastViewport />
      </I18nextProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("settings-ready").textContent).toBe("ready"),
    );
    fireEvent.click(screen.getByRole("button", { name: "open settings" }));
    expect(screen.getByTestId("settings-open").textContent).toBe("open");

    fireEvent.click(screen.getByRole("button", { name: "save settings" }));

    await waitFor(() => expect(saveSettings).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.getByTestId("settings-busy").textContent).toBe("idle"),
    );
    expect(screen.getByTestId("settings-open").textContent).toBe("open");

    const statusMessage = appI18n.t("settings.saved", { ns: "renderer" });
    const toastMessage = appI18n.t("settings.savedToast", { ns: "renderer" });
    expect(pushStatus).toHaveBeenCalledWith(statusMessage);
    const toastRegion = screen.getByRole("region", { name: "알림" });
    expect(within(toastRegion).getByRole("status").textContent).toContain(
      toastMessage,
    );
    expect(getToasts()[0]).toMatchObject({
      message: toastMessage,
      variant: "success",
    });

    fireEvent.click(screen.getByRole("button", { name: "close settings" }));
    expect(screen.getByTestId("settings-open").textContent).toBe("closed");
  });
});

function SettingsDialogHarness({
  pushStatus,
}: {
  pushStatus: (message: string) => void;
}): React.JSX.Element {
  const dialog = useSettingsDialog(pushStatus);
  return (
    <>
      <button type="button" onClick={() => void dialog.openSettings()}>
        open settings
      </button>
      <button
        type="button"
        disabled={!dialog.settings}
        onClick={() => {
          if (dialog.settings) void dialog.submitSettings(dialog.settings);
        }}
      >
        save settings
      </button>
      <button type="button" onClick={dialog.closeSettings}>
        close settings
      </button>
      <output data-testid="settings-ready">
        {dialog.settings ? "ready" : "loading"}
      </output>
      <output data-testid="settings-open">
        {dialog.settingsOpen ? "open" : "closed"}
      </output>
      <output data-testid="settings-busy">
        {dialog.settingsBusy ? "busy" : "idle"}
      </output>
    </>
  );
}

it("saves font preferences narrowly while preserving other current settings", async () => {
  const save = vi.fn(async (value) => value);
  const wholeSave = vi.fn();
  window.mangaApi = createTestMangaGatewayStub({
    getSettings: async () => structuredClone(initialSettings),
    saveSettings: wholeSave,
    saveCodexTypesettingPreferences: save,
  });
  const hook = renderHook(() => useSettingsDialog(vi.fn()));
  await waitFor(() => expect(hook.result.current.settings).not.toBeNull());
  const preferences = createCodexTypesettingPreferences("ko");
  preferences.presets[0].fonts[0].purpose = "Keep the current character voice";
  await act(async () => {
    await hook.result.current.saveCodexPreferences?.(preferences);
  });
  expect(hook.result.current.settings?.ui?.codexTypesettingPreferences).toEqual(
    preferences,
  );
  expect(hook.result.current.settings?.translation).toEqual(
    initialSettings.translation,
  );
  expect(wholeSave).not.toHaveBeenCalled();
});
