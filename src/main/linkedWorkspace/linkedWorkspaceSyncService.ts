/* eslint-disable max-lines, complexity, max-lines-per-function -- the bounded render scheduler keeps cancellation, serialized publication, retry, and recovery transitions together for auditability */
import {
  linkedPageResultSource,
  validateLinkedPageOutputNames,
} from "./linkedPageOutputNames";
import { randomUUID } from "node:crypto";
import {
  relocateLinkedResults,
  verifyLinkedResultOwnership,
} from "./linkedWorkspaceRelocation";
import { recoverLinkedRelocations } from "./linkedWorkspaceRelocationRecovery";
import {
  assertManagedResultRoot,
  linkedPathExists,
} from "./linkedWorkspaceRelocationFiles";
import { mkdir, readFile, readdir, rename, stat } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { app, shell, type BrowserWindow } from "electron";
import { removeArtifactAfterFailure } from "../artifactCleanup";
import type { ActiveJobStore } from "../jobs/activeJob";
import type { ImageDecodeFallback } from "../regionCrop";
import type { ChapterSnapshot, MangaPage } from "../../shared/libraryTypes";
import type {
  ConnectLinkedWorkspaceRequest,
  LinkedWorkspaceActivityRequest,
  LinkedSyncQueueItemV1,
  LinkedWorkspaceDestinationKind,
  LinkedWorkspaceRecordV1,
  LinkedWorkspaceStatus,
  OrganizeLinkedResultsResult,
  OrganizeLinkedResultsRequest,
  OpenPreservedLinkedResultsRequest,
  UpdateLinkedWorkspaceRequest,
  ViewLinkedResultsRequest,
  ViewLinkedResultsResult,
} from "../../shared/linkedWorkspaceTypes";
import {
  createPageRevision,
  createPageVisualRevision,
} from "../../shared/pageRevision";
import { ipcEventContracts } from "../../shared/ipcEventContracts";
import type { listLibrary, openChapter } from "../library/libraryReadFacade";
import type { updatePagesAfterInpainting } from "../library/libraryMutationFacade";
import { unlinkIfExists } from "../libraryStore/storage";
import type {
  createPageExportRenderSession,
  PageExportRenderSession,
} from "../pageExport";
import {
  buildLinkedMirrorFileName,
  hasStemCollision,
  cleanupLinkedWorkspaceTemporaryFiles,
  copyFileAtomically,
  normalizeLinkedRelativePath,
  relativePathFromRoot,
  resolveLinkedPngArtifactPath,
  resolveLinkedResultPath,
  resolvePathInside,
  writeBinaryFileAtomically,
} from "./linkedWorkspacePaths";
import {
  countLinkedWorkspaceConflicts,
  fingerprintBuffer,
  fingerprintFile,
  type LinkedMirrorArtifact,
  type LinkedMirrorChapter,
  writeLinkedWorkspaceMirror,
} from "./linkedWorkspaceFiles";
import { LinkedWorkspaceStore } from "./linkedWorkspaceStore";
import { buildLinkedMirrorChapter } from "./linkedWorkspaceMirror";
import { createReviewedLinkedOutputPort } from "./linkedWorkspaceReviewedOutput";
import { assertReviewedRecords } from "./linkedWorkspaceReviewedOutputInput";
import type { ReviewedLinkedOutputPort } from "./linkedWorkspaceReviewedOutputTypes";
import { deriveLegacyInpaintMask } from "../inpainting/inpaintMaskArtifact";
import { probeImageFile } from "../libraryStore/imageHeaderProbe";
import { isInvalidImageHeaderError } from "../libraryStore/imageHeaderProbeInternal";
import {
  withLibraryContentEdit,
  withLibraryRead,
  retainLibrarySnapshot,
} from "../library/lock";
import { libraryStructureResource } from "../../shared/appActivityTypes";
import { outputPathResource } from "../outputPathActivity";
import {
  deleteLinkedWorkspaceFiles,
  recoverLinkedWorkspaceDeletions,
} from "./linkedWorkspaceDeletion";
import { AppActivityBusyError } from "../appActivityGate";
import type { LinkedWorkspaceStartupCache } from "./linkedWorkspaceStartupCache";

const IDLE_DELAY_MS = 3_000;
const RETRY_DELAYS_MS = [5_000, 30_000, 120_000, 600_000] as const;
const SESSION_IDLE_CLOSE_MS = 30_000;

export const MAX_LINKED_WORKSPACE_SYNC_CONCURRENCY = 4;

type ServiceOptions = {
  startupCache?: LinkedWorkspaceStartupCache;
  dataRoot: string;
  jobs: ActiveJobStore;
  decodeImage: ImageDecodeFallback;
  getMainWindow: () => BrowserWindow | null;
  reportError: (message: string, detail?: unknown) => void;
  reportOutputFailure?: (message: string, detail?: unknown) => void;
  dependencies: ServiceDependencies;
};

type ServiceDependencies = {
  listLibrary: typeof listLibrary;
  openChapter: typeof openChapter;
  updatePagesAfterInpainting: typeof updatePagesAfterInpainting;
  createPageExportRenderSession: typeof createPageExportRenderSession;
};

type DrainWaiter = {
  connectionId: string;
  initialCount: number;
  resolve: (result: ViewLinkedResultsResult) => void;
};

type PreparedLinkedSyncItem = {
  item: LinkedSyncQueueItemV1;
  page: MangaPage;
  release: () => void;
  recordId: string;
  rootPath: string;
  output: null | {
    captureFormat: "png" | "jpeg" | "webp";
    jpegQuality: number;
    path: string;
    webpQuality: number;
  };
};

type RenderedLinkedSyncItem = PreparedLinkedSyncItem & {
  content: Buffer | null;
};

export class LinkedWorkspaceSyncService {
  readonly reviewedOutput: ReviewedLinkedOutputPort;
  private initialized = false;
  private readonly store: LinkedWorkspaceStore;
  private readonly options: ServiceOptions;
  private readonly dependencies: ServiceDependencies;
  private records = new Map<string, LinkedWorkspaceRecordV1>();
  private queue = new Map<string, LinkedSyncQueueItemV1>();
  private lastErrors = new Map<string, string>();
  private notices = new Map<string, string>();
  private forceConnections = new Set<string>();
  private forceRequestedAt = new Map<string, number>();
  private activeInteractions = new Set<"pointer" | "composition">();
  private drainWaiters: DrainWaiter[] = [];
  private scheduleTimer: ReturnType<typeof setTimeout> | null = null;
  private queuePersistTimer: ReturnType<typeof setTimeout> | null = null;
  private sessionCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private renderSessions: Array<PageExportRenderSession | null> = [];
  private activeDrainPromise: Promise<void> | null = null;
  private running = false;
  private activeQueueKeys = new Set<string>();
  private activeConnectionCounts = new Map<string, number>();
  private metadataCommitTail: Promise<void> = Promise.resolve();
  private disposed = false;
  private generation = 0;
  private publishedPages = new Map<string, MangaPage>();
  private deletingChapters = new Set<string>();
  private deletingWorks = new Set<string>();
  private destinationChanges = new Set<{
    workId: string;
    chapterId: string;
    promise: Promise<LinkedWorkspaceStatus>;
  }>();
  private lastActivityAt = Date.now();
  private relocating = 0;
  private relocationTail: Promise<unknown> = Promise.resolve();
  private organizationTails = new Map<
    string,
    Promise<OrganizeLinkedResultsResult>
  >();

  constructor(options: ServiceOptions) {
    this.options = options;
    this.dependencies = options.dependencies;
    this.store = new LinkedWorkspaceStore(options.dataRoot);
    this.reviewedOutput = createReviewedLinkedOutputPort({
      dataRoot: options.dataRoot,
      appVersion: () => app.getVersion(),
      available: () => this.initialized && !this.disposed,
      reportError: options.reportError,
      records: () => structuredClone([...this.records.values()]),
      storedRecords: async () => (await this.store.readRegistry()).records,
      allocate: (record, chapter) => {
        const copy = structuredClone(record);
        this.reconcileResultRelativePaths(copy, chapter);
        return copy;
      },
      listLibrary: this.dependencies.listLibrary,
      openChapter: this.dependencies.openChapter,
      createRenderer: () =>
        this.dependencies.createPageExportRenderSession({
          dataRoot: options.dataRoot,
          decodeFallback: options.decodeImage,
          lowPriority: true,
        }),
      commit: (expected, records, publication) =>
        this.runSerializedMetadata(async () => {
          const ids = new Set(expected.map((record) => record.id));
          assertReviewedRecords(
            expected,
            [...this.records.values()].filter((record) => ids.has(record.id)),
          );
          await this.store.replaceReviewedRecords(expected, records, {
            ...publication,
            committed: async () => {
              for (const record of records)
                this.records.set(record.id, structuredClone(record));
              await publication.committed?.();
            },
          });
        }),
    });
  }

  async initialize(): Promise<void> {
    const [registry, queue] = await Promise.all([
      this.store.readRegistry(),
      this.store.readQueue(),
    ]);
    this.records = new Map(
      registry.records.map((record) => [record.id, record]),
    );
    await recoverLinkedRelocations(this.options.dataRoot, registry.records);
    for (const record of this.records.values()) {
      if (record.organization)
        await this.saveOrganizationOutcome(
          record.id,
          record.organization.error,
        );
    }
    this.queue = new Map(
      queue.items
        .filter((item) => this.records.has(item.connectionId))
        .map((item) => [queueKey(item.chapterId, item.pageId), item]),
    );
    await recoverLinkedWorkspaceDeletions({
      dataRoot: this.options.dataRoot,
      chapterExists: async (ids) => {
        const library = await this.dependencies.listLibrary();
        return library.works.some((work) =>
          work.chapters.some((chapter) => ids.includes(chapter.id)),
        );
      },
      forgetRecords: async (ids) => {
        for (const id of ids) await this.disconnect(id);
      },
    });
    if (this.records.size) {
      const library = await this.dependencies.listLibrary();
      const chapterOwners = new Map(
        library.works.flatMap((work) =>
          work.chapters.map((chapter) => [chapter.id, work.id] as const),
        ),
      );
      for (const record of this.records.values()) {
        if (chapterOwners.get(record.chapterId) !== record.workId)
          await this.disconnect(record.id);
      }
    }
    await this.cleanupInterruptedWrites();
    await this.options.startupCache?.load();
    await this.reconcilePersistedRecords();
    await this.options.startupCache?.save();
    await this.persistQueue();
    this.emitStatuses();
    this.schedule(IDLE_DELAY_MS);
    this.initialized = true;
  }

  getStatus(chapterId: string): LinkedWorkspaceStatus {
    const record = this.findRecordByChapter(chapterId);
    if (!record) return unlinkedStatus(chapterId);
    const items = [...this.queue.values()].filter(
      (item) => item.connectionId === record.id,
    );
    const pendingCount = items.length;
    const failedCount = items.filter(
      (item) => item.attempts >= RETRY_DELAYS_MS.length,
    ).length;
    const lastError = this.lastErrors.get(record.id);
    const state = !record.enabled
      ? "disabled"
      : this.running && (this.activeConnectionCounts.get(record.id) ?? 0) > 0
        ? "syncing"
        : failedCount > 0 || lastError
          ? "failed"
          : pendingCount > 0
            ? "pending"
            : "idle";
    return {
      chapterId,
      connectionId: record.id,
      state,
      pendingCount,
      failedCount,
      rootPath: record.rootPath,
      rootName: basename(record.rootPath),
      destinationKind: record.destinationKind ?? "managed",
      outputFormat: record.output.format,
      ...(this.notices.get(record.id)
        ? { notice: this.notices.get(record.id) }
        : {}),
      ...(lastError ? { lastError } : {}),
      ...(record.organization || this.organizationTails.has(record.id)
        ? {
            organization: {
              ...record.organization,
              state: this.organizationTails.has(record.id)
                ? ("moving" as const)
                : record.organization?.error
                  ? ("failed" as const)
                  : ("idle" as const),
            },
          }
        : {}),
    };
  }

