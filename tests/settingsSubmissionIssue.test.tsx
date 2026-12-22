/** @vitest-environment jsdom */
import React from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { appI18n } from "../src/renderer/src/appI18n";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import { SettingsModal } from "../src/renderer/src/components/SettingsModal";
import { getSettingsSubmissionIssue } from "../src/renderer/src/components/settingsModal/settingsSubmissionIssue";
import { createSettingsFormValues } from "../src/renderer/src/components/settingsModal/settingsModalFormValues";
import {
  isSettingsFormSubmittable,
  resolveSettingsDraft,
} from "../src/renderer/src/components/settingsModal/settingsModalFormUtils";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "mangaApi");
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

it("explains exactly the invalid drafts rejected by the submission boundary", () => {
  const base = createSettingsFormValues(resolveDefaultAppSettings({}));
  const invalid = {
    maxTokens: "invalid",
    contextTokens: "invalid",
    sourceLanguage: "!",
    targetLanguage: "!",
    researchGemmaMaxOutputTokens: "invalid",
    researchGemmaContextTokens: "invalid",
    researchApiMaxOutputTokens: "invalid",
    researchApiContextTokens: "invalid",
    researchCodexMaxOutputTokens: "invalid",
    researchCodexContextTokens: "invalid",
    tavilyMaxCreditsPerRun: "-1",
    researchCodexModel: "",
    researchApiModel: "",
    apiBaseUrl: "!",
    apiModel: "",
    apiTemperature: "3",
    apiTopP: "2",
    apiTopK: "1.1",
    apiKeyMaxAttempts: "-1",
    apiRetryDelaySeconds: "-1",
    apiRequestIntervalSeconds: "-1",
    apiKey: Array.from({ length: 200 }, (_, index) => `key-${index}`).join(
      "\n",
    ),
    apiExtraBodyJson: "{",
    apiCustomHeadersJson: '{"authorization":"secret"}',
    codexModel: "",
    localModelPath: "",
    customModelRepo: "",
    customModelFile: "",
    apiVertexServiceAccountPath: "",
  };
  for (const modelProvider of [
    "gemma",
    "openai-api",
    "openai-codex",
  ] as const) {
    for (const researchTavilyAnalysisProvider of ["gemma", "api"] as const) {
      for (const modelSource of ["local", "huggingface"] as const) {
        const values = {
          ...base,
          modelProvider,
          researchTavilyAnalysisProvider,
          modelSource,
          selectedPreset: "custom" as const,
          localModelPath: "model.gguf",
          customModelRepo: "repo",
          customModelFile: "file.gguf",
          apiProvider: "google-vertex" as const,
          apiVertexAuthMode: "service-account" as const,
          apiVertexServiceAccountPath: "account.json",
        };
        for (const patch of [
          {},
          ...Object.entries(invalid).map(([key, value]) => ({ [key]: value })),
        ]) {
          const next = { ...values, ...patch };
          const draft = resolveSettingsDraft(next);
          const issue = getSettingsSubmissionIssue(
            next,
            draft,
            appI18n.getFixedT("ko", "components"),
          );
          expect(
            Boolean(issue),
            JSON.stringify({ modelProvider, modelSource, patch }),
          ).toBe(!isSettingsFormSubmittable(next, draft));
          expect(String(issue?.message)).not.toMatch(/settings\./);
        }
      }
    }
  }
});

it.each([
  [{ apiModel: " " }, "settings.api.model"],
  [
    { apiSessionHeaderEnabled: true, apiSessionHeaderName: "Authorization" },
    "settings.api.customProfiles.header",
  ],
  [{ apiRetryDelaySeconds: "invalid" }, "settings.api.retryDelaySeconds"],
  [{ apiCustomHeadersJson: "{" }, "settings.api.advanced.customHeaders"],
] as const)(
  "validates inactive custom profiles before serializing %o",
  (patch, labelKey) => {
    const values = createSettingsFormValues(resolveDefaultAppSettings({}));
    const active = values.customApiProfiles[values.activeCustomProfileId];
    values.customApiProfiles.other = {
      ...active,
      name: "Secondary",
      values: { ...active.values, ...patch },
    };
    const draft = resolveSettingsDraft(values);
    const reveal = vi.fn();
    const t = appI18n.getFixedT("ko", "components");
    const issue = getSettingsSubmissionIssue(values, draft, t, reveal);
    expect(isSettingsFormSubmittable(values, draft)).toBe(false);
    expect(issue?.label).toBe(t(labelKey));
    expect(issue?.message).toContain("Secondary");
    issue?.revealProfile?.();
    expect(reveal).toHaveBeenCalledExactlyOnceWith("other");
  },
);

