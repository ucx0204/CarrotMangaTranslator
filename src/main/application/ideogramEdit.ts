/** In-memory editing request shared by the image pipelines and native worker. */
export type IdeogramEdit = {
  refs: readonly Buffer[];
  prompt: string | Record<string, unknown>;
  width: number;
  height: number;
  steps: number;
  seed: number;
  signal: AbortSignal;
};