  listStatuses(): LinkedWorkspaceStatus[] {
    return [...this.records.values()].map((record) =>
      this.getStatus(record.chapterId),
    );
  }

  async connect(
    request: ConnectLinkedWorkspaceRequest,
  ): Promise<LinkedWorkspaceStatus> {
    return this.changeDestination(request, () =>
      withLibraryContentEdit(
        [
          libraryStructureResource("work", request.workId, "read"),
          libraryStructureResource("chapter", request.chapterId, "read"),
        ],
        () => this.connectDestination(request),
      ),
    );
  }

  private async connectDestination(
    request: ConnectLinkedWorkspaceRequest,
  ): Promise<LinkedWorkspaceStatus> {
    const chapter = await this.dependencies.openChapter(
      request.chapterId,
      request.workId,
    );
    if (chapter.workId !== request.workId) {
      throw new Error("선택한 작품과 화가 일치하지 않습니다.");
    }
    const destinationKind: LinkedWorkspaceDestinationKind = request.rootPath
      ? "custom"
      : "managed";
    const rootPath = request.rootPath
      ? resolve(request.rootPath)
      : await this.resolveManagedRoot(chapter);
    await assertOrCreateDestinationDirectory(rootPath, destinationKind);
    const current = this.findRecordByChapter(chapter.id);
    const sameRoot = current ? sameFilePath(current.rootPath, rootPath) : false;
    const pageRelativePaths = resolveOutputRelativePaths(chapter);
    const { sourceFingerprints, sourceRelativePaths, originalFingerprints } =
      await materializeRecoverySources({
        chapter,
        pageRelativePaths,
        ...(sameRoot && current ? { previousRecord: current } : {}),
        rootPath,
      });
    const now = new Date().toISOString();
    const record: LinkedWorkspaceRecordV1 = {
      id: current?.id ?? randomUUID(),
      workId: chapter.workId,
      chapterId: chapter.id,
      rootPath,
      destinationKind,
      enabled: true,
      output: request.output,
      pageRelativePaths,
      sourceRelativePaths,
      resultRelativePaths:
        sameRoot && current?.output.format === request.output.format
          ? current.resultRelativePaths
          : undefined,
      publishedRevisions: sameRoot ? (current?.publishedRevisions ?? {}) : {},
      publishedMirrorRevisions: sameRoot
        ? (current?.publishedMirrorRevisions ?? {})
        : {},
      sourceFingerprints,
      originalFingerprints,
      artifacts: sameRoot ? (current?.artifacts ?? {}) : {},
      ...(current?.organization
        ? {
            organization: sameRoot
              ? current.organization
              : {
                  preservedRootPaths: current.organization.preservedRootPaths,
                },
          }
        : {}),
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
    };
    this.reconcileResultRelativePaths(record, chapter);
    this.invalidateRenders();
    this.reportActivity({ type: "pulse" });
    this.records.set(record.id, record);
    await this.store.replaceRecord(record);
    this.lastErrors.delete(record.id);
    this.notices.delete(record.id);
    if (request.enqueueExistingPages) {
      await this.queuePages(chapter.id, chapter.pageOrder, {
        immediate: true,
        priority: 50,
      });
    } else {
      await this.queueMirrorOnly(chapter, record);
    }
    this.emitStatuses();
    return this.getStatus(chapter.id);
  }

  async update(
    request: UpdateLinkedWorkspaceRequest,
  ): Promise<LinkedWorkspaceStatus> {
    const record = this.records.get(request.connectionId);
    if (!record) throw new Error("자동 저장 설정을 찾지 못했습니다.");
    return this.changeDestination(record, () =>
      withLibraryContentEdit(
        [
          libraryStructureResource("work", record.workId, "read"),
          libraryStructureResource("chapter", record.chapterId, "read"),
        ],
        () => this.updateDestination(request),
      ),
    );
  }

