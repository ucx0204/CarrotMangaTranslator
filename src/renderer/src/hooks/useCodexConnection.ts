import { useTranslation } from "react-i18next";
import { isCodexTranslationModelMissing } from "../../../shared/codexCapabilities";
import type { AppSettings } from "../../../shared/settingsTypes";
import { codexConnection } from "../api/codexConnection";
import { useAccountConnection } from "./useAccountConnection";

export function useCodexConnection(
  enabled: boolean,
  settings?: Pick<AppSettings, "modelProvider" | "codex"> | null,
) {
  const { t } = useTranslation("components");
  const connection = useAccountConnection(codexConnection, enabled);
  const { account } = connection;
  let translationIssue: string | null = null;
  if (enabled && settings?.modelProvider === "openai-codex") {
    if (!account && !codexConnection.isChecked())
      translationIssue = t("settings.codex.account.loading");
    else if (account?.requiresOpenaiAuth && !account.authenticated)
      translationIssue = t("settings.codex.translationLogin");
    else if (
      account?.accountKind === "chatgpt" &&
      isCodexTranslationModelMissing(settings.codex.model, account.models)
    )
      translationIssue = t("settings.codex.translationModelMissing", {
        model: settings.codex.model,
      });
  }
  return { ...connection, translationIssue };
}
