import type { IdeogramLetteringProgress } from "../../shared/ideogramContracts";
import type { IdeogramLetteringRequest } from "../../shared/ideogramLettering";
import {
  ideogramVariant,
  resolveIdeogramLetteringSettings,
  type IdeogramVariant,
} from "../../shared/ideogramModels";
import { isIdeogramCudaBackend } from "../../shared/inpaintingSettingsTypes";
import type { MangaPage } from "../../shared/libraryTypes";
import type { AppSettings } from "../../shared/settingsTypes";
import type { AppPaths } from "../appPaths";
import { backgroundSoundInk } from "../inpainting/backgroundSoundInk";
import { prepareIdeogramAssets } from "../inpainting/ideogramAssets";
import { resolveIdeogramBackend } from "../inpainting/ideogramBackend";
import { acquireIdeogramEngine } from "../inpainting/ideogramEngine";
import type { InpaintingRuntimeProgress } from "../inpainting/inpaintingEngine";
import {
  disposeCachedInpaintingEngines,
  ideogramWaitProgress,
  type GpuWaitReporter,
} from "../inpainting/inpaintingEnginePool";
import type {
  prepareIdeogramLetteringPreview,
  IdeogramLetteringOptions,
} from "../pipeline/ideogramLettering";
import { LetteringGuideSession } from "../pipeline/ideogramLetteringTemplate";
import { runLocalInference } from "../runtimeSupport/localInferenceSection";

type Job = Pick<IdeogramLetteringOptions, "reviewedReading" | "onCandidate"> & {
  appPaths: AppPaths;
  readSettings: () => Promise<
    Pick<AppSettings, "inpainting" | "hardware" | "ideogramLettering">
  >;
  page: MangaPage;
  request: IdeogramLetteringRequest;
  signal: AbortSignal;
  onGpuWait?: GpuWaitReporter;
  progress: (value: Omit<IdeogramLetteringProgress, "requestId">) => void;
};

const native = {
  async prepare(...args: Parameters<typeof prepareIdeogramLetteringPreview>) {
    const { prepareIdeogramLetteringPreview } =
      await import("../pipeline/ideogramLettering.js");
    return prepareIdeogramLetteringPreview(...args);
  },
  backend: resolveIdeogramBackend,
  releaseIdle: disposeCachedInpaintingEngines,
  acquire: acquireIdeogramEngine,
};

function assetProgress({
  progressBytes,
  progressTotalBytes,
  progressPercent,
}: InpaintingRuntimeProgress): Omit<IdeogramLetteringProgress, "requestId"> {
  return {
    phase:
      progressBytes !== undefined || progressPercent !== undefined
        ? "downloading"
        : "preparing",
    progressPercent,
    progressBytes,
    progressTotalBytes,
  };
}

async function letteringDevice(
  { signal, request, readSettings }: Job,
  variant: IdeogramVariant,
  runtime: typeof native,
) {
  const { hardware, inpainting, ideogramLettering } = await readSettings();
  signal.throwIfAborted();
  const unavailable = "이 기기에서는 Q4(8GB)를 사용할 수 없습니다.";
  const selected = inpainting?.fluxBackend;
  if (request.q4LowMemory && !isIdeogramCudaBackend(selected))
    throw new Error(unavailable);
  const computeGpuIndex = hardware?.computeGpuIndex;
  const backend = await runtime.backend(
    selected,
    computeGpuIndex,
    signal,
    variant,
  );
  signal.throwIfAborted();
  if (request.q4LowMemory && backend !== "cuda") throw new Error(unavailable);
  return {
    backend,
    computeGpuIndex,
    ideogramQ4LowMemory:
      variant === "q4" && backend === "cuda"
        ? (request.q4LowMemory ??
          resolveIdeogramLetteringSettings(ideogramLettering).q4LowMemory)
        : undefined,
  };
}

type RenderPage = (job: Job) => ReturnType<typeof native.prepare>;
type Report = (event: InpaintingRuntimeProgress) => void;

async function loadLetteringEngine(
  job: Job,
  variant: IdeogramVariant,
  runtime: typeof native,
  onProgress: Report,
) {
  const { signal, appPaths } = job;
  job.progress({ phase: "preparing" });
  const device = await letteringDevice(job, variant, runtime);
  signal.throwIfAborted();
  await runtime.releaseIdle("ideogram-lettering");
  signal.throwIfAborted();
  return runtime.acquire({
    appPaths,
    variant,
    ...device,
    signal,
    prepare: prepareIdeogramAssets,
    onProgress,
  });
}

/** One serial workload owns the native worker. Keep page rasters
 * and progress callbacks local to the current page, even if the worker waits
 * for the GPU again after a preemption. */
