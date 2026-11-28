import { describe, expect, it, vi } from "vitest";
import {
  EnvironmentBackupService,
  type EnvironmentBackupPorts,
} from "../src/main/application/environmentBackupService";

function fixture() {
  const order: string[] = [];
  const preview = {
    id: "preview",
    createdAt: "2026-09-24",
    appVersion: "2.8.0",
    works: 1,
    pages: 2,
    bytes: 3,
    recoveryPath: "old",
    connections: [],
  };
  const ports: EnvironmentBackupPorts = {
    previewRecovery: vi.fn(async () => preview),
    addWorks: vi.fn(async () => undefined),
    recoverItems: vi.fn(async () => undefined),
    receipt: async () => null,
    status: async () => ({
      summary: { works: 1, pages: 2, bytes: 3 },
      recoveries: [],
      restored: null,
    }),
    discard: vi.fn(async () => {
      order.push("discard");
    }),
    pickExport: async () => "backup.zip",
    pickImport: async () => "backup.zip",
    exclusive: async (_kind, action) =>
      action(
        new AbortController().signal,
        () => undefined,
        () => {
          order.push("seal");
        },
      ),
    export: vi.fn(async () => {
      order.push("export");
    }),
    preview: vi.fn(async () => {
      order.push("preview");
      return preview;
    }),
    prepareRecovery: vi.fn(async () => {
      order.push("prepare");
      return "prepared";
    }),
    schedule: vi.fn(async (_id, _ui, _signal, _progress, seal) => {
      seal();
      order.push("schedule");
    }),
    restart: vi.fn(() => {
      order.push("restart");
    }),
  };
  return {
    service: new EnvironmentBackupService(ports),
    ports,
    order,
    preview,
  };
}

describe("environment backup orchestration", () => {
  it("previews the chosen recovery and adds its selected works exactly once", async () => {
    const { service, ports, preview } = fixture();
    const inspecting = service.preview("saved");
    await expect(service.preview()).rejects.toThrow("progress");
    await inspecting;
    expect(ports.previewRecovery).toHaveBeenCalledWith(
      "saved",
      expect.any(AbortSignal),
      expect.any(Function),
    );
    expect(ports.preview).not.toHaveBeenCalled();
    await service.restore(preview.id, {}, { mode: "add", workIds: ["work"] });
    expect(ports.addWorks).toHaveBeenCalledOnce();
    expect(ports.schedule).not.toHaveBeenCalled();
    expect(ports.restart).toHaveBeenCalledOnce();
    expect((await service.status()).pendingPreview).toBeNull();
  });
  it("protects an applying preview and rejects glossary targets for a full restore", async () => {
    const { service, ports, preview } = fixture();
    await service.preview();
    await expect(
      service.restore(
        preview.id,
        {},
        { mode: "partial", targets: [{ sourceId: "from", workId: "target" }] },
      ),
    ).rejects.toThrow("Invalid restore mode");
    let finish = () => {};
    ports.schedule = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const restoring = service.restore(preview.id, {}, { mode: "replace" });
    await expect(service.discard(preview.id)).rejects.toThrow("progress");
    await expect(
      service.restore(preview.id, {}, { mode: "replace" }),
    ).rejects.toThrow("validate");
    finish();
    await restoring;
  });
  it("commits a partial import once without scheduling an environment replacement", async () => {
    const { service, ports, preview } = fixture();
    ports.preview = vi.fn(async () => ({
      ...preview,
      partial: { items: [], targets: [], issueCount: 0, issues: [] },
    }));
    const ready = await service.preview();
    await expect(
      service.restore(preview.id, {}, { mode: "replace" }),
    ).rejects.toThrow("Invalid restore mode");
    await service.restore(preview.id, {}, { mode: "partial", targets: [] });
    expect(ports.recoverItems).toHaveBeenCalledWith(
      ready,
      [],
      expect.anything(),
      expect.any(Function),
    );
    expect(ports.schedule).not.toHaveBeenCalled();
    expect(ports.restart).toHaveBeenCalledTimes(1);
    await expect(
      service.restore(preview.id, {}, { mode: "replace" }),
    ).rejects.toThrow("validate");
  });
  it("returns the staged ZIP on reopening settings, including during validation", async () => {
    const { service, ports, preview: ready } = fixture();
    let complete!: (value: typeof ready) => void;
    const checking = new Promise<typeof ready>((resolve) => {
      complete = resolve;
    });
    ports.preview = vi.fn(() => checking);
    const first = service.preview();
    const repeated = service.preview();
    expect((await service.status()).pendingPreview).toBeNull();
    complete(ready);
    await expect(first).resolves.toEqual(ready);
    await expect(repeated).resolves.toEqual(ready);
    await expect(service.status()).resolves.toMatchObject({
      pendingPreview: ready,
    });
    expect(ports.preview).toHaveBeenCalledTimes(1);
    expect(ports.schedule).not.toHaveBeenCalled();
    await service.discard(ready.id);
    expect((await service.status()).pendingPreview).toBeNull();
  });
  it("only schedules an explicitly validated preview and restarts after scheduling", async () => {
    const { service, ports, order } = fixture();
    await expect(
      service.restore("unknown", {}, { mode: "replace" }),
    ).rejects.toThrow("validate");
    expect(ports.restart).not.toHaveBeenCalled();
    await service.preview();
    expect(order).toEqual(["preview"]);
    await service.restore("preview", {}, { mode: "replace" });
    expect(order).toEqual(["preview", "seal", "schedule", "restart"]);
    await expect(
      service.restore("preview", {}, { mode: "replace" }),
    ).rejects.toThrow("validate");
  });
  it("does not restart on a disk failure", async () => {
    const { service, ports } = fixture();
    ports.schedule = vi.fn(async () => {
      throw new Error("disk locked");
    });
    await service.preview();
    await expect(
      service.restore("preview", {}, { mode: "replace" }),
    ).rejects.toThrow("disk locked");
    expect(ports.restart).not.toHaveBeenCalled();
  });
  it("cancels native selection without performing disk work and discards stale previews", async () => {
    const { service, ports } = fixture();
    await service.preview();
    await service.preview();
    expect(ports.discard).toHaveBeenCalledOnce();
    await service.discard("preview");
    await service.discard("preview");
    expect(ports.discard).toHaveBeenCalledTimes(2);
    ports.pickImport = async () => null;
    ports.pickExport = async () => null;
    expect(await service.preview()).toBeNull();
    expect(await service.export({})).toBeNull();
    expect(ports.export).not.toHaveBeenCalled();
  });
  it("prepares a recovery before sealing and leaves the previous environment to the transaction", async () => {
    const { service, ports, order } = fixture();
    expect(await service.receipt()).toBeNull();
    expect((await service.status()).summary.works).toBe(1);
    expect(await service.export({})).toBe("backup.zip");
    await service.recover("old", { "library-sort": "title" });
    expect(order).toEqual(["export", "prepare", "seal", "schedule", "restart"]);
    expect(ports.schedule).toHaveBeenCalledWith(
      "prepared",
      {
        "library-sort": "title",
      },
      expect.any(AbortSignal),
      expect.any(Function),
      expect.any(Function),
    );
  });
});
