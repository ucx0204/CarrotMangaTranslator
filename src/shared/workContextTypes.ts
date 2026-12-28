export type GlossaryEntryCategory =
  | "character"
  | "alias"
  | "place"
  | "term"
  // "sfx" is deprecated (handled by the sfxMode rule); kept for reading old data.
  | "sfx"
  | "honorific"
  | "other";

export type GlossaryEntry = {
  id: string;
  source: string;
  target: string;
  category: GlossaryEntryCategory;
  aliases?: string[];
  note?: string;
  origin?: "ai" | "manual";
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CharacterSpeechStyle =
  | "neutral"
  | "polite"
  | "casual"
  | "rough"
  | "childish"
  | "elderly"
  | "formal"
  | "custom";

export type CharacterProfile = {
  id: string;
  displayName: string;
  sourceNames: string[];
  targetName: string;
  aliases?: string[];
  speechStyle: CharacterSpeechStyle;
  customSpeechStyle?: string;
  note?: string;
  origin?: "ai" | "manual";
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type WorkTranslationRules = {
  /** Authoritative free-text instructions. Absent only in legacy documents. */
  prompt?: string;
  /** Legacy compatibility fields; ignored when prompt is present. */
  honorifics: "preserve" | "adapt" | "drop";
  sfxMode: "preserve" | "translate" | "note";
  defaultTone: "natural_korean" | "literal";
};

export type WorkStyleGuide = {
  schemaVersion: 1;
  workId: string;
  glossary: GlossaryEntry[];
  characters: CharacterProfile[];
  rules: WorkTranslationRules;
  createdAt: string;
  updatedAt: string;
};

type PageMemoryTextEvidence = {
  version: 1;
  method: "native-excerpt" | "reviewed-page-text";
  sourceFingerprint: string;
  translationFingerprint: string;
  contextFingerprint: string;
  summaryFingerprint: string;
};

export type PageStoryMemory = {
  pageId: string;
  pageName: string;
  pageIndex: number;
  /** Present only when the current text summary was explicitly rebuilt/reviewed. */
  textEvidence?: PageMemoryTextEvidence;
  sourceDigest: string;
  translatedDigest: string;
  summary: string;
  visualSummary?: string;
  visualSummarySource?: "ai" | "manual";
  glossaryEntryIds?: string[];
  characterIds?: string[];
  updatedAt: string;
};

export type ChapterStoryMemory = {
  schemaVersion: 1;
  workId: string;
  chapterId: string;
  pages: PageStoryMemory[];
  updatedAt: string;
  /** Set only by AI 용어/기억 analysis (not by translation-time memory writes). */
  aiAnalyzedAt?: string;
};

export type ResetWorkContextRequest = {
  /** Any chapter in the work whose complete term/memory context is reset. */
  chapterId: string;
};

export type ResetWorkContextResult = {
  styleGuide: WorkStyleGuide;
  /** Empty story memory for the chapter used to issue the request. */
  storyMemory: ChapterStoryMemory;
  resetChapterCount: number;
};

/** A user-confirmed search title kept separately from the library work name. */
export type WorkResearchTitlePreference = {
  schemaVersion: 1;
  workId: string;
  researchTitle: string;
  updatedAt: string;
};

export type SaveWorkResearchTitleRequest = {
  workId: string;
  researchTitle: string;
};

export type PromptWorkContext = {
  styleGuide: WorkStyleGuide;
  storyMemory: ChapterStoryMemory;
  recentPageCount: number;
  /** Transient projection of original/translated blocks. Never written to story memory. */
  dialogue?: {
    turns: {
      page: number;
      speaker?: string;
      source: string;
      target: string;
      reviewed?: true;
    }[];
    speakers: Record<number, string>;
    relationships: string[];
    styleHints: { source: string; text: string; speaker?: string }[];
    slotHints: Record<number, { source: string; text: string }>;
  };
};
