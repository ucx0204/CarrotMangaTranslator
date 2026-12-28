import { dialog } from "electron";
import { linkedWorkspaceIpcContracts } from "../../shared/ipcContracts";
import type { OrganizeLinkedResultsRequest } from "../../shared/linkedWorkspaceTypes";
import type { IpcContext } from "./context";
import { tMain } from "./localization";
import {
  registeredRendererHandleContract,
  trustedHandleContract,
} from "./trustedIpc";

export function registerLinkedWorkspaceIpc(context: IpcContext): void {
  trustedHandleContract(
    context,
    linkedWorkspaceIpcContracts.organizeLinkedResults,
    async (_event, target?: OrganizeLinkedResultsRequest) =>
      requireService(context).organizeManagedResults(target),
  );
  trustedHandleContract(
    context,
    linkedWorkspaceIpcContracts.openPreservedLinkedResults,
    async (_event, request) =>
      requireService(context).openPreservedResults(request),
  );
  trustedHandleContract(
    context,
    linkedWorkspaceIpcContracts.getLinkedWorkspaceStatus,
    async (_event, chapterId) => requireService(context).getStatus(chapterId),
  );
  trustedHandleContract(
    context,
    linkedWorkspaceIpcContracts.listLinkedWorkspaceStatuses,
    async (_event, chapterIds) =>
      chapterIds.map((chapterId) =>
        requireService(context).getStatus(chapterId),
      ),
  );
  trustedHandleContract(
    context,
    linkedWorkspaceIpcContracts.connectLinkedWorkspace,
    async (_event, request) =>
      requireService(context).connect({
        ...request,
        rootPath: undefined,
        destinationKind: "managed",
        enqueueExistingPages: true,
      }),
  );
  trustedHandleContract(
    context,
    linkedWorkspaceIpcContracts.updateLinkedWorkspace,
    async (_event, request) => requireService(context).update(request),
  );
  trustedHandleContract(
    context,
    linkedWorkspaceIpcContracts.reconnectLinkedWorkspace,
    async (_event, connectionId) => {
      const rootPath = await pickAcceptedConnectionFolder(context);
      if (!rootPath) return null;
      return requireService(context).reconnect(connectionId, rootPath);
    },
  );
  trustedHandleContract(
    context,
    linkedWorkspaceIpcContracts.resetLinkedWorkspaceLocation,
    async (_event, connectionId) =>
      requireService(context).resetToManaged(connectionId),
  );
  trustedHandleContract(
    context,
    linkedWorkspaceIpcContracts.disconnectLinkedWorkspace,
    async (_event, connectionId) => ({
      completed: await requireService(context).disconnect(connectionId),
    }),
  );
  trustedHandleContract(
    context,
    linkedWorkspaceIpcContracts.viewLinkedResults,
    async (_event, request) => requireService(context).viewResults(request),
  );
  registeredRendererHandleContract(
    context,
    linkedWorkspaceIpcContracts.reportLinkedWorkspaceActivity,
    async (_event, request) => {
      requireService(context).reportActivity(request);
      return { completed: true };
    },
  );
}

async function pickConnectionFolder(
  context: IpcContext,
): Promise<string | null> {
  const options = {
    title: tMain("linkedWorkspace.chooseFolder"),
    properties: ["openDirectory"] as Electron.OpenDialogOptions["properties"],
  } satisfies Electron.OpenDialogOptions;
  const window = context.getMainWindow();
  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options);
  return result.canceled ? null : (result.filePaths[0] ?? null);
}

async function pickAcceptedConnectionFolder(
  context: IpcContext,
): Promise<string | null> {
  while (true) {
    const rootPath = await pickConnectionFolder(context);
    if (!rootPath) return null;
    const accepted = await confirmConnectionConflicts(context, rootPath);
    if (accepted === "replace") return rootPath;
    if (accepted === "cancel") return null;
  }
}

async function confirmConnectionConflicts(
  context: IpcContext,
  rootPath: string,
): Promise<"replace" | "pick-again" | "cancel"> {
  const count = await requireService(context).countConflicts(rootPath);
  if (count === 0) return "replace";
  const options = {
    type: "warning",
    title: tMain("linkedWorkspace.conflictTitle"),
    message: tMain("linkedWorkspace.conflictMessage", { count }),
    detail: tMain("linkedWorkspace.conflictDetail"),
    buttons: [
      tMain("linkedWorkspace.replace"),
      tMain("linkedWorkspace.pickAgain"),
      tMain("linkedWorkspace.cancel"),
    ],
    defaultId: 1,
    cancelId: 2,
    noLink: true,
  } satisfies Electron.MessageBoxOptions;
  const window = context.getMainWindow();
  const result = window
    ? await dialog.showMessageBox(window, options)
    : await dialog.showMessageBox(options);
  return result.response === 0
    ? "replace"
    : result.response === 1
      ? "pick-again"
      : "cancel";
}

function requireService(context: IpcContext) {
  if (!context.linkedWorkspaceSync) {
    throw new Error("Linked workspace synchronization is unavailable.");
  }
  return context.linkedWorkspaceSync;
}
