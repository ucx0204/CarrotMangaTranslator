import { availableParallelism, cpus } from "node:os";

function configuredThreads(env: NodeJS.ProcessEnv, maximum: number) {
  const n = Number(env.MANGA_TRANSLATOR_FONT_MATCHING_THREADS);
  return Number.isInteger(n) && n >= 1 && n <= maximum ? n : undefined;
}

/** The installed font worker profiles CPU encoders unless a thread count was requested. */
export function editorialFontThreadEnvironment() {
  const processors = availableParallelism();
  const fixed = configuredThreads(process.env, processors);
  return {
    MGT_EDITORIAL_FONT_ENCODER_THREADS: String(
      fixed ?? resolveFontMatchingThreads(process.env, processors),
    ),
    ...(fixed === undefined && {
      MGT_EDITORIAL_FONT_PROCESSORS: String(processors),
      MGT_EDITORIAL_FONT_CPU_MODEL: cpus()[0]?.model ?? process.arch,
    }),
  };
}

/** CPU parallelism for large font encoders running outside the UI process. */
export function resolveFontMatchingThreads(
  env: NodeJS.ProcessEnv = process.env,
  logicalProcessors = availableParallelism(),
  backend: "cpu" | "wasm" = "cpu",
): number {
  const wasm = backend === "wasm";
  const maximumThreads = wasm ? 8 : logicalProcessors;
  const configured = configuredThreads(env, maximumThreads);
  if (configured !== undefined) return configured;
  return Math.max(
    1,
    Math.min(
      maximumThreads,
      Math.floor(logicalProcessors * (wasm ? 0.5 : 0.75)),
    ),
  );
}
