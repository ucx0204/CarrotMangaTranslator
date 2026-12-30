import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { detectKoharuPageLayout } from "../src/main/bubbleLayout/detector";
import {
  disposeCachedKoharuLayoutSessions,
  nativeLayoutProcess,
} from "../src/main/bubbleLayout/session";
import * as wasm from "../src/main/bubbleLayout/wasmWorkerClient";
import { createPageWorkflowRuntime } from "../src/main/pageWorkflow/pageWorkflowRuntime";
import { withLocalInferenceOwner } from "../src/main/runtimeSupport/localInferenceSection";
import { disposeTranslationRuntimeResources } from "../src/main/translationRuntime";
import { createPageWorkflowPlan } from "../src/shared/pageWorkflowTypes";
import {
  basePipelineOptions,
  cleanupPipelineTempDirs,
  loadPipeline,
} from "./helpers/wholePagePipelineHarness";

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await cleanupPipelineTempDirs();
});

function gate() {
  let open = () => {};
  const ready = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, ready };
}

/** Keep the real stage owner, native cache and cleanup. The process boundary
 * is the only substitute for inference, so this runs without GPU or assets. */
async function fixture() {
  vi.stubEnv("MANGA_TRANSLATOR_BUBBLE_LAYOUT_BACKEND", "native");
  const { dependencies } = await loadPipeline();
  const settings = await dependencies.settings.getAppSettings();
  const modelPath = join(dependencies.paths.dataRoot, "fixture.onnx");
  await writeFile(modelPath, "version 1");
  const controller = new AbortController();
  const create = () =>
    createPageWorkflowRuntime({
      runId: "layout",
      plan: createPageWorkflowPlan(["detect", "erase", "layout"]),
      rules: {},
      settings,
      paths: dependencies.paths,
      signal: controller.signal,
      dependencies,
      emit: vi.fn(),
      runPaths: async () => basePipelineOptions([], []).runPaths,
      decodeImage: async () => null,
    });
  const infer = vi
    .spyOn(nativeLayoutProcess, "run")
    .mockImplementation(async ({ width, height, bitmap }) => ({
      imageWidth: width,
      imageHeight: height,
      executionProvider: "cpu",
      detections: [
        {
          labelId: 0,
          label: "text",
          box: [1, 0, 4, 3],
          score: bitmap[0] / 255,
        },
      ],
    }));
  const release = vi
    .spyOn(nativeLayoutProcess, "dispose")
    .mockResolvedValue(true);
  const detect = (ink: number, fallback = false) =>
    detectKoharuPageLayout({
      imagePath: "original.png",
      originalCrop: {
        getSize: () => ({ width: 4, height: 3 }),
        toBitmap: () => Buffer.alloc(4 * 3 * 4, ink),
      } as Electron.NativeImage,
      modelPath,
      providerPreference: fallback ? ["dml", "cpu"] : ["cpu"],
      signal: controller.signal,
    });
  return { controller, create, detect, infer, release };
}