class LetteringSession {
  private closed = false;
  private pending?: ReturnType<RenderPage>;
  private loaded?: ReturnType<typeof loadLetteringEngine>;
  private lease?: Awaited<ReturnType<typeof loadLetteringEngine>>;
  private selection?: Pick<
    IdeogramLetteringRequest,
    "variant" | "q4LowMemory"
  > & { dataRoot: string };
  private report?: Report;
  private readonly onProgress: Report = (event) => this.report?.(event);

  constructor(
    private readonly signal: AbortSignal,
    private readonly runtime: typeof native,
    readonly guides?: LetteringGuideSession,
  ) {}

  async render(job: Job) {
    this.signal.throwIfAborted();
    if (this.closed || this.pending || job.signal !== this.signal)
      throw new Error("글자 생성 작업 상태를 확인해 주세요.");
    const { variant, q4LowMemory } = job.request;
    const { dataRoot } = job.appPaths;
    this.selection ??= { variant, q4LowMemory, dataRoot };
    if (
      variant === "guide" ||
      this.selection.variant !== variant ||
      this.selection.q4LowMemory !== q4LowMemory ||
      this.selection.dataRoot !== dataRoot
    )
      throw new Error("요청한 글자 생성 모델과 작업이 일치하지 않습니다.");
    // A renderer may borrow the worker immediately. Register this page first.
    this.pending = Promise.resolve().then(() =>
      preparePage(job, this.runtime, this),
    );
    try {
      return await this.pending;
    } catch (error) {
      this.guides?.close();
      throw error;
    } finally {
      this.report = undefined;
      this.pending = undefined;
    }
  }

  async borrow(job: Job, variant: IdeogramVariant, report: Report) {
    if (this.closed || !this.pending)
      throw new Error("글자 생성 작업이 끝났습니다.");
    this.report = report;
    this.loaded ??= loadLetteringEngine(
      job,
      variant,
      this.runtime,
      this.onProgress,
    );
    this.lease = await this.loaded;
    return {
      engine: this.lease.engine,
      release: async () => {
        this.report = undefined;
      },
    };
  }

  async dispose() {
    this.closed = true;
    try {
      try {
        await this.pending;
      } finally {
        this.guides?.close();
      }
    } finally {
      // A rejected load already reached the page and never acquired a lease.
      await this.lease?.release();
    }
  }
}

/** Keep exclusive inference ownership until the worker has fully shut down. */
export function withIdeogramLetteringSession<T>(
  signal: AbortSignal,
  run: (render: RenderPage) => Promise<T>,
  runtime = native,
  scope: "preview" | "sfx" = "preview",
): Promise<T> {
  return runLocalInference(async () => {
    signal.throwIfAborted();
    const session = new LetteringSession(
      signal,
      runtime,
      scope === "sfx" ? new LetteringGuideSession() : undefined,
    );
    let result: T;
    try {
      result = await run((job) => session.render(job));
    } finally {
      await session.dispose();
    }
    signal.throwIfAborted();
    return result;
  }, signal);
}

export async function runIdeogramLetteringPreview(job: Job, runtime = native) {
  if (job.request.variant === "guide") return preparePage(job, runtime);
  return withIdeogramLetteringSession(
    job.signal,
    (render) => render(job),
    runtime,
  );
}

async function preparePage(
  job: Job,
  runtime: typeof native,
  session?: LetteringSession,
) {
  const { request, signal, appPaths, progress, page } = job;
  signal.throwIfAborted();
  if (
    request.q4LowMemory !== undefined &&
    request.variant !== "ideogram-4.6-q4"
  )
    throw new Error("글자 생성 버전을 다시 선택해 주세요.");
  let completed = 0;
  let total = 0;
  const render = () => progress({ phase: "rendering", completed, total });
  return runtime.prepare(page, request, signal, {
    dataRoot: appPaths.dataRoot,
    detectBackgroundSound: backgroundSoundInk,
    guideSession: session?.guides,
    reviewedReading: job.reviewedReading,
    onCandidate: job.onCandidate,
    onProgress(current, count) {
      completed = current;
      total = count;
      render();
    },
    async acquire(variant, active) {
      active.throwIfAborted();
      if (!session || request.variant === "guide")
        throw new Error("가이드는 생성 모델을 사용하지 않습니다.");
      if (active !== signal || variant !== ideogramVariant(request.variant))
        throw new Error("요청한 글자 생성 모델과 작업이 일치하지 않습니다.");
      const gpuWait = ideogramWaitProgress(
        request.variant,
        active,
        job.onGpuWait,
      );
      const pageLease = await session.borrow(job, variant, (event) => {
        if (active.aborted) return;
        gpuWait?.(event);
        if (event.progressMode !== "log-only")
          return progress(assetProgress(event));
        if (event.gpuStatus === "ready") return render();
        if (event.gpuStatus)
          progress({
            phase: "waiting",
            gpuWaitReason: event.gpuStatus,
            completed,
            total,
          });
      });
      active.throwIfAborted();
      render();
      return pageLease;
    },
  });
}
