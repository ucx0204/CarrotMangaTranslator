// @vitest-environment jsdom
import React from "react";
import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TranslationOptionsModal } from "../src/renderer/src/components/TranslationOptionsModal";
import { PageWorkflowModal } from "../src/renderer/src/components/PageWorkflowModal";
import { createTestMangaGatewayStub } from "../src/renderer/src/api/mangaGateway";
import { resolveDefaultAppSettings } from "../src/main/appSettings";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import { createEmptyConditionalBatchSnapshot } from "../src/shared/conditionalBatchRules";
import { preflightPageWorkflow } from "../src/shared/pageWorkflowPolicy";
import { makeChapter, makePage } from "./helpers/workspacePointerFixtures";
import type { LibraryIndex } from "../src/shared/libraryTypes";
import type { UiSettings } from "../src/shared/settingsTypes";
import { normalizePageWorkflowUi } from "../src/shared/pageWorkflowSettings";
import { UiSettingsSchema } from "../src/shared/ipcUiSettingsSchema";
import { createPageRevision } from "../src/shared/pageRevision";
import { CODEX_TYPESETTING_MODEL } from "../src/shared/codexTypesettingDefaults";
import { codexConnection } from "../src/renderer/src/api/codexConnection";

const chapter = makeChapter(makePage({ blockPatch: { translatedText: "" } }));
const library: LibraryIndex = {
  workOrder: [chapter.workId],
  works: [
    {
      id: chapter.workId,
      title: "Test",
      chapterOrder: [chapter.id],
      createdAt: chapter.createdAt,
      updatedAt: chapter.updatedAt,
      chapters: [{ ...chapter, pageCount: 1 }],
    },
  ],
};
const auth = vi.fn(async () => ({
  authenticated: false,
  accountKind: null,
  email: null,
  planType: null,
  requiresOpenaiAuth: false,
  appServerVersion: "test",
  models: [],
}));
const getRun = vi.fn<typeof window.mangaApi.getPageWorkflowRun>();
const requestPreview = vi.fn(async () => "");

