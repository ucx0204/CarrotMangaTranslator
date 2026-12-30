import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  getMainLocale,
  initializeMainLocaleFromSettings,
  setMainLocale,
  tMain,
  tMainCommon,
} from "../src/main/i18n";
import { APP_I18N_RESOURCES } from "../src/shared/i18n/resources";
import { SUPPORTED_UI_LOCALES } from "../src/shared/uiLocales";

const tempDirs: string[] = [];

afterEach(async () => {
  setMainLocale("ko");
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("main-process i18n", () => {
  it.each(SUPPORTED_UI_LOCALES)(
    "keeps native and common messages for %s in sync",
    (locale) => {
      expect(setMainLocale(locale)).toBe(locale);
      const catalog = APP_I18N_RESOURCES[locale];
      expect(tMainCommon("app.title")).toBe(catalog.common.app.title);
      expect(tMainCommon("panel.editorTitle")).toBe(
        catalog.common.panel.editorTitle,
      );
      expect(tMain("dialogs.saveText")).toBe(catalog.main.dialogs.saveText);
      expect(tMain("dialogs.filters.images")).toBe(
        catalog.main.dialogs.filters.images,
      );
      expect(tMain("import.defaultWorkTitle")).toBe(
        catalog.main.import.defaultWorkTitle,
      );
    },
  );

  it("switches native UI translations synchronously", () => {
    setMainLocale("en");
    expect(getMainLocale()).toBe("en");
    expect(tMain("dialogs.openImages")).toBe("Open Images");
    expect(tMainCommon("panel.editorTitle")).toBe("Block Editor");
    expect(tMain("dialogs.filters.images")).toBe("Image files");
    expect(tMain("import.defaultWorkTitle")).toBe("Untitled Work");
  });

  it("loads a saved locale without loading the full settings stack", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mgt-i18n-"));
    tempDirs.push(dir);
    const settingsPath = join(dir, "settings.json");
    await writeFile(
      settingsPath,
      JSON.stringify({ ui: { locale: "zh-Hant" } }),
      "utf8",
    );
    await initializeMainLocaleFromSettings(settingsPath, "en-US");
    expect(getMainLocale()).toBe("zh-Hant");
    expect(tMain("dialogs.saveText")).toBe("儲存文字");
  });

  it("keeps native dialogs localized when saved settings cannot be parsed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mgt-i18n-"));
    tempDirs.push(dir);
    const settingsPath = join(dir, "settings.json");
    await writeFile(settingsPath, '{"ui":', "utf8");
    setMainLocale("ja");
    await initializeMainLocaleFromSettings(settingsPath, "zh-TW");
    expect(getMainLocale()).toBe("zh-Hant");
    expect(tMain("dialogs.saveText")).toBe("儲存文字");
  });

  it("uses the Windows locale when settings have no locale", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mgt-i18n-"));
    tempDirs.push(dir);
    const settingsPath = join(dir, "settings.json");
    await writeFile(settingsPath, "{}", "utf8");
    await initializeMainLocaleFromSettings(settingsPath, "ja-JP");
    expect(getMainLocale()).toBe("ja");
  });
});
