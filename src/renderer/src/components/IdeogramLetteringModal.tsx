import React from "react";
import type { IdeogramLetteringCandidate } from "../../../shared/ideogramLettering";
import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react";
import { useTranslation } from "react-i18next";
import { describeLetteringText } from "../../../shared/letteringTextStructure";
import {
  useIdeogramLettering,
  type LetteringEditor,
} from "../hooks/useIdeogramLettering";
import { IdeogramArtwork } from "./IdeogramArtwork";
import { IdeogramGenerationOptions } from "./IdeogramGenerationOptions";
import { IconButton } from "./ui/IconButton";
import { Modal } from "./ui/Modal";
import { ModalActionBar, ModalActionButtons } from "./ui/ModalActionBar";
import { Select } from "./ui/Select";
import { SegmentedControl } from "./ui/SegmentedControl";
import styles from "./IdeogramLettering.module.css";

type Session = ReturnType<typeof useIdeogramLettering>;
type Review = Session["review"];
type View = React.ComponentProps<typeof IdeogramArtwork>["view"];

function useReviewBlock(editor: LetteringEditor, review: Review) {
  const [id, setId] = React.useState(editor.blockIds[0]);
  const blocks = React.useMemo(() => {
    const byId = new Map(editor.page.blocks.map((block) => [block.id, block]));
    return editor.blockIds.flatMap((blockId) => byId.get(blockId) ?? []);
  }, [editor.page.blocks, editor.blockIds]);
  const [seen, setSeen] = React.useState<{ key: string; view: View }>();
  const held = review.held.get(id);
  const item =
    held?.item ?? review.preview?.items.find((i) => i.blockId === id);
  const chosen = held?.choice ?? review.choices.get(id);
  const key = JSON.stringify([id, review.preview?.requestId, held?.choice]);
  const view = seen?.key === key ? seen.view : (chosen ?? initialView(item));
  const setView = (next: View) => setSeen({ key, view: next });
  return { blocks, id, setId, view, setView, chosen, item, held };
}
type Focus = ReturnType<typeof useReviewBlock>;

function initialView(item?: IdeogramLetteringCandidate): View {
  if (item?.generated) return "generated";
  return item?.guide ? "guide" : "current";
}

export function IdeogramLetteringModal(editor: LetteringEditor) {
  const { t } = useTranslation("components");
  const session = useIdeogramLettering(editor);
  const focus = useReviewBlock(editor, session.review);
  const block = focus.blocks.find((current) => current.id === focus.id);
  const expired = session.changed || !block;
  const disabled = !!session.busy;
  return (
    <Modal
      title={t("ideogram.title")}
      size={expired ? "sm" : "xl"}
      fillHeight={!expired}
      maxHeight="820px"
      bodyLayout={expired ? undefined : "fill"}
      bodyClassName={expired ? undefined : styles.body}
      onClose={session.close}
      closeDisabled={session.busy === "applying"}
      footer={
        <ReviewFooter
          session={session}
          blocked={disabled || expired || !editor.image}
        />
      }
    >
      {expired ? (
        <span role="alert" className={styles.error}>
          {t("ideogram.error.changed")}
        </span>
      ) : (
        <>
          <IdeogramArtwork
            editor={editor}
            block={block}
            review={session.review}
            view={focus.view}
            setView={focus.setView}
          />
          <div className={styles.sidebar}>
            <BlockPicker
              focus={focus}
              review={session.review}
              disabled={disabled}
            />
            <BlockCopy
              source={block.sourceText}
              translation={block.translatedText}
            />
            <ReviewChoice focus={focus} session={session} disabled={disabled} />
            <IdeogramGenerationOptions editor={editor} session={session} />
          </div>
        </>
      )}
    </Modal>
  );
}

function BlockPicker({
  focus,
  review,
  disabled,
}: {
  focus: Focus;
  review: Review;
  disabled: boolean;
}) {
  const { t } = useTranslation("components");
  const { blocks, id, setId } = focus;
  const index = blocks.findIndex((block) => block.id === id);
  const options = React.useMemo(
    () =>
      blocks.map((block, i) => {
        const choice =
          review.held.get(block.id)?.choice ?? review.choices.get(block.id);
        const status = choice
          ? t(`ideogram.views.${choice}`)
          : t("ideogram.keep");
        const text =
          describeLetteringText(block.translatedText).text || block.sourceText;
        return {
          value: block.id,
          label: `${i + 1}/${blocks.length} · ${status} · ${text}`,
        };
      }),
    [blocks, review, t],
  );
  return (
    <div className={styles.picker}>
      <IconButton
        label={t("ideogram.previous")}
        disabled={disabled || index <= 0}
        onClick={() => setId(blocks[index - 1].id)}
      >
        <IconChevronLeft size={16} />
      </IconButton>
      <Select
        ariaLabel={t("ideogram.blocks")}
        options={options}
        disabled={disabled || blocks.length === 1}
        value={id}
        onValueChange={setId}
      />
      <IconButton
        label={t("ideogram.next")}
        disabled={disabled || index + 1 >= blocks.length}
        onClick={() => setId(blocks[index + 1].id)}
      >
        <IconChevronRight size={16} />
      </IconButton>
    </div>
  );
}

