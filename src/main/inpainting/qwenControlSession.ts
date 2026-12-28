import { JsonLinesWorkerClient } from "../runtimeSupport/jsonLinesWorkerClient";
import {
  QwenGpuBudget,
  qwenWorkerEnvironment,
  type QwenGpuStatus,
} from "./qwenGpuBudget";

type Budget = Pick<QwenGpuBudget, "wait" | "monitor">;
export type QwenSessionLaunch = {
  executable: string;
  env: NodeJS.ProcessEnv;
  gpuUuid?: string;
  platformGpu?: Budget;
  status?: (status: QwenGpuStatus) => void;
  nativeScript?: string;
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
    const client = new JsonLinesWorkerClient<{ config: string }>({
      executable: this.launch.executable,
      args: this.launch.nativeScript
        ? [this.launch.nativeScript]
        : [...args.slice(0, -1), "--session"],
      env: qwenWorkerEnvironment(this.launch.env, this.launch.gpuUuid),
      workerName,
      // PyTorch and the native backend can take several seconds to destroy
      // their resident contexts after the last crop. An active abort still
      // follows the client's immediate process-tree termination path.
      shutdownTimeoutMs: 10_000,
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
    if (!this.active?.isHealthy()) {
      await this.dispose();
      await this.budget.wait(signal, this.launch.status);
      signal.throwIfAborted();
      this.active = this.start(args);
    }
    const active = this.active;
    try {
      const { response } = active.client.startRequest(
        { config: args[args.length - 1] },
        signal,
      );
      const result = await response;
      if (!result.ok)
        throw new Error(
          result.error ||
            `${this.launch.workerName ?? "Qwen Image 2.1"} 추론 실패`,
        );
      return "ready";
    } catch (error) {
      const status = await this.close(active);
      signal.throwIfAborted();
      if (status !== "ready") return status;
      if (memoryFailure.test(String(error))) return "memory";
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
