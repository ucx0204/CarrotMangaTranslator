import type { CodexPageReading } from "../shared/codexTypesettingTypes";
import type { SoundEffectIdeogramOptions } from "../shared/analysisTypes";

export const SOUND_EFFECT_IMAGE_RECOVERY_FILE =
  "sound-effect-image-recovery.json";
export const SOUND_EFFECT_IMAGE_RECOVERY_RUN_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A Codex-only client must reject local work before it can upload any pixels.
type ImageEngine =
  | { version: 1; output: "text" | "image"; ideogramLettering?: never }
  | {
      version: 2;
      output: "image";
      ideogramLettering: SoundEffectIdeogramOptions;
    };

export type SoundEffectImageRecoveryPlan = ImageEngine & {
  runId: string;
  chapterId: string;
  eraseOriginal: boolean;
  pages: Array<{
    pageId: string;
    revision: string;
    blockIds: string[];
    reading: CodexPageReading;
    erasedBlockIds: string[];
    completed: boolean;
    error?: string;
  }>;
};
