import { z } from "zod";
import { IdeogramLetteringSettingsSchema } from "./ideogramGenerationSchemas";
import {
  ClaudePreferencesSchema,
  ImageReviewSettingsSchema,
} from "./ipcClaudeContracts";
import { UiSettingsSchema } from "./ipcUiSettingsSchema";
import {
  AmdRocmTargetSchema,
  FluxBackendSchema,
  GemmaVramModeSchema,
  InpaintingModelSchema,
  KoharuInpaintingBackendSchema,
  LlamaRuntimeProfileSchema,
  MAX_MAX_TOKENS,
  MIN_CONTEXT_TOKENS,
  MIN_MAX_TOKENS,
  TextEffectSchema,
  TextGlowSchema,
  filePath,
  hexColor,
} from "./ipcSchemaPrimitives";
import { MAX_LANGUAGE_CODE_LENGTH } from "./translationLanguages";
import { CODEX_REASONING_EFFORTS, isCodexImageModel } from "./codexSettings";
import { CodexImageGenerationModelSchema } from "./codexSettingsSchemas";
import { TEXT_WORD_BREAK_VALUES } from "./textWrapping";
import {
  MAX_BUBBLE_LAYOUT_PADDING_RATIO,
  MIN_BUBBLE_LAYOUT_PADDING_RATIO,
} from "./bubbleLayoutSettings";
import {
  isCanonicalKeybindingCombo,
  MAX_KEYBINDING_COMBO_LENGTH,
  SHORTCUT_ACTION_IDS,
} from "./shortcutSettings";
import { MAX_COMPUTE_GPU_INDEX, MIN_COMPUTE_GPU_INDEX } from "./gpuSettings";
import {
  BLOCK_STYLE_PRESET_VERSION,
  MAX_BLOCK_STYLE_PRESET_ID_LENGTH,
  MAX_BLOCK_STYLE_PRESET_GROUP_NAME_LENGTH,
  MAX_BLOCK_STYLE_PRESET_GROUPS,
  MAX_BLOCK_STYLE_PRESET_NAME_LENGTH,
  MAX_BLOCK_STYLE_PRESETS,
  MAX_BLOCK_STYLE_PRESET_SHORTCUT_SLOT,
} from "./blockStylePresets";
import {
  MAX_FONT_SIZE_PX,
  MAX_FONT_WIDTH_SCALE,
  MAX_LETTER_SPACING_EM,
  MAX_LINE_HEIGHT,
  MIN_FONT_SIZE_PX,
  MIN_FONT_WIDTH_SCALE,
  MIN_LETTER_SPACING_EM,
  MIN_LINE_HEIGHT,
} from "./blockFormatValues";
import {
  MIN_TAVILY_MAX_CREDITS_PER_RUN,
  RESEARCH_GEMMA_REASONING_EFFORTS,
  RESEARCH_GEMMA_PRESETS,
  TAVILY_ANALYSIS_PROVIDERS,
} from "./internetResearchTypes";
import { OcrSettingsSchema } from "./ipcOcrSettingsSchema";
import {
  ApiProviderPresetSchema,
  ApiProviderProfileSettingsSchema,
  GenerationLimitSettingsSchema,
  apiProviderProfileMapSchema,
} from "./ipcSettingsProviderSchemas";

const LanguageCodeSchema = z
  .string()
  .max(MAX_LANGUAGE_CODE_LENGTH)
  .regex(/^[a-z]{2,3}(-[a-zA-Z0-9]{1,16})*$/);

const KeybindingOverridesSchema = z.partialRecord(
  z.enum(SHORTCUT_ACTION_IDS),
  z
    .string()
    .max(MAX_KEYBINDING_COMBO_LENGTH)
    .refine(isCanonicalKeybindingCombo, "Invalid keyboard shortcut combo"),
);

const BlockFormatGroupIdSchema = z.enum([
  "font",
  "size",
  "align",
  "wordBreak",
  "direction",
  "emphasis",
  "lineSpacing",
  "letterSpacing",
  "fontWidth",
  "color",
  "outline",
  "effect",
  "transform",
]);

