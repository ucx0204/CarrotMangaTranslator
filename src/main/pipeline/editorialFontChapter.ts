import { z } from "zod";
import type { AppPaths } from "../appPaths";
import {
  supportsChapterFontLanguagePair,
  supportsChapterFontSource,
} from "../../shared/fontChapterSourcePolicy";
import {
  JsonLinesWorkerClient,
  type JsonLinesWorkerResponse,
} from "../runtimeSupport/jsonLinesWorkerClient";
import { runLocalInference } from "../runtimeSupport/localInferenceSection";
import { withFontChapterC18Worker } from "./fontChapterC18Lifecycle";
import { fontChapterItemIdentity } from "./fontChapterC18Input";
import {
  editorialFontVersions,
  type FontChapterC18Port,
  type FontChapterC18Page,
  type FontChapterC18Style,
} from "./fontChapterC18Types";
import { logPipelineWarning } from "./pipelineLogger";
import type { BBox } from "../../shared/textTypes";
import { editorialFontCrop } from "./editorialFontCrop";
import { attachRegisteredEditorialFonts } from "./editorialRegisteredFonts";
import { createFontChapterC18Port } from "./fontChapterC18";
import {
  EditorialDeviceError,
  prepareEditorialFontRuntime,
  resolveEditorialFontRuntime,
} from "./editorialFontRuntime";
import {
  earlierEditorialReference,
  type EarlierEditorialReader,
  type EarlierPrintedChapter,
} from "./editorialReviewedPages";

type EditorialRuntime = NonNullable<
  ReturnType<typeof resolveEditorialFontRuntime>
>;

const choiceSchema = z.array(
  z.object({
    page: z.string(),
    id: z.string(),
    font: z.string(),
    weight: z.number().int().min(100).max(900),
    runtimeVersion: z.enum(editorialFontVersions).default("editorial-glyph-v1"),
  }),
);

/** General translation uses the installed chapter matcher. MCP has its own resolver. */
export function createTranslationChapterFontPort(
  paths: AppPaths,
  existing: FontChapterC18Port = createFontChapterC18Port(paths),
  earlier?: EarlierEditorialReader,
  onDeviceFailure?: () => Promise<void>,
): FontChapterC18Port {
  const runtime = resolveEditorialFontRuntime(paths);
  if (!runtime) return existing;
  return {
    async prepare(entries, signal) {
      const { pages, needsExisting, pageSounds, scope } = editorialInputs(
        entries,
        runtime.pageSounds,
      );
      const onlyExisting = !pages.length && !pageSounds.size;
      // The established worker groups source evidence across the whole chapter. Keep that context for other roles.
      const previous =
        needsExisting || onlyExisting
          ? await existing.prepare(
              entries.map((entry) => ({
                ...entry,
                pageOptions: { ...entry.pageOptions, ocrDevice: "cpu" },
              })),
              signal,
            )
          : undefined;
      if (onlyExisting) return previous;
      const ready = await prepareEditorialFontRuntime(
        runtime,
        paths,
        entries,
        pages[0],
        signal,
      );
      let styles: Map<string, FontChapterC18Style> | undefined;
      try {
        if (pages.length)
          styles = await runLocalInference(
            () =>
              readWithDeviceFallback(ready, signal, onDeviceFailure, (device) =>
                readEditorialChoices(device, pages, scope, signal, earlier),
              ),
            signal,
          );
      } catch (error) {
        if (!runtime.installed || signal.aborted) throw error;
        logPipelineWarning(
          "Installed editorial font worker failed, using the existing chapter matcher",
          { error },
        );
        return needsExisting ? previous : existing.prepare(entries, signal);
      }
      if (!styles && !previous) return undefined;
      attachRegisteredEditorialFonts(paths, styles);
      return (pageId, item) => {
        const key = JSON.stringify([pageId, fontChapterItemIdentity(item)]);
        if (pageSounds.has(key)) return undefined;
        return styles?.get(key) ?? previous?.(pageId, item);
      };
    },
  };
}

async function readWithDeviceFallback<T>(
  runtime: EditorialRuntime,
  signal: AbortSignal,
  onDeviceFailure: (() => Promise<void>) | undefined,
  read: (device: EditorialRuntime) => Promise<T>,
) {
  try {
    return await read(runtime);
  } catch (error) {
    if (
      !(error instanceof EditorialDeviceError) ||
      !runtime.installed ||
      runtime.env.MGT_EDITORIAL_FONT_VISION_DEVICE !== "auto" ||
      signal.aborted
    )
      throw error;
    logPipelineWarning(
      "Retrying editorial chapter on CPU after automatic device failure",
      { error },
    );
    // This environment belongs to the job's port. Keep later chapters on CPU too.
    runtime.env.MGT_EDITORIAL_FONT_VISION_DEVICE = "cpu";
    await onDeviceFailure?.();
    signal.throwIfAborted();
    return read(runtime);
  }
}

