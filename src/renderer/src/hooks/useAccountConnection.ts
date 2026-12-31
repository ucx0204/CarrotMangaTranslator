import { useEffect, useSyncExternalStore } from "react";
import type { createAccountConnection } from "../api/accountConnection";
export function useAccountConnection<T>(
  connection: ReturnType<typeof createAccountConnection<T>>,
  enabled: boolean,
) {
  const revision = useSyncExternalStore(
    connection.subscribe,
    connection.getRevision,
  );
  useEffect(() => {
    if (!enabled) return;
    let checkedAt: number | undefined;
    const refresh = () => {
      checkedAt = Date.now();
      void connection.refresh().catch((error: unknown) => {
        checkedAt = undefined;
        console.error("Account refresh failed", error);
      });
    };
    const resume = () => {
      if (document.hidden) return;
      const elapsed =
        checkedAt === undefined ? Infinity : Date.now() - checkedAt;
      if (elapsed < 0 || elapsed >= 15_000) refresh();
    };
    refresh();
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    const interval = window.setInterval(() => {
      if (document.hidden) checkedAt = undefined;
      else refresh();
    }, 60000);
    return () => {
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
      window.clearInterval(interval);
    };
  }, [connection, enabled]);
  return { account: connection.getSnapshot(), revision };
}
