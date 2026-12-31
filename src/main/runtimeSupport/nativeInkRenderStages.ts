export const inkRenderStages = {
  inkImpressions: ["uint8_t", "uint8_t", "uint32_t", "double", "uint8_t"],
  inkGuide: ["uint8_t", "uint8_t", "uint32_t", "uint8_t"],
  inkPaint: [
    "uint8_t",
    "uint8_t",
    "uint32_t",
    "double",
    "uint8_t",
    "uint16_t",
    "uint8_t",
  ],
} as const;