async function readEditorialChoices(
  runtime: EditorialRuntime,
  pages: ReturnType<typeof editorialInputs>["pages"],
  scope: ReturnType<typeof editorialInputs>["scope"],
  signal: AbortSignal,
  earlier?: EarlierEditorialReader,
) {
  const worker = createEditorialWorker(runtime);
  const hasInstalledChapter =
    runtime.installed && scope.workId && scope.chapterId;
  return withFontChapterC18Worker(worker, async () => {
    const probe = hasInstalledChapter
      ? await worker.startRequest({ type: "probe", ...scope, pages }, signal)
          .response
      : undefined;
    if (probe)
      checkEditorialResponse(probe, "Editorial chapter lookup failed.");
    // Read the entire chapter again when retrying on a new device. Every page has its own deadline.
    for (const page of probe?.hit === true ? [] : pages) {
      const receipt = await worker.startRequest(
        { type: "observe", pages: [page] },
        signal,
      ).response;
      checkEditorialResponse(receipt, "Editorial page analysis failed.");
    }
    const context =
      hasInstalledChapter && earlier
        ? await loadEditorialReference(earlier, scope.workId, scope.chapterId)
        : undefined;
    const result = await worker.startRequest(
      {
        type: "choose",
        ...scope,
        ...context,
        ...(context?.reference && {
          targets: pages.map(({ id, imagePath }) => ({ id, imagePath })),
        }),
      },
      signal,
    ).response;
    checkEditorialResponse(result, "Editorial font analysis failed.");
    return bindEditorialChoices(pages, result.choices);
  });
}

async function loadEditorialReference(
  read: EarlierEditorialReader,
  work: string,
  chapter: string,
) {
  try {
    const earlier = await read(work, chapter);
    const reference = earlierEditorialReference(earlier, work, chapter);
    if (reference) return { reference };
    const prior = earlier[0];
    if (!prior || prior.workId !== work || prior.id === chapter) return;
    return {
      preceding: {
        workId: work,
        chapterId: prior.id,
        pages: prior.pages.map(({ id, imagePath }) => ({ id, imagePath })),
        blockCount: prior.pages.reduce((n, p) => n + p.blocks.length, 0),
      },
    };
  } catch (error) {
    logPipelineWarning("Could not read the earlier typography examples", {
      error,
    });
    return undefined;
  }
}

function checkEditorialResponse(
  result: JsonLinesWorkerResponse & { retryOnCpu?: boolean },
  fallback: string,
) {
  if (result.ok) return;
  const message = result.error ?? fallback;
  if (result.retryOnCpu) throw new EditorialDeviceError(message);
  throw new Error(message);
}

function createEditorialWorker(runtime: EditorialRuntime) {
  return new JsonLinesWorkerClient<
    | {
        type: "probe";
        workId?: string;
        chapterId?: string;
        pages: ReturnType<typeof editorialInputs>["pages"];
      }
    | { type: "observe"; pages: ReturnType<typeof editorialInputs>["pages"] }
    | {
        type: "choose";
        workId?: string;
        chapterId?: string;
        reference?: ReturnType<typeof earlierEditorialReference>;
        preceding?: EarlierPrintedChapter;
        targets?: { id: string; imagePath: string }[];
      },
    JsonLinesWorkerResponse & {
      choices?: unknown;
      retryOnCpu?: boolean;
      hit?: boolean;
    }
  >({
    executable: runtime.python,
    args: runtime.args,
    env: {
      ...runtime.env,
      OPENBLAS_NUM_THREADS: "1",
      OMP_NUM_THREADS: "1",
      MKL_NUM_THREADS: "1",
      VECLIB_MAXIMUM_THREADS: "1",
    },
    workerName: "Editorial chapter font matcher",
    buildExitError: EditorialDeviceError.fromExit,
    buildNotRunningError: (detail) =>
      new Error(`Editorial font worker is unavailable: ${detail}`),
    sanitizeStderr: (detail) => detail,
    onStderr: (detail) =>
      logPipelineWarning("Editorial font worker", { detail }),
    onTerminationError: (error) =>
      logPipelineWarning("Editorial font worker cleanup failed", {
        error,
      }),
  });
}

