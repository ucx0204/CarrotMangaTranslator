import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createCombinedDownloadProgress } from "../src/main/inpainting/fluxAssets/progress";
import {
  ensureRemoteFile,
  formatDownloadLabel,
  type RuntimeAssetProgress,
} from "../src/main/runtimeSupport/modelDownloads";

const payload = Buffer.concat([Buffer.alloc(256, 1), Buffer.alloc(768, 2)]);
const { setDownloadRetryWaitSchedulerForTests } =
  require("../src/main/runtime/transport/download-retry-wait.cjs") as {
    setDownloadRetryWaitSchedulerForTests: (
      scheduler: () => Promise<void>,
    ) => () => void;
  };

afterEach(() => vi.unstubAllEnvs());

it("identifies supporting files by their purpose and position in the download", () => {
  expect(formatDownloadLabel("textDetection")).toBe("글자 찾기 모델");
  expect(formatDownloadLabel("layout")).toBe("말풍선 찾기 모델");
  expect(formatDownloadLabel("fontMatching", { index: 1, count: 7 })).toBe(
    "폰트 맞춤 모델 (2/7)",
  );
  expect(formatDownloadLabel("runtimeFiles", { model: "LaMa" })).toBe(
    "LaMa 실행 파일",
  );
  expect(
    formatDownloadLabel("runtimeFiles", {
      model: "Qwen Image 2.1",
      index: 2,
      count: 3,
    }),
  ).toBe("Qwen Image 2.1 실행 파일 (3/3)");
});

it("keeps received bytes visible when a parallel transfer has an unknown size", () => {
  const report = vi.fn<(event: RuntimeAssetProgress) => void>();
  const group = createCombinedDownloadProgress(report, "Flux");
  const weights = group.forFile();
  const extra = group.forFile();
  extra({
    progressText: "extra",
    progressBytes: 22,
    progressMode: "indeterminate",
  });
  weights({
    progressText: "weights",
    progressBytes: 80,
    progressTotalBytes: 80,
  });
  expect(report.mock.lastCall?.[0]).toMatchObject({
    progressMode: "indeterminate",
    progressBytes: 102,
    progressTotalBytes: undefined,
    progressPercent: undefined,
  });
  const retry = { progressText: "retry", progressMode: "log-only" } as const;
  extra(retry);
  expect(report.mock.lastCall?.[0]).toEqual(retry);
  extra({
    progressText: "extra",
    progressBytes: 40,
    progressTotalBytes: 60,
    progressBytesPerSecond: 50,
  });
  expect(report.mock.lastCall?.[0]).toMatchObject({
    progressMode: "determinate",
    progressBytes: 120,
    progressTotalBytes: 140,
    progressPercent: 120 / 140,
    progressBytesPerSecond: 50,
  });
});

function createSource(length: "HEAD" | "GET" | "unknown") {
  let requests = 0;
  let attempts = 0;
  let sendRest: (() => void) | undefined;
  const server = createServer((request, response) => {
    requests++;
    if (request.method === "HEAD") {
      if (length === "HEAD")
        response.setHeader("Content-Length", payload.length);
      return response.end();
    }
    // An ordinary server can ignore range requests and return a full 200.
    if (request.headers.range) return response.end(payload);
    attempts++;
    if (length === "unknown" && attempts === 1)
      return response.writeHead(503).end();
    if (length !== "unknown")
      response.setHeader("Content-Length", payload.length);
    // Do not let TCP coalesce both chunks or rely on a wall-clock delay.
    sendRest = () => response.end(payload.subarray(256));
    response.write(payload.subarray(0, 256));
  });
  return {
    server,
    requests: () => requests,
    attempts: () => attempts,
    resume() {
      sendRest?.();
      sendRest = undefined;
    },
  };
}

it.each(["HEAD", "GET", "unknown"] as const)(
  "reports measured bytes until verified completion and reuses the cache (Content-Length: %s)",
  async (length) => {
    const modelDir = await mkdtemp(join(tmpdir(), "hf-progress-"));
    const source = createSource(length);
    const { server } = source;
    const events: RuntimeAssetProgress[] = [];
    const committedAtFullProgress: boolean[] = [];
    vi.stubEnv("MANGA_TRANSLATOR_DOWNLOAD_RETRY_COUNT", "2");
    const restore = setDownloadRetryWaitSchedulerForTests(
      async () => undefined,
    );
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing fixture port");
      const options = {
        modelDir,
        fileName: "sample.bin",
        label: "Sample",
        url: `http://127.0.0.1:${address.port}/sample.bin`,
        minimumBytes: 1,
        maximumBytes: 4096,
        expectedSha256: createHash("sha256").update(payload).digest("hex"),
        signal: AbortSignal.timeout(15_000),
        onProgress(event: RuntimeAssetProgress) {
          events.push(event);
          if (event.progressPercent === 1) {
            committedAtFullProgress.push(
              existsSync(join(modelDir, "sample.bin")),
            );
          }
          if (event.progressBytes) source.resume();
        },
      };
      const file = await ensureRemoteFile(options);
      expect(await readFile(file)).toEqual(payload);
      expect(source.attempts()).toBe(length === "unknown" ? 2 : 1);
      const retries = events.filter(
        (event) =>
          event.progressMode === "log-only" &&
          event.installLogLine?.includes("503"),
      );
      expect(retries).toHaveLength(length === "unknown" ? 1 : 0);
      if (length === "unknown") {
        expect(committedAtFullProgress).toEqual([true]);
        expect(retries[0].installLogLine).toContain("2/2");
        expect(retries[0].progressBytes).toBeUndefined();
        expect(retries[0].progressPercent).toBeUndefined();
      }
      const start = events[0];
      expect(start).toMatchObject({
        phase: "model_downloading",
        progressBytes: 0,
      });
      expect(start.progressMode).toBe(
        length === "HEAD" ? "determinate" : "indeterminate",
      );
      expect(start.progressPercent).toBe(length === "HEAD" ? 0 : undefined);
      const first = events.find((event) => event.progressBytes === 256);
      expect(first).toMatchObject({
        phase: "model_downloading",
        progressMode: length === "unknown" ? "indeterminate" : "determinate",
      });
      expect(first?.progressTotalBytes).toBe(
        length === "unknown" ? undefined : payload.length,
      );
      expect(first?.progressPercent).toBe(
        length === "unknown" ? undefined : 0.25,
      );
      expect(first?.progressBytesPerSecond).toBeGreaterThan(0);
      const done = events.at(-1);
      expect(done).toMatchObject({
        phase: "model_downloading",
        progressMode: "determinate",
        progressBytes: payload.length,
        progressTotalBytes: payload.length,
        progressPercent: 1,
      });
      expect(done?.progressBytesPerSecond).toBeGreaterThan(0);
      expect(done?.progressText).toContain(options.label);
      expect(done?.progressText).not.toContain(options.fileName);

      const count = source.requests();
      events.length = 0;
      expect(await ensureRemoteFile(options)).toBe(file);
      expect(source.requests()).toBe(count);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        progressMode: "log-only",
        detail: options.fileName,
      });
      expect(events[0].installLogLine).toContain(options.label);
      expect(events[0].progressPercent).toBeUndefined();
      expect(events[0].progressBytes).toBeUndefined();
    } finally {
      restore();
      server.closeAllConnections();
      if (server.listening)
        await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(modelDir, { recursive: true, force: true });
    }
  },
  20_000,
);
