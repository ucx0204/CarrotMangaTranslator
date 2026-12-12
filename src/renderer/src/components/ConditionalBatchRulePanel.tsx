import { useTranslation } from "react-i18next";
import React from "react";
import { ConditionalBatchActionCard } from "./ConditionalBatchActionCard";
import { ConditionalBatchAdvancedTools } from "./ConditionalBatchAdvancedTools";
import { ConditionalBatchConditionsCard } from "./ConditionalBatchConditionsCard";
import { ConditionalBatchRecipePicker } from "./ConditionalBatchRecipePicker";
import { ConditionalBatchSchemeManager } from "./ConditionalBatchSchemeManager";
import {
  ConditionalBatchSequenceManager,
  ConditionalBatchSequenceRunCard,
} from "./ConditionalBatchSequenceManager";
import type { ConditionalBatchRulePanelProps } from "./conditionalBatchRulePanelTypes";
import { ConditionalBatchSpeakersContext } from "./conditionalBatchSpeakers";
import { InlineMessage } from "./ui/InlineMessage";
import { SegmentedControl } from "./ui/SegmentedControl";
import styles from "./ConditionalBatchEditor.module.css";

export function ConditionalBatchRulePanel(
  props: ConditionalBatchRulePanelProps,
): React.JSX.Element {
  const { t } = useTranslation("components");
  const [conditionsExpanded, setConditionsExpanded] = React.useState(true);
  const [actionsExpanded, setActionsExpanded] = React.useState(true);
  const [sequenceExpanded, setSequenceExpanded] = React.useState(false);
  const [advancedExpanded, setAdvancedExpanded] = React.useState(false);
  const inheritedSpeakers = React.useContext(ConditionalBatchSpeakersContext);
  return (
    <ConditionalBatchSpeakersContext.Provider
      value={props.speakers ?? inheritedSpeakers}
    >
      <aside
        className={styles.rulePanel}
        aria-label={t("conditionalBatch.tools.rules")}
        data-sequence-active={Boolean(props.activeSequence)}
      >
        {props.activeSequence ? null : (
          <ConditionalBatchSchemeManager {...props} />
        )}
        <div className={styles.rulePanelScroll}>
          {props.activeSequence ? (
            <ConditionalBatchSequenceRunCard {...props} />
          ) : props.recipePickerOpen ? (
            <ConditionalBatchRecipePicker {...props} />
          ) : (
            <>
              <ScopeSection {...props} />
              <ConditionalBatchConditionsCard
                currentResult={props.currentResult}
                draft={props.draft}
                expanded={conditionsExpanded}
                ruleId={props.selectedSchemeId}
                onChangeDraft={props.onChangeDraft}
                onToggle={() => setConditionsExpanded((current) => !current)}
              />
              <ConditionalBatchActionCard
                blockStylePresets={props.blockStylePresets}
                currentResult={props.currentResult}
                draft={props.draft}
                expanded={actionsExpanded}
                onChangeDraft={props.onChangeDraft}
                onToggle={() => setActionsExpanded((current) => !current)}
              />
              <ConditionalBatchSequenceManager
                {...props}
                expanded={sequenceExpanded}
                onToggle={() => setSequenceExpanded((current) => !current)}
              />
              <ConditionalBatchAdvancedTools
                {...props}
                expanded={advancedExpanded}
                onToggle={() => setAdvancedExpanded((current) => !current)}
              />
            </>
          )}
          <RuleNotices {...props} />
        </div>
      </aside>
    </ConditionalBatchSpeakersContext.Provider>
  );
}

function ScopeSection(
  props: Pick<
    ConditionalBatchRulePanelProps,
    "onChangeScope" | "scopeKind" | "selectedBlockCount"
  >,
): React.JSX.Element {
  const { t } = useTranslation("components");
  return (
    <section className={styles.scopeCard}>
      <strong>{t("conditionalBatch.tools.scope")}</strong>
      <SegmentedControl
        ariaLabel={t("conditionalBatch.tools.scopeLabel")}
        singleRow
        options={[
          {
            id: "selection",
            label: t("conditionalBatch.tools.selection"),
            badge: props.selectedBlockCount || undefined,
            disabled: props.selectedBlockCount === 0,
          },
          { id: "page", label: t("conditionalBatch.tools.page") },
          { id: "chapter", label: t("conditionalBatch.tools.chapter") },
        ]}
        value={props.scopeKind}
        onChange={props.onChangeScope}
      />
    </section>
  );
}

function RuleNotices(
  props: Pick<
    ConditionalBatchRulePanelProps,
    "storageError" | "validationMessage"
  >,
): React.JSX.Element {
  const { t } = useTranslation("components");
  return (
    <>
      {props.validationMessage ? (
        <InlineMessage
          variant="warning"
          title={t("conditionalBatch.tools.ruleError")}
          detail={props.validationMessage}
        />
      ) : null}
      {props.storageError ? (
        <InlineMessage
          variant="danger"
          title={t("conditionalBatch.tools.storageError")}
          detail={props.storageError}
        />
      ) : null}
    </>
  );
}
