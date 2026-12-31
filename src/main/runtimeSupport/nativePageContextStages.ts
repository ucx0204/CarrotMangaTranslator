export const pageContextStages = {
  markReading: ["uint32_t", "uint8_t"],
  titleReading: ["uint8_t", "uint32_t"],
  readingStrokes: ["uint8_t", "uint32_t", "uint8_t"],
} as const;
