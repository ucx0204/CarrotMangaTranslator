import { sameSnapshot } from "../api/sameSnapshot";
import React from "react";
import type { LinkedWorkspaceStatus } from "../../../shared/linkedWorkspaceTypes";
import { linkedWorkspaceGateway } from "../api/linkedWorkspaceGateway";

export function useLinkedWorkspaceStatuses(chapterIds: readonly string[]): {
  loading: boolean;
  statuses: ReadonlyMap<string, LinkedWorkspaceStatus>;
  refresh: () => Promise<void>;
} {
  const key = chapterIds.join("\u0000");
  const [loading, setLoading] = React.useState(true);
  const [statuses, setStatuses] = React.useState<
    ReadonlyMap<string, LinkedWorkspaceStatus>
  >(() => new Map());
  const refresh = React.useCallback(async (): Promise<void> => {
    const ids = key ? key.split("\u0000") : [];
    if (ids.length === 0) {
      setStatuses(new Map());
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const resolved =
        await linkedWorkspaceGateway.listLinkedWorkspaceStatuses(ids);
      setStatuses(
        new Map((resolved ?? []).map((status) => [status.chapterId, status])),
      );
    } finally {
      setLoading(false);
    }
  }, [key]);
  React.useEffect(() => {
    void refresh();
    const relevant = new Set(key ? key.split("\u0000") : []);
    return linkedWorkspaceGateway.onLinkedWorkspaceStatusChanged((event) => {
      setStatuses((current) => {
        let next: Map<string, LinkedWorkspaceStatus> | undefined;
        for (const status of event.statuses ?? []) {
          const id = status.chapterId;
          if (
            !relevant.has(id) ||
            sameSnapshot((next ?? current).get(id), status)
          )
            continue;
          next ??= new Map(current);
          next.set(id, status);
        }
        return next ?? current;
      });
    });
  }, [key, refresh]);
  return { loading, statuses, refresh };
}
