import { useTranslation } from "react-i18next";
import { PageWorkflowSummary } from "./PageWorkflowSummary";
import { PageWorkflowStages } from "./PageWorkflowStages";
import { PageWorkflowOptions } from "./PageWorkflowOptions";
import React from "react";
import type {
  TranslationOptionsModalProps,
  TranslationModalPresentation,
} from "./translationOptionsModalTypes";
import { usePageWorkflowModalState } from "./pageWorkflowModalState";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { TranslationOptionsActionBar } from "./TranslationOptionsActionBar";
import { BinaryChapterPagePicker } from "./BinaryChapterPagePicker";
import { ChapterPickerHeader } from "./ChapterPickerHeader";
import { handoffActiveModalToWorkCenter } from "../lib/modalWorkCenterHandoff";
import styles from "./PageWorkflowModal.module.css";
import { resolveOcrEngineDisplayName } from "../../../shared/ocrEngines";

export function PageWorkflowModal(
  props: TranslationOptionsModalProps & TranslationModalPresentation,
) {
  const { t } = useTranslation("components");
  const state = usePageWorkflowModalState(props);
  const { confirmed, setConfirmed } = useOverwriteConfirmation(state);
  const [saveDefault, setSaveDefault] = React.useState(false);
  const changePlan: typeof state.setPlan = (next) => {
    state.setPlan(next);
    state.setResume(null);
  };
  const { startIssue } = state;
  const start = useStartWorkflow({ props, state }, confirmed, saveDefault);
  return (
    <Modal
      title={t("runPanel.pageActions")}
      headerExtra={
        props.headerExtra ?? (
          <span className={styles.engine}>
            {resolveOcrEngineDisplayName(
              props.settings?.ocr.pipeline ?? "hayai",
            )}
          </span>
        )
      }
      resizeFromWidth={props.resizeFromWidth}
      width="min(1440px, 100%)"
      bodyLayout="bare"
      fillHeight
      onClose={props.onClose}
      bodyClassName={styles.body}
      footer={
        <WorkflowFooter
          state={state}
          startIssue={startIssue}
          canStart={Boolean(props.onStartPageWorkflow)}
          confirmed={confirmed}
          saveDefault={saveDefault}
          setSaveDefault={setSaveDefault}
          onCancel={props.onClose}
          onStart={start}
        />
      }
    >
      <PageWorkflowOptions
        props={props}
        state={state}
        changePlan={changePlan}
      />
      <div className={styles.columns}>
        <WorkflowSelection props={props} state={state} />
        <WorkflowTasks state={state} changePlan={changePlan} />
      </div>
      <PageWorkflowSummary
        props={props}
        state={state}
        confirmed={confirmed}
        setConfirmed={setConfirmed}
      />
    </Modal>
  );
}

function useOverwriteConfirmation(
  state: Pick<
    ReturnType<typeof usePageWorkflowModalState>,
    "plan" | "selection"
  >,
) {
  const [acknowledged, setAcknowledged] = React.useState<typeof state | null>(
    null,
  );
  const confirmed =
    acknowledged?.plan === state.plan &&
    acknowledged.selection === state.selection;
  const setConfirmed = (checked: boolean) =>
    setAcknowledged(
      checked ? { plan: state.plan, selection: state.selection } : null,
    );
  return { confirmed, setConfirmed };
}

function WorkflowFooter({
  state,
  startIssue,
  canStart,
  confirmed,
  saveDefault,
  setSaveDefault,
  onCancel,
  onStart,
}: {
  state: ReturnType<typeof usePageWorkflowModalState>;
  startIssue: string | null;
  canStart: boolean;
  confirmed: boolean;
  saveDefault: boolean;
  setSaveDefault: (value: boolean) => void;
  onCancel: () => void;
  onStart: () => void;
}) {
  const { t } = useTranslation("components");
  const blocked =
    !canStart ||
    !state.request ||
    !state.preflight ||
    Boolean(startIssue) ||
    !!state.error ||
    state.preflight.issues.length > 0 ||
    (state.plan.overwrite.length > 0 && !confirmed);
  return (
    <TranslationOptionsActionBar
      saveAsDefault={saveDefault}
      onSaveAsDefaultChange={setSaveDefault}
      saveLabel={t("batchEditorCopy.saveAsDefaultConfiguration")}
      onCancel={onCancel}
      onStart={onStart}
      startIssue={startIssue}
      startDisabled={blocked}
      startLabel={
        state.queue
          ? t("modelQueue.add")
          : state.resume
            ? t("pageList.timing.workflow.resumed")
            : t("batchEditorCopy.startWorkflow")
      }
    />
  );
}

