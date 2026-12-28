import { randomUUID } from "node:crypto";
import type {
  DownloadedModelInventory,
  ModelRemovalResult,
  RemoveDownloadedModels,
} from "../../shared/downloadedModelContracts";
import type { AppSettings } from "../../shared/settingsTypes";
import { runManagedAppOperation } from "../appOperationRegistry";
import { isAppActivityUnavailableError } from "../appActivityGate";
import { removeDownloadedModels } from "../application/downloadedModelRemoval";
import { inspectDownloadedModels } from "../downloadedModels/modelInventory";
import {
  unlinkModelFile,
  verifyModelFile,
} from "../downloadedModels/modelDeletion";
import { disposeCachedInpaintingEngines } from "../inpainting/inpaintingEnginePool";
import { ModelCleanupError } from "../runtimeSupport/modelCleanupBarrier";
import { withSettingsMutation } from "../settings/settingsMutationQueue";
import type { IpcContext } from "./context";

const resources = [
  { kind: "model-runtime", scope: "*", access: "write" },
] as const;

type ModelContext = Pick<
  IpcContext,
  "appPaths" | "jobs" | "operations" | "reportError"
>;

function modelBusy(context: ModelContext) {
  try {
    context.jobs.gate.assertAvailable([...resources]);
    return false;
  } catch (error) {
    if (
      isAppActivityUnavailableError(error) ||
      error instanceof ModelCleanupError
    )
      return true;
    throw error;
  }
}

export function settingsModelStorage(
  context: ModelContext,
  readSettings: () => Promise<AppSettings>,
) {
  const scan = async () =>
    inspectDownloadedModels(context.appPaths, await readSettings());
  const report = (error: unknown) =>
    context.reportError?.("Model storage operation failed", error);
  return {
    async list(): Promise<DownloadedModelInventory> {
      const { entries, incomplete } = await scan();
      return {
        items: entries.map(({ item }) => item),
        incomplete,
        busy: modelBusy(context),
      };
    },
    async locate(id: string) {
      const { entries } = await scan();
      return entries.find(({ item }) => item.id === id)?.item.path;
    },
    async remove({ ids }: RemoveDownloadedModels): Promise<ModelRemovalResult> {
      try {
        return await runManagedAppOperation(
          context.operations,
          {
            id: "model-removal-" + randomUUID(),
            kind: "model-removal",
            resources,
            mutatesLibrary: false,
            presentation: { cancellable: true },
          },
          async (signal, lease) => {
            const result = await withSettingsMutation(
              context.appPaths.settingsPath,
              () =>
                removeDownloadedModels(ids, signal, {
                  inspect: async () => (await scan()).entries,
                  verify: verifyModelFile,
                  remove: (entry) =>
                    unlinkModelFile(entry, report, context.appPaths),
                  releaseIdle: async (entries) => {
                    if (
                      entries.some(({ item }) => item.role.startsWith("erase"))
                    ) {
                      await disposeCachedInpaintingEngines("model-removal");
                    }
                  },
                  progress: (progressCurrent, progressTotal, cancellable) =>
                    lease.updateActivity({
                      progressCurrent,
                      progressTotal,
                      progressUnit: "bytes",
                      cancellable,
                    }),
                  report,
                }),
            );
            if (result.failures.length)
              lease.finish(signal.aborted ? "cancelled" : "failed");
            return result;
          },
        );
      } catch (error) {
        const busy =
          isAppActivityUnavailableError(error) ||
          error instanceof ModelCleanupError;
        if (!busy) report(error);
        return {
          removed: [],
          failures: ids.map((id) => ({ id, reason: busy ? "busy" : "access" })),
        };
      }
    },
  };
}
