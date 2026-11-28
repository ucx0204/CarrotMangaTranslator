import type {
  BackupPreview,
  BackupRestoreChoice,
  BackupProgress,
  BackupStatus,
  BackupUiPreferences,
  GlossaryTargets,
} from "../../shared/environmentBackup";

export type EnvironmentBackupPorts = {
  receipt: () => Promise<BackupStatus["restored"]>;
  discard: (id: string) => Promise<void>;
  status: () => Promise<BackupStatus>;
  pickExport: () => Promise<string | null>;
  pickImport: () => Promise<string | null>;
  exclusive: <T>(
    kind:
      | "environment-backup"
      | "environment-backup-preview"
      | "environment-restore",
    action: (
      signal: AbortSignal,
      progress: BackupProgress,
      seal: () => void,
    ) => Promise<T>,
  ) => Promise<T>;
  export: (
    target: string,
    ui: BackupUiPreferences,
    signal: AbortSignal,
    progress: BackupProgress,
  ) => Promise<void>;
  preview: (
    archive: string,
    signal: AbortSignal,
    progress: BackupProgress,
  ) => Promise<BackupPreview>;
  prepareRecovery: (id: string, signal: AbortSignal) => Promise<string>;
  previewRecovery: (
    id: string,
    signal: AbortSignal,
    progress: BackupProgress,
  ) => Promise<BackupPreview>;
  addWorks: (
    id: string,
    workIds: string[],
    signal: AbortSignal,
    progress: BackupProgress,
    seal: () => void,
  ) => Promise<void>;
  recoverItems: (
    preview: BackupPreview,
    choices: GlossaryTargets,
    signal: AbortSignal,
    seal: () => void,
  ) => Promise<void>;
  schedule: (
    id: string,
    ui: BackupUiPreferences,
    signal: AbortSignal,
    progress: BackupProgress,
    seal: () => void,
  ) => Promise<void>;
  restart: () => void | Promise<void>;
};

export class EnvironmentBackupService {
  private applying = false;
  private pendingPreview: BackupPreview | null = null;
  private inspection: Promise<BackupPreview | null> | null = null;
  private inspectionSource?: string;
  constructor(private readonly ports: EnvironmentBackupPorts) {}
  receipt(): Promise<BackupStatus["restored"]> {
    return this.ports.receipt();
  }
  async status(): Promise<BackupStatus> {
    const status = await this.ports.status();
    return { ...status, pendingPreview: this.pendingPreview };
  }
  async export(ui: BackupUiPreferences): Promise<string | null> {
    const target = await this.ports.pickExport();
    if (!target) return null;
    await this.ports.exclusive("environment-backup", (signal, progress) =>
      this.ports.export(target, ui, signal, progress),
    );
    return target;
  }
  async discard(id: string): Promise<null> {
    if (this.applying) throw new Error("Restore in progress.");
    if (this.pendingPreview?.id !== id) return null;
    this.pendingPreview = null;
    await this.ports.discard(id);
    return null;
  }
  preview(recoveryId?: string): Promise<BackupPreview | null> {
    if (
      this.applying ||
      (this.inspection && this.inspectionSource !== recoveryId)
    )
      return Promise.reject(
        new Error("Another restore operation is in progress."),
      );
    this.inspectionSource = recoveryId;
    this.inspection ??= this.inspectArchive(recoveryId).finally(() => {
      this.inspection = null;
    });
    return this.inspection;
  }
  private async inspectArchive(
    recoveryId?: string,
  ): Promise<BackupPreview | null> {
    const archive = recoveryId ?? (await this.ports.pickImport());
    if (!archive) return null;
    return this.ports.exclusive(
      "environment-backup-preview",
      async (signal, progress) => {
        if (this.pendingPreview) await this.discard(this.pendingPreview.id);
        const inspect = recoveryId
          ? this.ports.previewRecovery
          : this.ports.preview;
        this.pendingPreview = await inspect(archive, signal, progress);
        return this.pendingPreview;
      },
    );
  }
  async restore(
    id: string,
    ui: BackupUiPreferences,
    choice: BackupRestoreChoice,
  ): Promise<null> {
    const preview = this.pendingPreview;
    if (this.applying || preview?.id !== id)
      throw new Error("Select and validate the backup again before restoring.");
    this.applying = true;
    try {
      if (Boolean(preview.partial) !== (choice.mode === "partial"))
        throw new Error("Invalid restore mode for this backup.");
      if (choice.mode !== "replace") {
        await this.ports.exclusive(
          "environment-restore",
          async (signal, progress, seal) => {
            if (choice.mode === "partial")
              await this.ports.recoverItems(
                preview,
                choice.targets,
                signal,
                seal,
              );
            else
              await this.ports.addWorks(
                id,
                choice.workIds,
                signal,
                progress,
                seal,
              );
            this.pendingPreview = null;
            await this.ports.restart();
          },
        );
      } else {
        await this.apply(id, ui, false);
        this.pendingPreview = null;
      }
      return null;
    } finally {
      this.applying = false;
    }
  }
  async recover(id: string, ui: BackupUiPreferences): Promise<null> {
    await this.apply(id, ui, true);
    return null;
  }
  private async apply(
    id: string,
    ui: BackupUiPreferences,
    recovery: boolean,
  ): Promise<void> {
    await this.ports.exclusive(
      "environment-restore",
      async (signal, progress, seal) => {
        const prepared = recovery
          ? await this.ports.prepareRecovery(id, signal)
          : id;
        signal.throwIfAborted();
        await this.ports.schedule(prepared, ui, signal, progress, seal);
        await this.ports.restart();
      },
    );
  }
}
