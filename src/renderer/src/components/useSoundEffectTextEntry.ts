import React from "react";
import { useTranslation } from "react-i18next";
import type { SaveSoundEffectTextRequest } from "../../../shared/ipcSoundEffectReviewSchemas";
import type { ChapterSnapshot } from "../../../shared/libraryTypes";
import { selectedSoundText, finishSoundText } from "./soundEffectTextDraft";
import type { useSoundEffectTranslationModalState } from "./useSoundEffectTranslationModalState";
export type SaveSoundEffectText = (
  request: SaveSoundEffectTextRequest,
) => Promise<ChapterSnapshot>;
export type Selection = NonNullable<ReturnType<typeof selectedSoundText>>;

export function useSoundEffectTextEntry(
  state: ReturnType<typeof useSoundEffectTranslationModalState>,
  busy: boolean,
  onSave?: SaveSoundEffectText,
) {
  const { t } = useTranslation("components");
  const { selectedRegion, draftPages, prepareRequest } = state;
  const target = React.useMemo(
    () => selectedSoundText(prepareRequest, draftPages, selectedRegion),
    [prepareRequest, draftPages, selectedRegion],
  );
  const [editing, setEditing] = React.useState<Selection>();
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");
  const [saved, setSaved] = React.useState(false);
  const running = React.useRef(false);
  const trigger = React.useRef<HTMLButtonElement>(null);
  const focusBack = React.useRef(false);
  React.useEffect(() => {
    if (!editing && focusBack.current) {
      focusBack.current = false;
      trigger.current?.focus();
    }
  }, [editing]);
  const cancel = () => {
    if (running.current) return;
    focusBack.current = true;
    setError("");
    setEditing(undefined);
  };
  const enter = () => {
    setSaved(false);
    setEditing(target);
  };
  const draft = editing?.request;
  const ready =
    !!draft?.sourceText.trim() && !!draft.translatedText.trim() && !busy;
  const save = async () => {
    if (!draft || !ready || !onSave || running.current) return;
    running.current = true;
    setSaving(true);
    setError("");
    try {
      const chapter = await onSave(draft);
      const next = finishSoundText(draftPages, draft, chapter);
      if (!next) throw new Error(t("soundEffectReview.textStale"));
      state.setDraftPages(next);
      state.setSelectedRegion(null);
      setEditing(undefined);
      setSaved(true);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : t("soundEffectReview.textError"),
      );
    } finally {
      running.current = false;
      setSaving(false);
    }
  };
  return {
    active: !!editing,
    editing,
    setEditing,
    error,
    saving,
    ready,
    save,
    cancel,
    saved,
    clearFeedback: () => setSaved(false),
    trigger,
    enter,
    enabled: !!onSave,
    disabled: !target || busy,
    needsSelection: !busy && !target,
  };
}
