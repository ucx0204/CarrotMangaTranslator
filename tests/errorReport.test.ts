import type { ErrorReportBuildEnvironment } from "../src/main/errorReportEnvironment";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: {
    getLocale: () => "ko-KR",
    getVersion: () => "1.5.0",
    isPackaged: false,
  },
}));

import {
  buildErrorReportDraft,
  prepareErrorReportDraft,
} from "../src/main/errorReport";
import { redactDiagnosticText } from "../src/main/errorReportRedaction";
import { ErrorReportDraftSchema } from "../src/shared/errorReportSchemas";
import { serializeLogDetail } from "../src/main/logger";
import type { AppPaths } from "../src/main/appPaths";
import type { AppSettings } from "../src/shared/settingsTypes";

const tempDirs: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("error report diagnostics", () => {
  it("preserves provider response evidence beyond the former 4,000 character limit", () => {
    const {
      createHttpFailureError,
    } = require("../src/main/runtime/transport/model-http-errors.cjs");
    const raw = JSON.stringify({
      padding: "x".repeat(10000),
      error: { code: "FUTURE_PROVIDER_ERROR", message: "END_OF_HTTP_REASON" },
    });
    const error = createHttpFailureError(
      { modelProvider: "openai-api" },
      {},
      new Response(raw, { status: 400 }),
      raw,
    );
    expect(JSON.parse(serializeLogDetail(error)).rawTextPreview).toBe(raw);
  });

  it("keeps a complete long diagnostic entry and arbitrary INFO context when space allows", async () => {
    const paths = makeAppPaths(createTempDir());
    mkdirSync(paths.logsDir, { recursive: true });
    const line =
      "HEAD " +
      "x".repeat(15000) +
      " FUTURE_CAUSE " +
      "y".repeat(15000) +
      " TAIL";
    writeFileSync(
      paths.logFile,
      [
        logLine("INFO", "unfamiliar-subsystem-context"),
        logLine("ERROR", line),
      ].join("\n"),
    );
    const draft = await buildErrorReportDraft(
      { source: "manual" },
      makeEnvironment(paths, join(paths.logsDir, "previous.log")),
    );
    // One neighbouring INFO record still leaves enough room for this full error.
    expect(draft.logsMarkdown).toContain("FUTURE_CAUSE");
    expect(draft.logsMarkdown).toContain("TAIL");
    expect(draft.logsMarkdown).toContain("unfamiliar-subsystem-context");
  });

  it("keeps older errors ahead of a later warning storm and preserves cause tails", async () => {
    const paths = makeAppPaths(createTempDir());
    mkdirSync(paths.logsDir, { recursive: true });
    writeFileSync(
      paths.logFile,
      [
        logLine(
          "ERROR",
          "ROOT_CAUSE " + "x".repeat(70000) + " NESTED_CAUSE_TAIL",
        ),
        ...Array.from({ length: 1100 }, (_, i) =>
          logLine("WARN", "warning-" + i),
        ),
      ].join("\n"),
    );
    const draft = await buildErrorReportDraft(
      {
        source: "job-failure",
        message: "MESSAGE_HEAD " + "가😀".repeat(15000) + " MESSAGE_CAUSE_TAIL",
      },
      makeEnvironment(paths, join(paths.logsDir, "previous.log")),
    );
    expect(draft.logsMarkdown).toContain("ROOT_CAUSE");
    expect(draft.logsMarkdown).toContain("NESTED_CAUSE_TAIL");
    expect(draft.errorMarkdown).toContain("MESSAGE_HEAD");
    expect(draft.errorMarkdown).toContain("MESSAGE_CAUSE_TAIL");
    expect(draft.errorMarkdown + draft.logsMarkdown).not.toContain("�");
    expect(ErrorReportDraftSchema.safeParse(draft).success).toBe(true);
  });
  it("omits unstructured legacy previews even when followed by otherwise valid JSON", () => {
    const result = redactDiagnosticText(
      'legacy preview=PRIVATE {"status":400}',
    );
    expect(result.text).not.toContain("PRIVATE");
    expect(result.text).toContain("Legacy model-response diagnostic omitted");
    expect(redactDiagnosticText("failure preview=PRIVATE").text).not.toContain(
      "PRIVATE",
    );
  });
  it("returns partial diagnostics when optional hardware collection never settles", async () => {
    const paths = makeAppPaths(createTempDir());
    vi.stubEnv("MANGA_TRANSLATOR_LOG_PATH", paths.logFile);
    vi.useFakeTimers();
    try {
      const pending = prepareErrorReportDraft({ source: "manual" }, paths, [], {
        getAppSettings: async () => makeSettings(),
        detectBestGpuInfo: () => new Promise(() => undefined),
        readPageWorkflowTimings: async () => [],
      });
      await vi.advanceTimersByTimeAsync(3000);
      const draft = await pending;
      expect(draft.errorMarkdown).toContain('"gpuCollection":"rejected"');
      expect(draft.systemMarkdown).toContain("safe-model-id");
    } finally {
      vi.useRealTimers();
    }
  });
  it("uses the logger override and binds snapshots to the exact resumed execution", async () => {
    const paths = makeAppPaths(createTempDir());
    const override = join(paths.dataRoot, "custom.log");
    vi.stubEnv("MANGA_TRANSLATOR_LOG_PATH", override);
    writeFileSync(override, logLine("ERROR", "OVERRIDE_LOG_CAUSE"));
    const draft = await prepareErrorReportDraft(
      { source: "job-failure", jobId: "run-1", executionId: "attempt-2" },
      paths,
      [
        {
          id: "run-1",
          kind: "gemma-analysis",
          executionId: "attempt-1",
          startedAt: new Date().toISOString(),
          active: false,
          lastProgressAgeMs: 1,
          phase: "ocr_running",
        },
        {
          id: "run-1",
          kind: "gemma-analysis",
          executionId: "attempt-2",
          startedAt: new Date().toISOString(),
          active: true,
          lastProgressAgeMs: 30,
          phase: "model_requesting",
        },
      ],
      {
        getAppSettings: async () => makeSettings(),
        detectBestGpuInfo: async () => null,
        readPageWorkflowTimings: async () => [],
      },
    );
    expect(draft.logsMarkdown).toContain("OVERRIDE_LOG_CAUSE");
    expect(draft.errorMarkdown).toContain("attempt-2");
    expect(draft.errorMarkdown).toContain("model_requesting");
    expect(draft.errorMarkdown).not.toContain("attempt-1");
    expect(ErrorReportDraftSchema.safeParse(draft).success).toBe(true);
  });

  it("keeps an execution root error despite a later progress storm", async () => {
    const paths = makeAppPaths(createTempDir());
    mkdirSync(paths.logsDir, { recursive: true });
    writeFileSync(
      paths.logFile,
      [
        logLine("ERROR", 'ROOT_CAUSE {"executionId":"attempt"}'),
        ...Array.from({ length: 220 }, (_, i) =>
          logLine(
            "INFO",
            `job:gemma-analysis:running {"executionId":"attempt","progressCurrent":${i}}`,
          ),
        ),
      ].join("\n"),
    );
    const draft = await buildErrorReportDraft(
      { source: "manual", executionId: "attempt" },
      makeEnvironment(paths, join(paths.logsDir, "previous.log")),
    );
    expect(draft.logsMarkdown).toContain("ROOT_CAUSE");
    expect(draft.logsMarkdown).toContain('"progressCurrent":219');
    expect(draft.truncated).toBe(false);
  });
  it.each(["가", "😀"])(
    "keeps root errors around oversized Unicode log entries (%s)",
    async (character) => {
      const paths = makeAppPaths(createTempDir());
      mkdirSync(paths.logsDir, { recursive: true });
      writeFileSync(
        paths.logFile,
        [
          logLine("ERROR", "ROOT_CAUSE request rejected"),
          logLine(
            "ERROR",
            serializeLogDetail(new Error(character.repeat(12000))),
          ),
          logLine("WARN", "job:gemma-analysis:cancelled"),
        ].join("\n"),
      );
      const draft = await buildErrorReportDraft(
        { source: "manual" },
        makeEnvironment(paths, join(paths.logsDir, "previous.log")),
      );
      expect(ErrorReportDraftSchema.safeParse(draft).success).toBe(true);
      expect(draft.logsMarkdown).toContain("ROOT_CAUSE");
      expect(draft.logsMarkdown).toContain("cancelled");
      expect(draft.logsMarkdown).not.toContain("�");
      expect(draft.truncated).toBe(true);
    },
  );

  it("includes current lifecycle evidence and counts collection omissions", async () => {
    const paths = makeAppPaths(createTempDir());
    mkdirSync(paths.logsDir, { recursive: true });
    writeFileSync(
      paths.logFile,
      [
        ...Array.from({ length: 1010 }, (_, i) =>
          logLine("WARN", `warning-${i}`),
        ),
        logLine(
          "INFO",
          'job:gemma-analysis:running {"id":"run","executionId":"attempt","phase":"model_requesting"}',
        ),
      ].join("\n"),
    );
    const draft = await buildErrorReportDraft(
      { source: "manual", executionId: "attempt" },
      makeEnvironment(paths, join(paths.logsDir, "previous.log")),
    );
    expect(draft.logsMarkdown).toContain("model_requesting");
    expect(draft.logsMarkdown).toContain("Collection omitted: 11 entries");
    expect(draft.truncated).toBe(true);
  });

  it("removes model text embedded in legacy localized messages and stacks", () => {
    const message =
      '모델 오류 preview={"item":[{"ko":"PRIVATE_MODEL_TEXT"}]} cause=contract invalid';
    const sanitized = redactDiagnosticText(
      JSON.stringify({
        message,
        stack: `Error: ${message}\n    at parse (app.js:4)`,
      }),
    ).text;
    expect(sanitized).not.toContain("PRIVATE_MODEL_TEXT");
    expect(sanitized).toContain("Legacy model-response diagnostic omitted");
    const injected =
      'preview={"text":"prefix cause=PRIVATE_REMAINDER"} cause=Unexpected token PRIVATE_CAUSE';
    expect(redactDiagnosticText(injected).text).not.toMatch(/PRIVATE/);
  });
  it.each([undefined, { model: "sonnet", effort: "max" as const }])(
    "identifies Claude in diagnostics without API credentials",
    async (claude) => {
      const paths = makeAppPaths(createTempDir());
      const environment = makeEnvironment(
        paths,
        join(paths.logsDir, "previous.log"),
      );
      environment.settings = {
        ...makeSettings(),
        modelProvider: "claude-code",
        claude,
      };
      const draft = await buildErrorReportDraft(
        { source: "job-failure", summary: "failed", message: "request failed" },
        environment,
      );
      expect(draft.systemMarkdown).toContain(
        claude ? "sonnet / max" : "default / high",
      );
      expect(draft.systemMarkdown).not.toContain("sk-private-api-key");
    },
  );
  it("redacts secrets, user content, and generic local paths idempotently", () => {
    const paths = makeAppPaths("C:\\Users\\sam\\Downloads\\translator");
    const input = [
      "C:\\Users\\sam\\private\\page.png",
      "D:\\external-manga\\chapter 1\\001.png",
      "file:///E:/projects/private-app/src/main.ts:42:1",
      "F%3A%5Cscans%5Csecret%5C002.png",
      "/Users/alice/Library/Application Support/private/page.png",
      "file%3A%2F%2F%2FUsers%2Falice%2Fprivate%2Fpage.png",
      "/Volumes/External Manga/chapter 1/001.webp",
      "/private/var/folders/ab/codex-temp/source.webp",
      "/tmp/manga-smoke/private-page.png",
      "%2FVolumes%2FExternal%20Manga%2Fsecret%2F003.webp",
      "https://example.test/Volumes/public-reference",
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz",
      "https://example.test/v1?api_key=very-secret-value",
      '{"apiKey":"sk-proj-abcdefghijklmnop","sourceText":"秘密","outputPreview":"translated page"}',
    ].join("\n");

    const first = redactDiagnosticText(input, {
      appPaths: paths,
      homeDir: "C:\\Users\\sam",
    });
    const second = redactDiagnosticText(first.text, {
      appPaths: paths,
      homeDir: "C:\\Users\\sam",
    });

    expect(first.redactionCount).toBeGreaterThan(6);
    expect(first.text).not.toContain("sam");
    expect(first.text).not.toContain("external-manga");
    expect(first.text).not.toContain("private-app");
    expect(first.text).not.toContain("alice");
    expect(first.text).not.toContain("External Manga");
    expect(first.text).not.toContain("codex-temp");
    expect(first.text).not.toContain("manga-smoke");
    expect(first.text).not.toContain("External%20Manga");
    expect(first.text).not.toContain("very-secret-value");
    expect(first.text).not.toContain("秘密");
    expect(first.text).not.toContain("translated page");
    expect(first.text).toContain("<local-path>");
    expect(first.text).toContain(
      "https://example.test/Volumes/public-reference",
    );
    expect(first.text).toContain("<redacted>");
    expect(second).toEqual({ text: first.text, redactionCount: 0 });
  });

  it("includes more than 200 records and ordinary INFO within the report budget", async () => {
    const dir = createTempDir();
    const paths = makeAppPaths(dir);
    mkdirSync(paths.logsDir, { recursive: true });
    const previousLines = Array.from({ length: 210 }, (_, index) =>
      logLine("ERROR", `previous-entry-${String(index).padStart(3, "0")}`),
    );
    const currentLines = [
      logLine("INFO", "ignored-info"),
      ...Array.from({ length: 10 }, (_, index) =>
        logLine("WARN", `current-entry-${String(index).padStart(3, "0")}`),
      ),
    ];
    const previousLogPath = join(paths.logsDir, "previous.log");
    writeFileSync(previousLogPath, previousLines.join("\n"), "utf8");
    writeFileSync(paths.logFile, currentLines.join("\n"), "utf8");

    const draft = await buildErrorReportDraft(
      {
        source: "job-failure",
        summary: "Translation failed",
        message:
          "Authorization: Bearer abcdefghijklmnop at D:\\manga\\secret\\001.png",
        jobStage: "translation",
      },
      makeEnvironment(paths, previousLogPath),
    );
    const combined = `${draft.errorMarkdown}${draft.systemMarkdown}${draft.logsMarkdown}`;
    const logEntryCount =
      draft.logsMarkdown.match(/\[(?:current|previous)\]/g)?.length ?? 0;

    expect(draft.defaultTitle).toContain("job failed");
    expect(logEntryCount).toBe(221);
    expect(draft.logsMarkdown).toContain("previous-entry-000");
    expect(draft.logsMarkdown).toContain("previous-entry-019");
    expect(draft.logsMarkdown).toContain("previous-entry-020");
    expect(draft.logsMarkdown).toContain("current-entry-009");
    expect(draft.logsMarkdown).toContain("ignored-info");
    expect(draft.systemMarkdown).toContain("openai-api");
    expect(draft.systemMarkdown).toContain("safe-model-id");
    expect(draft.systemMarkdown).toContain(
      "Internet research Codex: `gpt-research-test / low`",
    );
    expect(combined).not.toContain("sk-private-api-key");
    expect(combined).not.toContain("tvly-private-key");
    expect(combined).not.toContain("Authorization: Bearer abcdefghijklmnop");
    expect(combined).not.toContain("D:\\manga");
    expect(Buffer.byteLength(combined, "utf8")).toBeLessThanOrEqual(54 * 1024);
  });

  it("caps logs at 48 KiB and leaves headroom below the 60 KiB IPC limit", async () => {
    const dir = createTempDir();
    const paths = makeAppPaths(dir);
    mkdirSync(paths.logsDir, { recursive: true });
    const previousLogPath = join(paths.logsDir, "previous.log");
    writeFileSync(previousLogPath, "", "utf8");
    writeFileSync(
      paths.logFile,
      Array.from({ length: 200 }, (_, index) =>
        logLine("ERROR", `entry-${index}-${"x".repeat(1200)}`),
      ).join("\n"),
      "utf8",
    );

    const draft = await buildErrorReportDraft(
      {
        source: "react-boundary",
        message: "renderer failed",
        stack: "stack frame\n".repeat(5000),
      },
      makeEnvironment(paths, previousLogPath),
    );
    const combined = `${draft.errorMarkdown}${draft.systemMarkdown}${draft.logsMarkdown}`;

    expect(draft.truncated).toBe(true);
    expect(Buffer.byteLength(draft.logsMarkdown, "utf8")).toBeLessThanOrEqual(
      48 * 1024,
    );
    expect(Buffer.byteLength(combined, "utf8")).toBeLessThanOrEqual(54 * 1024);
  });

  it("still builds a report when current and previous log files are missing", async () => {
    const dir = createTempDir();
    const paths = makeAppPaths(dir);
    const draft = await buildErrorReportDraft(
      { source: "manual" },
      makeEnvironment(paths, join(paths.logsDir, "previous.log")),
    );

    expect(draft.logsMarkdown).toContain("No diagnostic entries");
  });

  it.each([
    ["nvidia", undefined, true, "Q4(8GB)"],
    ["nvidia", "cuda-native", true, "Q4(8GB)"],
    ["nvidia", "cuda-sm75-experimental", true, "Q4(8GB)"],
    ["nvidia", "cuda-native", false, "Q4(12GB)"],
    ["nvidia", "cuda-native", undefined, "Q4(12GB)"],
    ["nvidia", "cpu-native", true, "Q4(12GB)"],
    ["apple", "metal-native", true, "Q4(12GB)"],
    ["amd", "vulkan-native", true, "Q4(12GB)"],
    ["unknown", undefined, true, "Q4(12GB)"],
  ] as const)(
    "keeps the saved Q4 ID and reports the visible version on %s with %s and low memory %s",
    async (gpuVendor, fluxBackend, ideogramQ4LowMemory, version) => {
      const paths = makeAppPaths(createTempDir());
      const environment = makeEnvironment(
        paths,
        join(paths.logsDir, "old.log"),
      );
      environment.gpu = null;
      environment.settings = {
        ...makeSettings(),
        runtimeHardware: { gpuVendor },
        inpainting: {
          model: "ideogram-4.6-q4",
          fluxBackend,
          ideogramQ4LowMemory,
        },
      };
      const draft = await buildErrorReportDraft(
        { source: "job-failure", jobStage: "inpainting" },
        environment,
      );
      const backend = fluxBackend ? ` / ${fluxBackend}` : "";
      expect(draft.systemMarkdown).toContain(
        `- Inpainting: \`ideogram-4.6-q4 · ${version}${backend}\``,
      );
      expect(draft.systemMarkdown).not.toMatch(/ideogramQ4LowMemory|private/);
      expect(ErrorReportDraftSchema.safeParse(draft).success).toBe(true);
    },
  );

  it.each([
    ["ideogram-4.6-q8", "ideogram-4.6-q8 · Q8(16GB)"],
    ["qwen-image-2.1", "qwen-image-2.1"],
    ["lama-manga", "lama-manga"],
  ] as const)("ignores a stale Q4 preference for %s", async (model, label) => {
    const paths = makeAppPaths(createTempDir());
    const environment = makeEnvironment(paths, join(paths.logsDir, "old.log"));
    environment.settings = {
      ...makeSettings(),
      runtimeHardware: { gpuVendor: "nvidia" },
      inpainting: {
        model,
        fluxBackend: "cuda-native",
        koharuBackend: "auto",
        ideogramQ4LowMemory: true,
      },
    };
    const draft = await buildErrorReportDraft(
      { source: "job-failure" },
      environment,
    );
    expect(draft.systemMarkdown).toContain(
      `- Inpainting: \`${label} / cuda-native / auto\``,
    );
  });

  it("prefixes Apple Silicon Alpha issues and includes Metal metadata", async () => {
    const dir = createTempDir();
    const paths = makeAppPaths(dir);
    const environment: ErrorReportBuildEnvironment = {
      ...makeEnvironment(paths, join(paths.logsDir, "previous.log")),
      platform: "darwin",
      arch: "arm64",
      osRelease: "23.6.0",
      buildChannel: "mac-alpha",
      gpu: {
        name: "Apple M2 Pro",
        memoryMb: 24 * 1024,
        unifiedMemoryMb: 24 * 1024,
        rtxGeneration: null,
        computeCapability: null,
        vendor: "apple",
        supportsMetal: true,
      },
    };

    const draft = await buildErrorReportDraft(
      { source: "job-failure", jobStage: "inpainting" },
      environment,
    );

    expect(draft.defaultTitle).toMatch(/^\[macOS Alpha\]/);
    expect(draft.systemMarkdown).toContain("Apple M2 Pro");
    expect(draft.systemMarkdown).toContain("24576 MiB");
    expect(draft.systemMarkdown).toContain("Build channel: `mac-alpha`");
  });
});

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "manga-error-report-"));
  tempDirs.push(dir);
  return dir;
}