function renderApiSettings() {
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  window.mangaApi = createTestMangaGatewayStub({
    getAppUpdateInfo: async () => ({
      currentVersion: "3.12.0",
      releasesUrl: "https://example.org",
      buildChannel: "stable",
    }),
    getCodexAccount: async () => ({
      authenticated: true,
      accountKind: "chatgpt",
      email: null,
      planType: null,
      requiresOpenaiAuth: false,
      appServerVersion: "0.150.1",
      models: [],
    }),
  });
  const initialSettings = resolveDefaultAppSettings({});
  initialSettings.modelProvider = "openai-api";
  initialSettings.api.provider = "custom";
  const onSubmit = vi.fn();
  render(
    <SettingsModal
      initialSettings={initialSettings}
      busy={false}
      jobActive={false}
      onCancel={vi.fn()}
      onOpenLogFolder={vi.fn()}
      onOpenModelFolder={vi.fn()}
      onOpenErrorReport={vi.fn()}
      onReset={async () => null}
      onSubmit={onSubmit}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "번역" }));
  return onSubmit;
}

it("prevents a hidden custom profile from crashing save or test and opens it for repair", async () => {
  const onSubmit = renderApiSettings();
  const url = appI18n.t("settings.api.baseUrl", { ns: "components" });
  fireEvent.change(screen.getByLabelText(url), { target: { value: "" } });
  fireEvent.click(screen.getByRole("radio", { name: /Codex/ }));
  expect(screen.queryByLabelText(url)).toBeNull();
  const save = screen.getByRole("button", { name: "저장" });
  expect(save).toHaveProperty("disabled", true);
  fireEvent.click(save);
  expect(onSubmit).not.toHaveBeenCalled();
  const reveal = screen.getByRole("button", { name: "오류 위치로 이동" });
  expect(reveal.parentElement?.textContent).toContain("Default");
  fireEvent.click(reveal);
  const field = await screen.findByLabelText(url);
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(field).toHaveProperty("value", "");
  fireEvent.change(field, { target: { value: "https://example.org/v1" } });
  fireEvent.click(screen.getByRole("radio", { name: /Codex/ }));
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(onSubmit).toHaveBeenCalledOnce();
  expect(onSubmit.mock.calls[0][0]).toMatchObject({
    modelProvider: "openai-codex",
    api: { customProfiles: { default: { baseUrl: "https://example.org/v1" } } },
  });
});

it("keeps API errors beside Save across tabs and returns focus to the invalid field", async () => {
  const onSubmit = renderApiSettings();
  const label = appI18n.t("settings.api.advanced.extraBody", {
    ns: "components",
  });
  fireEvent.change(screen.getByLabelText(label), { target: { value: "{" } });
  fireEvent.click(screen.getByRole("tab", { name: "하드웨어" }));
  expect(screen.getByRole("button", { name: "저장" })).toHaveProperty(
    "disabled",
    true,
  );
  const reveal = screen.getByRole("button", { name: "오류 위치로 이동" });
  expect(reveal.parentElement?.textContent).toContain(label);
  fireEvent.click(reveal);
  const field = await screen.findByLabelText(label);
  await waitFor(() => expect(document.activeElement).toBe(field));
  fireEvent.change(field, { target: { value: '{"seed":123}' } });
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "오류 위치로 이동" }),
    ).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "저장" }));
  expect(onSubmit).toHaveBeenCalledOnce();
});
