import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { QwenControlSession } from "../src/main/inpainting/qwenControlSession";
import type { QwenGpuStatus } from "../src/main/inpainting/qwenGpuBudget";
import { waitForQwenGpu } from "../src/main/inpainting/qwenGpuBudget";
import { JsonLinesWorkerClient } from "../src/main/runtimeSupport/jsonLinesWorkerClient";
import * as termination from "../src/main/runtimeSupport/processTreeTermination";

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

it("preempts a single-process image worker without taskkill and can resume (#231)", async () => {
  const directory = await mkdtemp(join(tmpdir(), "qwen-preempt-"));
  const script = join(directory, "worker.cjs");
  await writeFile(script, worker);
  const terminate = vi.spyOn(termination, "forceTerminateChildProcessTree");
  const pids: number[] = [];
  let preempt!: () => void;
  const session = new QwenControlSession({
    executable: process.execPath,
    env: process.env,
    nativeScript: script,
    platformGpu: {
      wait: async () => {},
      monitor(pid, closed, stop) {
        pids.push(pid);
        return new Promise((resolve) => {
          closed.then(() => resolve("ready"));
          preempt = () => {
            resolve("memory");
            stop();
          };
        });
      },
    },
  });
  const signal = new AbortController().signal;
  try {
    const result = session.run(["pending"], signal);
    await vi.waitFor(() => expect(pids).toHaveLength(1));
    preempt();
    await expect(result).resolves.toBe("memory");
    expect(terminate).toHaveBeenCalledWith(
      expect.objectContaining({ pid: pids[0] }),
      expect.objectContaining({ windowsSingleProcess: true }),
    );
    expect(() => process.kill(pids[0], 0)).toThrow();
    await expect(session.run(["next"], signal)).resolves.toBe("ready");
    expect(pids).toHaveLength(2);
  } finally {
    terminate.mockRestore();
    await session.dispose();
    await rm(directory, { recursive: true, force: true });
  }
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

const ipcEcho = `process.on("message", request=>{
  if(request.type==="shutdown")return process.disconnect();
  const {id,frame,config}=request;
  if(config==="disconnect")return process.disconnect();
  if(config==="broken")return process.send({id,ok:"true"});
  if(config==="pending")return;
  console.log(JSON.stringify({id,ok:false,error:"stdout is diagnostic only"}));
  process.send({id,ok:true,pixels:frame?.references[0]});
});`;

it("keeps binary frame replies off stdout and closes an invalid IPC channel before retry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qwen-frame-"));
  const nativeScript = join(dir, "echo.cjs");
  const wait = vi.fn(async () => {});
  const platformGpu = {
    wait,
    monitor: async (_pid: number, closed: Promise<unknown>) => {
      await closed;
      return "ready" as const;
    },
  };
  const options = {
    executable: process.execPath,
    env: process.env,
    nativeScript,
    platformGpu,
  };
  const session = new QwenControlSession({ ...options, frameTransfers: true });
  const pixels = Buffer.alloc(3 * 640 * 640, 129);
  const frame = {
    context: {},
    transport: "rgb24" as const,
    generation: { width: 640, height: 640 },
    references: [pixels],
  };
  const signal = new AbortController().signal;
  const echo = async () => {
    const reply = await session.runFrame(frame, signal);
    expect(reply.status).toBe("ready");
    expect(Buffer.isBuffer(reply.pixels) && reply.pixels.equals(pixels)).toBe(
      true,
    );
  };
  try {
    await writeFile(nativeScript, ipcEcho);
    await expect(
      new QwenControlSession(options).runFrame(frame, signal),
    ).rejects.toThrow(/준비/);
    await echo();
    expect(await session.run(["png"], signal)).toBe("ready");
    expect(wait).toHaveBeenCalledOnce();
    await expect(session.run(["disconnect"], signal)).rejects.toThrow();
    await echo();
    await expect(session.run(["broken"], signal)).rejects.toThrow(/형식/);
    await echo();
    const controller = new AbortController();
    const pending = session.run(["pending"], controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await echo();
    expect(wait).toHaveBeenCalledTimes(4);
  } finally {
    await session.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

// Consume a complete body before looking for the next header. A line break
// or a JSON fragment inside a binary plane must stay part of that plane.
const pipedEcho = `
let buffer=Buffer.alloc(0);
process.stdin.on("data",chunk=>{
 buffer=Buffer.concat([buffer,chunk]);
 for(;;){
   const end=buffer.indexOf(10);
   if(end<0)return;
   const {id,config,type,control}=JSON.parse(buffer.subarray(0,end));
   if(type==="shutdown")return process.exit(0);
   const n=control?control.width*control.height:0;
   const stop=end+1+n*5;
   if(stop>buffer.length)return;
   const pixels=buffer.subarray(end+1,end+1+n*3);
   buffer=buffer.subarray(stop);
   const line=JSON.stringify({id,ok:!!(control||config),rgbBytes:n?n*3:undefined})+"\\r\\n";
   process.stdout.write(Buffer.concat([Buffer.from(line),pixels.subarray(0,17)]));
   if(n)process.stdout.write(pixels.subarray(17));
 }
});
`;

it("keeps a warm Qwen worker across interleaved PNG and split RGB replies", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qwen-pipes-"));
  const script = join(dir, "planes.cjs");
  const wait = vi.fn(async () => {});
  const launch = {
    executable: process.execPath,
    env: process.env,
    platformGpu: {
      wait,
      monitor: async (_pid: number, exit: Promise<unknown>) => {
        await exit;
        return "ready" as const;
      },
    },
  };
  const session = new QwenControlSession(launch);
  const signal = new AbortController().signal,
    size = { width: 640, height: 640 },
    n = size.width * size.height;
  const control = {
    args: [script],
    header: { ...size, source: 3, prior: 1, settings: {} },
    planes: {
      input: [
        Buffer.alloc(n * 3, Buffer.from([10, 0, 255, 123, 13, 10, 241])),
        Buffer.alloc(n, 255),
        Buffer.alloc(n),
      ],
      outputBytes: n * 3,
    },
  };
  try {
    await writeFile(script, pipedEcho);
    const first = await session.runControl(control, signal);
    expect(first.pixels?.equals(control.planes.input[0])).toBe(true);
    const second = session.run([script, "legacy.json"], signal);
    const third = session.runControl(control, signal);
    expect(await second).toBe("ready");
    expect((await third).pixels?.equals(control.planes.input[0])).toBe(true);
    expect(wait).toHaveBeenCalledOnce();
    await expect(
      new QwenControlSession({ ...launch, nativeScript: script }).runControl(
        control,
        signal,
      ),
    ).rejects.toThrow("준비");
  } finally {
    await session.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
