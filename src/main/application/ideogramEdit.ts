/** In-memory editing request shared by the image pipelines and native worker. */
export type IdeogramEdit = {
  refs: readonly Buffer[];
  /** Local opaque input and reply. Other editors and transparent layers use PNG. */
  transport?: "rgb24";
  prompt: string | Record<string, unknown>;
  width: number;
  height: number;
  steps: number;
  seed: number;
  signal: AbortSignal;
};

export type IdeogramEditor = ((job: IdeogramEdit) => Promise<Buffer>) &
  Pick<IdeogramEdit, "transport">;
