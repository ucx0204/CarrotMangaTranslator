import { chatBridgeSource } from "./chat-bridge.mjs";
import { workContextBridgeSource } from "./work-context-bridge.mjs";

const bridgeTemplate = `(() => {
  const runtimeErrors = [];
  const stringifyReason = (value) => {
    if (value instanceof Error) return value.stack || value.message;
    if (typeof value === "string") return value;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  };
  Object.defineProperty(window, "__mangaQaRuntimeErrors", {
    configurable: true,
    value: runtimeErrors,
  });
  window.addEventListener("error", (event) => {
    runtimeErrors.push(
      event.error
        ? stringifyReason(event.error)
        : event.message || "Unknown window error",
    );
  });
  window.addEventListener("unhandledrejection", (event) => {
    runtimeErrors.push(
      "Unhandled promise rejection: " + stringifyReason(event.reason),
    );
  });

  const svg = \`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1600" viewBox="0 0 1200 1600">
    <defs>
      <linearGradient id="paper" x1="0" y1="0" x2="1" y2="1">
        <stop stop-color="#f7f1e5"/>
        <stop offset="1" stop-color="#d8d0c2"/>
      </linearGradient>
      <pattern id="grid" width="80" height="80" patternUnits="userSpaceOnUse">
        <path d="M80 0H0V80" fill="none" stroke="#9d9487" stroke-width="2" opacity=".35"/>
      </pattern>
    </defs>
    <rect width="1200" height="1600" fill="url(#paper)"/>
    <rect width="1200" height="1600" fill="url(#grid)"/>
    <rect x="72" y="72" width="1056" height="1456" rx="36" fill="none" stroke="#c86548" stroke-width="18"/>
    <path d="M130 1180L410 780l210 230 180-270 270 440z" fill="#403b39" opacity=".82"/>
    <circle cx="830" cy="410" r="170" fill="#c86548" opacity=".85"/>
    <rect x="185" y="210" width="650" height="210" rx="105" fill="#fff" stroke="#252326" stroke-width="12"/>
    <path d="M320 410l-55 125 145-105" fill="#fff" stroke="#252326" stroke-width="12" stroke-linejoin="round"/>
    <text x="510" y="335" text-anchor="middle" font-family="Arial, sans-serif" font-size="68" font-weight="700" fill="#252326">QA PAGE IMAGE</text>
    <text x="600" y="1430" text-anchor="middle" font-family="Arial, sans-serif" font-size="42" fill="#403b39">mangaApi · getPageImageDataUrl</text>
  </svg>\`;
  const pageImageDataUrl =
    "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  const defaultFontPreferences = {
    favoriteIds: [],
    hiddenIds: [],
    orderedIds: [],
    defaultFontId: "default",
  };
  const fontSnapshot = {
    customFonts: [],
    preferences: defaultFontPreferences,
  };
  const codexModels = [
    {
      id: "gpt-6-astra",
      displayName: "GPT-6-Astra",
      supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"],
      defaultReasoningEffort: "medium",
      isDefault: false,
    },
    {
      id: "gpt-5.6-sol",
      displayName: "GPT-5.6-Sol",
      supportedReasoningEfforts: [
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "ultra",
      ],
      defaultReasoningEffort: "low",
      isDefault: true,
    },
    {
      id: "gpt-5.6-luna",
      displayName: "GPT-5.6-Luna",
      supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"],
      defaultReasoningEffort: "medium",
      isDefault: false,
    },
  ];
  codexModels.push(...["gpt-6-sol", "gpt-6-luna", "gpt-5.6-terra"].map((id) => ({
    ...codexModels[0],
    id,
    displayName: id.replace("gpt", "GPT"),
    isDefault: false,
  })));
  let claudeAccount = {authenticated: true, email: "reader@example.com", plan: "pro", version: "2.1.355", models: [
    {id:"default",displayName:"Default (recommended) · Opus 5.6",supportedReasoningEfforts:["low","medium","high","xhigh","max"],defaultReasoningEffort:"high",isDefault:true},
    {id:"sonnet",displayName:"Sonnet 5.6",supportedReasoningEfforts:["low","medium","high","xhigh","max"],defaultReasoningEffort:"high",isDefault:false},
    {id:"opus",displayName:"Opus 5.6",supportedReasoningEfforts:["low","medium","high","xhigh","max"],defaultReasoningEffort:"high",isDefault:false}]};
  const signedInCodexAccount = {
    authenticated: true,
    accountKind: "chatgpt",
    email: "reader@example.com",
    planType: "plus",
    requiresOpenaiAuth: true,
    appServerVersion: "0.177.3",
    models: codexModels,
  };
  let codexAccount = signedInCodexAccount;
  let conditionalBatchSchemes = [];
  let conditionalBatchSequences = [];
  const conditionalBatchSnapshot = () => ({
    schemaVersion: 1,
    schemes: conditionalBatchSchemes,
    sequences: conditionalBatchSequences,
  });
  __CHAT_BRIDGE__
  __WORK_CONTEXT_BRIDGE__
  const ideogram = { preview: undefined, listeners: new Set() };
  Object.defineProperty(window, "__mangaQaIdeogram", { value: ideogram });
  const implementations = {
    ...chatApi,
    ...workContextApi,
    onIdeogramLetteringProgress: (listener) => {
      ideogram.listeners.add(listener);
      return () => ideogram.listeners.delete(listener);
    },
    previewIdeogramLettering: async (request) => {
      if (!ideogram.preview) throw new Error("Set up the QA lettering samples first.");
      return ideogram.preview.previewIdeogramLettering(request);
    },
    approveIdeogramLettering: async (request) => {
      if (!ideogram.preview) throw new Error("No QA lettering preview.");
      return ideogram.preview.approveIdeogramLettering(request);
    },
    cancelIdeogramLettering: async (request) => ideogram.preview?.cancelIdeogramLettering(request),
    getEnvironmentRestoreReceipt: async () => null,
    previewEnvironmentBackup: async (recoveryId) => ({ id: "11111111-1111-4111-8111-111111111111", createdAt: "2026-09-24T10:30:00.000Z", appVersion: "2.8.0", works: 12, pages: 842, bytes: 900000000, recoveryPath: "D:/CarrotData/.environment-backup/recovery/11111111-1111-4111-8111-111111111111", connections: ["E:/Manga/Originals"], previousEnvironment: recoveryId ? "D:/CarrotData/.environment-backup/recovery/" + recoveryId : undefined, libraryWorks: Array.from({ length: 12 }, (_, index) => ({ id: "11111111-1111-4111-8111-" + String(index + 1).padStart(12, "0"), title: "작품 " + (index + 1) })) }),
    discardEnvironmentBackup: async () => null,
    exportEnvironmentBackup: async () => "D:/Backups/Carrot-backup.zip",
    restoreEnvironmentBackup: async () => null,
    recoverEnvironmentBackup: async () => null,
    getEnvironmentBackupStatus: async () => ({ summary: { works: 12, pages: 842, bytes: 900000000 }, recoveries: [], restored: null }),
    getAppActivities: async () => ({ version: 0, activities: [], pages: [] }),
    getActiveJobs: async () => [],
    getSoundEffectImageRecovery: async () => null,
    getActiveAppOperations: async () => [],
    getActiveAppOperation: async () => null,
    finishPageEditHandoff: async () => true,
    retryPageEditHandoff: async () => true,
    deleteConditionalBatchScheme: async (id) => {
      conditionalBatchSchemes = conditionalBatchSchemes.filter(
        (scheme) => scheme.id !== id,
      );
      return conditionalBatchSnapshot();
    },
    deleteConditionalBatchSequence: async (id) => {
      conditionalBatchSequences = conditionalBatchSequences.filter(
        (sequence) => sequence.id !== id,
      );
      return conditionalBatchSnapshot();
    },
    exportConditionalBatchYaml: async () =>
      \`schemaVersion: 1\\nschemes: []\\nsequences: []\\n\`,
    getCodexAccount: async () => codexAccount,
    getClaudeAccount: async () => claudeAccount,
    loginClaudeAccount: async () => (claudeAccount = {...claudeAccount, authenticated: true}),
    logoutClaudeAccount: async () => (claudeAccount = {...claudeAccount, authenticated: false}),
    getFontLibrary: async () => fontSnapshot,
    getLibrary: async () => ({ workOrder: [], works: [] }),
    getPageImageDataUrl: async () => pageImageDataUrl,
    getPanelState: async () => null,
    getRuntimeCapabilities: async () => ({
      buildChannel: "__BUILD_CHANNEL__",
      platform: "darwin",
      arch: "arm64",
      appleSilicon: true,
      gpuVendor: "apple",
      gpuName: "Apple M2 (QA)",
      supportsMetal: true,
      unifiedMemoryMb: 24576,
      localGemma: {
        available: true,
        metal: true,
        minimumUnifiedMemoryMb: {
          minimum12b: 16384,
          economy26b: 24576,
          full31b: 32768,
        },
      },
      inpainting: {
        fluxKlein: {
          available: true,
          metal: true,
          cpuFallback: false,
          minimumUnifiedMemoryMb: 16384,
        },
        lamaManga: { available: true, metal: true, cpuFallback: true },
        aotInpainting: { available: true, metal: true, cpuFallback: true },
      },
      ocr: { cpu: true, gpu: false },
    }),
    getUiLocale: async () => "ko",
    listConditionalBatchSchemes: async () => conditionalBatchSnapshot(),
    preflightPageWorkflow: async (request) => ({
      issues: [],
      pageCount: request.selection.reduce((count, selection) => count + selection.pageIds.length, 0),
      counts: request.plan.stages.map((stage) => ({ stage, process: request.selection.reduce((count, selection) => count + selection.pageIds.length, 0), preserve: 0, empty: 0 })),
    }),
    openConditionalBatchYamlFile: async () => null,
    loginCodexAccount: async () => {
      codexAccount = signedInCodexAccount;
      return codexAccount;
    },
    listCustomFonts: async () => [],
    registerCustomFont: async () => null,
    removeCustomFont: async () => [],
    logoutCodexAccount: async () => {
      codexAccount = {
        ...signedInCodexAccount,
        authenticated: false,
        accountKind: null,
        email: null,
        planType: null,
        models: [],
      };
      return codexAccount;
    },
    saveFontPreferences: async (preferences) => ({
      customFonts: [],
      preferences: {
        ...defaultFontPreferences,
        ...(preferences || {}),
      },
    }),
    saveConditionalBatchScheme: async ({ id, scheme }) => {
      const saved = {
        id: id || crypto.randomUUID(),
        ...scheme,
      };
      const existingIndex = conditionalBatchSchemes.findIndex(
        (candidate) => candidate.id === saved.id,
      );
      if (existingIndex >= 0) {
        conditionalBatchSchemes = conditionalBatchSchemes.map(
          (candidate, index) => (index === existingIndex ? saved : candidate),
        );
      } else {
        conditionalBatchSchemes = [...conditionalBatchSchemes, saved];
      }
      return conditionalBatchSnapshot();
    },
    saveConditionalBatchSequence: async (sequence) => {
      const index = conditionalBatchSequences.findIndex(
        (candidate) => candidate.id === sequence.id,
      );
      conditionalBatchSequences =
        index >= 0
          ? conditionalBatchSequences.map((candidate, candidateIndex) =>
              candidateIndex === index ? sequence : candidate,
            )
          : [...conditionalBatchSequences, sequence];
      return conditionalBatchSnapshot();
    },
    saveConditionalBatchYamlFile: async () => null,
    importConditionalBatchYaml: async () => conditionalBatchSnapshot(),
  };
  let appUpdate = { revision: 0, currentVersion: "3.7.8", platform: "windows", supported: true, checkOnStartup: true, phase: "idle", busy: false };
  const updateListeners = new Set();
  const update = (patch) => { appUpdate = { ...appUpdate, ...patch, revision: appUpdate.revision + 1 }; for (const listener of updateListeners) listener(appUpdate); return appUpdate; };
  Object.assign(implementations, {
    getAppUpdateState: async () => appUpdate,
    checkAppUpdate: async () => update({ phase: "current" }),
    downloadAppUpdate: async () => update({ phase: "ready", transferred: appUpdate.total }),
    cancelAppUpdate: async () => update({ phase: "available" }),
    installAppUpdate: async () => update({ phase: "installing" }),
    setAppUpdateCheckOnStartup: async (checkOnStartup) => update({ checkOnStartup }),
    acknowledgeAppUpdate: async () => true,
    onAppUpdateState: (listener) => { updateListeners.add(listener); return () => updateListeners.delete(listener); },
    onAppUpdatePreparation: () => () => {},
  });
  const mangaApi = new Proxy(implementations, {
    get(target, property) {
      if (property in target) return target[property];
      if (typeof property === "string" && property.startsWith("on")) {
        return () => () => {};
      }
      return async () => null;
    },
  });
  Object.defineProperty(window, "mangaApi", {
    configurable: true,
    value: mangaApi,
    writable: true,
  });
})();`;

/** @param {"stable" | "mac-alpha"} buildChannel */
export function qaBridgeSource(buildChannel) {
  return bridgeTemplate
    .replace("__CHAT_BRIDGE__", chatBridgeSource)
    .replace("__WORK_CONTEXT_BRIDGE__", workContextBridgeSource)
    .replace('"__BUILD_CHANNEL__"', JSON.stringify(buildChannel));
}
