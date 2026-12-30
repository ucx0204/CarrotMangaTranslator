import React from "react";
import { useThumbnailResolution } from "../hooks/useThumbnailResolution";
import { createPortal } from "react-dom";
import { CodexPreviewViewer } from "./CodexPreviewViewer";
import { useTranslation } from "react-i18next";
import type { CodexPagePreview } from "../../../shared/codexTypesettingProgress";
import { libraryGateway } from "../api/libraryGateway";
import { Button } from "./ui/Button";
import { Modal } from "./ui/Modal";
import { useEscapeStackEntry } from "./ui/popupStack";
import {
  usePageThumbnailObserver,
  type ObservePageThumbnail,
} from "./pageThumbnails";
import styles from "./CodexJobPreview.module.css";

/** Read-only snapshots never enter the chapter draft or its autosave path. */
export function CodexJobPreview({
  preview,
  history = [],
}: {
  preview?: CodexPagePreview;
  history?: CodexPagePreview[];
}) {
  const latest = preview ?? history.at(-1);
  return latest ? (
    <LivePreview
      preview={latest}
      history={history.length ? history : [latest]}
    />
  ) : null;
}

function LivePreview({
  preview,
  history,
}: {
  preview: CodexPagePreview;
  history: CodexPagePreview[];
}) {
  const { t } = useTranslation("components");
  const [open, setOpen] = React.useState(false);
  const previewId = React.useId();
  useEscapeStackEntry(open);
  const edge = useThumbnailResolution(undefined, false, 64);
  const image = usePreviewImage(preview.imagePath, 0, edge);
  const title = `${preview.name} · ${t(`codexPreview.${preview.stage}`)}`;
  return (
    <>
      <Button
        className={styles.launcher}
        aria-controls={open ? previewId : undefined}
        onClick={() => setOpen(true)}
        iconLeft={
          image.url && (
            <img
              src={image.url}
              alt=""
              className={styles.thumbnail}
              onError={image.fail}
            />
          )
        }
      >
        <span className={styles.copy}>
          <strong>{t("codexPreview.open")}</strong>
          <small>{title}</small>
        </span>
      </Button>
      {open &&
        createPortal(
          <div id={previewId}>
            <Modal
              title={t("codexPreview.open")}
              onClose={() => setOpen(false)}
              width="min(3600px, 100%)"
              bodyLayout="bare"
              fillHeight
              bodyClassName={styles.body}
            >
              <PreviewHistory history={history} edge={edge} />
            </Modal>
          </div>,
          document.body,
        )}
    </>
  );
}

const PreviewHistory = React.memo(PreviewHistoryView);

function PreviewHistoryView({
  history,
  edge,
}: {
  history: CodexPagePreview[];
  edge?: number;
}) {
  const { t } = useTranslation("components");
  const list = React.useRef<HTMLOListElement>(null);
  const observe = usePageThumbnailObserver(list);
  const stageLabels = {
    reading: t("codexPreview.reading"),
    background: t("codexPreview.background"),
    review: t("codexPreview.review"),
  };
  const [selected, setSelected] = React.useState<string | null>(null);
  const latest = history.at(-1);
  const preview = selected
    ? (history.find((item) => previewKey(item) === selected) ?? latest)
    : latest;
  if (!preview) return null;
  return (
    <div className={styles.workspace}>
      <nav
        className={styles.historyPane}
        aria-label={t("codexPreview.history")}
      >
        <h3>
          {t("codexPreview.history")} <small>{history.length}</small>
        </h3>
        <ol ref={list} className={styles.history}>
          {history.map((item, index) => (
            <HistoryItem
              key={previewKey(item)}
              preview={item}
              observe={observe}
              stageLabel={stageLabels[item.stage]}
              selected={item === preview}
              index={index}
              edge={edge}
              latest={item === latest}
              onSelect={setSelected}
            />
          ))}
        </ol>
      </nav>
      <PreviewEntry key={previewKey(preview)} preview={preview} />
    </div>
  );
}

function previewKey(preview: CodexPagePreview): string {
  return preview.imagePath + preview.stage;
}

const HistoryItem = React.memo(HistoryItemView);