  private async updateDestination(
    request: UpdateLinkedWorkspaceRequest,
  ): Promise<LinkedWorkspaceStatus> {
    const current = this.records.get(request.connectionId);
    if (!current) throw new Error("자동 저장 설정을 찾지 못했습니다.");
    const outputChanged =
      request.output !== undefined &&
      JSON.stringify(request.output) !== JSON.stringify(current.output);
    const record: LinkedWorkspaceRecordV1 = {
      ...current,
      ...(request.enabled !== undefined ? { enabled: request.enabled } : {}),
      ...(request.output ? { output: request.output } : {}),
      ...(outputChanged ? { publishedRevisions: {} } : {}),
      ...(request.output && request.output.format !== current.output.format
        ? { resultRelativePaths: undefined }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    const chapter = await this.dependencies.openChapter(
      record.chapterId,
      record.workId,
    );
    const addedPages = await this.registerAddedSources(record, chapter);
    this.reconcileResultRelativePaths(record, chapter);
    this.invalidateRenders();
    this.reportActivity({ type: "pulse" });
    this.records.set(record.id, record);
    await this.store.replaceRecord(record);
    if (record.enabled && addedPages.length)
      await this.queueMirrorOnly({ ...chapter, pages: addedPages }, record);
    if (!record.enabled) {
      this.forceConnections.delete(record.id);
      this.forceRequestedAt.delete(record.id);
      this.resolveDrainWaiters(record.id, { status: "cancelled" });
    }
    if (record.enabled && outputChanged) {
      await this.queuePages(record.chapterId, chapter.pageOrder, {
        immediate: true,
        priority: 40,
      });
    } else if (record.enabled) {
      this.schedule(0);
    }
    this.emitStatuses();
    return this.getStatus(record.chapterId);
  }

  async reconnect(
    connectionId: string,
    rootPath: string,
  ): Promise<LinkedWorkspaceStatus> {
    const current = this.records.get(connectionId);
    if (!current) throw new Error("자동 저장 설정을 찾지 못했습니다.");
    return this.connect({
      workId: current.workId,
      chapterId: current.chapterId,
      rootPath,
      destinationKind: "custom",
      output: current.output,
      enqueueExistingPages: true,
    });
  }

  async resetToManaged(connectionId: string): Promise<LinkedWorkspaceStatus> {
    const current = this.records.get(connectionId);
    if (!current) throw new Error("자동 저장 설정을 찾지 못했습니다.");
    return this.connect({
      workId: current.workId,
      chapterId: current.chapterId,
      destinationKind: "managed",
      output: current.output,
      enqueueExistingPages: true,
    });
  }

  async disconnect(connectionId: string): Promise<boolean> {
    this.invalidateRenders();
    this.reportActivity({ type: "pulse" });
    const removed = await this.store.removeRecord(connectionId);
    if (!removed) return false;
    const record = this.records.get(connectionId);
    this.records.delete(connectionId);
    this.lastErrors.delete(connectionId);
    this.notices.delete(connectionId);
    this.forceConnections.delete(connectionId);
    this.forceRequestedAt.delete(connectionId);
    for (const [key, item] of this.queue) {
      if (item.connectionId === connectionId) this.queue.delete(key);
    }
    if (record)
      for (const key of this.publishedPages.keys()) {
        if (key.startsWith(`${record.chapterId}:`))
          this.publishedPages.delete(key);
      }
    await this.persistQueue();
    if (record) this.resolveDrainWaiters(connectionId, { status: "cancelled" });
    this.emitStatuses();
    return true;
  }

  async countConflicts(rootPath: string): Promise<number> {
    return countLinkedWorkspaceConflicts(rootPath);
  }

  organizeManagedResults(
    target?: OrganizeLinkedResultsRequest,
  ): Promise<OrganizeLinkedResultsResult> {
    if (this.disposed)
      return Promise.reject(new Error("결과 폴더 서비스를 종료 중입니다."));
    const chapter = target?.chapterId
      ? this.findRecordByChapter(target.chapterId)
      : undefined;
    if (chapter && chapter.workId !== target?.workId)
      return Promise.reject(new Error("선택한 작품과 화가 일치하지 않습니다."));
    const affected = this.managedOrganizationRecords(target);
    const run = this.relocationTail
      .then(() => this.organizeManagedResultsNow(target))
      .finally(() => {
        for (const record of affected) {
          if (this.organizationTails.get(record.id) === run)
            this.organizationTails.delete(record.id);
        }
        this.emitStatuses();
      });
    for (const record of affected) this.organizationTails.set(record.id, run);
    this.emitStatuses();
    this.relocationTail = run.catch((error: unknown) => {
      this.options.reportError("Result folder organization failed", error);
    });
    return run;
  }

  private managedOrganizationRecords(target?: OrganizeLinkedResultsRequest) {
    return [...this.records.values()].filter(
      (record) =>
        (record.destinationKind ?? "managed") === "managed" &&
        (!target ||
          (record.workId === target.workId &&
            (!target.chapterId || record.chapterId === target.chapterId))),
    );
  }

  private async organizeManagedResultsNow(
    target?: OrganizeLinkedResultsRequest,
  ): Promise<OrganizeLinkedResultsResult> {
    const result: OrganizeLinkedResultsResult = {
      moved: 0,
      unchanged: 0,
      preserved: 0,
      failures: [],
    };
    const records = this.managedOrganizationRecords(target);
    if (records.length === 0) return result;
    this.relocating++;
    this.invalidateRenders();
    try {
      if (this.activeDrainPromise) await this.activeDrainPromise;
      for (const record of records) {
        try {
          await this.changeDestination(record, async () =>
            withLibraryContentEdit(
              [
                libraryStructureResource("work", record.workId, "read"),
                libraryStructureResource("chapter", record.chapterId),
                await outputPathResource(
                  join(this.options.dataRoot, "results"),
                  true,
                ),
              ],
              () =>
                this.runSerializedMetadata(async () => {
                  const current = this.records.get(record.id);
                  if (!current || current.destinationKind !== "managed") {
                    result.unchanged++;
                    return this.getStatus(record.chapterId);
                  }
                  const moved = await this.relocateManagedRecord(current);
                  if (moved === null) result.unchanged++;
                  else {
                    result.moved++;
                    if (moved) result.preserved++;
                  }
                  await this.saveOrganizationOutcome(record.id);
                  return this.getStatus(record.chapterId);
                }),
              AbortSignal.timeout(30_000),
            ),
          );
          const chapter = await this.dependencies.openChapter(
            record.chapterId,
            record.workId,
          );
          await this.runSerializedMetadata(() =>
            this.queuePages(chapter.id, chapter.pageOrder, {}),
          );
        } catch (error) {
          const message = (
            error instanceof Error ? error.message : String(error)
          ).slice(0, 4000);
          await this.runSerializedMetadata(() =>
            this.saveOrganizationOutcome(record.id, message),
          );
          result.failures.push({ chapterId: record.chapterId, message });
        }
      }
    } finally {
      this.relocating--;
      this.emitStatuses();
      this.schedule(IDLE_DELAY_MS);
    }
    return result;
  }

  private async saveOrganizationOutcome(
    recordId: string,
    error?: string,
  ): Promise<void> {
    const record = this.records.get(recordId);
    if (!record) return;
    const preservedRootPaths: string[] = [];
    for (const path of record.organization?.preservedRootPaths ?? []) {
      if (await linkedPathExists(path)) preservedRootPaths.push(path);
    }
    const next = {
      ...record,
      organization: { ...(error ? { error } : {}), preservedRootPaths },
    };
    await this.store.replaceReviewedRecords([record], [next], {
      committed: async () => {
        this.records.set(next.id, next);
      },
    });
  }

  async openPreservedResults(
    request: OpenPreservedLinkedResultsRequest,
  ): Promise<ViewLinkedResultsResult> {
    const initial = this.findRecordByChapter(request.chapterId);
    if (initial) await this.organizationTails.get(initial.id);
    const record = this.findRecordByChapter(request.chapterId);
    const path = record?.organization?.preservedRootPaths?.[request.index ?? 0];
    if (!path)
      return { status: "failed", message: "보존된 이전 폴더가 없습니다." };
    await assertManagedResultRoot(this.options.dataRoot, path);
    if (!(await linkedPathExists(path)) || !(await stat(path)).isDirectory())
      return { status: "failed", message: "이전 폴더를 찾을 수 없습니다." };
    const error = await shell.openPath(path);
    return error
      ? { status: "failed", message: error }
      : { status: "opened", syncedPages: 0 };
  }

  private async relocateManagedRecord(
    record: LinkedWorkspaceRecordV1,
  ): Promise<boolean | null> {
    const chapter = await this.dependencies.openChapter(
      record.chapterId,
      record.workId,
    );
    const library = await this.dependencies.listLibrary();
    const workTitle = library.works.find(
      (work) => work.id === record.workId,
    )?.title;
    if (!workTitle) throw new Error("작품을 찾지 못했습니다.");
    const activeSources = chapter.pages.flatMap((page) =>
      [page.imagePath, page.inpaintedImagePath].filter((path): path is string =>
        Boolean(path),
      ),
    );
    for (const current of this.records.values()) {
      activeSources.push(
        ...Object.values(current.originalFingerprints ?? {}).map(
          (item) => item.path,
        ),
      );
      activeSources.push(
        ...Object.values(current.artifacts).flatMap((artifacts) =>
          [artifacts.inpainted?.sourcePath, artifacts.mask?.sourcePath].filter(
            (path): path is string => Boolean(path),
          ),
        ),
      );
    }
    if (
      activeSources.some((path) =>
        overlappingResultRoots(path, record.rootPath),
      )
    )
      throw new Error(
        "보관함에서 원본으로 사용하는 파일이 있어 기존 폴더를 보존했습니다.",
      );
    const preferred = join(
      this.options.dataRoot,
      "results",
      safeResultPathSegment(workTitle, "작품"),
      safeResultPathSegment(chapter.title, "화"),
    );
    // Retain an allocated collision suffix; repeated cleanup must be idempotent.
    const currentName = basename(record.rootPath);
    if (
      sameFilePath(dirname(record.rootPath), dirname(preferred)) &&
      (currentName === basename(preferred) ||
        (currentName.startsWith(`${basename(preferred)} (`) &&
          /^\([2-9]\d*\)$|^\(1\d+\)$/.test(
            currentName.slice(basename(preferred).length + 1),
          )))
    ) {
      if (record.organization?.error) await verifyLinkedResultOwnership(record);
      return null;
    }
    if (
      [...this.records.values()].some(
        (other) =>
          other.id !== record.id &&
          (overlappingResultRoots(other.rootPath, record.rootPath) ||
            resultRootContains(other.rootPath, dirname(preferred))),
      )
    )
      throw new Error("다른 저장 연결과 겹치는 폴더는 정리하지 않습니다.");
    const moved = await relocateLinkedResults({
      dataRoot: this.options.dataRoot,
      record,
      preferred,
      workTitle,
      chapterTitle: chapter.title,
      publish: (next, committed) =>
        this.store.replaceReviewedRecords([record], [next], {
          committed: async () => {
            this.records.set(next.id, next);
            committed();
          },
        }),
    });
    return moved.preserved;
  }

  private assertNotDeleting(chapterId: string, workId?: string): void {
    if (
      this.deletingChapters.has(chapterId) ||
      (workId && this.deletingWorks.has(workId))
    )
      throw new Error("이 화를 삭제 중입니다.");
  }

  private async changeDestination(
    target: { workId: string; chapterId: string },
    run: () => Promise<LinkedWorkspaceStatus>,
  ): Promise<LinkedWorkspaceStatus> {
    this.assertNotDeleting(target.chapterId, target.workId);
    const change = {
      workId: target.workId,
      chapterId: target.chapterId,
      promise: run(),
    };
    this.destinationChanges.add(change);
    try {
      return await change.promise;
    } finally {
      this.destinationChanges.delete(change);
    }
  }

  async deleteLibraryTarget<T>(
    target: { kind: "work" | "chapter"; id: string },
    removeCustom: boolean,
    deleteLibrary: () => Promise<T>,
  ): Promise<T> {
    const markers =
      target.kind === "work" ? this.deletingWorks : this.deletingChapters;
    if (markers.has(target.id)) throw new Error("이미 삭제 중인 대상입니다.");
    markers.add(target.id);
    let records: LinkedWorkspaceRecordV1[] = [];
    try {
      await Promise.allSettled(
        [...this.destinationChanges]
          .filter((change) =>
            target.kind === "work"
              ? change.workId === target.id
              : change.chapterId === target.id,
          )
          .map((change) => change.promise),
      );
      records = [...this.records.values()].filter((record) =>
        target.kind === "work"
          ? record.workId === target.id
          : record.chapterId === target.id,
      );
      for (const record of records) this.deletingChapters.add(record.chapterId);
      this.invalidateRenders();
      if (this.activeDrainPromise) await this.activeDrainPromise;
      const resources = [
        libraryStructureResource(target.kind, target.id),
        ...records.map((record) =>
          libraryStructureResource("chapter", record.chapterId),
        ),
        ...(await Promise.all(
          records.map((record) => outputPathResource(record.rootPath, true)),
        )),
      ];
      return await withLibraryContentEdit(resources, () =>
        deleteLinkedWorkspaceFiles({
          dataRoot: this.options.dataRoot,
          records,
          allRecords: [...this.records.values()],
          removeCustom,
          deleteLibrary,
          forgetRecords: async (ids) => {
            for (const id of ids) await this.disconnect(id);
          },
        }),
      );
    } finally {
      markers.delete(target.id);
      for (const record of records)
        this.deletingChapters.delete(record.chapterId);
      this.schedule(IDLE_DELAY_MS);
    }
  }

  private async resolveManagedRoot(chapter: ChapterSnapshot): Promise<string> {
    const current = this.findRecordByChapter(chapter.id);
    if (current?.destinationKind === "managed") return current.rootPath;
    const library = await this.dependencies.listLibrary();
    const workTitle =
      library.works.find((work) => work.id === chapter.workId)?.title ??
      "새 작품";
    const workDirectory = safeResultPathSegment(workTitle, "작품");
    const chapterDirectory = safeResultPathSegment(chapter.title, "화");
    const preferred = join(
      this.options.dataRoot,
      "results",
      workDirectory,
      chapterDirectory,
    );
    for (let suffix = 1; ; suffix += 1) {
      const candidate = suffix === 1 ? preferred : `${preferred} (${suffix})`;
      const usedByAnotherChapter = [...this.records.values()].some(
        (record) =>
          record.chapterId !== chapter.id &&
          sameFilePath(record.rootPath, candidate),
      );
      if (usedByAnotherChapter) continue;
      const ownership = await inspectManagedDestination(candidate, chapter.id);
      if (ownership !== "occupied") return candidate;
    }
  }

  async notifyPagesSaved(
    chapterId: string,
    pageIds: readonly string[],
    options: {
      immediate?: boolean;
      priority?: number;
      organizationChanged?: boolean;
    } = {},
  ): Promise<void> {
    await this.runSerializedMetadata(() =>
      this.queuePages(chapterId, pageIds, options),
    );
  }

  reportActivity(request: LinkedWorkspaceActivityRequest): void {
    if (request.type === "start") {
      this.activeInteractions.add(request.interaction);
    } else if (request.type === "end") {
      this.activeInteractions.delete(request.interaction);
    }
    this.lastActivityAt = Date.now();
    this.schedule(IDLE_DELAY_MS);
  }

  private invalidateRenders(): void {
    this.generation += 1;
    if (this.running)
      this.cancelRenderSessions("Failed to cancel linked workspace render");
  }

  async viewResults(
    request: ViewLinkedResultsRequest,
  ): Promise<ViewLinkedResultsResult> {
    const initial = this.findRecordByChapter(request.chapterId);
    if (initial) await this.organizationTails.get(initial.id);
    const record = this.findRecordByChapter(request.chapterId);
    if (!record) {
      return {
        status: "failed",
        message: "이 화에 저장된 자동 결과물이 없습니다.",
      };
    }
    if (!record.enabled || record.organization?.error)
      return this.openResultDirectory(record, 0);
    const chapter = await this.dependencies.openChapter(
      request.chapterId,
      record.workId,
    );
    await this.runSerializedMetadata(() =>
      this.queuePages(chapter.id, chapter.pageOrder, {
        immediate: true,
        priority: 60,
        currentPageId: request.currentPageId,
        ensurePublishedOutput: true,
      }),
    );
    const pending = this.pendingCount(record.id);
    if (pending === 0) return this.openResultDirectory(record, 0);
    this.forceConnections.add(record.id);
    this.forceRequestedAt.set(record.id, Date.now());
    this.schedule(0);
    return new Promise<ViewLinkedResultsResult>((resolveResult) => {
      this.drainWaiters.push({
        connectionId: record.id,
        initialCount: pending,
        resolve: resolveResult,
      });
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.clearTimers();
    this.generation += 1;
    this.cancelRenderSessions("Failed to stop linked workspace renderer");
    if (this.activeDrainPromise) {
      await waitForSettled(this.activeDrainPromise, 1_500);
    }
    await this.persistQueue();
    for (const waiter of this.drainWaiters.splice(0)) {
      waiter.resolve({ status: "cancelled" });
    }
  }

  private async queuePages(
    chapterId: string,
    pageIds: readonly string[],
    options: {
      immediate?: boolean;
      priority?: number;
      currentPageId?: string;
      ensurePublishedOutput?: boolean;
      organizationChanged?: boolean;
    } = {},
  ): Promise<void> {
    const record = this.findRecordByChapter(chapterId);
    if (!record || !record.enabled || record.organization?.error) return;
    const chapter = await this.dependencies.openChapter(
      chapterId,
      record.workId,
    );
    if (
      this.deletingChapters.has(chapterId) ||
      this.records.get(record.id) !== record
    )
      return;
    const requested = new Set(pageIds);
    const now = Date.now();
    let recordChanged =
      (await this.registerAddedSources(record, chapter)).length > 0;
    recordChanged =
      this.reconcileResultRelativePaths(record, chapter) || recordChanged;
    for (const page of chapter.pages) {
      if (!requested.has(page.id)) continue;
      if (options.organizationChanged) {
        delete record.publishedMirrorRevisions[page.id];
        recordChanged = true;
      }
      const visualRevision = createPageVisualRevision(page);
      const mirrorRevision = createPageRevision(page);
      const artifactState = options.ensurePublishedOutput
        ? await inspectPageArtifacts(record, page)
        : null;
      if (artifactState && !artifactState.resultCurrent) {
        delete record.publishedRevisions[page.id];
        recordChanged = true;
      }
      const artifactsCurrent = artifactState
        ? Object.values(artifactState).every(Boolean)
        : true;
      if (
        !options.organizationChanged &&
        record.publishedRevisions[page.id] === visualRevision &&
        record.publishedMirrorRevisions[page.id] === mirrorRevision &&
        artifactsCurrent
      ) {
        this.queue.delete(queueKey(chapterId, page.id));
        continue;
      }
      const previous = this.queue.get(queueKey(chapterId, page.id));
      const preserveMirrorOnly =
        options.ensurePublishedOutput !== true &&
        previous?.mirrorOnly === true &&
        previous.visualRevision === visualRevision;
      this.queue.set(queueKey(chapterId, page.id), {
        connectionId: record.id,
        chapterId,
        pageId: page.id,
        visualRevision,
        mirrorRevision,
        priority:
          page.id === options.currentPageId
            ? 100
            : Math.max(previous?.priority ?? 0, options.priority ?? 10),
        attempts:
          options.immediate && (options.priority ?? 0) >= 60
            ? 0
            : previous?.visualRevision === visualRevision &&
                previous.mirrorRevision === mirrorRevision
              ? previous.attempts
              : 0,
        nextRetryAt: options.immediate ? 0 : now + IDLE_DELAY_MS,
        queuedAt: now,
        ...(preserveMirrorOnly ? { mirrorOnly: true } : {}),
      });
    }
    if (recordChanged) await this.store.replaceRecord(record);
    this.scheduleQueuePersist();
    this.emitStatuses();
    this.schedule(options.immediate ? 0 : IDLE_DELAY_MS);
  }

  private async queueMirrorOnly(
    chapter: ChapterSnapshot,
    record: LinkedWorkspaceRecordV1,
  ): Promise<void> {
    for (const page of chapter.pages) {
      const visualRevision = createPageVisualRevision(page);
      this.queue.set(queueKey(chapter.id, page.id), {
        connectionId: record.id,
        chapterId: chapter.id,
        pageId: page.id,
        visualRevision,
        mirrorRevision: createPageRevision(page),
        priority: 5,
        attempts: 0,
        nextRetryAt: Date.now() + IDLE_DELAY_MS,
        queuedAt: Date.now(),
        mirrorOnly: true,
      });
    }
    await this.store.replaceRecord(record);
    this.scheduleQueuePersist();
    this.schedule(IDLE_DELAY_MS);
  }

  private schedule(delayMs: number): void {
    if (this.disposed) return;
    if (this.scheduleTimer) clearTimeout(this.scheduleTimer);
    this.scheduleTimer = setTimeout(
      () => {
        this.scheduleTimer = null;
        if (this.activeDrainPromise) return;
        const drain = this.drain();
        this.activeDrainPromise = drain;
        void drain
          .catch((error: unknown) => {
            this.options.reportError("Linked workspace queue failed", error);
          })
          .finally(() => {
            if (this.activeDrainPromise === drain)
              this.activeDrainPromise = null;
          });
      },
      Math.max(0, delayMs),
    );
  }

  private async drain(): Promise<void> {
    if (this.disposed || this.running || this.relocating > 0) return;
    if (this.activeInteractions.size > 0) {
      this.schedule(250);
      return;
    }
    const readyItem = this.nextReadyItem();
    if (!readyItem) {
      this.finishDrainedConnections();
      this.scheduleNextRetry();
      return;
    }
    if (!this.nextReadyItem(true)) {
      this.schedule(
        Math.max(1, IDLE_DELAY_MS - (Date.now() - this.lastActivityAt)),
      );
      return;
    }
    this.running = true;
    const generation = this.generation;
    try {
      const workers = Array.from(
        { length: MAX_LINKED_WORKSPACE_SYNC_CONCURRENCY },
        (_, renderSlot) => this.runDrainWorker(renderSlot, generation),
      );
      this.emitStatuses();
      await Promise.all(workers);
    } finally {
      this.running = false;
      this.activeQueueKeys.clear();
      this.activeConnectionCounts.clear();
      this.scheduleQueuePersist();
      this.emitStatuses();
      this.scheduleSessionClose();
    }
    this.schedule(0);
  }

  private async runDrainWorker(
    renderSlot: number,
    generation: number,
  ): Promise<void> {
    while (!this.disposed && generation === this.generation) {
      const item = this.claimNextReadyItem();
      if (!item) return;
      try {
        await this.processClaimedItem(item, generation, renderSlot);
      } catch (error) {
        this.options.reportError(
          "Linked workspace worker failed to settle an item",
          error,
        );
        return;
      } finally {
        this.releaseClaimedItem(item);
        this.scheduleQueuePersist();
        this.emitStatuses();
      }
    }
  }

  private claimNextReadyItem(): LinkedSyncQueueItemV1 | null {
    const item = this.nextReadyItem(true);
    if (!item) return null;
    const key = queueKey(item.chapterId, item.pageId);
    this.activeQueueKeys.add(key);
    this.activeConnectionCounts.set(
      item.connectionId,
      (this.activeConnectionCounts.get(item.connectionId) ?? 0) + 1,
    );
    return item;
  }

  private releaseClaimedItem(item: LinkedSyncQueueItemV1): void {
    this.activeQueueKeys.delete(queueKey(item.chapterId, item.pageId));
    const remaining =
      (this.activeConnectionCounts.get(item.connectionId) ?? 1) - 1;
    if (remaining > 0) {
      this.activeConnectionCounts.set(item.connectionId, remaining);
    } else {
      this.activeConnectionCounts.delete(item.connectionId);
    }
  }

  private nextReadyItem(runnableOnly = false): LinkedSyncQueueItemV1 | null {
    const now = Date.now();
    return (
      [...this.queue.values()]
        .filter((item) => {
          const record = this.records.get(item.connectionId);
          return (
            record?.enabled === true &&
            !record.organization?.error &&
            !this.deletingChapters.has(item.chapterId) &&
            !this.deletingWorks.has(record.workId) &&
            item.attempts < RETRY_DELAYS_MS.length &&
            item.nextRetryAt <= now &&
            !this.activeQueueKeys.has(queueKey(item.chapterId, item.pageId)) &&
            (!runnableOnly || this.canRunDuringCurrentIdle(item))
          );
        })
        .sort(
          (left, right) =>
            right.priority - left.priority || left.queuedAt - right.queuedAt,
        )[0] ?? null
    );
  }

  private canRunDuringCurrentIdle(item: LinkedSyncQueueItemV1): boolean {
    if (Date.now() - this.lastActivityAt >= IDLE_DELAY_MS) return true;
    return (
      this.forceConnections.has(item.connectionId) &&
      this.lastActivityAt <= (this.forceRequestedAt.get(item.connectionId) ?? 0)
    );
  }

  private async processClaimedItem(
    item: LinkedSyncQueueItemV1,
    generation: number,
    renderSlot: number,
  ): Promise<void> {
    try {
      const record = this.records.get(item.connectionId);
      if (!record) return;
      await withLibraryContentEdit(
        [
          libraryStructureResource("chapter", item.chapterId, "read"),
          libraryStructureResource(
            "page",
            `${item.chapterId}/${item.pageId}`,
            "read",
          ),
          await outputPathResource(record.rootPath, true),
        ],
        async () => {
          const prepared = await this.runSerializedMetadata(() =>
            this.prepareItem(item, generation),
          );
          if (!prepared) {
            this.lastErrors.delete(item.connectionId);
            return;
          }
          try {
            const rendered = await this.renderPreparedItem(
              prepared,
              generation,
              renderSlot,
            );
            await this.runSerializedMetadata(() =>
              this.commitRenderedItem(rendered, generation),
            );
          } finally {
            prepared.release();
          }
          this.lastErrors.delete(item.connectionId);
        },
      );
    } catch (error) {
      await this.runSerializedMetadata(() => {
        this.settleItemFailure(item, generation, error);
      });
    }
  }

  private async prepareItem(
    item: LinkedSyncQueueItemV1,
    generation: number,
  ): Promise<PreparedLinkedSyncItem | null> {
    if (!this.isCurrentQueueItem(item)) return null;
    this.assertGeneration(generation);
    const record = this.records.get(item.connectionId);
    if (!record) throw new Error("연결 정보가 사라졌습니다.");
    await this.assertSourceUnchanged(record, item.pageId);
    this.assertGeneration(generation);
    // Most pages need no extra work between validation and retention. Capture
    // them under the read lock without reopening every page of the chapter.
    const currentPage = async () => {
      const chapter = await this.dependencies.openChapter(
        item.chapterId,
        record.workId,
      );
      this.assertGeneration(generation);
      const page = chapter.pages.find(
        (candidate) => candidate.id === item.pageId,
      );
      if (!page) throw new Error("동기화할 페이지를 찾지 못했습니다.");
      if (
        createPageVisualRevision(page) !== item.visualRevision ||
        createPageRevision(page) !== item.mirrorRevision
      )
        return null;
      return { chapter, page };
    };
    const initial = await withLibraryRead(async () => {
      const current = await currentPage();
      if (!current) return null;
      const { page } = current;
      const needsMask = Boolean(
        page.inpaintedImagePath && !page.inpaintMaskPath,
      );
      if (needsMask || page.outputBaseName) return { ...current, needsMask };
      return this.captureItem(record, item, page);
    });
    if (!initial) return this.refreshChangedItem(item);
    if (!("chapter" in initial)) return initial;

    // Mask migration can write to the library. Custom output names need
    // filesystem checks. Re-open after either operation before leasing files.
    const { chapter, page, needsMask } = initial;
    if (
      needsMask &&
      (await this.persistLegacyMaskIfNeeded(chapter, page, generation))
    ) {
      await this.queuePages(chapter.id, [page.id], {
        immediate: true,
        priority: item.priority,
      });
      return null;
    }

    if (page.outputBaseName)
      await validateLinkedPageOutputNames(this.records.values(), chapter);
    const latest = await withLibraryRead(async () => {
      const current = await currentPage();
      return current ? this.captureItem(record, item, current.page) : null;
    });
    return latest ?? this.refreshChangedItem(item);
  }

  private captureItem(
    record: LinkedWorkspaceRecordV1,
    item: LinkedSyncQueueItemV1,
    page: MangaPage,
  ): PreparedLinkedSyncItem {
    const needsRender =
      item.mirrorOnly !== true &&
      record.publishedRevisions[page.id] !== item.visualRevision;
    const result = needsRender
      ? resolveLinkedResultPath({
          rootPath: record.rootPath,
          sourceRelativePath: this.pageRelativePath(record, page),
          format: record.output.format,
        })
      : null;
    const resultRelativePath = record.resultRelativePaths?.[page.id];
    if (result && !resultRelativePath) {
      throw new Error("페이지의 결과 상대 경로가 없습니다.");
    }
    const pageSnapshot = structuredClone(page);
    return {
      item,
      page: pageSnapshot,
      recordId: record.id,
      rootPath: record.rootPath,
      output:
        result && resultRelativePath
          ? {
              ...result,
              path: resolvePathInside(record.rootPath, resultRelativePath),
              jpegQuality: record.output.jpegQuality,
              webpQuality: record.output.webpQuality,
            }
          : null,
      // Resolve potentially invalid output paths before acquiring an artifact lease.
      release: retainLibrarySnapshot(
        [],
        [
          pageSnapshot.imagePath,
          pageSnapshot.inpaintedImagePath,
          pageSnapshot.inpaintMaskPath,
        ].filter((path): path is string => Boolean(path)),
      ),
    };
  }

  private async renderPreparedItem(
    prepared: PreparedLinkedSyncItem,
    generation: number,
    renderSlot: number,
  ): Promise<RenderedLinkedSyncItem> {
    if (!prepared.output) return { ...prepared, content: null };
    const session = await this.getRenderSession(renderSlot);
    this.assertGeneration(generation);
    const content = await session.renderPage(prepared.page, {
      format: prepared.output.captureFormat,
      resolutionMode: "original",
      ...(prepared.output.captureFormat === "jpeg"
        ? { quality: prepared.output.jpegQuality }
        : prepared.output.captureFormat === "webp"
          ? { quality: prepared.output.webpQuality }
          : {}),
    });
    this.assertGeneration(generation);
    await writeBinaryFileAtomically(
      prepared.output.path,
      content,
      undefined,
      this.publicationForGeneration(generation),
    );
    return { ...prepared, content };
  }

  private async refreshChangedItem(item: LinkedSyncQueueItemV1): Promise<null> {
    if (this.isCurrentQueueItem(item))
      await this.queuePages(item.chapterId, [item.pageId], {
        priority: item.priority,
      });
    return null;
  }

  private async commitRenderedItem(
    rendered: RenderedLinkedSyncItem,
    generation: number,
  ): Promise<void> {
    const { item } = rendered;
    this.assertGeneration(generation);
    const record = this.records.get(rendered.recordId);
    if (!record) throw new Error("연결 정보가 사라졌습니다.");
    if (
      normalizeRootKey(record.rootPath) !== normalizeRootKey(rendered.rootPath)
    ) {
      throw new DOMException(
        "Automatic-save destination changed",
        "AbortError",
      );
    }
    const page = rendered.page;

    if (rendered.output && rendered.content) {
      const previousResult = record.artifacts[page.id]?.result;
      record.artifacts[page.id] = {
        ...record.artifacts[page.id],
        result: artifactFromBuffer(
          record.rootPath,
          rendered.output.path,
          rendered.content,
        ),
      };
      record.publishedRevisions[page.id] = item.visualRevision;
      if (
        previousResult &&
        !page.outputBaseName &&
        normalizeLinkedRelativePath(previousResult.path).toLowerCase() !==
          relativePathFromRoot(
            record.rootPath,
            rendered.output.path,
          ).toLowerCase() &&
        ![...this.records.values()].some(
          (candidate) =>
            sameFilePath(candidate.rootPath, record.rootPath) &&
            Object.values(candidate.resultRelativePaths ?? {}).some(
              (path) =>
                path.toLowerCase() === previousResult.path.toLowerCase(),
            ),
        )
      ) {
        await unlinkIfExists(
          resolvePathInside(record.rootPath, previousResult.path),
        );
      }
    }
    this.assertGeneration(generation);
    await this.publishInpaintingArtifacts(record, page, generation);
    this.assertGeneration(generation);
    record.updatedAt = new Date().toISOString();
    this.records.set(record.id, record);
    await this.store.replaceRecord(record);
    const key = queueKey(item.chapterId, item.pageId);
    this.publishedPages.set(key, page);
    if (this.isCurrentQueueItem(item)) this.queue.delete(key);
    try {
      if (!this.hasOtherPendingRootItem(record.rootPath, item)) {
        const published = await this.writeMirrorForRoot(
          record.rootPath,
          generation,
        );
        await this.markMirrorSnapshotPublished(published);
      }
    } catch (error) {
      if (!this.queue.has(key)) this.queue.set(key, item);
      throw error;
    }
  }

  private settleItemFailure(
    item: LinkedSyncQueueItemV1,
    generation: number,
    error: unknown,
  ): void {
    if (!this.isCurrentQueueItem(item)) return;
    if (
      generation !== this.generation ||
      error instanceof AppActivityBusyError ||
      isAbortError(error)
    ) {
      item.nextRetryAt = Date.now() + IDLE_DELAY_MS;
    } else {
      this.registerFailure(item, error);
    }
    this.queue.set(queueKey(item.chapterId, item.pageId), item);
  }

  private async runSerializedMetadata<T>(
    operation: () => Promise<T> | T,
  ): Promise<T> {
    const previous = this.metadataCommitTail;
    let release!: () => void;
    this.metadataCommitTail = new Promise<void>((resolveTail) => {
      release = resolveTail;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private async publishInpaintingArtifacts(
    record: LinkedWorkspaceRecordV1,
    page: MangaPage,
    generation: number,
  ): Promise<void> {
    const sourceRelativePath = this.pageRelativePath(record, page);
    const disambiguate = hasStemCollision(record, page.id, sourceRelativePath);
    const previous = record.artifacts[page.id] ?? {};
    const next = { ...previous };
    if (page.inpaintedImagePath) {
      const targetPath = resolveLinkedPngArtifactPath({
        rootPath: record.rootPath,
        directory: "inpainted",
        sourceRelativePath,
        disambiguateExtension: disambiguate,
      });
      if (
        !(await canReusePublishedArtifact({
          artifact: previous.inpainted,
          rootPath: record.rootPath,
          sourcePath: page.inpaintedImagePath,
          targetPath,
        }))
      ) {
        await copyFileAtomically(
          page.inpaintedImagePath,
          targetPath,
          undefined,
          this.publicationForGeneration(generation),
        );
        this.assertGeneration(generation);
        next.inpainted = {
          ...(await artifactFromFile(record.rootPath, targetPath)),
          sourcePath: page.inpaintedImagePath,
        };
        await removeReplacedArtifact(
          record.rootPath,
          previous.inpainted,
          next.inpainted.path,
          () => this.assertGeneration(generation),
        );
      }
    } else {
      await removeReplacedArtifact(
        record.rootPath,
        previous.inpainted,
        null,
        () => this.assertGeneration(generation),
      );
      delete next.inpainted;
    }
    if (page.inpaintMaskPath) {
      const targetPath = resolveLinkedPngArtifactPath({
        rootPath: record.rootPath,
        directory: "mask",
        sourceRelativePath,
        disambiguateExtension: disambiguate,
      });
      if (
        !(await canReusePublishedArtifact({
          artifact: previous.mask,
          rootPath: record.rootPath,
          sourcePath: page.inpaintMaskPath,
          targetPath,
        }))
      ) {
        await copyFileAtomically(
          page.inpaintMaskPath,
          targetPath,
          undefined,
          this.publicationForGeneration(generation),
        );
        this.assertGeneration(generation);
        next.mask = {
          ...(await artifactFromFile(record.rootPath, targetPath)),
          sourcePath: page.inpaintMaskPath,
        };
        await removeReplacedArtifact(
          record.rootPath,
          previous.mask,
          next.mask.path,
          () => this.assertGeneration(generation),
        );
      }
    } else {
      await removeReplacedArtifact(record.rootPath, previous.mask, null, () =>
        this.assertGeneration(generation),
      );
      delete next.mask;
    }
    record.artifacts[page.id] = next;
  }

  private async persistLegacyMaskIfNeeded(
    chapter: ChapterSnapshot,
    page: MangaPage,
    generation: number,
  ): Promise<boolean> {
    const derived = await deriveLegacyInpaintMask({
      page,
      decodeFallback: this.options.decodeImage,
    });
    if (!derived) return false;
    try {
      this.assertGeneration(generation);
      await this.dependencies.updatePagesAfterInpainting(
        chapter.id,
        [
          {
            ...page,
            inpaintMaskPath: derived.path,
            maskProvenance: derived.provenance,
            updatedAt: new Date().toISOString(),
          },
        ],
        {
          expectedTargets: [
            {
              chapterId: chapter.id,
              pageId: page.id,
              revision: createPageRevision(page),
            },
          ],
        },
      );
      return true;
    } catch (error) {
      return removeArtifactAfterFailure(derived.path, error);
    }
  }

  private async assertSourceUnchanged(
    record: LinkedWorkspaceRecordV1,
    pageId: string,
  ): Promise<void> {
    const relativePath = this.sourceRelativePath(record, pageId);
    const expected = record.sourceFingerprints[pageId];
    if (!relativePath || !expected) {
      await this.fallbackToManagedDestination(
        record,
        "자동 저장용 원본 복사본을 다시 만들었습니다.",
      );
      throw new DOMException("Recovered missing source copy", "AbortError");
    }
    const sourcePath = resolvePathInside(record.rootPath, relativePath);
    try {
      const metadata = await stat(sourcePath);
      if (
        metadata.isFile() &&
        metadata.size === expected.size &&
        Math.abs(metadata.mtimeMs - expected.mtimeMs) < 1
      ) {
        return;
      }
      const actual = await fingerprintFile(sourcePath);
      if (actual.sha256 !== expected.sha256) {
        await this.fallbackToManagedDestination(
          record,
          "지정한 저장 위치의 원본 복사본이 변경되어 기본 결과물 폴더로 전환했습니다.",
        );
        throw new DOMException("Recovered changed source copy", "AbortError");
      }
      if (
        actual.size !== expected.size ||
        Math.abs(actual.mtimeMs - expected.mtimeMs) >= 1
      ) {
        record.sourceFingerprints[pageId] = actual;
        await this.store.replaceRecord(record);
      }
    } catch (error) {
      if (isAbortError(error)) throw error;
      await this.fallbackToManagedDestination(
        record,
        "지정한 저장 위치를 사용할 수 없어 기본 결과물 폴더로 전환했습니다.",
      );
      throw new DOMException("Recovered unavailable destination", "AbortError");
    }
  }

  private async fallbackToManagedDestination(
    record: LinkedWorkspaceRecordV1,
    notice: string,
  ): Promise<void> {
    const chapter = await this.dependencies.openChapter(
      record.chapterId,
      record.workId,
    );
    const rootPath = await this.resolveManagedRoot(chapter);
    await assertOrCreateDestinationDirectory(rootPath, "managed");
    const pageRelativePaths = resolveOutputRelativePaths(chapter);
    const { sourceFingerprints, sourceRelativePaths, originalFingerprints } =
      await materializeRecoverySources({
        chapter,
        pageRelativePaths,
        rootPath,
      });
    record.rootPath = rootPath;
    record.destinationKind = "managed";
    record.pageRelativePaths = pageRelativePaths;
    record.resultRelativePaths = undefined;
    record.sourceRelativePaths = sourceRelativePaths;
    record.sourceFingerprints = sourceFingerprints;
    record.originalFingerprints = originalFingerprints;
    record.publishedRevisions = {};
    record.publishedMirrorRevisions = {};
    record.artifacts = {};
    this.reconcileResultRelativePaths(record, chapter);
    record.updatedAt = new Date().toISOString();
    this.records.set(record.id, record);
    this.lastErrors.delete(record.id);
    this.notices.set(record.id, notice);
    await this.store.replaceRecord(record);
    await this.queuePages(chapter.id, chapter.pageOrder, {
      priority: 40,
    });
    this.emitStatuses();
  }

  private async getRenderSession(
    renderSlot: number,
  ): Promise<PageExportRenderSession> {
    if (this.sessionCloseTimer) {
      clearTimeout(this.sessionCloseTimer);
      this.sessionCloseTimer = null;
    }
    const existing = this.renderSessions[renderSlot];
    if (existing) return existing;
    const session = await this.dependencies.createPageExportRenderSession({
      dataRoot: this.options.dataRoot,
      decodeFallback: this.options.decodeImage,
      lowPriority: true,
    });
    if (this.disposed) {
      session.close();
      throw new DOMException("Automatic-save service disposed", "AbortError");
    }
    this.renderSessions[renderSlot] = session;
    return session;
  }

  private cancelRenderSessions(message: string): void {
    if (this.sessionCloseTimer) {
      clearTimeout(this.sessionCloseTimer);
      this.sessionCloseTimer = null;
    }
    const sessions = this.renderSessions.filter(
      (session): session is PageExportRenderSession => Boolean(session),
    );
    this.renderSessions = [];
    for (const session of sessions) {
      try {
        session.cancel?.();
      } catch (error) {
        this.options.reportError(message, error);
      }
    }
  }

  private scheduleSessionClose(): void {
    if (this.renderSessions.length === 0 || this.sessionCloseTimer) return;
    this.sessionCloseTimer = setTimeout(() => {
      this.sessionCloseTimer = null;
      if (this.running) return;
      const sessions = this.renderSessions.filter(
        (session): session is PageExportRenderSession => Boolean(session),
      );
      this.renderSessions = [];
      for (const session of sessions) {
        try {
          session.close();
        } catch (error) {
          this.options.reportError(
            "Failed to close linked workspace renderer",
            error,
          );
        }
      }
    }, SESSION_IDLE_CLOSE_MS);
  }

  private async writeMirrorForRoot(
    rootPath: string,
    generation: number,
  ): Promise<Array<{ recordId: string; pageId: string; revision: string }>> {
    const records = [...this.records.values()].filter(
      (record) =>
        normalizeRootKey(record.rootPath) === normalizeRootKey(rootPath),
    );
    const chapters: LinkedMirrorChapter[] = [];
    const published: Array<{
      recordId: string;
      pageId: string;
      revision: string;
    }> = [];
    const library = await this.dependencies.listLibrary();
    const workTitles = new Map(
      library.works.map((work) => [work.id, work.title]),
    );
    for (const record of records) {
      const current = await this.dependencies.openChapter(
        record.chapterId,
        record.workId,
      );
      const chapter = {
        ...current,
        pages: current.pages.map(
          (page) =>
            this.publishedPages.get(queueKey(record.chapterId, page.id)) ??
            page,
        ),
      };
      for (const page of chapter.pages) {
        published.push({
          recordId: record.id,
          pageId: page.id,
          revision: createPageRevision(page),
        });
      }
      chapters.push(
        buildLinkedMirrorChapter(
          record,
          chapter,
          workTitles.get(chapter.workId) ?? basename(rootPath),
        ),
      );
    }
    await writeLinkedWorkspaceMirror({
      rootPath,
      appVersion: app.getVersion(),
      chapters,
      beforeCommit: () => this.assertGeneration(generation),
    });
    return published;
  }

  private async markMirrorSnapshotPublished(
    published: Array<{ recordId: string; pageId: string; revision: string }>,
  ): Promise<void> {
    const changedRecords = new Set<string>();
    for (const item of published) {
      const record = this.records.get(item.recordId);
      if (!record) continue;
      record.publishedMirrorRevisions[item.pageId] = item.revision;
      const key = queueKey(record.chapterId, item.pageId);
      if (!this.queue.has(key)) this.publishedPages.delete(key);
      record.updatedAt = new Date().toISOString();
      changedRecords.add(record.id);
    }
    for (const recordId of changedRecords) {
      const record = this.records.get(recordId);
      if (record) await this.store.replaceRecord(record);
    }
  }

  private hasOtherPendingRootItem(
    rootPath: string,
    current: LinkedSyncQueueItemV1,
  ): boolean {
    return [...this.queue.values()].some((item) => {
      if (
        item.chapterId === current.chapterId &&
        item.pageId === current.pageId
      ) {
        return false;
      }
      const record = this.records.get(item.connectionId);
      return (
        record?.enabled === true &&
        normalizeRootKey(record.rootPath) === normalizeRootKey(rootPath) &&
        item.attempts < RETRY_DELAYS_MS.length
      );
    });
  }

  private async reconcilePersistedRecords(): Promise<void> {
    const now = Date.now();
    const missingMirrors = new Map<string, boolean>();
    recordLoop: for (const record of this.records.values()) {
      if (record.organization?.error) continue;
      const startupCache = this.options.startupCache;
      const before =
        this.pendingCount(record.id) === 0
          ? ((await startupCache?.capture(record)) ?? null)
          : null;
      if (startupCache?.matches(record.id, before)) continue;
      let chapter: ChapterSnapshot;
      try {
        chapter = await this.dependencies.openChapter(
          record.chapterId,
          record.workId,
        );
      } catch (error) {
        this.lastErrors.set(
          record.id,
          error instanceof Error ? error.message : String(error),
        );
        continue;
      }
      if (!record.destinationKind) {
        await this.fallbackToManagedDestination(
          record,
          "이전 자동 저장 설정을 기본 결과물 폴더로 옮겼습니다.",
        );
        continue;
      }
      let recordChanged =
        (await this.registerAddedSources(record, chapter)).length > 0;
      recordChanged =
        this.reconcileResultRelativePaths(record, chapter) || recordChanged;
      for (const page of chapter.pages) {
        const sourceState = await inspectConnectedSource(record, page.id);
        if (sourceState === "changed") {
          await this.fallbackToManagedDestination(
            record,
            "지정한 저장 위치를 사용할 수 없어 기본 결과물 폴더로 전환했습니다.",
          );
          continue recordLoop;
        }
        if (sourceState) {
          record.sourceFingerprints[page.id] = sourceState;
          recordChanged = true;
        }
      }
      try {
        const recoverySources = await materializeRecoverySources({
          chapter,
          pageRelativePaths: record.pageRelativePaths,
          previousRecord: record,
          rootPath: record.rootPath,
        });
        if (
          JSON.stringify(record.sourceRelativePaths ?? {}) !==
            JSON.stringify(recoverySources.sourceRelativePaths) ||
          JSON.stringify(record.sourceFingerprints) !==
            JSON.stringify(recoverySources.sourceFingerprints) ||
          JSON.stringify(record.originalFingerprints) !==
            JSON.stringify(recoverySources.originalFingerprints)
        ) {
          record.originalFingerprints = recoverySources.originalFingerprints;
          record.sourceRelativePaths = recoverySources.sourceRelativePaths;
          record.sourceFingerprints = recoverySources.sourceFingerprints;
          recordChanged = true;
        }
      } catch (error) {
        this.options.reportError(
          "Failed to normalize linked workspace recovery sources",
          error,
        );
        await this.fallbackToManagedDestination(
          record,
          "복구용 원본 경로를 안전하게 교정할 수 없어 기본 결과물 폴더로 전환했습니다.",
        );
        continue recordLoop;
      }
      const rootKey = normalizeRootKey(record.rootPath);
      let mirrorMissing = missingMirrors.get(rootKey);
      if (mirrorMissing === undefined) {
        mirrorMissing = !(await fileExists(
          resolvePathInside(
            record.rootPath,
            buildLinkedMirrorFileName(record.rootPath),
          ),
        ));
        missingMirrors.set(rootKey, mirrorMissing);
      }
      for (const page of chapter.pages) {
        const visualRevision = createPageVisualRevision(page);
        const mirrorRevision = createPageRevision(page);
        const key = queueKey(chapter.id, page.id);
        const pending = this.queue.get(key);
        const artifacts = record.artifacts[page.id];
        const resultMissing = record.publishedRevisions[page.id]
          ? !(await publishedArtifactExists(record.rootPath, artifacts?.result))
          : false;
        const inpaintedStale = page.inpaintedImagePath
          ? !(await reusableSourceArtifactExists(
              record.rootPath,
              artifacts?.inpainted,
              page.inpaintedImagePath,
            ))
          : Boolean(artifacts?.inpainted);
        const maskStale = page.inpaintMaskPath
          ? !(await reusableSourceArtifactExists(
              record.rootPath,
              artifacts?.mask,
              page.inpaintMaskPath,
            ))
          : Boolean(artifacts?.mask);
        const visualStale =
          resultMissing ||
          (Boolean(artifacts?.result) &&
            record.publishedRevisions[page.id] !== visualRevision) ||
          inpaintedStale ||
          maskStale ||
          (Boolean(pending) &&
            pending?.mirrorOnly !== true &&
            record.publishedRevisions[page.id] !== visualRevision) ||
          (Boolean(record.publishedRevisions[page.id]) &&
            record.publishedRevisions[page.id] !== visualRevision);
        const mirrorStale =
          mirrorMissing ||
          record.publishedMirrorRevisions[page.id] !== mirrorRevision;
        if (!visualStale && !mirrorStale) {
          this.queue.delete(key);
          continue;
        }
        if (
          pending?.visualRevision === visualRevision &&
          pending.mirrorRevision === mirrorRevision
        )
          continue;
        this.queue.set(key, {
          connectionId: record.id,
          chapterId: chapter.id,
          pageId: page.id,
          visualRevision,
          mirrorRevision,
          priority: 20,
          attempts: 0,
          nextRetryAt: now + IDLE_DELAY_MS,
          queuedAt: now,
          ...(!visualStale ? { mirrorOnly: true } : {}),
        });
      }
      if (recordChanged) await this.store.replaceRecord(record);
      if (
        startupCache &&
        before !== null &&
        this.pendingCount(record.id) === 0
      ) {
        startupCache.remember(
          record.id,
          before,
          await startupCache.capture(record),
        );
      }
    }
  }

  private async cleanupInterruptedWrites(): Promise<void> {
    const roots = new Set(
      [...this.records.values()].map((record) =>
        normalizeRootKey(record.rootPath),
      ),
    );
    for (const rootPath of roots) {
      try {
        await cleanupLinkedWorkspaceTemporaryFiles(rootPath);
      } catch (error) {
        this.options.reportError(
          "Failed to clean interrupted linked workspace writes",
          error,
        );
      }
    }
  }

  private publicationForGeneration(generation: number) {
    return { beforeAttempt: async () => this.assertGeneration(generation) };
  }

  private registerFailure(item: LinkedSyncQueueItemV1, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.lastErrors.set(item.connectionId, message);
    item.attempts += 1;
    (this.options.reportOutputFailure ?? this.options.reportError)(
      "Linked workspace page sync failed",
      {
        connectionId: item.connectionId,
        chapterId: item.chapterId,
        pageId: item.pageId,
        attempt: item.attempts,
        error,
      },
    );
    item.nextRetryAt =
      item.attempts >= RETRY_DELAYS_MS.length
        ? Number.MAX_SAFE_INTEGER
        : Date.now() + RETRY_DELAYS_MS[item.attempts - 1];
    item.priority = Math.max(0, item.priority - 1);
  }

  private finishDrainedConnections(): void {
    for (const connectionId of [...this.forceConnections]) {
      if (this.pendingCount(connectionId) === 0) {
        this.forceConnections.delete(connectionId);
        this.forceRequestedAt.delete(connectionId);
        const record = this.records.get(connectionId);
        if (record) {
          void this.openResultDirectory(record, 0).then(
            (result) => this.resolveDrainWaiters(connectionId, result),
            (error: unknown) => {
              this.resolveDrainWaiters(connectionId, {
                status: "failed",
                message: error instanceof Error ? error.message : String(error),
              });
              this.options.reportError(
                "Failed to open linked results directory",
                error,
              );
            },
          );
        }
      } else if (this.hasTerminalFailure(connectionId)) {
        this.forceConnections.delete(connectionId);
        this.forceRequestedAt.delete(connectionId);
        this.resolveDrainWaiters(connectionId, {
          status: "failed",
          message:
            this.lastErrors.get(connectionId) ??
            "결과물 동기화에 실패했습니다.",
        });
      }
    }
  }

  private async openResultDirectory(
    record: LinkedWorkspaceRecordV1,
    syncedPages: number,
  ): Promise<ViewLinkedResultsResult> {
    return this.runSerializedMetadata(async () => {
      // A title change may have moved the folder while output was preparing.
      const current = this.records.get(record.id);
      if (!current)
        return { status: "failed", message: "결과 폴더를 찾을 수 없습니다." };
      let directory = resolvePathInside(
        current.rootPath,
        "result/.probe",
      ).replace(/[\\/]\.probe$/, "");
      if (current.organization?.error) {
        if (!(await linkedPathExists(directory))) directory = current.rootPath;
        if (!(await linkedPathExists(directory)))
          return { status: "failed", message: "결과 폴더를 찾을 수 없습니다." };
      } else await mkdir(directory, { recursive: true });
      const error = await shell.openPath(directory);
      return error
        ? { status: "failed", message: error }
        : { status: "opened", syncedPages };
    });
  }

  private resolveDrainWaiters(
    connectionId: string,
    result: ViewLinkedResultsResult,
  ): void {
    const remaining: DrainWaiter[] = [];
    for (const waiter of this.drainWaiters) {
      if (waiter.connectionId !== connectionId) {
        remaining.push(waiter);
        continue;
      }
      waiter.resolve(
        result.status === "opened"
          ? { ...result, syncedPages: waiter.initialCount }
          : result,
      );
    }
    this.drainWaiters = remaining;
  }

  async validatePageOrganization(chapter: ChapterSnapshot): Promise<void> {
    await validateLinkedPageOutputNames(this.records.values(), chapter);
  }

  private findRecordByChapter(
    chapterId: string,
  ): LinkedWorkspaceRecordV1 | null {
    return (
      [...this.records.values()].find(
        (record) => record.chapterId === chapterId,
      ) ?? null
    );
  }

  private reconcileResultRelativePaths(
    record: LinkedWorkspaceRecordV1,
    chapter: ChapterSnapshot,
  ): boolean {
    const used = new Set<string>();
    for (const other of this.records.values()) {
      if (
        other.id === record.id ||
        !sameFilePath(other.rootPath, record.rootPath)
      )
        continue;
      for (const path of Object.values(other.resultRelativePaths ?? {})) {
        used.add(path.toLowerCase());
      }
    }
    const preferred: Record<string, string> = {};
    for (const page of chapter.pages) {
      const sourceRelativePath = linkedPageResultSource(record, page);
      if (!sourceRelativePath) continue;
      const result = resolveLinkedResultPath({
        rootPath: record.rootPath,
        sourceRelativePath,
        format: record.output.format,
      });
      preferred[page.id] = relativePathFromRoot(record.rootPath, result.path);
    }
    const paths: Record<string, string> = {};
    for (const [pageId, path] of Object.entries(preferred)) {
      const previous = record.resultRelativePaths?.[pageId];
      if (
        previous &&
        previous.startsWith("result/") &&
        (!chapter.pages.find((page) => page.id === pageId)?.outputBaseName ||
          previous === path) &&
        extname(previous).toLowerCase() === extname(path).toLowerCase() &&
        !used.has(previous.toLowerCase())
      ) {
        paths[pageId] = makeUniqueRelativePath(previous, used);
      }
    }
    for (const [pageId, path] of Object.entries(preferred)) {
      if (paths[pageId]) continue;
      if (chapter.pages.find((page) => page.id === pageId)?.outputBaseName) {
        if (used.has(path.toLowerCase()))
          throw new Error(`출력 이름이 겹칩니다: ${path}`);
        paths[pageId] = path;
        used.add(path.toLowerCase());
      } else paths[pageId] = makeUniqueRelativePath(path, used);
    }
    let changed =
      JSON.stringify(record.resultRelativePaths ?? {}) !==
      JSON.stringify(paths);
    const previousOwners = new Map<string, number>();
    for (const page of chapter.pages) {
      const path = record.artifacts[page.id]?.result?.path.toLowerCase();
      if (path) previousOwners.set(path, (previousOwners.get(path) ?? 0) + 1);
    }
    for (const [pageId, path] of Object.entries(paths)) {
      const previous = record.artifacts[pageId]?.result?.path.toLowerCase();
      if (
        record.publishedRevisions[pageId] &&
        (previous !== path.toLowerCase() ||
          (previousOwners.get(previous ?? "") ?? 0) > 1)
      ) {
        delete record.publishedRevisions[pageId];
        changed = true;
      }
    }
    record.resultRelativePaths = paths;
    return changed;
  }

  private async registerAddedSources(
    record: LinkedWorkspaceRecordV1,
    chapter: ChapterSnapshot,
  ): Promise<MangaPage[]> {
    const pages = chapter.pages.filter(
      (page) => !record.pageRelativePaths[page.id],
    );
    if (!pages.length) return [];
    const pageRelativePaths = { ...record.pageRelativePaths };
    const used = new Set(
      Object.values(pageRelativePaths).map((path) => path.toLowerCase()),
    );
    for (const [id, path] of Object.entries(
      resolveOutputRelativePaths({ ...chapter, pages }),
    ))
      pageRelativePaths[id] = makeUniqueRelativePath(path, used);
    const sources = await materializeRecoverySources({
      chapter,
      pageRelativePaths,
      previousRecord: record,
      rootPath: record.rootPath,
    });
    Object.assign(record, sources, { pageRelativePaths });
    return pages;
  }

  private pageRelativePath(
    record: LinkedWorkspaceRecordV1,
    page: MangaPage,
  ): string {
    const value = record.pageRelativePaths[page.id];
    if (!value) throw new Error("페이지의 원본 상대 경로가 없습니다.");
    return value;
  }

  private sourceRelativePath(
    record: LinkedWorkspaceRecordV1,
    pageId: string,
  ): string | null {
    return (
      record.sourceRelativePaths?.[pageId] ??
      record.pageRelativePaths[pageId] ??
      null
    );
  }

  private pendingCount(connectionId: string): number {
    return [...this.queue.values()].filter(
      (item) => item.connectionId === connectionId,
    ).length;
  }

  private hasTerminalFailure(connectionId: string): boolean {
    return [...this.queue.values()].some(
      (item) =>
        item.connectionId === connectionId &&
        item.attempts >= RETRY_DELAYS_MS.length,
    );
  }

  private isCurrentQueueItem(item: LinkedSyncQueueItemV1): boolean {
    const current = this.queue.get(queueKey(item.chapterId, item.pageId));
    return (
      current?.visualRevision === item.visualRevision &&
      current.mirrorRevision === item.mirrorRevision
    );
  }

  private assertGeneration(generation: number): void {
    if (generation !== this.generation || this.disposed) {
      throw new DOMException("Aborted", "AbortError");
    }
  }

  private scheduleNextRetry(): void {
    const nextRetryAt = [...this.queue.values()]
      .filter((item) => {
        const record = this.records.get(item.connectionId);
        return (
          record?.enabled === true &&
          !record.organization?.error &&
          item.attempts < RETRY_DELAYS_MS.length
        );
      })
      .reduce(
        (earliest, item) => Math.min(earliest, item.nextRetryAt),
        Number.POSITIVE_INFINITY,
      );
    if (Number.isFinite(nextRetryAt)) {
      this.schedule(Math.max(0, nextRetryAt - Date.now()));
    }
  }

  private scheduleQueuePersist(): void {
    if (this.queuePersistTimer) return;
    this.queuePersistTimer = setTimeout(() => {
      this.queuePersistTimer = null;
      void this.persistQueue().catch((error: unknown) =>
        this.options.reportError(
          "Failed to persist linked workspace queue",
          error,
        ),
      );
    }, 250);
  }

  private async persistQueue(): Promise<void> {
    await this.store.replaceQueueItems([...this.queue.values()]);
  }

  private emitStatuses(): void {
    const window = this.options.getMainWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.send(
      ipcEventContracts.linkedWorkspaceStatusChanged.channel,
      {
        statuses: this.listStatuses(),
      },
    );
  }

  private clearTimers(): void {
    if (this.scheduleTimer) clearTimeout(this.scheduleTimer);
    if (this.queuePersistTimer) clearTimeout(this.queuePersistTimer);
    if (this.sessionCloseTimer) clearTimeout(this.sessionCloseTimer);
    this.scheduleTimer = null;
    this.queuePersistTimer = null;
    this.sessionCloseTimer = null;
  }
}

function unlinkedStatus(chapterId: string): LinkedWorkspaceStatus {
  return {
    chapterId,
    state: "unlinked",
    pendingCount: 0,
    failedCount: 0,
  };
}

function queueKey(chapterId: string, pageId: string): string {
  return `${chapterId}:${pageId}`;
}

function resolveOutputRelativePaths(
  chapter: ChapterSnapshot,
): Record<string, string> {
  const result: Record<string, string> = {};
  const used = new Set<string>();
  for (const [index, page] of chapter.pages.entries()) {
    const candidates = [
      page.sourceRelativePath,
      page.sourceFileName,
      page.name,
    ].filter((value): value is string => Boolean(value));
    let relativePath: string | null = null;
    for (const candidate of candidates) {
      try {
        relativePath = normalizeLinkedRelativePath(candidate);
        break;
      } catch (error) {
        void error;
      }
    }
    relativePath ??= `page-${String(index + 1).padStart(4, "0")}${extname(page.imagePath) || ".png"}`;
    result[page.id] = makeUniqueRelativePath(relativePath, used);
  }
  return result;
}

async function materializeRecoverySources({
  chapter,
  pageRelativePaths,
  previousRecord,
  rootPath,
}: {
  chapter: ChapterSnapshot;
  pageRelativePaths: Record<string, string>;
  previousRecord?: LinkedWorkspaceRecordV1;
  rootPath: string;
}): Promise<{
  sourceFingerprints: LinkedWorkspaceRecordV1["sourceFingerprints"];
  sourceRelativePaths: Record<string, string>;
  originalFingerprints: NonNullable<
    LinkedWorkspaceRecordV1["originalFingerprints"]
  >;
}> {
  const sourceFingerprints: LinkedWorkspaceRecordV1["sourceFingerprints"] = {};
  const sourceRelativePaths: Record<string, string> = {};
  const originalFingerprints: NonNullable<
    LinkedWorkspaceRecordV1["originalFingerprints"]
  > = {};
  const usedSourceRelativePaths = new Set<string>();
  const extensions = new Map<
    string,
    Awaited<ReturnType<typeof resolveRecoveryImageExtension>>
  >();
  for (const page of chapter.pages)
    extensions.set(
      page.id,
      await resolveRecoveryImageExtension(page.imagePath),
    );
  // Reserve existing paths before allocating inserted pages, regardless of page order.
  for (const page of chapter.pages) {
    const previous = previousRecord?.sourceRelativePaths?.[page.id];
    if (
      previous?.startsWith("originals/") &&
      extname(previous).toLowerCase() === extensions.get(page.id) &&
      !usedSourceRelativePaths.has(previous.toLowerCase())
    )
      sourceRelativePaths[page.id] = makeUniqueRelativePath(
        previous,
        usedSourceRelativePaths,
      );
  }
  for (const page of chapter.pages) {
    const outputRelativePath = pageRelativePaths[page.id];
    if (!outputRelativePath) continue;
    const sourceRelativePath =
      sourceRelativePaths[page.id] ??
      makeUniqueRelativePath(
        `originals/${replaceRelativePathExtension(
          outputRelativePath,
          extensions.get(page.id) ?? ".png",
        )}`,
        usedSourceRelativePaths,
      );
    const targetPath = resolvePathInside(rootPath, sourceRelativePath);
    const cached = previousRecord?.originalFingerprints?.[page.id];
    const sourceFingerprint = await fingerprintFile(
      page.imagePath,
      cached?.path === page.imagePath ? cached : undefined,
    );
    originalFingerprints[page.id] = {
      ...sourceFingerprint,
      path: page.imagePath,
    };
    const previousRelativePath = previousRecord
      ? (previousRecord.sourceRelativePaths?.[page.id] ??
        previousRecord.pageRelativePaths[page.id])
      : undefined;
    sourceFingerprints[page.id] = await materializeRecoverySourceFile({
      page,
      previousExpectedFingerprint: previousRecord?.sourceFingerprints[page.id],
      previousPath: previousRelativePath
        ? resolvePathInside(rootPath, previousRelativePath)
        : undefined,
      sourceFingerprint,
      targetPath,
    });
    sourceRelativePaths[page.id] = sourceRelativePath;
  }
  return { sourceFingerprints, sourceRelativePaths, originalFingerprints };
}

async function materializeRecoverySourceFile({
  page,
  previousExpectedFingerprint,
  previousPath,
  sourceFingerprint,
  targetPath,
}: {
  page: MangaPage;
  previousExpectedFingerprint?: LinkedWorkspaceRecordV1["sourceFingerprints"][string];
  previousPath?: string;
  sourceFingerprint: LinkedWorkspaceRecordV1["sourceFingerprints"][string];
  targetPath: string;
}): Promise<LinkedWorkspaceRecordV1["sourceFingerprints"][string]> {
  const targetFingerprint = await fingerprintFileIfPresent(
    targetPath,
    previousPath && sameFilePath(previousPath, targetPath)
      ? previousExpectedFingerprint
      : undefined,
  );
  if (targetFingerprint?.sha256 === sourceFingerprint.sha256)
    return targetFingerprint;

  const previousFingerprint = previousPath
    ? await fingerprintFileIfPresent(previousPath)
    : null;
  if (
    previousFingerprint &&
    previousExpectedFingerprint &&
    previousFingerprint.sha256 !== previousExpectedFingerprint.sha256
  ) {
    throw new Error(
      `사용자가 변경한 복구용 원본은 자동으로 덮어쓸 수 없습니다: ${page.name}`,
    );
  }

  const targetWasRecorded = Boolean(
    previousPath && sameFilePath(previousPath, targetPath),
  );
  if (targetFingerprint && !targetWasRecorded) {
    throw new Error(
      `교정할 복구용 원본 경로에 다른 파일이 있습니다: ${page.name}`,
    );
  }
  if (
    targetFingerprint &&
    targetWasRecorded &&
    previousExpectedFingerprint &&
    targetFingerprint.sha256 !== previousExpectedFingerprint.sha256
  ) {
    throw new Error(
      `사용자가 변경한 복구용 원본은 자동으로 덮어쓸 수 없습니다: ${page.name}`,
    );
  }

  if (
    !targetFingerprint &&
    previousPath &&
    !sameFilePath(previousPath, targetPath) &&
    previousFingerprint?.sha256 === sourceFingerprint.sha256
  ) {
    await mkdir(dirname(targetPath), { recursive: true });
    await rename(previousPath, targetPath);
    return fingerprintFile(targetPath);
  }
  await copyFileAtomically(page.imagePath, targetPath);
  return fingerprintFile(targetPath);
}

async function resolveRecoveryImageExtension(
  imagePath: string,
): Promise<".jpeg" | ".jpg" | ".png" | ".webp"> {
  try {
    const metadata = await probeImageFile(imagePath, basename(imagePath));
    if (metadata.format === "png") return ".png";
    if (metadata.format === "webp") return ".webp";
    return extname(imagePath).toLowerCase() === ".jpeg" ? ".jpeg" : ".jpg";
  } catch (error) {
    if (!isInvalidImageHeaderError(error)) throw error;
    const extension = extname(imagePath).toLowerCase();
    if (
      extension === ".jpeg" ||
      extension === ".jpg" ||
      extension === ".png" ||
      extension === ".webp"
    ) {
      return extension;
    }
    return ".png";
  }
}

function replaceRelativePathExtension(
  relativePath: string,
  extension: ".jpeg" | ".jpg" | ".png" | ".webp",
): string {
  const currentExtension = extname(relativePath);
  return `${relativePath.slice(0, relativePath.length - currentExtension.length)}${extension}`;
}

async function assertOrCreateDestinationDirectory(
  rootPath: string,
  destinationKind: LinkedWorkspaceDestinationKind,
): Promise<void> {
  if (destinationKind === "managed") {
    await mkdir(rootPath, { recursive: true });
    return;
  }
  const metadata = await stat(rootPath);
  if (!metadata.isDirectory()) {
    throw new Error("자동 저장 위치가 폴더가 아닙니다.");
  }
}

type ManagedDestinationOwnership = "available" | "owned" | "occupied";

async function inspectManagedDestination(
  rootPath: string,
  chapterId: string,
): Promise<ManagedDestinationOwnership> {
  let entries: string[];
  try {
    entries = await readdir(rootPath);
  } catch (error) {
    if (isMissingFileError(error)) return "available";
    throw error;
  }
  if (entries.length === 0) return "available";
  try {
    const mirror = JSON.parse(
      await readFile(
        resolvePathInside(rootPath, buildLinkedMirrorFileName(rootPath)),
        "utf8",
      ),
    ) as unknown;
    if (
      isRecordValue(mirror) &&
      Array.isArray(mirror.chapters) &&
      mirror.chapters.some(
        (chapter) => isRecordValue(chapter) && chapter.id === chapterId,
      )
    ) {
      return "owned";
    }
  } catch (error) {
    if (!isMissingFileError(error) && !(error instanceof SyntaxError)) {
      throw error;
    }
  }
  return "occupied";
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function makeUniqueRelativePath(preferred: string, used: Set<string>): string {
  const normalized = normalizeLinkedRelativePath(preferred);
  const key = normalized.toLowerCase();
  if (!used.has(key)) {
    used.add(key);
    return normalized;
  }
  const extension = extname(normalized);
  const stem = normalized.slice(0, normalized.length - extension.length);
  let suffix = 2;
  while (true) {
    const candidate = `${stem} (${suffix})${extension}`;
    const candidateKey = candidate.toLowerCase();
    if (!used.has(candidateKey)) {
      used.add(candidateKey);
      return candidate;
    }
    suffix += 1;
  }
}

async function fingerprintFileIfPresent(
  filePath: string,
  previous?: LinkedWorkspaceRecordV1["sourceFingerprints"][string],
): Promise<Awaited<ReturnType<typeof fingerprintFile>> | null> {
  try {
    return await fingerprintFile(filePath, previous);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      return null;
    }
    throw error;
  }
}

function safeResultPathSegment(value: string, fallback: string): string {
  const normalized = value
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/[. ]+$/g, "")
    .slice(0, 80);
  const safe = normalized || fallback;
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(safe)
    ? `_${safe}`
    : safe;
}

function artifactFromBuffer(
  rootPath: string,
  filePath: string,
  content: Buffer,
): LinkedMirrorArtifact {
  return {
    path: relativePathFromRoot(rootPath, filePath),
    bytes: content.byteLength,
    sha256: fingerprintBuffer(content),
  };
}

async function artifactFromFile(
  rootPath: string,
  filePath: string,
): Promise<LinkedMirrorArtifact> {
  const fingerprint = await fingerprintFile(filePath);
  return {
    path: relativePathFromRoot(rootPath, filePath),
    bytes: fingerprint.size,
    sha256: fingerprint.sha256,
  };
}

async function canReusePublishedArtifact({
  artifact,
  rootPath,
  sourcePath,
  targetPath,
}: {
  artifact: (LinkedMirrorArtifact & { sourcePath?: string }) | undefined;
  rootPath: string;
  sourcePath: string;
  targetPath: string;
}): Promise<boolean> {
  if (
    !artifact?.sourcePath ||
    !sameFilePath(artifact.sourcePath, sourcePath) ||
    normalizeLinkedRelativePath(artifact.path).toLowerCase() !==
      relativePathFromRoot(rootPath, targetPath).toLowerCase()
  ) {
    return false;
  }
  try {
    const metadata = await stat(targetPath);
    return metadata.isFile() && metadata.size === artifact.bytes;
  } catch (error) {
    void error;
    return false;
  }
}

async function removeReplacedArtifact(
  rootPath: string,
  previous: (LinkedMirrorArtifact & { sourcePath?: string }) | undefined,
  nextRelativePath: string | null,
  assertCurrent: () => void,
): Promise<void> {
  if (!previous) return;
  if (
    nextRelativePath &&
    normalizeLinkedRelativePath(previous.path).toLowerCase() ===
      normalizeLinkedRelativePath(nextRelativePath).toLowerCase()
  ) {
    return;
  }
  assertCurrent();
  await unlinkIfExists(resolvePathInside(rootPath, previous.path));
}

function sameFilePath(left: string, right: string): boolean {
  const resolvedLeft = resolve(left);
  const resolvedRight = resolve(right);
  return process.platform === "win32"
    ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
    : resolvedLeft === resolvedRight;
}

async function inspectConnectedSource(
  record: LinkedWorkspaceRecordV1,
  pageId: string,
): Promise<
  "changed" | LinkedWorkspaceRecordV1["sourceFingerprints"][string] | null
> {
  const relativePath =
    record.sourceRelativePaths?.[pageId] ?? record.pageRelativePaths[pageId];
  const expected = record.sourceFingerprints[pageId];
  if (!relativePath || !expected) return "changed";
  const filePath = resolvePathInside(record.rootPath, relativePath);
  let metadata: Awaited<ReturnType<typeof stat>>;
  try {
    metadata = await stat(filePath);
  } catch (error) {
    void error;
    return "changed";
  }
  if (!metadata.isFile()) return "changed";
  if (
    metadata.size === expected.size &&
    Math.abs(metadata.mtimeMs - expected.mtimeMs) < 1
  ) {
    return null;
  }
  const actual = await fingerprintFile(filePath);
  return actual.sha256 === expected.sha256 ? actual : "changed";
}

async function reusableSourceArtifactExists(
  rootPath: string,
  artifact: (LinkedMirrorArtifact & { sourcePath?: string }) | undefined,
  sourcePath: string,
): Promise<boolean> {
  return Boolean(
    artifact?.sourcePath &&
    sameFilePath(artifact.sourcePath, sourcePath) &&
    (await publishedArtifactExists(rootPath, artifact)),
  );
}

async function inspectPageArtifacts(
  record: LinkedWorkspaceRecordV1,
  page: MangaPage,
): Promise<{
  resultCurrent: boolean;
  inpaintedCurrent: boolean;
  maskCurrent: boolean;
}> {
  const artifacts = record.artifacts[page.id];
  const [resultCurrent, inpaintedCurrent, maskCurrent] = await Promise.all([
    publishedArtifactExists(record.rootPath, artifacts?.result),
    page.inpaintedImagePath
      ? reusableSourceArtifactExists(
          record.rootPath,
          artifacts?.inpainted,
          page.inpaintedImagePath,
        )
      : Promise.resolve(!artifacts?.inpainted),
    page.inpaintMaskPath
      ? reusableSourceArtifactExists(
          record.rootPath,
          artifacts?.mask,
          page.inpaintMaskPath,
        )
      : Promise.resolve(!artifacts?.mask),
  ]);
  return { resultCurrent, inpaintedCurrent, maskCurrent };
}

async function publishedArtifactExists(
  rootPath: string,
  artifact: LinkedMirrorArtifact | undefined,
): Promise<boolean> {
  if (!artifact) return false;
  try {
    const metadata = await stat(resolvePathInside(rootPath, artifact.path));
    return metadata.isFile() && metadata.size === artifact.bytes;
  } catch (error) {
    void error;
    return false;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile();
  } catch (error) {
    void error;
    return false;
  }
}

function normalizeRootKey(rootPath: string): string {
  const value = resolve(rootPath);
  return process.platform === "win32" ? value.toLowerCase() : value;
}

function isMissingFileError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function overlappingResultRoots(left: string, right: string): boolean {
  return resultRootContains(left, right) || resultRootContains(right, left);
}

function resultRootContains(left: string, right: string): boolean {
  const a = resolve(left).replaceAll("\\", "/").toLowerCase();
  const b = resolve(right).replaceAll("\\", "/").toLowerCase();
  return a === b || b.startsWith(`${a}/`);
}

async function waitForSettled(
  operation: Promise<unknown>,
  timeoutMs: number,
): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | null = null;
  await Promise.race([
    operation.then(
      () => undefined,
      () => undefined,
    ),
    new Promise<void>((resolveTimeout) => {
      timeout = setTimeout(resolveTimeout, timeoutMs);
    }),
  ]);
  if (timeout) clearTimeout(timeout);
}