type ViewProps = {
  props: TranslationOptionsModalProps;
  state: ReturnType<typeof usePageWorkflowModalState>;
};
function WorkflowSelection({ props, state }: ViewProps) {
  const { t } = useTranslation("components");
  const [expanded, setExpanded] = React.useState(false);
  const work = state.work;
  return (
    <section className={styles.selection} data-expanded={expanded}>
      <div className={styles.sectionHeading}>
        <h3>{t("batchEditorCopy.targetPages")}</h3>
        <span>
          {state.preflight
            ? t("common.pageCount", { count: state.preflight.pageCount })
            : "—"}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className={styles.selectionToggle}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? t("batchEditorCopy.collapse")
            : t("settings.api.vertexServiceAccountChange")}
        </Button>
      </div>
      <div className={`${styles.selectionContent} page-picker-fill-modal`}>
        {work && (
          <BinaryChapterPagePicker
            key={state.selectionResetKey}
            work={work}
            currentChapter={props.chapter}
            currentPageId={props.currentPageId}
            showThumbnails={
              props.uiSettings?.showPagePickerThumbnails ??
              props.settings?.ui?.showPagePickerThumbnails
            }
            selection={state.selection}
            onChange={(next) => {
              state.setResume(null);
              state.setSelection(next);
            }}
            renderHeader={(actions) => (
              <ChapterPickerHeader
                pageWork
                workTitle={work.title}
                onSelectAll={actions.selectAll}
                onClear={actions.clear}
              />
            )}
            getChapterSummary={(chapter, pages) =>
              t("common.pageCount", {
                count: pages?.length ?? chapter.pageCount,
              })
            }
            renderSelectionSummary={() => null}
          />
        )}
      </div>
    </section>
  );
}

function WorkflowTasks({
  state,
  changePlan,
}: {
  state: ReturnType<typeof usePageWorkflowModalState>;
  changePlan: ReturnType<typeof usePageWorkflowModalState>["setPlan"];
}) {
  const { t } = useTranslation("components");
  return (
    <section
      className={styles.tasks}
      aria-label={t("batchEditorCopy.executionOrder")}
    >
      <div className={styles.sectionHeading}>
        <h3>{t("batchEditorCopy.executionOrder")}</h3>
        <span>
          {t("batchEditorMessages.selectedCount", {
            count: state.plan.stages.length,
          })}
        </span>
      </div>
      <PageWorkflowStages
        plan={state.plan}
        soundEffects={state.soundEffects}
        codexAvailable={state.codexAvailable}
        onChange={changePlan}
        rules={state.rules}
      />
    </section>
  );
}

function useStartWorkflow(
  { props, state }: ViewProps,
  confirmed: boolean,
  saveDefault: boolean,
) {
  const starting = React.useRef(false);
  const { startIssue } = state;
  return () => {
    if (
      !state.request ||
      starting.current ||
      (state.plan.overwrite.length > 0 && !confirmed) ||
      startIssue ||
      !props.onStartPageWorkflow
    )
      return;
    if (
      state.queue &&
      !state.queue.enqueue(
        { kind: "workflow", request: state.request },
        props.chapter,
        state.orders.current,
      )
    )
      return;
    starting.current = true;
    if (saveDefault)
      props.onPersistDefaults({ pageWorkflowDefault: state.plan });
    handoffActiveModalToWorkCenter();
    if (!state.queue) void props.onStartPageWorkflow(state.request);
    props.onClose();
  };
}