describe("physical layout worker lifetime in page workflows", () => {
  it("retains layouts across model releases and drops them when the editor closes", async () => {
    const { detect, infer } = await fixture();
    const initial = await detect(51);
    await disposeTranslationRuntimeResources("mcp-ocr-finished");
    expect(await detect(51)).toEqual(initial);
    expect(infer).toHaveBeenCalledOnce();
    await disposeTranslationRuntimeResources("main-window-closed");
    expect(await detect(51)).toEqual(initial);
    expect(infer).toHaveBeenCalledTimes(2);
  });

  it("keeps consecutive detection chapters warm and frees the final worker exactly once", async () => {
    const { create, detect, infer, release } = await fixture();
    const workflow = create();
    for (const ink of [51, 102]) {
      const page = await workflow.group("detect", () => detect(ink));
      expect(page.detections[0].score).toBe(ink / 255);
      await workflow.finishStage();
      expect(release).not.toHaveBeenCalled();
    }
    expect(infer).toHaveBeenCalledTimes(2);
    await Promise.all([workflow.dispose(), workflow.dispose()]);
    expect(release).toHaveBeenCalledTimes(1);
    await expect(workflow.group("layout", () => detect(153))).rejects.toThrow(
      "종료",
    );
    expect(infer).toHaveBeenCalledTimes(2);
  });

  it("releases before local erasure with skipped OCR, keeping results and reacquiring for a changed layout page", async () => {
    const { create, detect, infer, release } = await fixture();
    const workflow = create();
    const result = await workflow.group("detect", () => detect(51));
    await workflow.group("erase", async () => {
      expect(release).toHaveBeenCalledTimes(1);
    });
    expect(await workflow.group("layout", () => detect(51))).toEqual(result);
    expect(infer).toHaveBeenCalledTimes(1);
    await workflow.group("layout", () => detect(102));
    await workflow.dispose();
    expect(infer).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(2);
  });

  it("only the last physical borrower releases across jobs, even with a later cache-only job", async () => {
    const { create, detect, infer, release } = await fixture();
    const first = create(),
      second = create(),
      cached = create();
    await withLocalInferenceOwner("first", () =>
      first.group("detect", () => detect(51)),
    );
    await withLocalInferenceOwner("second", () =>
      second.group("layout", () => detect(102)),
    );
    await cached.group("layout", () => detect(51));
    await first.dispose();
    expect(release).not.toHaveBeenCalled();
    await second.dispose();
    expect(release).toHaveBeenCalledTimes(1);
    await cached.dispose();
    expect(infer).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("does not take another prepass's worker between its pages", async () => {
    const { create, detect, release } = await fixture();
    const workflow = create();
    await workflow.group("detect", () => detect(51));
    await detect(102);
    await workflow.group("detect", () => detect(153));
    await workflow.dispose();
    expect(release).not.toHaveBeenCalled();
  });

  it("waits for in-flight detection on cancellation and retains the original abort", async () => {
    const { controller, create, detect, infer, release } = await fixture();
    const running = gate(),
      finish = gate();
    const workflow = create();
    infer.mockImplementationOnce(async (_, signal) => {
      running.open();
      await finish.ready;
      signal?.throwIfAborted();
      throw new Error("missing cancellation");
    });
    const stopped = expect(
      workflow.group("layout", () => detect(51)),
    ).rejects.toMatchObject({ name: "AbortError" });
    await running.ready;
    controller.abort();
    const cleanup = workflow.dispose();
    expect(release).not.toHaveBeenCalled();
    finish.open();
    await Promise.all([cleanup, stopped]);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("does not start a new model on failed physical cleanup", async () => {
    const { create, detect, release } = await fixture();
    const workflow = create();
    await workflow.group("detect", () => detect(51));
    const failure = new Error("failed to stop process");
    release.mockRejectedValueOnce(failure);
    const erase = vi.fn(async () => undefined);
    await expect(workflow.group("erase", erase)).rejects.toMatchObject({
      errors: [failure],
    });
    expect(erase).not.toHaveBeenCalled();
    await workflow.dispose();
  });

  it("does not dispose a worker twice when the WASM layout prepass already closed it", async () => {
    const { create, detect, infer } = await fixture();
    vi.stubEnv("MANGA_TRANSLATOR_BUBBLE_LAYOUT_BACKEND", "wasm-worker");
    vi.spyOn(wasm, "runKoharuWasmInference").mockResolvedValue({
      imageWidth: 4,
      imageHeight: 3,
      executionProvider: "wasm",
      detections: [],
    });
    const stop = vi
      .spyOn(wasm, "disposeKoharuWasmInferenceWorker")
      .mockResolvedValue(true);
    const workflow = create();
    await workflow.group("layout", async () => {
      expect((await detect(51)).executionProvider).toBe("wasm");
      await disposeCachedKoharuLayoutSessions();
    });
    await workflow.dispose();
    expect(infer).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("does not start a process when loading a page outlives the cancelled job", async () => {
    const { create, detect, infer, release } = await fixture();
    const workflow = create();
    const decoded = gate();
    const pending = workflow.group("detect", async () => {
      await decoded.ready;
      return detect(51);
    });
    await workflow.dispose();
    decoded.open();
    await expect(pending).rejects.toThrow("종료");
    expect(infer).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it("waits for outstanding release even on a nested same-owner inference", async () => {
    const { create, detect, infer, release } = await fixture();
    const workflow = create();
    const stopping = gate(),
      stopped = gate();
    release.mockImplementationOnce(async () => {
      stopping.open();
      await stopped.ready;
      return true;
    });
    await withLocalInferenceOwner("native-job", async () => {
      await workflow.group("layout", () => detect(51));
      const closing = workflow.dispose();
      await stopping.ready;
      // An explicit provider list bypasses even the async cache lookup.
      const separate = detect(102, true);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(infer).toHaveBeenCalledTimes(1);
      stopped.open();
      await closing;
      expect((await separate).detections[0].score).toBe(0.4);
      expect(infer).toHaveBeenCalledTimes(2);
    });
  });
});
