import { normalizedRegionToPixelRect } from "../../../shared/region";
import React from "react";
import { useTranslation } from "react-i18next";
import {
  regionEngineUnavailable,
  type RegionTranslationDialog,
} from "../lib/regionTranslationOptions";
import { libraryGateway } from "../api/libraryGateway";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { RegionReviewEditor } from "./RegionReviewEditor";
import { useRegionReviewForm } from "./useRegionReviewForm";
import { ImageTranslationOptions } from "./ImageTranslationOptions";
import styles from "./RegionTranslationModal.module.css";

function regionDialogTitle(
  review: RegionTranslationDialog["review"],
  image: boolean,
) {
  if (!review) return "regionOptions.title";
  return image ? "soundEffectTextReview.title" : "regionOptions.reviewTitle";
}

export function RegionTranslationModal(
  props: RegionTranslationDialog,
): React.JSX.Element {
  const { t } = useTranslation("components");
  const [choices, setChoices] = React.useState(props.initial);
  const { source, failed, setFailed } = useRegionPreview(props.page);
  const form = useRegionReviewForm(props);
  const run = () => (props.review ? void form.confirm() : props.onRun(choices));
  const imageAvailable = props.codexImageAvailable ?? false;
  const image = choices.output === "image";
  return (
    <Modal
      title={t(regionDialogTitle(props.review, image))}
      width={props.review ? "min(96vw, 100%)" : "min(400px, 100%)"}
      fillHeight={!!props.review}
      maxHeight={props.review ? "94vh" : undefined}
      bodyLayout={props.review ? "flex" : "grid"}
      onClose={props.onClose}
      footer={
        <RegionActions
          props={props}
          choices={choices}
          disabled={regionFormUnavailable(
            props,
            choices,
            imageAvailable,
            form,
            source,
            failed,
          )}
          run={run}
        />
      }
    >
      {props.review ? null : (
        <RegionPreview
          page={props.page}
          bbox={props.bbox}
          source={source}
          setFailed={setFailed}
        />
      )}
      {failed ? <p role="alert">{t("regionOptions.previewFailed")}</p> : null}
      {props.error || form.error ? (
        <p role="alert" className={styles.error}>
          {props.error || form.error}
        </p>
      ) : null}
      {props.review ? (
        <RegionReviewEditor
          props={{
            ...props,
            editSourceText: image,
            matchStyle: image,
            maskTools: image || choices.eraseOriginal,
          }}
          form={form}
          source={source}
          setFailed={setFailed}
        />
      ) : (
        <RegionTranslationFields
          choices={choices}
          setChoices={setChoices}
          imageAvailable={imageAvailable}
          disabled={props.busy}
        />
      )}
    </Modal>
  );
}

function regionFormUnavailable(
  props: RegionTranslationDialog,
  choices: RegionTranslationDialog["initial"],
  available: boolean,
  form: ReturnType<typeof useRegionReviewForm>,
  source: string,
  failed: boolean,
) {
  return (
    !source ||
    failed ||
    props.busy ||
    form.preparing ||
    props.unavailable ||
    regionEngineUnavailable(
      choices,
      available,
      !props.review && props.modelResourceBusy,
    ) ||
    (!!props.review && !form.valid)
  );
}

function RegionActions({
  props,
  choices,
  disabled,
  run,
}: {
  props: RegionTranslationDialog;
  choices: RegionTranslationDialog["initial"];
  disabled?: boolean;
  run: () => void;
}) {
  const { t } = useTranslation("components");
  return (
    <div className={styles.actions}>
      <Button variant="secondary" onClick={props.onClose}>
        {t("regionOptions.cancel")}
      </Button>
      {!props.review &&
      choices.output === "text" &&
      !choices.eraseOriginal &&
      props.onMore ? (
        <Button variant="secondary" disabled={disabled} onClick={props.onMore}>
          {t("regionOptions.more")}
        </Button>
      ) : null}
      <Button variant="primary" disabled={disabled} onClick={run}>
        {props.review
          ? t(
              choices.output === "image"
                ? "regionOptions.generate"
                : "common.apply",
            )
          : props.busy
            ? t("regionOptions.recognizing")
            : t("regionOptions.run")}
      </Button>
    </div>
  );
}
function RegionPreview(
  props: Pick<RegionTranslationDialog, "page" | "bbox"> & {
    source: string;
    setFailed: (failed: boolean) => void;
  },
) {
  const { t } = useTranslation("components");
  const { source, setFailed } = props;
  const crop = normalizedRegionToPixelRect(props.bbox, props.page);
  return (
    <svg
      className={styles.preview}
      viewBox={`${crop.x} ${crop.y} ${crop.w} ${crop.h}`}
      role="img"
      aria-label={t("regionOptions.preview")}
    >
      {source ? (
        <image
          href={source}
          width={props.page.width}
          height={props.page.height}
          onError={() => setFailed(true)}
        />
      ) : null}
    </svg>
  );
}
function RegionTranslationFields({
  choices,
  setChoices,
  imageAvailable,
  disabled,
}: {
  choices: RegionTranslationDialog["initial"];
  setChoices: (choices: RegionTranslationDialog["initial"]) => void;
  imageAvailable: boolean;
  disabled?: boolean;
}): React.JSX.Element {
  return (
    <div className={styles.options}>
      <ImageTranslationOptions
        allowInvertColors
        value={choices}
        onChange={setChoices}
        codexAvailable={imageAvailable}
        disabled={disabled}
      />
    </div>
  );
}

function useRegionPreview(page: RegionTranslationDialog["page"]) {
  const [source, setSource] = React.useState(page.dataUrl);
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => {
    let active = true;
    void libraryGateway
      .getPageImageDataUrl(page.imagePath)
      .then((url) => {
        if (active) setSource(url);
      })
      .catch((error: unknown) => {
        console.error("Region preview failed", error);
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [page.imagePath]);
  return { source, failed, setFailed };
}