function BlockCopy({
  source,
  translation,
}: {
  source: string;
  translation: string;
}) {
  const { t } = useTranslation("components");
  const { text, hangul } = React.useMemo(
    () => describeLetteringText(translation),
    [translation],
  );
  return (
    <div className={styles.copy}>
      <span>{t("ideogram.source")}</span>
      <span className={styles.text}>{source || t("ideogram.noSource")}</span>
      <span>{t("ideogram.target")}</span>
      <strong className={styles.translation}>
        {text || t("ideogram.issue.empty")}
      </strong>
      {hangul.length > 0 && hangul.length <= 24 && (
        <span className={styles.jamo}>
          {hangul.map(({ syllable, initial, vowel, final }, index) => (
            <span key={index}>
              {`${syllable}(${initial}${vowel}${final ?? ""})`}
            </span>
          ))}
        </span>
      )}
    </div>
  );
}

function CandidateNotice({ item, view }: Pick<Focus, "item" | "view">) {
  const { t } = useTranslation("components");
  return (
    <>
      {item?.issue && (
        <span role="alert" className={styles.warning}>
          {t(`ideogram.issue.${item.issue}`)}
        </span>
      )}
      {view === "generated" && item?.hollow && (
        <span role="alert" className={styles.warning}>
          {t("ideogram.hollow")}
        </span>
      )}
    </>
  );
}

function ReviewChoice({
  focus,
  session,
  disabled,
}: {
  focus: Focus;
  session: Session;
  disabled: boolean;
}) {
  const { t } = useTranslation("components");
  const { item, id, setView, chosen } = focus;
  if (!item) return null;
  const options: { id: "keep" | "guide" | "generated"; label: string }[] = [
    { id: "keep", label: t("ideogram.keep") },
  ];
  if (item.guide)
    options.push({ id: "guide", label: t("ideogram.views.guide") });
  if (item.generated)
    options.push({ id: "generated", label: t("ideogram.views.generated") });
  return (
    <div className={styles.group}>
      <CandidateNotice item={item} view={focus.view} />
      {options.length > 1 && (
        <>
          <strong>{t("ideogram.choice")}</strong>
          <SegmentedControl
            ariaLabel={t("ideogram.choice")}
            value={chosen ?? "keep"}
            options={options}
            disabled={disabled}
            onChange={(choice) => {
              session.choose(id, choice);
              setView(choice === "keep" ? "current" : choice);
            }}
          />
          {focus.held && (
            <span className={styles.hint}>{t("ideogram.held")}</span>
          )}
        </>
      )}
    </div>
  );
}

function previewProgress(
  progress: Session["progress"],
  t: ReturnType<typeof useTranslation<"components">>["t"],
) {
  if (!progress) return t("ideogram.stage.preview");
  if (progress.phase === "erasing") return t("inpainting.progress.inProgress");
  if (progress.phase === "waiting" && progress.gpuWaitReason) {
    const reason = t(`common:ideogram.waiting.${progress.gpuWaitReason}`);
    return progress.total === undefined
      ? reason
      : `${progress.completed ?? 0} / ${progress.total} · ${reason}`;
  }
  if (progress.phase === "rendering" && progress.total !== undefined)
    return t("ideogram.rendering", {
      done: progress.completed ?? 0,
      total: progress.total,
    });
  if (progress.phase === "downloading")
    return t("ideogram.downloading", {
      percent:
        progress.progressPercent === undefined
          ? ""
          : Math.round(progress.progressPercent * 100) + "%",
    });
  return t("ideogram.stage.preview");
}

function ReviewFooter({
  session,
  blocked,
}: {
  session: Session;
  blocked: boolean;
}) {
  const { t } = useTranslation("components");
  const { busy, error, stop, close, run, count } = session;
  return (
    <ModalActionBar
      leading={
        session.changed ? null : error ? (
          <span role="alert" className={styles.error}>
            {t(`ideogram.error.${error}`)}
          </span>
        ) : busy ? (
          <span role="status" className={styles.progress}>
            {busy === "preview"
              ? previewProgress(session.progress, t)
              : t(`ideogram.stage.${busy}`)}
          </span>
        ) : null
      }
      actions={
        <ModalActionButtons
          cancel={
            busy
              ? {
                  label: t("ideogram.stop"),
                  disabled: busy === "stopping" || busy === "applying",
                  onClick: () => void stop(),
                }
              : { label: t("common.cancel"), onClick: close }
          }
          confirm={{
            label: t("ideogram.apply", { count }),
            disabled: blocked || !count,
            onClick: () => void run(),
          }}
        />
      }
    />
  );
}