beforeEach(() => {
  getRun.mockReset();
  window.mangaApi = createTestMangaGatewayStub({
    getPageWorkflowRun: getRun,
    getCodexAccount: auth,
    getPageImageDataUrl: requestPreview,
    listConditionalBatchSchemes: async () =>
      createEmptyConditionalBatchSnapshot(),
    preflightPageWorkflow: async (request) =>
      preflightPageWorkflow(request, [chapter]),
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function show(
  plan = createPageWorkflowPlan(["detect"]),
  initialUi: UiSettings = {},
  pipeline: "hayai" | "paddle-legacy" | "hunyuan" = "hayai",
  codex = false,
) {
  const onStart = vi.fn<
    (
      request: import("../src/shared/pageWorkflowTypes").PageWorkflowRequest,
    ) => Promise<void>
  >(async () => {});
  const onPersist = vi.fn();
  const onLegacyStart = vi.fn();
  const settings = resolveDefaultAppSettings({});
  settings.ocr.pipeline = pipeline;
  settings.modelProvider = codex ? "openai-codex" : "gemma";
  function Fixture() {
    const [ui, setUi] = React.useState<UiSettings>({
      pageWorkflowDefault: plan,
      ...initialUi,
    });
    return (
      <TranslationOptionsModal
        chapter={chapter}
        library={library}
        settings={settings}
        uiSettings={ui}
        onStart={onLegacyStart}
        onStartPageWorkflow={onStart}
        onPersistDefaults={(patch) => {
          onPersist(patch);
          setUi((current) => ({ ...current, ...patch }));
        }}
        onClose={() => {}}
      />
    );
  }
  render(<Fixture />);
  return { onStart, onPersist, onLegacyStart };
}

it("opts in to the last SFX stage, shows saved settings and never requests an overwrite", async () => {
  const { onStart } = show(undefined, {
    sfxAutoFontMatchingDefault: true,
    sfxInpaintAfterTranslationDefault: true,
  });
  const effects = screen.getByRole("checkbox", { name: /효과음 번역/ });
  expect(effects).toHaveProperty("checked", false);
  fireEvent.click(effects);
  expect(
    screen.getByRole("radio", { name: "끔" }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(screen.getByRole("checkbox", { name: "원문 지우기" })).toHaveProperty(
    "checked",
    true,
  );
  expect(
    screen.getByRole("checkbox", { name: /폰트 자동 맞춤/ }),
  ).toHaveProperty("checked", true);
  const start = screen.getByRole("button", { name: "작업 시작" });
  await waitFor(() => expect(start).toHaveProperty("disabled", false));
  fireEvent.click(start);
  expect(onStart.mock.calls[0][0].plan).toMatchObject({
    stages: ["detect", "sfx"],
    overwrite: [],
  });
});

it("saves the lettering engine, erase and confirmation choices, without changing standalone SFX defaults", async () => {
  const { onStart, onPersist } = show();
  fireEvent.click(screen.getByRole("checkbox", { name: /효과음 번역/ }));
  const selectEngine = () =>
    screen.getByRole("radio", { name: "Ideogram 4.6" });
  expect(screen.getByRole("radio", { name: "Codex" })).toHaveProperty(
    "disabled",
    true,
  );
  const font = () => screen.getByRole("checkbox", { name: "폰트 자동 맞춤" });
  expect(font()).toHaveProperty("checked", false);
  fireEvent.click(font());
  fireEvent.click(selectEngine());
  const review = () =>
    screen.getByRole("checkbox", { name: "생성 전 번역문 확인" });
  expect(review()).toHaveProperty("checked", false);
  fireEvent.click(review());
  fireEvent.click(screen.getByRole("checkbox", { name: "원문 지우기" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "기본 구성으로 저장" }));
  const start = screen.getByRole("button", { name: "작업 시작" });
  await waitFor(() => expect(start).toHaveProperty("disabled", false));
  fireEvent.click(start);
  const saved = onPersist.mock.lastCall?.[0];
  expect(saved).toEqual({ pageWorkflowDefault: onStart.mock.calls[0][0].plan });
  const ui = normalizePageWorkflowUi(UiSettingsSchema.parse(saved) ?? {});
  expect(ui.pageWorkflowDefault?.soundEffects).toEqual({
    lettering: "ideogram",
    reviewBeforeGeneration: true,
    inpaintAfterTranslation: true,
    autoFontMatching: true,
  });
  cleanup();
  show(undefined, ui);
  fireEvent.click(screen.getByRole("button", { name: /효과음 번역.*설정/ }));
  expect(selectEngine().getAttribute("aria-checked")).toBe("true");
  expect(review()).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: "원문 지우기" })).toHaveProperty(
    "checked",
    true,
  );
  fireEvent.click(screen.getByRole("radio", { name: "끔" }));
  expect(font()).toHaveProperty("checked", true);
});

it.each(["hayai", "hunyuan"] as const)(
  "keeps page images unloaded through both %s translation views",
  async (engine) => {
    const ui = { showPagePickerThumbnails: false };
    expect(UiSettingsSchema.parse(ui)).toEqual(ui);
    expect(
      UiSettingsSchema.safeParse({ showPagePickerThumbnails: 1 }).success,
    ).toBe(false);
    show(undefined, ui, engine);
    const file = chapter.pages[0].name;
    expect(await screen.findByText(file)).toBeTruthy();
    expect(document.querySelector("[data-image-state]")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "기존 버전" }));
    expect(screen.getByText(file)).toBeTruthy();
    expect(document.querySelector("[data-image-state]")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "새 버전" }));
    expect(await screen.findByText(file)).toBeTruthy();
    expect(document.querySelector("[data-image-state]")).toBeNull();
    expect(requestPreview).not.toHaveBeenCalled();
  },
);

it("prevents a signed-out translation before OCR and lets a refreshed account continue", async () => {
  const signedOut = { ...(await auth()), requiresOpenaiAuth: true };
  auth.mockResolvedValue(signedOut);
  try {
    const { onStart } = show(
      createPageWorkflowPlan(["detect", "ocr", "translate"]),
      {},
      "hayai",
      true,
    );
    const start = () => screen.getByRole("button", { name: "작업 시작" });
    expect(await screen.findByText(/ChatGPT로 로그인해 주세요/)).toBeTruthy();
    expect(start()).toHaveProperty("disabled", true);
    fireEvent.click(start());
    expect(onStart).not.toHaveBeenCalled();
    act(() =>
      codexConnection.publish({
        ...signedOut,
        authenticated: true,
        accountKind: "chatgpt",
      }),
    );
    await waitFor(() => expect(start()).toHaveProperty("disabled", false));
    fireEvent.click(start());
    expect(onStart).toHaveBeenCalledOnce();
  } finally {
    auth.mockResolvedValue({ ...signedOut, requiresOpenaiAuth: false });
  }
});

