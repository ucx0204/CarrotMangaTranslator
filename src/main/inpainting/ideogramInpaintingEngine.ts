import { join } from "node:path";
import {
  ideogramVariant,
  type IdeogramModel,
} from "../../shared/ideogramModels";
import type { FluxBackend } from "../../shared/inpaintingSettingsTypes";
import type { AppPaths } from "../appPaths";
import type { IdeogramEdit } from "../application/ideogramEdit";
import { prepareOpaqueCropInputs } from "./fluxCropIO";
import { runFluxInpaint } from "./fluxEngineRunner";
import { prepareIdeogramAssets } from "./ideogramAssets";
import { resolveIdeogramBackend } from "./ideogramBackend";
import {
  acquireIdeogramEngine,
  type IdeogramEngineOptions,
} from "./ideogramEngine";
import { inpaintIdeogramCrop } from "./ideogramCrop";
import type {
  InpaintingEngine,
  InpaintingRuntimeProgress,
} from "./inpaintingEngine";

type Options = {
  appPaths: AppPaths;
  model: IdeogramModel;
  fluxBackend?: FluxBackend;
  ideogramQ4LowMemory?: boolean;
  computeGpuIndex?: number;
  signal?: AbortSignal;
  onProgress?: (event: InpaintingRuntimeProgress) => void;
};
const native: {
  acquire: typeof acquireIdeogramEngine;
  resolve: typeof resolveIdeogramBackend;
  transport?: IdeogramEdit["transport"];
} = {
  transport: "rgb24",
  acquire: acquireIdeogramEngine,
  resolve: resolveIdeogramBackend,
};

// The inpainting workload already owns the app-wide model lock. Pure source
// repairs must not start a native session or trigger a model installation.
function deferredEditor(
  options: IdeogramEngineOptions,
  { acquire, transport }: typeof native,
) {
  let launch: ReturnType<typeof acquire> | undefined;
  let ready: Awaited<ReturnType<typeof acquire>> | undefined;
  let closing: Promise<void> | undefined;
  function assertOpen(request?: AbortSignal) {
    request?.throwIfAborted();
    options.signal?.throwIfAborted();
    if (closing) throw new Error("종료한 Ideogram 작업입니다.");
  }
  async function edit(request: IdeogramEdit) {
    assertOpen(request.signal);
    if (!ready) {
      launch ??= acquire(options);
      ready = await launch;
      assertOpen(request.signal);
      options.onProgress?.({
        progressText: "Ideogram 4.6",
        progressMode: "log-only",
        assetsReady: true,
      });
    }
    return ready.engine.edit(request);
  }
  async function closeLease() {
    if (!launch) return;
    // edit() owns the acquisition error. Even if close races a cancelled
    // request, it must wait for and release any lease the launch produced.
    const [result] = await Promise.allSettled([launch]);
    if (result.status === "fulfilled") await result.value.release();
  }
  return {
    edit: Object.assign(edit, { transport }),
    dispose: () => (closing ??= closeLease()),
    assertOpen,
    get current() {
      return ready?.engine;
    },
  };
}

export async function acquireIdeogramInpaintingEngine(
  options: Options,
  dependencies = native,
) {
  const { appPaths, model, fluxBackend, computeGpuIndex, signal, onProgress } =
    options;
  const variant = ideogramVariant(model);
  signal?.throwIfAborted();
  const backend = await dependencies.resolve(
    fluxBackend,
    computeGpuIndex,
    signal,
    variant,
  );
  signal?.throwIfAborted();
  const runRootDir = join(appPaths.dataRoot, "tmp", "runtime", "ideogram");
  const session = deferredEditor(
    {
      appPaths,
      variant,
      backend,
      computeGpuIndex,
      signal,
      onProgress,
      ideogramQ4LowMemory: options.ideogramQ4LowMemory,
      prepare: prepareIdeogramAssets,
    },
    dependencies,
  );
  const { edit } = session;
  const worker = { inpaint: inpaintIdeogramCrop(edit) };
  const engine: InpaintingEngine = {
    model,
    backend: `${backend}-native`,
    runRootDir,
    get modelPath() {
      return session.current?.modelPath;
    },
    get runtimePath() {
      return session.current?.runtimePath ?? "";
    },
    async inpaint(bitmap, width, height, mask, windows, runOptions = {}) {
      const request = runOptions.signal;
      session.assertOpen(request);
      const abort =
        signal && request
          ? AbortSignal.any([signal, request])
          : (signal ?? request);
      await runFluxInpaint({
        bitmap,
        diagnosticModel: model,
        width,
        height,
        mask,
        windows,
        runRootDir,
        getWorker: () => worker,
        async prepareOpaqueCrop(crop, pixels) {
          const inputs = await prepareOpaqueCropInputs(crop, pixels);
          return inputs
            ? { inpaint: inpaintIdeogramCrop(edit, inputs) }
            : undefined;
        },
        cropStrategy: "worker-resize",
        isolateWindowMasks: true,
        modelMaskIsTypography: true,
        runOptions: {
          ...runOptions,
          signal: abort,
          maskPaddingPx: 0,
          steps: 12,
          maxPixels: Math.min(runOptions.maxPixels ?? 1024 ** 2, 1024 ** 2),
        },
      });
    },
    dispose: session.dispose,
  };
  return { engine, release: session.dispose };
}
