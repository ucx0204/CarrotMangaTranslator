export const readingLayoutStages = {
  sourceLineFaces: ["uint8_t", "uint32_t", "double"],
  sourceComponentAffinity: ["uint8_t", "uint32_t", "double"],
  sourceMajorPitch: ["uint8_t", "uint32_t", "double"],
  readingMask: ["float", "double", "uint8_t", "uint8_t", "double"],
  readingRegions: ["uint8_t", "double", "double", "double"],
  readingOwnerField: [
    "uint8_t",
    "uint32_t",
    "double",
    "double",
    "float",
    "double",
  ],
  readingOwnerClip: [
    "uint8_t",
    "uint32_t",
    "double",
    "float",
    "double",
    "uint8_t",
  ],
} as const;
