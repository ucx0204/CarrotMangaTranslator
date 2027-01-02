import { createMangaDomainGateway } from "./mangaGateway";

export const appGateway = createMangaDomainGateway("App", [
  "getAppActivities",
  "getActiveJobs",
  "onAppActivities",
  "finishPageEditHandoff",
  "retryPageEditHandoff",
  "getActiveAppOperations",
  "cancelAppOperation",
  "copyErrorReport",
  "githubReportAccount",
  "submitGitHubReport",
  "getActiveAppOperation",
  "getLogPath",
  "onErrorIncident",
  "onAppOperationActivity",
  "openErrorReportIssue",
  "openLibraryFolder",
  "openLogFolder",
  "openModelFolder",
  "listDownloadedModels",
  "revealDownloadedModel",
  "removeDownloadedModels",
  "openResearchSource",
  "prepareErrorReport",
  "restartApp",
  "writeLog",
] as const);

let snapshot: ReturnType<typeof appGateway.getActiveJobs> | undefined;

/** The status center and review host mount together. Only share requests
 * started in the same turn so a later subscriber never joins a stale read. */
export function readActiveJobs() {
  if (!snapshot) {
    snapshot = appGateway.getActiveJobs();
    queueMicrotask(() => {
      snapshot = undefined;
    });
  }
  return snapshot;
}
