import { expect, it, vi } from "vitest";
import { QwenControlSession } from "../src/main/inpainting/qwenControlSession";
import type { QwenGpuStatus } from "../src/main/inpainting/qwenGpuBudget";
import { waitForQwenGpu } from "../src/main/inpainting/qwenGpuBudget";
import { JsonLinesWorkerClient } from "../src/main/runtimeSupport/jsonLinesWorkerClient";

const worker = `
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
  const job = JSON.parse(line);
  if (job.type === "shutdown") return process.exit(0);
  if (job.config === "pending") return;
  if (job.config === "error") return console.log(JSON.stringify({id:job.id, ok:false}));
  if (job.config === "exit") return process.stderr.write("worker stopped", () => process.exit(7));
  const ok = job.config !== "oom";
  console.log(JSON.stringify({id:job.id, ok, error:ok ? undefined : "out of memory"}));
});
`;

it("refuses to launch a model without a GPU budget", () => {
  expect(
    () => new QwenControlSession({ executable: process.execPath, env: {} }),
  ).toThrow(/GPU/);
});

it.each([undefined, "Ideogram 4.6"])(
  "releases failed %s workers and checks the GPU again before a retry",
  async (workerName) => {
    const wait = vi.fn(async () => {});
    const monitor = vi.fn(async (_pid: number, closed: Promise<unknown>) => {
      await closed;
      return "ready" as const;
    });
    const session = new QwenControlSession({
      executable: process.execPath,
      env: process.env,
      workerName,
      platformGpu: { wait, monitor },
    });
    const name = workerName ?? "Qwen Image 2.1";
    const signal = new AbortController().signal;
    const run = (config: string) =>
      session.run(["-e", worker, "--", config], signal);
    try {
      await expect(run("error")).rejects.toThrow(name + " 추론 실패");
      await expect(run("exit")).rejects.toThrow(name + " (7)");
      await expect(run("retry")).resolves.toBe("ready");
      expect(wait).toHaveBeenCalledTimes(3);
      expect(monitor).toHaveBeenCalledTimes(3);
    } finally {
      await session.dispose();
    }
  },
);

it("rechecks a lost memory reading with no active model before resuming", async () => {
  const probe = vi
    .fn<() => Promise<QwenGpuStatus>>()
    .mockRejectedValueOnce(new Error("driver busy"))
    .mockResolvedValue("ready");
  const progress = vi.fn();
  await waitForQwenGpu(probe, new AbortController().signal, progress);
  expect(progress.mock.calls.flat()).toEqual(["telemetry", "ready"]);
  const wait = vi.fn(async () => {});
  const monitor = vi
    .fn<
      (
        pid: number,
        closed: Promise<unknown>,
        stop: () => void,
      ) => Promise<QwenGpuStatus>
    >()
    .mockRejectedValueOnce(new Error("memory counter unavailable"))
    .mockImplementation(async (_pid, closed) => {
      await closed;
      return "ready";
    });
  const session = new QwenControlSession({
    executable: process.execPath,
    env: process.env,
    platformGpu: { wait, monitor },
  });
  const signal = new AbortController().signal;
  try {
    expect(await session.run(["-e", worker, "--", "pending"], signal)).toBe(
      "telemetry",
    );
    expect(await session.run(["-e", worker, "--", "retry"], signal)).toBe(
      "ready",
    );
    expect(wait).toHaveBeenCalledTimes(2);
  } finally {
    await session.dispose();
  }
});

it("yields a resident GPU between crops and reacquires after OOM and cancellation", async () => {
  let yieldGpu: (() => void) | undefined;
  const pids: number[] = [];
  const wait = vi.fn(async () => {});
  const monitor = (pid: number, closed: Promise<unknown>, stop: () => void) => {
    pids.push(pid);
    return new Promise<QwenGpuStatus>((resolve) => {
      closed.then(() => resolve("ready"));
      yieldGpu = () => {
        resolve("inference");
        stop();
      };
    });
  };
  const session = new QwenControlSession({
    executable: process.execPath,
    env: process.env,
    platformGpu: { wait, monitor },
  });
  const run = (config: string, signal = new AbortController().signal) =>
    session.run(["-e", worker, "--", config], signal);
  try {
    await run("first");
    await run("second");
    expect(pids).toHaveLength(1);
    yieldGpu?.();
    await run("after-private-inference");
    expect(pids).toHaveLength(2);
    expect(await run("oom")).toBe("memory");
    const abort = new AbortController();
    const pending = run("pending", abort.signal);
    await vi.waitFor(() => expect(pids).toHaveLength(3));
    abort.abort();
    await expect(pending).rejects.toThrow();
    expect(await run("after-cancel")).toBe("ready");
    expect(wait).toHaveBeenCalledTimes(4);
  } finally {
    await session.dispose();
  }
  for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
});

