import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import exampleSettings from "../../settings.example.json";
import { createTestMangaGatewayStub } from "../../src/renderer/src/api/mangaGateway";
import type { AppSettings } from "../../src/shared/settingsTypes";
import { SettingsModal } from "../../src/renderer/src/components/SettingsModal";
import { FontsContext } from "../../src/renderer/src/fonts/fontsContextValue";
import type { SettingsOpenRequest } from "../../src/renderer/src/hooks/useSettingsDialog";
import {
  DEFAULT_BLOCK_FONT_CATALOG,
  getBaseBlockFontOptions,
  getBlockFontOptions,
} from "../../src/renderer/src/lib/fonts";

export const initialSettings = structuredClone(exampleSettings) as AppSettings;

export function setupSettingsModal() {
  beforeEach(() => {
    window.mangaApi = createTestMangaGatewayStub({
      getCodexAccount: vi.fn(async () => ({
        authenticated: false,
        accountKind: null,
        email: null,
        planType: null,
        requiresOpenaiAuth: true,
        appServerVersion: "0.150.1",
        models: [],
      })),
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    Reflect.deleteProperty(window, "mangaApi");
  });
}

export function renderSettings({
  busy = false,
  openRequest,
  onCancel = vi.fn(),
  onOpenErrorReport = vi.fn(),
  onOpenLogFolder = vi.fn(),
  onOpenModelFolder = vi.fn(),
  onReset = vi.fn(() => Promise.resolve(initialSettings)),
  onSubmit = vi.fn(),
  settings = initialSettings,
}: {
  busy?: boolean;
  openRequest?: SettingsOpenRequest;
  onCancel?: () => void;
  onOpenErrorReport?: () => void;
  onOpenLogFolder?: () => void;
  onOpenModelFolder?: () => void;
  onReset?: () => Promise<AppSettings | null>;
  onSubmit?: (settings: AppSettings) => void;
  settings?: AppSettings;
} = {}): ReturnType<typeof render> {
  return render(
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
      <SettingsModal
        initialSettings={settings}
        busy={busy}
        jobActive={false}
        openRequest={openRequest}
        onCancel={onCancel}
        onOpenErrorReport={onOpenErrorReport}
        onOpenLogFolder={onOpenLogFolder}
        onOpenModelFolder={onOpenModelFolder}
        onReset={onReset}
        onSubmit={onSubmit}
      />
    </FontsContext.Provider>,
  );
}
