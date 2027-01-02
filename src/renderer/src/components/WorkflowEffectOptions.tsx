import React from "react";
import { useTranslation } from "react-i18next";
import type { PageWorkflowPlan } from "../../../shared/pageWorkflowTypes";
import { CheckboxField } from "./ui/CheckboxField";
import { SegmentedControl } from "./ui/SegmentedControl";
import styles from "./PageWorkflowModal.module.css";

type Options = NonNullable<PageWorkflowPlan["soundEffects"]>;

export function WorkflowEffectOptions({
  options,
  codexAvailable,
  onChange,
}: {
  options: Options;
  codexAvailable: boolean;
  onChange: (next: Options) => void;
}) {
  const { t } = useTranslation("components");
  const ref = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [options.lettering]);
  const label = t("soundEffectReview.letteringEngine");
  return (
    <div ref={ref} className={styles.effectOptions}>
      <div className={styles.effectEngine}>
        <span>{label}</span>
        <SegmentedControl<Options["lettering"]>
          singleRow
          ariaLabel={label}
          value={options.lettering}
          options={[
            { id: "off", label: t("pageWorkflowEffects.off") },
            {
              id: "codex",
              label: "Codex",
              disabled: !codexAvailable,
              tooltip: codexAvailable
                ? undefined
                : t("regionOptions.unavailable"),
            },
            { id: "ideogram", label: t("ideogram.name") },
          ]}
          onChange={(lettering) => onChange({ ...options, lettering })}
        />
      </div>
      <div className={styles.inlineOptions}>
        {options.lettering === "off" ? (
          <CheckboxField
            checked={options.autoFontMatching}
            label={t("translationOptions.autoFontMatching")}
            onCheckedChange={(autoFontMatching) =>
              onChange({ ...options, autoFontMatching })
            }
          />
        ) : (
          <CheckboxField
            checked={options.reviewBeforeGeneration}
            label={t("pageWorkflowEffects.review")}
            onCheckedChange={(reviewBeforeGeneration) =>
              onChange({ ...options, reviewBeforeGeneration })
            }
          />
        )}
        <CheckboxField
          checked={options.inpaintAfterTranslation}
          label={t("regionOptions.erase")}
          onCheckedChange={(inpaintAfterTranslation) =>
            onChange({ ...options, inpaintAfterTranslation })
          }
        />
      </div>
    </div>
  );
}