function bindEditorialChoices(
  pages: ReturnType<typeof editorialInputs>["pages"],
  choices: unknown,
) {
  const expected = new Set(
    pages.flatMap((page) =>
      page.blocks.map((block) => JSON.stringify([page.id, block.id])),
    ),
  );
  const chosen = new Map<string, FontChapterC18Style>();
  for (const row of choiceSchema.parse(choices)) {
    const key = JSON.stringify([row.page, row.id]);
    if (!expected.delete(key))
      throw new Error("Unexpected editorial font region.");
    chosen.set(key, {
      fontId: row.font,
      fontWeight: row.weight,
      runtimeVersion: row.runtimeVersion,
      groupId: `${row.font}/${row.weight}`,
    });
  }
  if (expected.size) throw new Error("Incomplete editorial font chapter.");
  return chosen;
}

function isNotationOnJapanesePage(
  textRole: FontChapterC18Page["items"][number]["textRole"],
  sourceText: string,
  hasJapanesePrint: boolean,
) {
  return (
    hasJapanesePrint &&
    (!textRole || textRole === "ordinary") &&
    sourceText
      .normalize("NFKC")
      .split(/[\s\p{P}\p{S}]+/u)
      .every((token) => !token || /^(?:[A-Z]\d*|\d+[A-Z]?)$/u.test(token))
  );
}

function editorialSourceText(
  item: FontChapterC18Page["items"][number],
  language: FontChapterC18Page["pageOptions"]["sourceLanguage"],
  hasJapanesePrint: boolean,
) {
  const text = item.sourceText ?? item.jp ?? "";
  if (
    !text.trim() ||
    item.textRole === "sfx" ||
    item.fontRole?.startsWith("sfx_")
  )
    return undefined;
  return supportsChapterFontSource(language, text) ||
    isNotationOnJapanesePage(item.textRole, text, hasJapanesePrint)
    ? text
    : undefined;
}

function editorialInputs(
  entries: readonly FontChapterC18Page[],
  usePageSoundEvidence: boolean,
) {
  const pageSounds = new Set<string>();
  let needsExisting = false;
  const pages = entries.flatMap(({ page, items, pageOptions: o }) => {
    if (
      !o.autoFontMatching ||
      !supportsChapterFontLanguagePair(o.sourceLanguage, o.targetLanguage)
    )
      return [];
    const hasJapanesePrint =
      items.some((item) =>
        /[\u3041-\u3096\u30a1-\u30fa]/u.test(
          (item.sourceText ?? item.jp ?? "").normalize("NFKC"),
        ),
      ) &&
      items.some(
        (item) =>
          (!item.textRole || item.textRole === "ordinary") &&
          !item.fontRole?.startsWith("sfx_") &&
          supportsChapterFontSource("auto", item.sourceText ?? item.jp ?? ""),
      );
    const blocks = items.flatMap((item) => {
      const sourceText = editorialSourceText(
        item,
        o.sourceLanguage,
        hasJapanesePrint,
      );
      if (!sourceText) return [];
      if (
        usePageSoundEvidence &&
        item.textRole === "sound" &&
        hasSourcePixels(item.bbox)
      ) {
        // The page stage already measures these pixels and carries its decisions between pages.
        pageSounds.add(
          JSON.stringify([page.id, fontChapterItemIdentity(item)]),
        );
        return [];
      }
      if (
        (item.textRole && item.textRole !== "ordinary") ||
        !hasSourcePixels(item.bbox)
      ) {
        needsExisting = true;
        return [];
      }
      return [
        {
          id: fontChapterItemIdentity(item),
          bbox: editorialFontCrop(page, o, item),
          bboxSpace: "normalized_1000",
          sourceDirection: item.direction,
          sourceText,
        },
      ];
    });
    return blocks.length
      ? [{ id: page.id, imagePath: page.imagePath, blocks }]
      : [];
  });
  const workId = entries[0]?.pageOptions.fontMatchingWorkId;
  const chapterId = entries[0]?.pageOptions.fontMatchingChapterId;
  const scope =
    workId &&
    chapterId &&
    entries.every(
      ({ pageOptions }) =>
        pageOptions.fontMatchingWorkId === workId &&
        pageOptions.fontMatchingChapterId === chapterId,
    )
      ? { workId, chapterId }
      : {};
  return { pages, needsExisting, pageSounds, scope };
}

function hasSourcePixels({ x, y, w, h }: BBox): boolean {
  return (
    [x, y, w, h].every(Number.isFinite) &&
    w > 0 &&
    h > 0 &&
    Math.max(0, x) < Math.min(1000, x + w) &&
    Math.max(0, y) < Math.min(1000, y + h)
  );
}
