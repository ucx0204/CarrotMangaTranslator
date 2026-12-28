import React from "react";
import { useTranslation } from "react-i18next";
import type { AppOperationActivityEvent } from "../../../../shared/appOperationTypes";
import type {
  DownloadedModel,
  DownloadedModelInventory,
  ModelRemovalResult,
} from "../../../../shared/downloadedModelContracts";
import { appGateway } from "../../api/appGateway";

type Receipt = ModelRemovalResult & { files: DownloadedModel[] };
const empty: DownloadedModelInventory = {
  items: [],
  busy: false,
  incomplete: false,
};

export function canRemove(model: DownloadedModel) {
  return !model.selected && !model.protection;
}
export function totalBytes(models: DownloadedModel[]) {
  return models.reduce((bytes, m) => bytes + m.bytes, 0);
}

function matchesFilter(item: DownloadedModel, filter: string) {
  switch (filter) {
    case "removable":
      return canRemove(item);
    case "legacy":
      return item.legacy;
    case "selected":
      return item.selected;
    case "protected":
      return !canRemove(item);
    case "translation":
      return ["translation", "vision", "speed"].includes(item.role);
    case "ocr":
      return ["ocr", "layout", "detection"].includes(item.role);
    case "erase":
      return item.role.startsWith("erase");
    case "font":
      return item.role === "font" || item.role === "glyph";
    default:
      return true;
  }
}

function useModelList(items: DownloadedModel[]) {
  const { t, i18n } = useTranslation("components");
  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState("all");
  const [sort, setSort] = React.useState("largest");
  const role = (item: DownloadedModel) =>
    t(`settings.models.roles.${item.role}`);
  const q = query.trim().toLocaleLowerCase(i18n.language);
  const visible = items.filter(
    (item) =>
      matchesFilter(item, filter) &&
      (!q ||
        [item.name, item.path, item.source, role(item)]
          .join(" ")
          .toLocaleLowerCase(i18n.language)
          .includes(q)),
  );
  visible.sort((a, b) => {
    if (sort === "largest") return b.bytes - a.bytes;
    if (sort === "smallest") return a.bytes - b.bytes;
    if (sort === "role") return role(a).localeCompare(role(b), i18n.language);
    return a.name.localeCompare(b.name, i18n.language, { numeric: true });
  });
  return { query, setQuery, filter, setFilter, sort, setSort, visible };
}

function useModelInventory(active: boolean) {
  const [inventory, setInventory] = React.useState(empty);
  const [state, setState] = React.useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [checked, setChecked] = React.useState(new Set<string>());
  const generation = React.useRef(0);
  const invalidate = React.useCallback(() => {
    generation.current++;
  }, []);

  const refresh = React.useCallback(async () => {
    const seq = ++generation.current;
    setState("loading");
    try {
      const next = await appGateway.listDownloadedModels();
      if (seq !== generation.current) return;
      setInventory(next);
      setChecked(
        (previous) =>
          new Set(
            next.items
              .filter((m) => canRemove(m) && previous.has(m.id))
              .map((m) => m.id),
          ),
      );
      setState("ready");
    } catch (_error) {
      if (seq === generation.current) setState("error");
    }
  }, []);

  React.useEffect(() => {
    if (!active) return;
    void refresh();
    let timer: number | undefined;
    let last: string | undefined;
    const unsubscribe = appGateway.onAppActivities(({ activities }) => {
      const signature = activities
        .filter(
          (a) =>
            !a.resources || a.resources.some((r) => r.kind === "model-runtime"),
        )
        .map((a) => a.id)
        .join(",");
      if (last === signature) return;
      last = signature;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void refresh(), 150);
    });
    return () => {
      invalidate();
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [active, refresh, invalidate]);

  const toggle = (items: DownloadedModel[], value: boolean) =>
    setChecked((previous) => {
      const next = new Set(previous);
      for (const item of items.filter(canRemove)) {
        if (value) next.add(item.id);
        else next.delete(item.id);
      }
      return next;
    });
  return { inventory, state, refresh, checked, toggle };
}

function useRemoval() {
  const [review, setReview] = React.useState<DownloadedModel[]>();
  const [running, setRunning] = React.useState(false);
  const [activity, setActivity] = React.useState<AppOperationActivityEvent>();
  const [receipt, setReceipt] = React.useState<Receipt>();
  const [error, setError] = React.useState<
    "revealFailed" | "removeFailed" | "cancelFailed"
  >();
  const pending = React.useRef(false);

  async function reveal(id: string) {
    setError(undefined);
    try {
      if (!(await appGateway.revealDownloadedModel(id)))
        setError("revealFailed");
    } catch (_error) {
      setError("revealFailed");
    }
  }

  async function cancel() {
    if (!pending.current) {
      setReview(undefined);
      return;
    }
    if (!activity?.cancellable) return;
    try {
      await appGateway.cancelAppOperation(activity.id);
    } catch (_error) {
      setError("cancelFailed");
    }
  }

  async function submit() {
    if (!review?.length || pending.current) return;
    pending.current = true;
    setRunning(true);
    setError(undefined);
    setReceipt(undefined);
    const unsubscribe = appGateway.onAppOperationActivity((event) => {
      if (event.kind === "model-removal") setActivity(event);
    });
    try {
      const result = await appGateway.removeDownloadedModels({
        ids: review.map((m) => m.id),
        confirmed: true,
      });
      setReceipt({ ...result, files: review });
    } catch (_error) {
      setError("removeFailed");
    } finally {
      pending.current = false;
      unsubscribe();
      setActivity(undefined);
      setRunning(false);
      setReview(undefined);
    }
  }
  const dismiss = () => {
    setError(undefined);
    setReceipt(undefined);
  };
  return {
    review,
    setReview,
    running,
    activity,
    submit,
    cancel,
    receipt,
    error,
    dismiss,
    reveal,
  };
}

export function useDownloadedModels(active: boolean) {
  const removal = useRemoval();
  const scan = useModelInventory(active && !removal.review);
  const list = useModelList(scan.inventory.items);
  const choices = list.visible.filter(canRemove);
  const selected = scan.inventory.items.filter(
    (m) => canRemove(m) && scan.checked.has(m.id),
  );
  return { ...scan, ...removal, ...list, selected, choices };
}

export type ModelStorage = ReturnType<typeof useDownloadedModels>;