it("keeps a saved Codex image choice separate from text translation and waits for a usable account", async () => {
  const plan = createPageWorkflowPlan(["detect", "sfx"]);
  plan.soundEffects = {
    lettering: "codex",
    reviewBeforeGeneration: false,
    inpaintAfterTranslation: true,
    autoFontMatching: false,
  };
  const disconnected = {
    authenticated: false,
    accountKind: null,
    email: null,
    planType: null,
    requiresOpenaiAuth: true,
    appServerVersion: "test",
    models: [],
  };
  const restore = installChapterPages(["first"]);
  chapter.pages[0].blocks = [];
  try {
    act(() => codexConnection.publish(disconnected));
    const { onStart, onPersist } = show(plan, {}, "hunyuan");
    const start = screen.getByRole("button", { name: "작업 시작" });
    fireEvent.click(screen.getByRole("button", { name: /효과음 번역.*설정/ }));
    const codex = screen.getByRole("radio", { name: "Codex" });
    expect(codex.getAttribute("aria-checked")).toBe("true");
    expect(codex).toHaveProperty("disabled", true);
    expect(await screen.findByText(/Codex.*로그인|Codex.*연결/)).toBeDefined();
    expect(start).toHaveProperty("disabled", true);
    fireEvent.click(start);
    expect(onStart).not.toHaveBeenCalled();
    act(() =>
      codexConnection.publish({
        ...disconnected,
        authenticated: true,
        accountKind: "chatgpt",
        models: [
          {
            id: CODEX_TYPESETTING_MODEL,
            displayName: "Codex",
            supportedReasoningEfforts: ["low"],
            defaultReasoningEffort: "low",
            isDefault: true,
          },
        ],
      }),
    );
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    expect(codex).toHaveProperty("disabled", false);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "생성 전 번역문 확인" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "기본 구성으로 저장" }),
    );
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    fireEvent.click(start);
    expect(onStart.mock.calls[0][0].plan.soundEffects).toMatchObject({
      lettering: "codex",
      reviewBeforeGeneration: true,
    });
    expect(onPersist.mock.lastCall?.[0].pageWorkflowDefault).toEqual(
      onStart.mock.calls[0][0].plan,
    );
  } finally {
    cleanup();
    restore();
    codexConnection.publish(null);
  }
});

it("does not require Codex for local detection only", async () => {
  const { onStart } = show(
    createPageWorkflowPlan(["detect"]),
    {},
    "hayai",
    true,
  );
  act(() =>
    codexConnection.publish({
      authenticated: false,
      requiresOpenaiAuth: true,
      accountKind: null,
      email: null,
      planType: null,
      appServerVersion: "test",
      models: [],
    }),
  );
  const start = screen.getByRole("button", { name: "작업 시작" });
  await waitFor(() => expect(start).toHaveProperty("disabled", false));
  fireEvent.click(start);
  expect(onStart).toHaveBeenCalledOnce();
});

function installChapterPages(ids: string[]): () => void {
  const oldPages = chapter.pages;
  const oldPageOrder = chapter.pageOrder;
  const summary = library.works[0].chapters[0];
  const oldPageCount = summary.pageCount;
  chapter.pages = ids.map((id) => ({
    ...makePage({ blockPatch: { translatedText: "" } }),
    id,
    name: `${id}.png`,
    imagePath: `${id}.png`,
  }));
  chapter.pageOrder = ids;
  summary.pageCount = ids.length;
  return () => {
    chapter.pages = oldPages;
    chapter.pageOrder = oldPageOrder;
    summary.pageCount = oldPageCount;
  };
}

