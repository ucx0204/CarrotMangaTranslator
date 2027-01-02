import { z } from "zod";

const PixelBox = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
]);
// A low-confidence column stays private to a single dialogue pass. It
// never creates a selectable effect or a second translation block.
const RimReadingSchema = z
  .object({
    box: PixelBox,
    query: z.number().int().nonnegative(),
    confidence: z.number().min(0).max(1),
  })
  .strict();
export type RimReading = z.infer<typeof RimReadingSchema>;

export const WorkflowRecognitionSegmentSchema = z.object({
  x1: z.number().finite(),
  y1: z.number().finite(),
  x2: z.number().finite(),
  y2: z.number().finite(),
  ocrText: z.string().max(20000),
});
export const WorkflowBlockMetadataSchema = z
  .object({
    geometryKey: z.string().max(100),
    /** Bound to geometryKey. A proposal is discarded after the first OCR.
     * Pixel limits are evidence for remeasurement, never an erase mask. */
    printEvidence: z
      .union([
        z.literal("pending"),
        z.literal("margin"),
        z.object({ clippedInk: PixelBox }).strict(),
      ])
      .optional(),
    /** A separate reading beside this dialogue, bound to one detector pass. */
    sideReading: z
      .object({
        regionId: z.string().min(1).max(80),
        rim: RimReadingSchema.optional(),
        key: z.string().length(16),
        prefix: z.string().min(1).max(16).optional(),
      })
      .strict()
      .optional(),
    recognitionBboxes: z.array(PixelBox).max(100).optional(),
    recognitionSegments: z
      .array(WorkflowRecognitionSegmentSchema)
      .max(100)
      .optional(),
    initialFontSize: z.number().finite(),
    initialFontFamily: z.string().optional(),
    initialFontStyle: z
      .object({
        bold: z.boolean().optional(),
        italic: z.boolean().optional(),
        fontWeight: z.number().optional(),
        textColor: z.string(),
        outlineColor: z.string().optional(),
      })
      .strict()
      .optional(),
    fontApplied: z.boolean().optional(),
    sizeApplied: z.boolean().optional(),
  })
  .strict();

export type WorkflowBlockMetadata = z.infer<typeof WorkflowBlockMetadataSchema>;