it("holds both release callers and a new request until the old GPU watcher finishes", async () => {
  let finishWatch!: () => void;
  let exited!: () => void;
  const watching = new Promise<void>((resolve) => {
    finishWatch = resolve;
  });
  const stopped = new Promise<void>((resolve) => {
    exited = resolve;
  });
  const wait = vi.fn(async () => {});
  const monitor = vi.fn(async (_pid: number, closed: Promise<unknown>) => {
    await closed;
    exited();
    await watching;
    return "ready" as const;
  });
  const session = new QwenControlSession({
    executable: process.execPath,
    env: process.env,
    platformGpu: { wait, monitor },
  });
  const signal = new AbortController().signal;
  const run = () => session.run(["-e", worker, "--", "ok"], signal);
  try {
    await run();
    const released = vi.fn();
    const a = session.dispose().then(released);
    const b = session.dispose().then(released);
    const next = run();
    await stopped;
    expect(released).not.toHaveBeenCalled();
    expect(wait).toHaveBeenCalledOnce();
    expect(monitor).toHaveBeenCalledOnce();
    finishWatch();
    await Promise.all([a, b]);
    expect(released).toHaveBeenCalledTimes(2);
    await expect(next).resolves.toBe("ready");
    expect(wait).toHaveBeenCalledTimes(2);
  } finally {
    finishWatch();
    await session.dispose();
  }
});

it.each(["request", "owner", "preemption", "telemetry"] as const)(
  "keeps a failed %s shutdown visible and refuses to start a replacement worker",
  async (source) => {
    const failure = new Error("worker shutdown not confirmed");
    const dispose = JsonLinesWorkerClient.prototype.dispose;
    // Reap the local echo process even when simulating a failed termination receipt.
    const stopClient = vi
      .spyOn(JsonLinesWorkerClient.prototype, "dispose")
      .mockImplementationOnce(async function (
        this: JsonLinesWorkerClient<object>,
      ) {
        await dispose.call(this);
        throw failure;
      });
    const reported = vi.spyOn(console, "error").mockImplementation(() => {});
    let preempt!: () => void;
    const wait = vi.fn(async () => {});
    const monitor = vi.fn(
      async (_pid: number, closed: Promise<unknown>, stop: () => void) => {
        preempt = stop;
        await closed;
        if (source === "telemetry") throw new Error("monitor failed");
        return "ready" as const;
      },
    );
    const session = new QwenControlSession({
      executable: process.execPath,
      env: process.env,
      platformGpu: { wait, monitor },
    });
    const signal = new AbortController().signal;
    const run = (config: string) =>
      session.run(["-e", worker, "--", config], signal);
    try {
      await run("ok");
      if (source === "request") await expect(run("oom")).rejects.toBe(failure);
      if (source === "preemption") preempt();
      const waiting = await Promise.allSettled([
        session.dispose(),
        session.dispose(),
        run("retry"),
      ]);
      expect(waiting).toEqual(
        Array(3).fill({ status: "rejected", reason: failure }),
      );
      await expect(session.dispose()).rejects.toBe(failure);
      await expect(run("later")).rejects.toBe(failure);
      expect(stopClient).toHaveBeenCalledOnce();
      expect(wait).toHaveBeenCalledOnce();
      expect(monitor).toHaveBeenCalledOnce();
      if (source === "preemption")
        expect(reported).toHaveBeenCalledWith(failure);
      if (source === "telemetry")
        expect(reported).toHaveBeenCalledWith("Qwen shutdown", failure);
    } finally {
      try {
        await expect(session.dispose()).rejects.toBe(failure);
      } finally {
        stopClient.mockRestore();
        reported.mockRestore();
      }
    }
  },
);