const BlockStylePresetIdSchema = z
  .string()
  .min(1)
  .max(MAX_BLOCK_STYLE_PRESET_ID_LENGTH)
  .regex(/^[a-zA-Z0-9._:-]+$/);

const BlockStylePresetSchema = z
  .object({
    version: z.literal(BLOCK_STYLE_PRESET_VERSION),
    id: BlockStylePresetIdSchema,
    name: z.string().trim().min(1).max(MAX_BLOCK_STYLE_PRESET_NAME_LENGTH),
    pinned: z.boolean(),
    shortcutSlot: z
      .number()
      .int()
      .min(1)
      .max(MAX_BLOCK_STYLE_PRESET_SHORTCUT_SLOT)
      .optional(),
    groupId: BlockStylePresetIdSchema.optional(),
    groupIds: z
      .array(BlockFormatGroupIdSchema)
      .min(1)
      .max(13)
      .refine((items) => new Set(items).size === items.length),
    format: z
      .object({
        fontFamily: z.string().max(120).optional(),
        fontSizePx: z
          .number()
          .min(MIN_FONT_SIZE_PX)
          .max(MAX_FONT_SIZE_PX)
          .optional(),
        autoFitText: z.boolean().optional(),
        textAlign: z.enum(["left", "center", "right"]).optional(),
        wordBreak: z.enum(TEXT_WORD_BREAK_VALUES).optional(),
        renderDirection: z.enum(["horizontal", "vertical"]).optional(),
        bold: z.boolean().optional(),
        italic: z.boolean().optional(),
        underline: z.boolean().optional(),
        strikethrough: z.boolean().optional(),
        emphasisMark: z.boolean().optional(),
        lineHeight: z
          .number()
          .min(MIN_LINE_HEIGHT)
          .max(MAX_LINE_HEIGHT)
          .optional(),
        letterSpacing: z
          .number()
          .min(MIN_LETTER_SPACING_EM)
          .max(MAX_LETTER_SPACING_EM)
          .optional(),
        fontWidthScale: z
          .number()
          .min(MIN_FONT_WIDTH_SCALE)
          .max(MAX_FONT_WIDTH_SCALE)
          .optional(),
        textColor: hexColor.optional(),
        textOpacity: z.number().min(0).max(1).optional(),
        outlineColor: hexColor.optional(),
        outlineWidthPx: z.number().min(0).max(64).optional(),
        outlineWidthScale: z.number().min(0).max(8).optional(),
        outerOutlineColor: hexColor.optional(),
        outerOutlineWidthPx: z.number().min(0).max(64).optional(),
        textBackgroundEnabled: z.boolean().optional(),
        textBackgroundColor: hexColor.optional(),
        textBackgroundOpacity: z.number().min(0).max(1).optional(),
        textEffect: TextEffectSchema.optional(),
        textGlow: TextGlowSchema.optional(),
        rotationDeg: z.number().min(-180).max(180).optional(),
      })
      .strict(),
  })
  .strict();

const BlockStylePresetGroupSchema = z
  .object({
    id: BlockStylePresetIdSchema,
    name: z
      .string()
      .trim()
      .min(1)
      .max(MAX_BLOCK_STYLE_PRESET_GROUP_NAME_LENGTH),
  })
  .strict();

