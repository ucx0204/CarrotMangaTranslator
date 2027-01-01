import type { QwenControlFrame } from "./qwenControlFrame";
import type { WorkerPlanes } from "../runtimeSupport/workerPixelStream";
import {
  JsonLinesWorkerClient,
  type JsonLinesWorkerResponse,
} from "../runtimeSupport/jsonLinesWorkerClient";
import {
  QwenGpuBudget,
  qwenWorkerEnvironment,
  type QwenGpuStatus,
} from "./qwenGpuBudget";

type Fields = Record<string, string | boolean | number>;
export type InpaintFrame = {
  generation: Fields & { width: number; height: number };
  context: Partial<Fields>;
  transport: "rgb24";
  references: readonly Buffer[];
  lora?: { path: string; multiplier: number; is_high_noise: boolean };
};
type Request =
  | { config: string }
  | { frame: InpaintFrame }
  | { control: QwenControlFrame["header"] };
type Reply = JsonLinesWorkerResponse;
type Result = { status: QwenGpuStatus; pixels?: Buffer };

type Budget = Pick<QwenGpuBudget, "wait" | "monitor">;
export type QwenSessionLaunch = {
  executable: string;
  env: NodeJS.ProcessEnv;
  gpuUuid?: string;
  platformGpu?: Budget;
  status?: (status: QwenGpuStatus) => void;
  nativeScript?: string;
  frameTransfers?: boolean;
  workerName?: string;
};
const memoryFailure =
  /cannot make enough memory available|out of memory|insufficient memory/i;

/** One guarded process per erasure lease. The watcher also covers the gaps
 * between crops, when a private inference job can claim the GPU. */
export class QwenControlSession {
  private active?: ReturnType<QwenControlSession["start"]>;

  private readonly budget: Budget;
  constructor(private readonly launch: QwenSessionLaunch) {
    const budget =
      launch.platformGpu ??
      (launch.gpuUuid &&
        new QwenGpuBudget(launch.gpuUuid, launch.env.CARROT_QWEN_KOFFI));
    if (!budget) throw new Error("Qwen에 사용할 GPU를 찾을 수 없습니다.");
    this.budget = budget;
  }

  private start(args: string[]) {
    const workerName = this.launch.workerName ?? "Qwen Image 2.1";
    const env = qwenWorkerEnvironment(this.launch.env, this.launch.gpuUuid);
    const client = new JsonLinesWorkerClient<Request, Reply>({
      nodeIpc: this.launch.frameTransfers,
      executable: this.launch.executable,
      args: this.launch.nativeScript
        ? [this.launch.nativeScript]
        : [...args, "--session"],
      env,
      workerName,
      // PyTorch and the native backend can take several seconds to destroy
      // their resident contexts after the last crop. Avoid launching taskkill
      // under memory pressure if the worker owns no child processes. The
      // client still waits for the OS exit receipt before releasing the GPU.
      shutdownTimeoutMs: 10_000,
      windowsSingleProcess:
        Boolean(this.launch.nativeScript) || env.CARROT_QWEN_NVML === "1",
      buildExitError: (code, stderr) =>
        new Error(`${workerName} (${code}): ${stderr}`),
      buildNotRunningError: (stderr) => new Error(`${workerName}: ${stderr}`),
      sanitizeStderr: (text) => text,
      onStderr: () => {},
      onTerminationError: (error) => console.error(error),
    });
    // Preemption, a failed request and the lease owner may all request the
    // same shutdown. A failed termination must keep blocking the next load.
    let stopping: Promise<void> | undefined;
    const stopClient = () => (stopping ??= client.dispose());
    const watch = client.pid
      ? this.budget.monitor(client.pid, client.exited, () => {
          void stopClient().catch((error: unknown) => console.error(error));
        })
      : Promise.resolve("ready" as const);
    // A failed probe releases the device just as preemption does. A new
    // process must pass the launch budget before resuming at the same size.
    const guarded = watch.catch(async (error: unknown) => {
      console.warn("Qwen GPU monitor", error);
      await stopClient();
      return "telemetry" as const;
    });
    void guarded.catch((error: unknown) =>
      console.error("Qwen shutdown", error),
    );
    return {
      client,
      isHealthy: () => !stopping && client.isHealthy(),
      stopClient,
      watch: guarded,
    };
  }

  async run(args: string[], signal: AbortSignal): Promise<QwenGpuStatus> {
    const result = await this.execute(
      args.slice(0, -1),
      { config: args[args.length - 1] },
      signal,
    );
    return result.status;
  }

  async runFrame(frame: InpaintFrame, signal: AbortSignal) {
    if (!this.launch.frameTransfers || !this.launch.nativeScript)
      throw new Error("이미지 실행기가 준비되지 않았습니다.");
    return this.execute([], { frame }, signal);
  }

  async runControl(
    { args, header, planes }: QwenControlFrame,
    signal: AbortSignal,
  ) {
    if (this.launch.nativeScript)
      throw new Error("이미지 실행기가 준비되지 않았습니다.");
    return this.execute(args, { control: header }, signal, planes);
  }

  private async execute(
    args: string[],
    request: Request,
    signal: AbortSignal,
    planes?: WorkerPlanes,
  ): Promise<Result> {
    if (!this.active?.isHealthy()) {
      await this.dispose();
      await this.budget.wait(signal, this.launch.status);
      signal.throwIfAborted();
      this.active = this.start(args);
    }
    const active = this.active;
    try {
      const { response } = planes
        ? active.client.startRequest(request, signal, planes)
        : active.client.startRequest(request, signal);
      const result = await response;
      if (!result.ok)
        throw new Error(
          result.error ||
            `${this.launch.workerName ?? "Qwen Image 2.1"} 추론 실패`,
        );
      return { status: "ready", pixels: result.pixels };
    } catch (error) {
      const status = await this.close(active);
      signal.throwIfAborted();
      if (status !== "ready") return { status };
      if (memoryFailure.test(String(error))) return { status: "memory" };
      throw error;
    }
  }

  private async close(active: NonNullable<QwenControlSession["active"]>) {
    await active.stopClient();
    const status = await active.watch;
    if (this.active === active) this.active = undefined;
    return status;
  }

  async dispose() {
    if (this.active) await this.close(this.active);
  }
}
