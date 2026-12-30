import type { JobEvent } from "../../shared/jobTypes";
import {
  jobControlIpcContracts,
  type IpcContract,
} from "../../shared/ipcContracts";
import { FinishPageTimingSessionRequestSchema } from "../../shared/ipcPageTimingSchemas";
import { parseIpcPayload } from "../../shared/ipcSchemas";
import { emitJobEvent } from "../jobs/jobEvents";
import type { IpcContext } from "./context";
import { tMain } from "./localization";
import {
  assertTrustedIpcSender,
  PRODUCTION_TRUSTED_IPC_RUNTIME,
  trustedHandleContract,
} from "./trustedIpc";
import { getAppSettings } from "../settingsStore";
import { pageTimingSessionManager } from "../jobs/pageTimingSessionManager";

/** Register and validate requests at startup, but defer the model pipelines
 * until a trusted request actually starts a job. Recheck the owner after
 * loading so a closed or replaced editor cannot start a delayed operation. */
export function trustedHandleJobStart<TRequest, TResult, TJobs>(
  context: IpcContext,
  contract: IpcContract<[TRequest], TResult>,
  load: () => Promise<TJobs>,
  start: (
    jobs: TJobs,
    settings: Awaited<ReturnType<typeof getAppSettings>>,
    request: TRequest,
  ) => Promise<TResult>,
): void {
  trustedHandleContract(context, contract, async (event, request) => {
    const [settings, jobs] = await Promise.all([
      getAppSettings(context.appPaths),
      load(),
    ]);
    assertTrustedIpcSender(event, context, PRODUCTION_TRUSTED_IPC_RUNTIME);
    return start(jobs, settings, request);
  });
}

type JobControlIpcContext = Pick<IpcContext, "getMainWindow" | "jobs">;

export function registerJobControlIpc(context: JobControlIpcContext): void {
  trustedHandleContract(
    context,
    jobControlIpcContracts.cancelJob,
    async (
      _event,
      request?: { reason?: "codex-disconnected"; jobId: string },
    ) => {
      const job = request
        ? context.jobs.get(request.jobId)
        : context.jobs.current;
      if (!job || !canCancelJob(job, request)) return { cancelled: false };

      const disconnected = request?.reason === "codex-disconnected";
      const last: Partial<JobEvent> = job.lastEvent ?? {};
      const payload = {
        id: job.id,
        kind: job.kind,
        status: disconnected ? "failed" : "cancelling",
        phase: disconnected ? "failed" : undefined,
        detail: disconnected
          ? "Codex 연결이 끊겼습니다. 연결 후 다시 실행해 주세요."
          : undefined,
        progressText: tMain(disconnected ? "jobs.failed" : "jobs.cancelling"),
        progressCurrent: last.progressCurrent,
        progressTotal: last.progressTotal,
        pageIndex: last.pageIndex,
        pageTotal: last.pageTotal,
        attempt: last.attempt,
        attemptTotal: last.attemptTotal,
      } satisfies JobEvent;
      emitJobEvent(context.jobs, context.getMainWindow(), payload);
      job.abortController.abort(
        disconnected
          ? Object.assign(
              new Error("Codex 연결이 끊겼습니다. 연결 후 다시 실행해 주세요."),
              { code: "CODEX_DISCONNECTED" },
            )
          : undefined,
      );
      await context.jobs.runCleanup(job, "cancel");
      return { cancelled: true };
    },
  );

  trustedHandleContract(
    context,
    jobControlIpcContracts.finishPageTimingSession,
    async (_event, rawRequest: unknown) =>
      pageTimingSessionManager.finish(
        parseIpcPayload(
          FinishPageTimingSessionRequestSchema,
          rawRequest,
          "페이지 소요 시간 정산",
        ),
      ),
  );
}

function canCancelJob(
  job: NonNullable<JobControlIpcContext["jobs"]["current"]>,
  request?: { jobId: string; reason?: "codex-disconnected" },
): boolean {
  if (
    ["completed", "failed", "cancelled"].includes(job.lastEvent?.status ?? "")
  )
    return false;
  if (
    request?.reason === "codex-disconnected" &&
    job.resources &&
    !job.resources.some((resource) => resource.kind === "codex-auth")
  )
    return false;
  return !request || job.id === request.jobId;
}