export const AppSettingsSchema = z
  .object({
    modelProvider: z.enum([
      "gemma",
      "openai-codex",
      "openai-api",
      "claude-code",
    ]),
    translation: z
      .object({
        sourceLanguage: z.union([z.literal("auto"), LanguageCodeSchema]),
        targetLanguage: LanguageCodeSchema,
      })
      .strict()
      .optional(),
    gemma: z
      .object({
        modelSource: z.enum(["huggingface", "local"]),
        modelRepo: z.string().min(1).max(300),
        modelFile: z.string().min(1).max(300),
        mmprojRepo: z.string().min(1).max(300).optional(),
        mmprojFile: z.string().min(1).max(300).optional(),
        localModelPath: filePath.optional(),
        localMmprojPath: filePath.optional(),
        vramMode: GemmaVramModeSchema,
        temperature: z.number().min(0).max(2).optional(),
        topP: z.number().min(0.01).max(1).optional(),
        topK: z.number().int().min(1).max(500).optional(),
        fitTargetMb: z.number().int().min(0).max(16384).optional(),
        mmprojOffload: z.boolean().optional(),
        llamaRuntimeProfile: LlamaRuntimeProfileSchema.optional(),
        llamaRocmTarget: AmdRocmTargetSchema.optional(),
        allowUnsafeUnifiedMemory: z.boolean().optional(),
      })
      .strict(),
    imageReview: ImageReviewSettingsSchema.optional(),
    claude: ClaudePreferencesSchema.optional(),
    codex: z
      .object({
        imageReasoningEffort: z.enum(CODEX_REASONING_EFFORTS).optional(),
        imageModel: z.string().max(120).refine(isCodexImageModel).optional(),
        imageGenerationModel: CodexImageGenerationModelSchema.optional(),
        model: z.string().min(1).max(120),
        reasoningEffort: z.enum(CODEX_REASONING_EFFORTS),
      })
      .strict(),
    internetResearch: z
      .object({
        claude: ClaudePreferencesSchema.optional(),
        tavilyAnalysisProvider: z.enum(TAVILY_ANALYSIS_PROVIDERS),
        gemmaPreset: z.enum(RESEARCH_GEMMA_PRESETS),
        gemmaReasoningEffort: z.enum(RESEARCH_GEMMA_REASONING_EFFORTS),
        gemmaMaxOutputTokens: z
          .number()
          .int()
          .min(MIN_MAX_TOKENS)
          .max(MAX_MAX_TOKENS),
        gemmaContextTokens: z.number().int().min(MIN_CONTEXT_TOKENS),
        apiModel: z.string().min(1).max(200),
        apiMaxOutputTokens: z
          .number()
          .int()
          .min(MIN_MAX_TOKENS)
          .max(MAX_MAX_TOKENS),
        apiContextTokens: z.number().int().min(MIN_CONTEXT_TOKENS),
        apiProfiles: apiProviderProfileMapSchema(
          z
            .object({
              model: z.string().min(1).max(200),
              maxOutputTokens: z
                .number()
                .int()
                .min(MIN_MAX_TOKENS)
                .max(MAX_MAX_TOKENS),
              contextTokens: z.number().int().min(MIN_CONTEXT_TOKENS),
            })
            .strict(),
        ).optional(),
        codexModel: z.string().min(1).max(120),
        codexReasoningEffort: z.enum(CODEX_REASONING_EFFORTS),
        codexMaxOutputTokens: z
          .number()
          .int()
          .min(MIN_MAX_TOKENS)
          .max(MAX_MAX_TOKENS),
        codexContextTokens: z.number().int().min(MIN_CONTEXT_TOKENS),
        tavilyApiKey: z.string().max(512).optional(),
        tavilyMaxCreditsPerRun: z
          .number()
          .int()
          .min(MIN_TAVILY_MAX_CREDITS_PER_RUN),
      })
      .strict(),
    api: ApiProviderProfileSettingsSchema.safeExtend({
      activeCustomProfileId: z
        .string()
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/)
        .optional(),
      customProfiles: z
        .record(
          z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/),
          ApiProviderProfileSettingsSchema.safeExtend({
            name: z.string().trim().min(1).max(80),
            generationLimits: GenerationLimitSettingsSchema.optional(),
          }),
        )
        .optional(),
      provider: ApiProviderPresetSchema.optional(),
      profiles: apiProviderProfileMapSchema(
        ApiProviderProfileSettingsSchema,
      ).optional(),
    }).strict(),
    ocr: OcrSettingsSchema,
    ui: UiSettingsSchema,
    ideogramLettering: IdeogramLetteringSettingsSchema.optional(),
    inpainting: z
      .strictObject({
        model: InpaintingModelSchema.optional(),
        fluxBackend: FluxBackendSchema.optional(),
        fluxMode: z.enum(["normal", "light"]).optional(),
        koharuBackend: KoharuInpaintingBackendSchema.optional(),
        ideogramQ4LowMemory: z.boolean().optional(),
        allowUnsafeLowMemoryFlux: z.boolean().optional(),
        bubbleLayoutAfterInpainting: z.boolean().optional(),
        bubbleLayoutPaddingRatio: z
          .number()
          .min(MIN_BUBBLE_LAYOUT_PADDING_RATIO)
          .max(MAX_BUBBLE_LAYOUT_PADDING_RATIO)
          .optional(),
      })
      .optional(),
    blockFormatDefaults: z
      .object({
        renderDirection: z.enum(["auto", "horizontal", "vertical"]),
        textAlign: z.enum(["left", "center", "right"]),
        fontFamily: z.string().max(120).optional(),
        autoFitText: z.boolean(),
        fontSizePx: z.number().min(MIN_FONT_SIZE_PX).max(MAX_FONT_SIZE_PX),
        lineHeight: z.number().min(MIN_LINE_HEIGHT).max(MAX_LINE_HEIGHT),
        letterSpacing: z
          .number()
          .min(MIN_LETTER_SPACING_EM)
          .max(MAX_LETTER_SPACING_EM),
        fontWidthScale: z
          .number()
          .min(MIN_FONT_WIDTH_SCALE)
          .max(MAX_FONT_WIDTH_SCALE),
        wordBreak: z.enum(TEXT_WORD_BREAK_VALUES),
        textColor: hexColor,
        textOpacity: z.number().min(0).max(1),
        outlineEnabled: z.boolean(),
        outlineColor: hexColor,
        outlineWidthPx: z.number().min(0).max(64).optional(),
        outlineWidthScale: z.number().min(0).max(8),
        bold: z.boolean(),
        italic: z.boolean(),
      })
      .strict()
      .optional(),
    blockStylePresets: z
      .array(BlockStylePresetSchema)
      .max(MAX_BLOCK_STYLE_PRESETS)
      .refine(hasUniquePresetIds)
      .optional(),
    blockStylePresetGroups: z
      .array(BlockStylePresetGroupSchema)
      .max(MAX_BLOCK_STYLE_PRESET_GROUPS)
      .refine(hasUniquePresetIds)
      .optional(),
    keybindings: KeybindingOverridesSchema.optional(),
    hardware: z
      .object({
        graphicsGpuPreference: z.enum(["auto", "high-performance"]).optional(),
        computeGpuIndex: z
          .number()
          .int()
          .min(MIN_COMPUTE_GPU_INDEX)
          .max(MAX_COMPUTE_GPU_INDEX)
          .optional(),
      })
      .strict()
      .optional(),
    runtimeHardware: z
      .object({
        gpuVendor: z.enum(["nvidia", "amd", "intel", "apple", "unknown"]),
        gpuName: z.string().max(300).nullable().optional(),
        gpuMemoryMb: z.number().int().positive().nullable().optional(),
        computeCapability: z.number().positive().nullable().optional(),
        rtxGeneration: z.number().int().positive().nullable().optional(),
        llamaRocmTarget: AmdRocmTargetSchema.nullable().optional(),
        supportsOcrRocm: z.boolean().optional(),
        supportsHayaiOcrRocm: z.boolean().optional(),
        supportsFluxZluda: z.boolean().optional(),
        supportsQwenRocm: z.boolean().optional(),
        supportsRocm: z.boolean().optional(),
        supportsVulkan: z.boolean().optional(),
        supportsMetal: z.boolean().optional(),
        supportsQwenMetal: z.boolean().optional(),
        unifiedMemoryMb: z.number().int().positive().nullable().optional(),
      })
      .strict()
      .optional(),
    generationLimits: z
      .object({
        gemma: GenerationLimitSettingsSchema,
        codex: GenerationLimitSettingsSchema,
        claude: GenerationLimitSettingsSchema.optional(),
        api: apiProviderProfileMapSchema(GenerationLimitSettingsSchema),
      })
      .strict()
      .optional(),
    maxTokens: z.number().int().min(MIN_MAX_TOKENS).max(MAX_MAX_TOKENS),
    ctx: z.number().int().min(MIN_CONTEXT_TOKENS),
  })
  .strict();

function hasUniquePresetIds(items: { id: string }[]) {
  return new Set(items.map((item) => item.id)).size === items.length;
}
