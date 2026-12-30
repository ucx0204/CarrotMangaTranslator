import { registerImageRedactionWorkspaceIpc } from "./imageRedactionWorkspaceIpc";
import { confirmImageRedaction } from "../jobs/imageRedactionReview";
import { trustedHandleJobStart } from "./jobControlIpc";
import {
  readImageRedactionState,
  setImageRedactionEnabled,
} from "../imageRedactionStore";
import { confirmRegionTranslation } from "../jobs/regionTranslationReview";
import { confirmSoundEffectTextReview } from "../application/soundEffectTextReview";
import {
  RegionAnalysisRequestSchema,
  RegionBatchRequestSchema,
  StartAnalysisRequestSchema,
  StartSoundEffectTranslationRequestSchema,
  parseIpcPayload,
} from "../../shared/ipcSchemas";
import { translationJobIpcContracts } from "../../shared/ipcContracts";
import type {
  RegionAnalysisResult,
  RegionBatchResult,
  StartAnalysisResult,
  StartSoundEffectTranslationResult,
} from "../../shared/analysisTypes";
import type { IpcContext } from "./context";
import { tMain } from "./localization";
import { trustedHandleContract } from "./trustedIpc";
import { getSoundEffectImageRecovery } from "../soundEffectImageRecoveryStore";

export function registerTranslationJobIpc(context: IpcContext): void {
  trustedHandleContract(
    context,
    translationJobIpcContracts.getSoundEffectImageRecovery,
    async (_event, chapterId) => getSoundEffectImageRecovery(chapterId),
  );
  registerImageRedactionWorkspaceIpc(context);
  trustedHandleContract(
    context,
    translationJobIpcContracts.confirmSoundEffectTextReview,
    async (_event, request) => confirmSoundEffectTextReview(request),
  );
  trustedHandleContract(
    context,
    translationJobIpcContracts.confirmImageRedaction,
    async (_event, request) => confirmImageRedaction(request),
  );
  trustedHandleContract(
    context,
    translationJobIpcContracts.getImageRedactionEnabled,
    async () => (await readImageRedactionState()).enabled,
  );
  trustedHandleContract(
    context,
    translationJobIpcContracts.setImageRedactionEnabled,
    async (_event, enabled) => {
      await setImageRedactionEnabled(enabled);
      return enabled;
    },
  );
  trustedHandleContract(
    context,
    translationJobIpcContracts.confirmRegionTranslation,
    async (_event, request) => confirmRegionTranslation(request),
  );
  registerTranslationStartIpc(context);
}

function registerTranslationStartIpc(context: IpcContext): void {
  const load = () => import("../jobs/translationJobs.js");
  trustedHandleJobStart(
    context,
    translationJobIpcContracts.startAnalysis,
    load,
    (jobs, executionSettings, rawRequest): Promise<StartAnalysisResult> =>
      jobs.startAnalysisJob(
        {
          ...context,
          executionSettings,
        },
        parseIpcPayload(
          StartAnalysisRequestSchema,
          rawRequest,
          tMain("ipc.labels.translationJob"),
        ),
      ),
  );

  trustedHandleJobStart(
    context,
    translationJobIpcContracts.translateRegion,
    load,
    (jobs, executionSettings, rawRequest): Promise<RegionAnalysisResult> =>
      jobs.translateRegionJob(
        {
          ...context,
          executionSettings,
        },
        parseIpcPayload(
          RegionAnalysisRequestSchema,
          rawRequest,
          tMain("ipc.labels.regionTranslation"),
        ),
      ),
  );

  trustedHandleJobStart(
    context,
    translationJobIpcContracts.translateRegions,
    load,
    (jobs, executionSettings, rawRequest): Promise<RegionBatchResult> =>
      jobs.translateRegionJob(
        {
          ...context,
          executionSettings,
        },
        parseIpcPayload(
          RegionBatchRequestSchema,
          rawRequest,
          tMain("ipc.labels.regionTranslation"),
        ),
      ),
  );

  trustedHandleJobStart(
    context,
    translationJobIpcContracts.startSoundEffectTranslation,
    load,
    (
      jobs,
      executionSettings,
      rawRequest,
    ): Promise<StartSoundEffectTranslationResult> =>
      jobs.startSoundEffectTranslationJob(
        {
          ...context,
          executionSettings,
        },
        parseIpcPayload(
          StartSoundEffectTranslationRequestSchema,
          rawRequest,
          "효과음 번역",
        ),
      ),
  );
}