function HistoryItemView({
  preview,
  observe,
  selected,
  stageLabel,
  edge,
  latest,
  index,
  onSelect,
}: {
  preview: CodexPagePreview;
  observe: ObservePageThumbnail;
  selected: boolean;
  stageLabel: string;
  edge?: number;
  latest: boolean;
  index: number;
  onSelect: (key: string | null) => void;
}) {
  const frame = React.useRef<HTMLLIElement>(null);
  React.useEffect(() => {
    if (selected) frame.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  return (
    <li ref={frame}>
      <Button
        variant="ghost"
        className={styles.historyItem}
        aria-current={selected ? "true" : undefined}
        onClick={() => onSelect(latest ? null : previewKey(preview))}
      >
        <HistoryThumbnail
          frame={frame}
          observe={observe}
          path={preview.imagePath}
          index={index}
          edge={edge}
          selected={selected}
        />
        <span className={styles.historyCopy}>
          <strong>{preview.name}</strong>
          <small>{stageLabel}</small>
        </span>
      </Button>
    </li>
  );
}

// Keep scrolling and thumbnail I/O local. The row label and action do not
// change when a snapshot moves in or out of the list's preload margin.
function HistoryThumbnail({
  frame,
  observe,
  path,
  index,
  edge,
  selected,
}: {
  frame: React.RefObject<HTMLLIElement | null>;
  observe: ObservePageThumbnail;
  path: string;
  index: number;
  edge?: number;
  selected: boolean;
}) {
  const [visible, setVisible] = React.useState(false);
  React.useEffect(() => {
    if (frame.current)
      return observe(
        frame.current,
        () => setVisible(true),
        () => setVisible(false),
      );
  }, [frame, observe]);

  const image = usePreviewImage(path, 0, edge, visible || selected);
  return image.url ? (
    <img
      className={styles.historyThumbnail}
      src={image.url}
      alt=""
      onError={image.fail}
    />
  ) : (
    <span className={styles.historyPlaceholder}>{index + 1}</span>
  );
}

const PreviewEntry = React.memo(PreviewEntryView);

function PreviewEntryView({ preview }: { preview: CodexPagePreview }) {
  const { t } = useTranslation("components");
  const [reload, setReload] = React.useState(0);
  const image = usePreviewImage(preview.imagePath, reload);
  return (
    <section
      className={styles.entry}
      aria-label={`${preview.name} · ${t(`codexPreview.${preview.stage}`)}`}
    >
      {image.failed ? (
        <div className={styles.empty} role="alert">
          <p>{t("codexFonts.imageFailed")}</p>
          <Button onClick={() => setReload((value) => value + 1)}>
            {t("codexPreview.retry")}
          </Button>
        </div>
      ) : image.url ? (
        <CodexPreviewViewer
          preview={preview}
          url={image.url}
          onError={image.fail}
        />
      ) : (
        <p className={styles.empty} role="status">
          {t("common.loading")}
        </p>
      )}
    </section>
  );
}

function usePreviewImage(
  path: string,
  reload: number,
  edge?: number,
  enabled = true,
) {
  const [image, setImage] = React.useState<{
    path: string;
    edge?: number;
    reload: number;
    url: string;
  }>();
  // Hidden history items keep just the URL. Re-entering the viewport
  // does not repeat the IPC while the path and display scale are unchanged.
  const ready =
    image?.path === path && image.edge === edge && image.reload === reload;
  React.useEffect(() => {
    if (!enabled || ready) return;
    let active = true;
    void libraryGateway
      .getPageImageDataUrl(path, edge)
      .then((url) => {
        if (active) setImage({ path, edge, reload, url: url || "" });
      })
      .catch((error: unknown) => {
        console.error("Codex progress preview failed", error);
        if (active) setImage({ path, edge, reload, url: "" });
      });
    return () => {
      active = false;
    };
  }, [path, reload, enabled, edge, ready]);
  const current = enabled && image?.path === path ? image : undefined;
  return {
    url: current?.url,
    failed: current?.url === "",
    fail: () =>
      setImage((value) =>
        value === image && value ? { ...value, url: "" } : value,
      ),
  };
}
