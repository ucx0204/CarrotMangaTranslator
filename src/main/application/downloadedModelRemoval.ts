import type {
  DownloadedModel,
  ModelRemovalResult,
} from "../../shared/downloadedModelContracts";

type Reason = ModelRemovalResult["failures"][number]["reason"];
type File = { item: DownloadedModel };

type RemovalPorts<T extends File> = {
  inspect: () => Promise<T[]>;
  verify: (
    entry: T,
    signal: AbortSignal,
    received: (bytes: number) => void,
  ) => Promise<Reason | undefined>;
  remove: (entry: T) => Reason | undefined;
  releaseIdle: (entries: T[]) => Promise<void>;
  progress: (current: number, total: number, cancellable: boolean) => void;
  report: (error: unknown) => void;
};

function failure(ids: string[], reason: Reason): ModelRemovalResult {
  return { removed: [], failures: ids.map((id) => ({ id, reason })) };
}

/** Verification is cancellable. No removals start until all reads have finished. */
export async function removeDownloadedModels<T extends File>(
  ids: string[],
  signal: AbortSignal,
  ports: RemovalPorts<T>,
): Promise<ModelRemovalResult> {
  const entries = await ports.inspect();
  const candidates = entries.filter(
    ({ item }) => ids.includes(item.id) && !item.protection && !item.selected,
  );
  if (candidates.length !== ids.length) return failure(ids, "changed");
  const total = candidates.reduce((sum, { item }) => sum + item.bytes, 0);
  let current = 0;
  const received = (bytes: number) => {
    current += bytes;
    ports.progress(Math.min(current, total), total, true);
  };
  received(0);
  const verified: T[] = [];
  const result: ModelRemovalResult = { removed: [], failures: [] };
  for (const entry of candidates) {
    try {
      const reason = await ports.verify(entry, signal, received);
      if (reason) result.failures.push({ id: entry.item.id, reason });
      else verified.push(entry);
    } catch (error) {
      if (signal.aborted) return failure(ids, "cancelled");
      ports.report(error);
      result.failures.push({ id: entry.item.id, reason: "access" });
    }
  }
  if (signal.aborted) return failure(ids, "cancelled");
  if (!verified.length) return result;
  await ports.releaseIdle(verified);
  const latest = await ports.inspect();
  if (signal.aborted) return failure(ids, "cancelled");
  ports.progress(total, total, false);
  return removeVerified(verified, latest, result, ports);
}

function removeVerified<T extends File>(
  verified: T[],
  latest: T[],
  result: ModelRemovalResult,
  ports: RemovalPorts<T>,
) {
  for (const entry of verified) {
    const { id } = entry.item;
    if (
      !latest.some(
        ({ item }) => item.id === id && !item.protection && !item.selected,
      )
    ) {
      result.failures.push({ id, reason: "changed" });
      continue;
    }
    try {
      const reason = ports.remove(entry);
      if (!reason || reason === "metadata") result.removed.push(id);
      if (reason) result.failures.push({ id, reason });
    } catch (error) {
      ports.report(error);
      result.failures.push({ id, reason: "access" });
    }
  }
  return result;
}
