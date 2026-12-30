import { pageWorkflowIpcContracts } from "../../shared/ipcPageWorkflowContracts";
import {
  preflightPageWorkflow,
  assertPageWorkflowResumeSelection,
} from "../../shared/pageWorkflowPolicy";
import {
  freezeWorkflowRules,
  workflowRuleEffects,
} from "../../shared/pageWorkflowRules";
import { openChapter } from "../library";
import { trustedHandleJobStart } from "./jobControlIpc";
import { ConditionalBatchSchemeStore } from "../conditionalBatchSchemeStore";
import { readPageWorkflowRun } from "../pageWorkflowRunStore";
import { readPageWorkflowTimings } from "../pageWorkflow/pageWorkflowTimingStore";
import { trustedHandleContract } from "./trustedIpc";
import type { IpcContext } from "./context";

export function registerPageWorkflowIpc(context: IpcContext): void {
  trustedHandleContract(
    context,
    pageWorkflowIpcContracts.getPageWorkflowTimings,
    async (_event, chapterId) =>
      readPageWorkflowTimings(context.appPaths.dataRoot, chapterId),
  );
  trustedHandleContract(
    context,
    pageWorkflowIpcContracts.preflightPageWorkflow,
    async (_event, request) => {
      const previous = request.resumeRunId
        ? await readPageWorkflowRun(
            context.appPaths.dataRoot,
            request.resumeRunId,
          )
        : null;
      if (previous)
        assertPageWorkflowResumeSelection(
          request.selection,
          previous.request.selection,
        );
      const resolved = previous?.request ?? request;
      const chapters = await Promise.all(
        resolved.selection.map((s) => openChapter(s.chapterId)),
      );
      const result = preflightPageWorkflow(resolved, chapters);
      try {
        const rules =
          previous?.rules ??
          freezeWorkflowRules(
            resolved.plan,
            await new ConditionalBatchSchemeStore(
              context.appPaths.dataRoot,
            ).list(),
          );
        result.ruleEffects = workflowRuleEffects(rules);
      } catch (error) {
        result.issues.push({
          chapterId: "",
          message: error instanceof Error ? error.message : String(error),
        });
      }
      return result;
    },
  );
  trustedHandleJobStart(
    context,
    pageWorkflowIpcContracts.startPageWorkflow,
    () => import("../jobs/pageWorkflowJob.js"),
    (jobs, settings, request) =>
      jobs.startPageWorkflowJob(context, request, settings),
  );
  trustedHandleContract(
    context,
    pageWorkflowIpcContracts.getPageWorkflowRun,
    async (_event, runId) => ({
      ...(await readPageWorkflowRun(context.appPaths.dataRoot, runId)).request,
      resumeRunId: runId,
    }),
  );
}
