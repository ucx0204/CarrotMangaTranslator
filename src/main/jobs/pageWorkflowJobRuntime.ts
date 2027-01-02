import { createDefaultWholePagePipelineDependencies } from "../pipeline/wholePagePipelinePorts";
import type { PageWorkflowRuntimeContext } from "../pageWorkflow/pageWorkflowRuntimeTypes";
import type { preparePageWorkflowRun } from "../pageWorkflowRunStore";
import type { JobLifetimeCleanupBoundary } from "./jobLifetimeCleanup";
import type { AppSettings } from "../../shared/settingsTypes";
import type { JobEvent } from "../../shared/jobTypes";
import type { TranslationJobContext } from "./translationJobTypes";
import type { AppPaths } from "../appPaths";
import { createPageWorkflowRuntime } from "../pageWorkflow/pageWorkflowRuntime";
import { runWorkflowSoundEffects } from "./pageWorkflowSoundEffects";

type PageWorkflowJobContext = TranslationJobContext & { appPaths: AppPaths };
type WorkflowRun = Awaited<ReturnType<typeof preparePageWorkflowRun>>;
export type WorkflowRuntimeInput = {
  context: PageWorkflowJobContext;
  run: WorkflowRun;
  resuming?: boolean;
  initialErasurePages?: ReadonlyMap<string, string>;
  settings: AppSettings;
  abortController: AbortController;
  lifetime: JobLifetimeCleanupBoundary;
  emit: (event: JobEvent) => void;
};

export function createWorkflowJobRuntime(
  input: WorkflowRuntimeInput,
  emit: WorkflowRuntimeInput["emit"],
  runPaths: PageWorkflowRuntimeContext["runPaths"],
) {
  const {
    context,
    run,
    abortController,
    settings,
    initialErasurePages,
    lifetime,
  } = input;
  const dependencies = createDefaultWholePagePipelineDependencies(
    context.appPaths,
  );
  dependencies.settings = { getAppSettings: async () => settings };
  return createPageWorkflowRuntime({
    runId: run.id,
    ...run.request,
    initialErasurePages,
    rules: run.rules,
    instructions: run.instructions,
    settings,
    paths: context.appPaths,
    signal: abortController.signal,
    emit,
    translateSoundEffects: (chapter, pageIds) =>
      runWorkflowSoundEffects(
        {
          context: { ...context, executionSettings: settings },
          plan: run.request.plan,
          resuming: input.resuming,
          id: run.id,
          abortController,
          emit,
          registerResourceCleanup: lifetime.registerResourceCleanup,
        },
        chapter,
        pageIds,
        settings.ui,
      ),
    dependencies,
    runPaths,
    decodeImage: context.decodeImage,
  });
}