describe("Hayai page work modal", () => {
  it("uses the region workflow for Hunyuan and retains a header without optional settings", () => {
    show(createPageWorkflowPlan(["detect"]), {}, "hunyuan");
    expect(screen.getByText(/현재: HunyuanOCR/)).toBeTruthy();
    cleanup();
    render(
      <PageWorkflowModal
        chapter={chapter}
        library={library}
        uiSettings={{}}
        onStart={() => {}}
        onClose={() => {}}
        onPersistDefaults={() => {}}
      />,
    );
    expect(screen.getByText("HayaiOCR")).toBeTruthy();
  });
  it("uses the shared reverse Shift range and Ctrl toggle for its final page IDs", async () => {
    const restore = installChapterPages(["p1", "p2", "p3", "p4"]);
    try {
      const f = show();
      const page = (id: string) =>
        screen.getByRole("checkbox", { name: `${id}.png` });
      fireEvent.click(screen.getByRole("button", { name: "전체 해제" }));
      fireEvent.click(page("p4"));
      fireEvent.click(page("p1"), { shiftKey: true });
      for (const id of ["p1", "p2", "p3", "p4"]) {
        expect(page(id).getAttribute("aria-checked")).toBe("true");
      }
      fireEvent.click(page("p2"), { ctrlKey: true });
      await waitFor(() =>
        expect(
          (
            screen.getByRole("button", {
              name: "작업 시작",
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(false),
      );
      fireEvent.click(screen.getByRole("button", { name: "작업 시작" }));
      expect(f.onStart).toHaveBeenCalledWith(
        expect.objectContaining({
          selection: [{ chapterId: chapter.id, pageIds: ["p1", "p3", "p4"] }],
        }),
      );
    } finally {
      restore();
    }
  });

  it("keeps the first click as the Shift anchor after editing a saved run", async () => {
    const restore = installChapterPages(["p1", "p2", "p3", "p4"]);
    const runId = "11111111-1111-4111-8111-111111111111";
    chapter.pages[0].pageWorkflow = {
      runId,
      planKey: "saved",
      steps: {},
      findings: [],
    };
    getRun.mockResolvedValue({
      resumeRunId: runId,
      plan: createPageWorkflowPlan(["detect"]),
      selection: [{ chapterId: chapter.id, pageIds: ["p1"] }],
    });
    try {
      show();
      fireEvent.click(
        screen.getByRole("combobox", { name: "이전 페이지 작업 이어하기" }),
      );
      fireEvent.click(
        await screen.findByRole("option", { name: /이전 작업 1/ }),
      );
      await screen.findByText(
        "이전 작업을 이어갑니다. 설정을 바꾸면 새 작업으로 시작합니다.",
      );
      const page = (id: string) =>
        screen.getByRole("checkbox", { name: `${id}.png` });
      fireEvent.click(page("p2"));
      fireEvent.click(page("p4"), { shiftKey: true });
      expect(page("p3").getAttribute("aria-checked")).toBe("true");
    } finally {
      restore();
    }
  });

  it("keeps target pages binary even when a legacy translation can resume", async () => {
    const page = chapter.pages[0];
    page.translationCheckpoint = {
      schemaVersion: 1,
      pipelineContractVersion: "whole-page-prepared-v1",
      artifactPath: ".translation-checkpoint-test/checkpoint.json",
      sha256: "a".repeat(64),
      byteSize: 100,
      inputRevision: createPageRevision(page),
      sourceLanguage: "ja",
      targetLanguage: "ko",
      blockMode: "keep",
      savedAt: "2026-01-01T00:00:00.000Z",
    };
    try {
      const f = show();
      const tile = screen.getByRole("checkbox", {
        name: new RegExp(page.name),
      });
      fireEvent.click(tile);
      expect(tile.getAttribute("aria-checked")).toBe("false");
      fireEvent.click(tile);
      expect(tile.getAttribute("aria-checked")).toBe("true");
      expect((tile as HTMLInputElement).indeterminate).toBe(false);
      await waitFor(() =>
        expect(
          (
            screen.getByRole("button", {
              name: "작업 시작",
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(false),
      );
      fireEvent.click(screen.getByRole("button", { name: "작업 시작" }));
      expect(f.onStart).toHaveBeenCalledWith(
        expect.objectContaining({
          selection: [{ chapterId: chapter.id, pageIds: [page.id] }],
        }),
      );
    } finally {
      delete page.translationCheckpoint;
    }
  });

  it.each(["pages", "plan"])(
    "keeps manual %s changes made while a saved run is loading",
    async (edit) => {
      const restore = installChapterPages(["p1", "p2", "p3"]);
      const runId = "11111111-1111-4111-8111-111111111111";
      const saved = {
        resumeRunId: runId,
        plan: createPageWorkflowPlan(["erase"]),
        selection: [{ chapterId: chapter.id, pageIds: ["p1"] }],
      };
      chapter.pages[0].pageWorkflow = {
        runId,
        planKey: "saved",
        steps: {},
        findings: [],
      };
      let finish!: (value: typeof saved) => void;
      getRun.mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      try {
        const { onStart } = show();
        fireEvent.click(
          screen.getByRole("combobox", { name: "이전 페이지 작업 이어하기" }),
        );
        fireEvent.click(
          await screen.findByRole("option", { name: /이전 작업 1/ }),
        );
        if (edit === "pages") {
          fireEvent.click(screen.getByRole("button", { name: "전체 해제" }));
          fireEvent.click(screen.getByRole("checkbox", { name: "p3.png" }));
        } else {
          fireEvent.click(
            screen.getByRole("checkbox", { name: "2. 원문 읽기" }),
          );
        }
        await act(async () => finish(saved));
        const start = screen.getByRole<HTMLButtonElement>("button", {
          name: "작업 시작",
        });
        await waitFor(() => expect(start.disabled).toBe(false));
        fireEvent.click(start);
        const request = onStart.mock.calls[0][0];
        expect(request.resumeRunId).toBeUndefined();
        expect(request.plan.stages).toEqual(
          edit === "pages" ? ["detect"] : ["detect", "ocr"],
        );
        expect(request.selection[0].pageIds).toEqual(
          edit === "pages" ? ["p3"] : ["p1", "p2", "p3"],
        );
      } finally {
        restore();
      }
    },
  );

  it("refuses a foreign imported run without replacing the current target selection", async () => {
    const runId = "11111111-1111-4111-8111-111111111111";
    chapter.pages[0].pageWorkflow = {
      runId,
      planKey: "foreign",
      steps: {},
      findings: [],
    };
    getRun.mockResolvedValue({
      resumeRunId: runId,
      plan: createPageWorkflowPlan(["erase"]),
      selection: [{ chapterId: "foreign-chapter", pageIds: ["foreign-page"] }],
    });
    try {
      const f = show();
      fireEvent.click(
        screen.getByRole("combobox", { name: "이전 페이지 작업 이어하기" }),
      );
      fireEvent.click(
        await screen.findByRole("option", { name: /이전 작업 1/ }),
      );
      await screen.findByText(
        /현재 페이지에서는 이전 작업을 이어갈 수 없습니다/,
      );
      expect(
        screen.queryByText(
          "이전 작업을 이어갑니다. 설정을 바꾸면 새 작업으로 시작합니다.",
        ),
      ).toBeNull();
      expect(f.onStart).not.toHaveBeenCalled();
    } finally {
      delete chapter.pages[0].pageWorkflow;
    }
  });

  it("switches Hayai versions, remembers the choice and animates from the measured width", async () => {
    const f = show();
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "작업 시작" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("radio", { name: "새 버전" }));
    expect(f.onPersist).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue({
      width: 1440,
    } as DOMRect);
    fireEvent.click(screen.getByRole("radio", { name: "기존 버전" }));
    expect(f.onPersist).toHaveBeenLastCalledWith({
      hayaiTranslationUi: "classic",
    });
    expect(screen.queryByRole("button", { name: "작업 시작" })).toBeNull();
    const classic = screen.getByRole("dialog");
    expect(classic.style.getPropertyValue("--modal-resize-from")).toBe(
      "1440px",
    );
    expect(classic.style.getPropertyValue("--modal-resize-to")).toBe(
      "min(880px, 100%)",
    );
    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "기존 버전" }),
    );
    vi.spyOn(classic, "getBoundingClientRect").mockReturnValue({
      width: 1010,
    } as DOMRect);
    fireEvent.click(screen.getByRole("radio", { name: "새 버전" }));
    expect(
      screen.getByRole("dialog").style.getPropertyValue("--modal-resize-from"),
    ).toBe("1010px");
    expect(f.onPersist).toHaveBeenLastCalledWith({
      hayaiTranslationUi: "workflow",
    });
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "작업 시작" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "작업 시작" }));
    expect(f.onStart).toHaveBeenCalledOnce();
    expect(f.onLegacyStart).not.toHaveBeenCalled();
  });

  it("restores classic mode and runs its existing translation action", async () => {
    const f = show(undefined, { hayaiTranslationUi: "classic" });
    expect(
      screen
        .getByRole("radio", { name: "기존 버전" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    const start = await screen.findByRole("button", { name: "선택 범위 번역" });
    fireEvent.click(start);
    fireEvent.click(
      screen.getByRole("button", { name: "선택 범위 다시 번역" }),
    );
    expect(f.onLegacyStart).toHaveBeenCalledOnce();
    expect(f.onStart).not.toHaveBeenCalled();
  });

  it("keeps Paddle on its original UI regardless of the Hayai preference", () => {
    show(undefined, { hayaiTranslationUi: "workflow" }, "paddle-legacy");
    expect(
      screen.queryByRole("radiogroup", { name: "Hayai 작업 화면" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "작업 시작" })).toBeNull();
    expect(screen.getByRole("button", { name: "선택 범위 번역" })).toBeTruthy();
  });

  it("validates and normalizes the saved Hayai version", () => {
    for (const hayaiTranslationUi of ["classic", "workflow"] as const) {
      expect(UiSettingsSchema.parse({ hayaiTranslationUi })).toEqual({
        hayaiTranslationUi,
      });
      expect(
        normalizePageWorkflowUi({ hayaiTranslationUi }).hayaiTranslationUi,
      ).toBe(hayaiTranslationUi);
    }
    expect(
      UiSettingsSchema.safeParse({ hayaiTranslationUi: "invalid" }).success,
    ).toBe(false);
    expect(
      normalizePageWorkflowUi({ hayaiTranslationUi: "invalid" })
        .hayaiTranslationUi,
    ).toBe("workflow");
  });

  it("revalidates page selection and saves defaults only when requested", async () => {
    const f = show();
    const expand = screen.getByRole("button", { name: "변경" });
    fireEvent.click(expand);
    expect(expand.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(expand);
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "전체 해제" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "대상 페이지를 선택하세요.",
    );
    const start = screen.getByRole("button", { name: "작업 시작" });
    expect(start.hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "전체 선택" }));
    fireEvent.click(
      screen.getByRole("checkbox", { name: "기본 구성으로 저장" }),
    );
    await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
    fireEvent.click(start);
    expect(f.onPersist.mock.lastCall?.[0].pageWorkflowDefault.stages).toEqual([
      "detect",
    ]);
    expect(f.onStart.mock.lastCall?.[0].selection[0].pageIds).toEqual(
      chapter.pages.map((p) => p.id),
    );
  });
  it("edits a saved preset in place and saves a separate copy on request", async () => {
    const f = show(createPageWorkflowPlan(["detect"]), {
      pageWorkflowPresets: [
        {
          id: "saved",
          name: "내 준비",
          plan: createPageWorkflowPlan(["detect", "ocr"]),
        },
      ],
      pageWorkflowFavoritePresetIds: ["saved"],
    });
    const select = screen.getByRole("combobox", { name: "작업 프리셋" });
    fireEvent.click(select);
    fireEvent.click(await screen.findByRole("option", { name: "내 준비" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "2. 원문 읽기" }));
    expect(select.textContent).toContain("내 준비 •");
    const save = screen.getByRole("button", { name: "변경 저장" });
    await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
    fireEvent.click(save);
    expect(f.onPersist.mock.lastCall?.[0].pageWorkflowPresets).toHaveLength(1);
    expect(f.onPersist.mock.lastCall?.[0].pageWorkflowPresets[0]).toMatchObject(
      { id: "saved", name: "내 준비", plan: { stages: ["detect"] } },
    );
    expect(select.textContent).toContain("내 준비");
    expect(select.textContent).not.toContain("•");
    expect(save.hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "새로 저장" }));
    fireEvent.change(
      screen.getByRole("textbox", { name: "사용자 프리셋 이름" }),
      { target: { value: "복사본" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    expect(f.onPersist.mock.lastCall?.[0].pageWorkflowPresets).toHaveLength(2);
    expect(select.textContent).toContain("복사본");
  });
  it("favorites and deletes saved presets without applying their plans", async () => {
    const f = show(createPageWorkflowPlan(["detect"]), {
      pageWorkflowPresets: [
        {
          id: "saved",
          name: "내 준비",
          plan: createPageWorkflowPlan(["detect", "ocr"]),
        },
      ],
    });
    const select = screen.getByRole("combobox", { name: "작업 프리셋" });
    fireEvent.click(select);
    fireEvent.click(
      await screen.findByRole("button", { name: "내 준비 즐겨찾기 추가" }),
    );
    expect(f.onPersist.mock.lastCall?.[0]).toEqual({
      pageWorkflowFavoritePresetIds: ["saved"],
    });
    expect(
      screen
        .getByRole("button", { name: "내 준비 즐겨찾기 해제" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      (
        screen.getByRole("checkbox", {
          name: "2. 원문 읽기",
        }) as HTMLInputElement
      ).checked,
    ).toBe(false);
    fireEvent.click(
      screen.getByRole("button", { name: "내 준비 즐겨찾기 해제" }),
    );
    expect(f.onPersist.mock.lastCall?.[0]).toEqual({
      pageWorkflowFavoritePresetIds: [],
    });
    fireEvent.click(screen.getByRole("button", { name: "내 준비 삭제" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "프리셋 삭제" })).getByRole(
        "button",
        { name: "취소" },
      ),
    );
    expect(screen.getByRole("button", { name: "내 준비 삭제" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "내 준비 삭제" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "프리셋 삭제" })).getByRole(
        "button",
        { name: "삭제" },
      ),
    );
    expect(f.onPersist.mock.lastCall?.[0]).toEqual({
      pageWorkflowPresets: [],
      pageWorkflowFavoritePresetIds: [],
    });
    expect(screen.queryByRole("button", { name: "내 준비 삭제" })).toBeNull();
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "작업 시작" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
  });
  it("persists favorite IDs through IPC validation and settings normalization", () => {
    const patch = UiSettingsSchema.parse({
      pageWorkflowFavoritePresetIds: ["full", "saved", "saved"],
    });
    expect(
      normalizePageWorkflowUi(patch ?? {}).pageWorkflowFavoritePresetIds,
    ).toEqual(["full", "saved"]);
  });
  it("dismisses the setting tooltip while the dropdown is open", async () => {
    show(createPageWorkflowPlan(["translate"]));
    fireEvent.click(screen.getByRole("button", { name: "번역 설정" }));
    const detail = screen.getByRole("combobox", { name: "기억할 내용" });
    fireEvent.focus(detail);
    expect(screen.getByRole("tooltip").textContent).toContain(
      "앞 페이지의 내용을 얼마나 자세히 기억할지",
    );
    fireEvent.click(detail);
    expect(await screen.findByRole("option", { name: "상세" })).toBeTruthy();
    expect(screen.queryByRole("tooltip")).toBeNull();
    const anchor = detail.closest("[data-control-tooltip]");
    if (!anchor) throw new Error("Missing tooltip anchor");
    fireEvent.pointerEnter(anchor);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.keyDown(detail, { key: "Escape" });
    fireEvent.focus(detail);
    fireEvent.keyDown(detail, { key: "ArrowDown" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
  it("keeps the rendered summary during validation while disabling stale execution", async () => {
    const f = show();
    const start = screen.getByRole("button", { name: "작업 시작" });
    await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
    const summary = screen.getByText("기존 결과 보존 · 빈 항목만 처리");
    expect(screen.getByText("1개 선택")).toBeTruthy();
    let finish!: () => void;
    window.mangaApi = createTestMangaGatewayStub({
      preflightPageWorkflow: async (request) => {
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return preflightPageWorkflow(request, [chapter]);
      },
      getPageImageDataUrl: async () => "",
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "2. 원문 읽기" }));
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    expect(screen.getByText("2개 선택")).toBeTruthy();
    expect(summary.isConnected).toBe(true);
    expect(start.hasAttribute("disabled")).toBe(true);
    fireEvent.click(start);
    expect(f.onStart).not.toHaveBeenCalled();
    await act(async () => {
      finish();
    });
    await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
    expect(summary.isConnected).toBe(true);
    expect(screen.queryByText(/단계 작업/)).toBeNull();
  });
  it("provides each stage description on keyboard focus", async () => {
    show();
    const checkbox = screen.getByRole("checkbox", { name: "4. 번역" });
    fireEvent.focus(checkbox);
    const tooltip = screen.getByRole("tooltip");
    expect(tooltip.textContent).toContain(
      "번역문이 비어 있는 블록만 저장된 원문으로 번역합니다.",
    );
    expect(checkbox.getAttribute("aria-describedby")).toBe(tooltip.id);
    fireEvent.blur(checkbox);
    expect(screen.queryByRole("tooltip")).toBeNull();
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "작업 시작" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "6. 자동 서식" }));
    fireEvent.click(screen.getByRole("button", { name: "자동 서식 설정" }));
    const font = screen.getByRole("checkbox", { name: "폰트 맞춤" });
    fireEvent.focus(font);
    expect(screen.getByRole("tooltip").textContent).toContain(
      "원문과 어울리는 글꼴",
    );
    fireEvent.blur(font);
    const size = screen.getByRole("checkbox", {
      name: "원문에 글자 크기 맞춤",
    });
    fireEvent.focus(size);
    expect(screen.getByRole("tooltip").textContent).toContain(
      "원문 글자 크기에 맞춥니다.",
    );
    expect(size.getAttribute("aria-describedby")).toBe(
      screen.getByRole("tooltip").id,
    );
    fireEvent.blur(size);
  });
  it("starts detection without reading translation authentication", async () => {
    const f = show();
    const button = screen.getByRole("button", { name: "작업 시작" });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    fireEvent.click(button);
    expect(f.onStart.mock.calls[0][0].plan.stages).toEqual(["detect"]);
    expect(auth).not.toHaveBeenCalled();
  });
  it("switches to manual preparation and stores presets without page selection", async () => {
    const f = show();
    fireEvent.click(screen.getByRole("combobox", { name: "작업 프리셋" }));
    fireEvent.click(await screen.findByRole("option", { name: "손번역 준비" }));
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "작업 시작" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    expect(
      screen.getByRole("combobox", { name: "작업 프리셋" }).textContent,
    ).toContain("손번역 준비");
    fireEvent.click(screen.getByRole("button", { name: "프리셋 저장" }));
    fireEvent.change(
      screen.getByRole("textbox", { name: "사용자 프리셋 이름" }),
      { target: { value: "준비" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    expect(
      f.onPersist.mock.calls[0][0].pageWorkflowPresets[0].plan.stages,
    ).toEqual(["detect", "ocr", "erase"]);
    expect(
      f.onPersist.mock.calls[0][0].pageWorkflowPresets[0].selection,
    ).toBeUndefined();
    expect(auth).not.toHaveBeenCalled();
  });
  it("shows a concise missing-rule error and blocks execution", async () => {
    show();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "3. 원문 일괄 편집" }),
    );
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "원문 일괄 편집 규칙을 선택하세요.",
    );
    expect(
      screen
        .getByRole("button", { name: "작업 시작" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });
  it("keeps stage choices while opening settings and submits their edited values", async () => {
    const f = show(
      createPageWorkflowPlan([
        "detect",
        "ocr",
        "translate",
        "typography",
        "erase",
        "layout",
        "review",
      ]),
    );
    expect(screen.queryByRole("checkbox", { name: "폰트 맞춤" })).toBeNull();
    const translation = screen.getByRole("button", { name: "번역 설정" });
    fireEvent.click(translation);
    expect(translation.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("checkbox", { name: "누적 번역" }));
    expect(screen.queryByRole("combobox", { name: "기억할 내용" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "누적 번역" }));
    fireEvent.click(screen.getByRole("combobox", { name: "기억할 내용" }));
    fireEvent.click(await screen.findByRole("option", { name: "핵심" }));
    fireEvent.click(screen.getByRole("button", { name: "자동 서식 설정" }));
    expect(translation.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("checkbox", { name: "누적 번역" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "폰트 맞춤" }));
    fireEvent.click(
      screen.getByRole("button", { name: "말풍선·줄 배치 설정" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "자연스러운 줄바꿈" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "원문 제거 설정" }));
    fireEvent.click(screen.getByRole("combobox", { name: "원문 지우기 방식" }));
    fireEvent.click(await screen.findByRole("option", { name: "Codex" }));
    fireEvent.click(screen.getByRole("button", { name: "처리 내역" }));
    expect(screen.getByRole("table")).toBeTruthy();
    const start = screen.getByRole("button", { name: "작업 시작" });
    await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
    fireEvent.click(start);
    expect(f.onStart.mock.calls[0][0].plan).toMatchObject({
      stages: [
        "detect",
        "ocr",
        "translate",
        "typography",
        "erase",
        "layout",
        "review",
      ],
      cumulative: true,
      cumulativeDetail: "essential",
      autoFont: false,
      naturalLayout: true,
      erasureEngine: "codex",
    });
  });
  it("requires acknowledgement when overwrite is chosen inside a stage", async () => {
    const f = show();
    fireEvent.click(screen.getByRole("button", { name: "블록 찾기 설정" }));
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "기존 블록 교체 (원문·번역·수동 서식 삭제)",
      }),
    );
    expect(
      screen.getByRole("button", { name: "블록 찾기 설정" }).textContent,
    ).toContain("덮어쓰기");
    const start = screen.getByRole("button", { name: "작업 시작" });
    expect(start.hasAttribute("disabled")).toBe(true);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "기존 값 변경 확인: 블록 찾기" }),
    );
    await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
    fireEvent.click(start);
    expect(f.onStart.mock.calls[0][0].plan.overwrite).toEqual(["detect"]);
  });
  it("requires fresh confirmation after adding a page to an acknowledged overwrite", async () => {
    const restore = installChapterPages(["p1", "p2"]);
    try {
      const { onStart } = show({
        ...createPageWorkflowPlan(["detect"]),
        overwrite: ["detect"],
      });
      const second = screen.getByRole("checkbox", { name: "p2.png" });
      const confirm = screen.getByRole<HTMLInputElement>("checkbox", {
        name: "기존 값 변경 확인: 블록 찾기",
      });
      const start = screen.getByRole<HTMLButtonElement>("button", {
        name: "작업 시작",
      });
      fireEvent.click(second);
      fireEvent.click(confirm);
      await waitFor(() => expect(start.disabled).toBe(false));
      fireEvent.click(second);
      expect(confirm.checked).toBe(false);
      fireEvent.click(start);
      expect(onStart).not.toHaveBeenCalled();
      fireEvent.click(confirm);
      await waitFor(() => expect(start.disabled).toBe(false));
      fireEvent.click(start);
      expect(onStart.mock.calls[0][0].selection[0].pageIds).toEqual([
        "p1",
        "p2",
      ]);
    } finally {
      restore();
    }
  });

  it("requires explicit overwrite acknowledgement and clears it when changing stages", async () => {
    show({ ...createPageWorkflowPlan(["detect"]), overwrite: ["detect"] });
    const start = screen.getByRole("button", { name: "작업 시작" });
    await screen.findByRole("checkbox", {
      name: "기존 값 변경 확인: 블록 찾기",
    });
    expect(start.hasAttribute("disabled")).toBe(true);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "기존 값 변경 확인: 블록 찾기" }),
    );
    await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByRole("checkbox", { name: "2. 원문 읽기" }));
    expect(start.hasAttribute("disabled")).toBe(true);
  });
});
