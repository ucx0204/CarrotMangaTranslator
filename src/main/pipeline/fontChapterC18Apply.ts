import type {
  FontMatchingSemanticRole,
  WorkTypographyProfileV2,
} from "../../shared/fontMatchingProfileTypes";
import type { AutomaticFontCandidate } from "../../shared/fontMatchingTypes";
import { visibleAutomaticFontText } from "./automaticFontMatchingV2CandidateAssessment";
import { resolveManualUserLocks } from "./automaticFontMatchingV2RuntimeGate";
import type { FontChapterC18Style } from "./fontChapterC18Types";

export function resolveFontChapterC18Style({
  style,
  translatedText,
  candidates,
  profile,
  workId,
  chapterId,
  pageId,
  blockId,
  role,
}: {
  style?: FontChapterC18Style;
  translatedText: string;
  candidates?: readonly AutomaticFontCandidate[];
  profile?: WorkTypographyProfileV2 | null;
  workId?: string;
  chapterId?: string;
  pageId: string;
  blockId: string;
  role: FontMatchingSemanticRole;
}): FontChapterC18Style | undefined {
  if (
    !style ||
    !candidates?.some((candidate) => candidate.fontId === style.fontId)
  )
    return undefined;
  const locks = resolveManualUserLocks(
    profile ?? null,
    workId ?? "unscoped-work",
    chapterId ?? "unscoped-chapter",
    pageId,
    blockId,
    role,
  );
  if (locks.block || locks.role) return undefined;
  return registeredStyle(style, translatedText, role);
}

function registeredStyle(
  style: FontChapterC18Style,
  translatedText: string,
  role: FontMatchingSemanticRole,
) {
  if (!style.registeredFontFor) return style;
  const { registeredFontFor, ...base } = style;
  const text = visibleAutomaticFontText(translatedText);
  const emphasis =
    role === "emphasis_dialogue" ||
    role === "shout" ||
    role === "sign_ui_title";
  const fontId = /[가-힣]/u.test(text) && registeredFontFor(text, emphasis);
  // Each registered file is one @font-face at CSS 400, even for a heavy cut.
  // Requesting its OS/2 weight would add synthetic bold to the measured ink.
  return fontId
    ? {
        fontId,
        fontWeight: 400,
        groupId: style.groupId,
        runtimeVersion: style.runtimeVersion,
      }
    : base;
}
