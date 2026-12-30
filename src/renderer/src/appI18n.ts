import i18next, { type BackendModule, type ResourceLanguage } from "i18next";
import { initReactI18next } from "react-i18next";
import ko from "../../shared/i18n/locales/ko";
import {
  DEFAULT_UI_LOCALE,
  normalizeUiLocale,
  SUPPORTED_UI_LOCALES,
  type UiLocale,
} from "../../shared/uiLocales";

const loadCatalog = {
  en: () => import("../../shared/i18n/locales/en"),
  ja: () => import("../../shared/i18n/locales/ja"),
  "zh-Hans": () => import("../../shared/i18n/locales/zh-Hans"),
  "zh-Hant": () => import("../../shared/i18n/locales/zh-Hant"),
} satisfies Record<
  Exclude<UiLocale, "ko">,
  () => Promise<{ default: typeof ko }>
>;

function rendererResources(catalog: typeof ko): ResourceLanguage {
  const { common, components, renderer, main } = catalog;
  return {
    common,
    components,
    renderer,
    main: { reviewImport: main.reviewImport },
  };
}

const bundledLocales: BackendModule = {
  type: "backend",
  callbackApi: false,
  init: () => undefined,
  async read(language, namespace) {
    const locale = normalizeUiLocale(language);
    const catalog =
      locale === "ko" ? ko : (await loadCatalog[locale]()).default;
    return rendererResources(catalog)[namespace];
  },
};

export const appI18n = i18next.createInstance();

const namespaces = ["common", "components", "renderer", "main"];
let initialization: Promise<void> | null = null;
let requestId = 0;

function hasCatalog(locale: UiLocale): boolean {
  return namespaces.every((ns) => appI18n.hasResourceBundle(locale, ns));
}

export async function setAppLocale(locale: UiLocale): Promise<void> {
  // Returning to the current language also cancels an in-flight selection.
  const request = ++requestId;
  if (appI18n.language === locale) return;
  if (!hasCatalog(locale)) {
    await appI18n.reloadResources([locale], namespaces);
    if (request !== requestId) return;
    // An unreadable language pack must leave the current window usable.
    if (!hasCatalog(locale)) {
      console.error("Failed to load UI translations for", locale);
      return;
    }
  }
  await appI18n.changeLanguage(locale);
}

export function initializeAppI18n(locale: UiLocale): Promise<void> {
  if (!initialization) {
    initialization = appI18n
      .use(bundledLocales)
      .use(initReactI18next)
      .init({
        resources: { ko: rendererResources(ko) },
        partialBundledLanguages: true,
        lng: DEFAULT_UI_LOCALE,
        fallbackLng: DEFAULT_UI_LOCALE,
        supportedLngs: [...SUPPORTED_UI_LOCALES],
        defaultNS: "common",
        ns: [...namespaces],
        interpolation: { escapeValue: false },
        returnNull: false,
      })
      .then(() => undefined);
  }
  return initialization.then(() => setAppLocale(locale));
}