function logLine(level: "INFO" | "WARN" | "ERROR", message: string): string {
  return `[2026-07-16T00:00:00.000Z] [${level}] ${message}`;
}

function makeEnvironment(
  paths: AppPaths,
  previousLogPath: string,
): ErrorReportBuildEnvironment {
  return {
    appPaths: paths,
    appVersion: "1.5.0",
    locale: "ko-KR",
    isPackaged: true,
    platform: "win32",
    arch: "x64",
    osRelease: "10.0.26100",
    electronVersion: "39.2.7",
    nodeVersion: "22.0.0",
    settings: makeSettings(),
    gpu: {
      name: "Example GPU",
      memoryMb: 16384,
      rtxGeneration: null,
      computeCapability: null,
      vendor: "amd",
      rocmTarget: "gfx110X",
    },
    currentLogPath: paths.logFile,
    previousLogPath,
    homeDir: join(paths.dataRoot, ".."),
  };
}

function makeSettings(): AppSettings {
  return {
    modelProvider: "openai-api",
    translation: {
      sourceLanguage: "ja",
      targetLanguage: "ko",
    },
    gemma: {
      modelSource: "local",
      localModelPath: "D:\\private\\model.gguf",
      modelRepo: "private/repo",
      modelFile: "private.gguf",
      vramMode: "economy26b",
    },
    codex: {
      model: "gpt-test",
      reasoningEffort: "low",
    },
    internetResearch: {
      tavilyAnalysisProvider: "gemma",
      gemmaPreset: "minimum12b",
      gemmaReasoningEffort: "medium",
      gemmaMaxOutputTokens: 32768,
      gemmaContextTokens: 65536,
      apiModel: "safe-model-id",
      apiMaxOutputTokens: 32768,
      apiContextTokens: 65536,
      codexModel: "gpt-research-test",
      codexReasoningEffort: "low",
      codexMaxOutputTokens: 32768,
      codexContextTokens: 65536,
      tavilyApiKey: "tvly-private-key",
      tavilyMaxCreditsPerRun: 10,
    },
    api: {
      baseUrl: "https://private.example.test/v1?api_key=secret",
      model: "safe-model-id",
      apiKey: "sk-private-api-key",
      customHeadersJson: '{"Authorization":"Bearer private"}',
      extraBodyJson: '{"prompt":"private manga text"}',
    },
    ocr: {
      device: "gpu",
      qualityMode: "economy",
      gpuBackend: "rocm-transformers",
    },
    inpainting: {
      model: "lama-manga",
      fluxBackend: "zluda-native",
      koharuBackend: "zluda-native",
    },
    maxTokens: 12000,
    ctx: 16384,
  };
}

function makeAppPaths(dataRoot: string): AppPaths {
  const logsDir = join(dataRoot, "logs");
  const toolsDir = join(dataRoot, "tools");
  return {
    isPackaged: false,
    repoRoot: dataRoot,
    executableDir: dataRoot,
    resourcesDir: join(dataRoot, "resources"),
    dataRoot,
    settingsPath: join(dataRoot, "settings.json"),
    libraryDir: join(dataRoot, "library"),
    fontsDir: join(dataRoot, "fonts"),
    logsDir,
    logFile: join(logsDir, "app.log"),
    runtimeDir: join(dataRoot, "runtime"),
    toolsDir,
    ocrRuntimeDir: join(dataRoot, "ocr-runtime"),
    llamaRuntimeDir: toolsDir,
    llamaServerPath: join(toolsDir, "llama-server.exe"),
  };
}
