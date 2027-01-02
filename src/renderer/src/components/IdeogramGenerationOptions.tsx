import React from "react";
import { useTranslation } from "react-i18next";
import type { IdeogramLetteringRequest } from "../../../shared/ideogramLettering";
import {
  DEFAULT_IDEOGRAM_MODEL,
  type IdeogramModel,
} from "../../../shared/ideogramModels";
import type {
  LetteringEditor,
  useIdeogramLettering,
} from "../hooks/useIdeogramLettering";
import { DEFAULT_IDEOGRAM_SEED } from "../../../shared/imageTranslationOptions";
import { IdeogramVersionControl } from "./IdeogramVersionControl";
import { ToggleOptionRow } from "./TranslationOptionControls";
import { Select } from "./ui/Select";
import { SegmentedControl } from "./ui/SegmentedControl";
import { NumberField } from "./ui/NumberField";
import { Button } from "./ui/Button";
import styles from "./IdeogramLettering.module.css";

type Request = IdeogramLetteringRequest;
type Options = {
  editor: LetteringEditor;
  session: ReturnType<typeof useIdeogramLettering>;
};

function useGenerationMethod(editor: LetteringEditor) {
  const [guide, setGuide] = React.useState(false);
  const [model, setModel] = React.useState<IdeogramModel>(
    editor.initialModel ?? DEFAULT_IDEOGRAM_MODEL,
  );
  const [override, setOverride] = React.useState<boolean>();
  const unavailable = editor.q4LowMemory === "unavailable";
  const lowMemory = !unavailable && (override ?? editor.q4LowMemory === "on");
  const variant: Request["variant"] = guide ? "guide" : model;
  return {
    variant,
    setGuide,
    unavailable,
    lowMemory,
    setVersion(next: IdeogramModel, low: boolean) {
      setModel(next);
      if (next === DEFAULT_IDEOGRAM_MODEL) setOverride(low);
    },
  };
}

function useGenerationOptions({ editor, session }: Options) {
  const method = useGenerationMethod(editor);
  const { variant, lowMemory } = method;
  const memory =
    variant === DEFAULT_IDEOGRAM_MODEL ? { q4LowMemory: lowMemory } : {};
  const [style, setStyle] = React.useState<
    NonNullable<Request["guideStyle"]> | "original"
  >("original");
  const [erase, setErase] = React.useState(true);
  const guideStyle = style === "original" ? "current" : style;
  const editorOptions =
    variant === "guide"
      ? {}
      : { matchOriginal: style === "original", eraseOriginal: erase };
  const [seed, setSeed] = React.useState(DEFAULT_IDEOGRAM_SEED);
  const previous = session.review.preview;
  const repeat =
    previous &&
    previous.variant === variant &&
    session.review.q4LowMemory === memory.q4LowMemory &&
    previous.guideStyle === guideStyle &&
    previous.matchOriginal === editorOptions.matchOriginal &&
    previous.eraseOriginal === editorOptions.eraseOriginal &&
    previous.seed === seed;
  const remaining = editor.blockIds.length - session.count;
  const generate = () => {
    const next = variant !== "guide" && repeat ? (seed + 1) % 2147483648 : seed;
    setSeed(next);
    void session.run({
      variant,
      ...memory,
      ...editorOptions,
      guideStyle,
      seed: next,
    });
  };
  return {
    remaining,
    variant,
    method,
    guideStyle: variant === "guide" ? guideStyle : style,
    setGuideStyle: setStyle,
    erase,
    setErase,
    seed,
    setSeed,
    generate,
    repeat,
  };
}

export function IdeogramGenerationOptions(props: Options) {
  const { t } = useTranslation("components");
  const { session } = props;
  const options = useGenerationOptions(props);
  const { remaining, variant, method, generate, repeat } = options;
  const disabled = !!session.busy;
  const guide = variant === "guide";
  const caption =
    session.count && remaining
      ? t("ideogram.regenerateRemaining", { count: remaining })
      : guide
        ? t("ideogram.generateGuide")
        : repeat
          ? t("ideogram.newSeed")
          : t("ideogram.generate");
  return (
    <div className={styles.settings}>
      <GenerationMethod {...method} disabled={disabled} />
      <GuideFields {...options} disabled={disabled} />
      <Button
        fullWidth
        variant={
          session.review.preview || session.count ? "secondary" : "primary"
        }
        disabled={disabled || !remaining}
        onClick={generate}
      >
        {caption}
      </Button>
    </div>
  );
}

function GenerationMethod({
  variant,
  setGuide,
  setVersion,
  lowMemory,
  unavailable,
  disabled,
}: ReturnType<typeof useGenerationMethod> & { disabled: boolean }) {
  const { t } = useTranslation("components");
  return (
    <>
      <div className={styles.field}>
        <span>{t("ideogram.method")}</span>
        <Select
          ariaLabel={t("ideogram.method")}
          value={variant === "guide" ? "guide" : "ideogram"}
          disabled={disabled}
          options={[
            { value: "ideogram", label: t("ideogram.name") },
            { value: "guide", label: t("ideogram.guideOnly") },
          ]}
          onValueChange={(value) => setGuide(value === "guide")}
        />
      </div>
      {variant !== "guide" && (
        <IdeogramVersionControl
          model={variant}
          lowMemory={lowMemory}
          unavailable={unavailable ? "settings" : undefined}
          disabled={disabled}
          onChange={setVersion}
        />
      )}
    </>
  );
}

function GuideFields({
  guideStyle,
  setGuideStyle,
  seed,
  setSeed,
  erase,
  setErase,
  variant,
  disabled,
}: ReturnType<typeof useGenerationOptions> & { disabled: boolean }) {
  const { t } = useTranslation("components");
  return (
    <>
      <div className={styles.field}>
        <span>{t("ideogram.style")}</span>
        <SegmentedControl
          ariaLabel={t("ideogram.style")}
          value={guideStyle}
          options={[
            ...(variant === "guide"
              ? []
              : [
                  {
                    id: "original" as const,
                    label: t("ideogram.originalStyle"),
                  },
                ]),
            { id: "current", label: t("ideogram.currentStyle") },
            { id: "myeongjo-bold", label: t("ideogram.myeongjo") },
          ]}
          onChange={setGuideStyle}
          disabled={disabled}
        />
      </div>
      {variant !== "guide" && (
        <ToggleOptionRow
          label={t("regionOptions.erase")}
          pressed={erase}
          disabled={disabled}
          onChange={setErase}
        />
      )}
      {variant !== "guide" && (
        <div className={styles.seed}>
          <span>{t("ideogram.seed")}</span>
          <NumberField
            ariaLabel={t("ideogram.seed")}
            min={0}
            max={2147483647}
            step={1}
            precision={0}
            variant="framed"
            disabled={disabled}
            inputMode="numeric"
            value={seed}
            onValueChange={setSeed}
          />
        </div>
      )}
    </>
  );
}
