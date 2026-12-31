export const paperEdgesStages = {
  coveredInk: ["uint8_t", "uint8_t"],
  paperDrawing: [
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint32_t",
    "double",
  ],
  whiteEdges: [
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint8_t",
    "uint32_t",
    "uint8_t",
  ],
} as const;
